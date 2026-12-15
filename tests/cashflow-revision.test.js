const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const vm = require('node:vm');

function load(file, env) {
  const exports = {};
  const js = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  vm.runInNewContext(js, { exports, URLSearchParams, AbortController, ...env });
  return exports;
}

function watcher(callback, fetch, enabled = true, url = '/revision') {
  let tick, cleanup, time = 0, cadence;
  const document = new EventTarget();
  document.visibilityState = 'visible';
  const window = {
    setInterval(fn, delay) { tick = fn; cadence = delay; },
    clearInterval() {}, setTimeout, clearTimeout
  };
  const react = { useRef: current => ({ current }), useEffect(fn) { cleanup = fn(); } };
  const hook = load('next-shell/components/platform/useVisibleRevalidation.ts', {
    require: () => react, document, window, fetch, Date: { now: () => time }
  });
  hook.useVisibleRevalidation(callback, enabled, undefined, url);
  return { document, cleanup, cadence, async run(ms = 4000) {
    time += ms;
    tick?.();
    await new Promise(resolve => setImmediate(resolve));
  } };
}

test('only applied revisions are acknowledged, retries bounded, repaired pages eventually read', async () => {
  let version = 'a', reads = 0;
  const h = watcher(async () => ++reads > 2, async () => Response.json({ revision: version.repeat(64) }));
  assert.equal(h.cadence, 4000);
  await h.run(); await h.run(); await h.run();
  assert.equal(reads, 2);
  version = 'b';
  await h.run(); await h.run();
  assert.equal(reads, 3);
  await h.run(120000);
  assert.equal(reads, 4);
  h.cleanup();
});

test('hidden, disabled, overlapping and obsolete probes cannot refresh the wrong view', async () => {
  let resolve, signal, reads = 0, requests = 0;
  const fetch = (_, init) => new Promise(done => { requests++; signal = init.signal; resolve = done; });
  const h = watcher(() => { reads++; }, fetch);
  h.document.visibilityState = 'hidden';
  await h.run();
  await watcher(() => {}, fetch, false).run();
  assert.equal(requests, 0);
  h.document.visibilityState = 'visible';
  await h.run(); await h.run();
  assert.equal(requests, 1);
  h.cleanup();
  assert.ok(signal.aborted);
  resolve(Response.json({ revision: 'a'.repeat(64) }));
  await h.run();
  assert.equal(reads, 0);
});

test('broken metadata falls back to ordinary full reads and legacy cadence stays unchanged', async () => {
  let reads = 0;
  const h = watcher(async () => { reads++; return true; }, async () => Response.json({}));
  await h.run(29000); assert.equal(reads, 0);
  await h.run(); assert.equal(reads, 1);
  h.cleanup();
  const legacy = watcher(() => {}, null, true, '');
  assert.equal(legacy.cadence, 30000);
  legacy.cleanup();
});

test('revision scopes only read authenticated year manifests and do not leak bundle metadata', async () => {
  let seen, rows = [], list = [], listKey;
  const { loadCashflowRevision } = load('next-shell/lib/cashflow-server.ts', {
    require(name) {
      if (name === 'node:crypto') return require(name);
      if (name.endsWith('runtime-config.js')) return { runtimeConfig: () => ({ supabaseUrl: 'https://qa.invalid', serviceRoleKey: 'dummy' }) };
      if (name.endsWith('fund-range-service.js')) return require('../server/services/fund-range-service');
      if (name.endsWith('fund-bundle-repository.js')) return {
        createFundBundleRepository: ({ httpError }) => require('../server/repositories/fund-bundle-repository').createFundBundleRepository({
          httpError, fetchImpl: async url => { const u = new URL(url);
            if (u.searchParams.has('filter_key') && u.searchParams.get('select') && seen?.searchParams.has('month_key')) {
              listKey = u.searchParams.get('filter_key');
              return Response.json(list);
            }
            seen = u;
            return Response.json(rows); }
        })
      };
      return {};
    }
  });
  const read = params => loadCashflowRevision('2026', new URLSearchParams('year=2026&' + params));
  for (const scope of ['view=catalog&month=2026-01', 'view=loans&month=2025-10', 'view=transactions&startDate=2026-01-01',
    'view=overview&startDate=2026-02-30&endDate=2026-03-01','view=transactions&month=2026-01&endDate=2026-01-03']) {
    await assert.rejects(read(scope), { status: 400 });
  }
  assert.equal(seen, undefined);
  const period = '&startDate=2026-01-01&endDate=2026-03-12';
  await read('view=transactions' + period);
  assert.equal(seen.searchParams.get('filter_key'), 'in.("month:2026-01","month:2026-02","month:2026-03")');
  assert.equal(seen.searchParams.get('select'), 'filter_key,updated_at,synced_at');
  await read('view=overview' + period);
  assert.equal(seen.searchParams.get('limit'), '3');
  await read('view=loans&month=2026-01');
  assert.equal(seen.searchParams.get('month_key'), 'eq.2026-01');
  const before = await read('view=loans' + period);
  assert.equal(listKey, 'in.("month:2026-01","month:2026-02","month:2026-03")');
  list = [{ filter_key:'month:2026-03', updated_at:'2026-03-12', synced_at:'2026-03-12' }];
  assert.notEqual(before.revision, (await read('view=loans' + period)).revision);
  list = [];
  assert.equal(seen.searchParams.get('month_key'), 'eq.');
  rows = [{ month_key: '', updated_at: '2026-01-01', synced_at: '2026-01-01' }];
  const after = await read('view=loans' + period);
  assert.notEqual(before.revision, after.revision);
  assert.deepEqual(Object.keys(after), ['revision']);
  rows = [{}];
  await assert.rejects(read('view=loans' + period), { status: 502 });
});

test('only successfully rendered revisions are sent, access loss resets the marker', async () => {
  let reads = 0;
  const markers = [];
  const revision = 'a'.repeat(64);
  const h = watcher(async () => ++reads !== 1, async (_, init) => {
    markers.push(init.headers['X-Fund-Revision']);
    return markers.length === 3 ? new Response(null, { status: 403 }) : Response.json({ revision });
  });
  await h.run(); await h.run(); await h.run(); await h.run();
  assert.deepEqual(markers, [undefined, undefined, revision, undefined]);
  assert.equal(reads, 4);
  h.cleanup();
});

function revisionRoute({ changeAt, revoke, abort, roleChange, failAt, failure } = {}) {
  const warnings = [];
  const calls = [];
  const controller = new AbortController();
  let reads = 0;
  const route = load('next-shell/app/manage-data/route.ts', {
    URL, process: { env: { NEXT_PUBLIC_FUND_REVISION: 'true' } },
    console: { warn: value => warnings.push(JSON.parse(value)) },
    require(name) {
      if (name === 'next/server') return { NextResponse: Response };
      if (name.endsWith('api-contract')) return { PlatformApiError: class extends Error {} };
      if (name.endsWith('request-context.js')) return {
        async loadPlatformContext({ fresh }) {
          calls.push(fresh ? 'recheck' : 'authenticate');
          if (failAt === (fresh ? 'recheck' : 'context')) throw failure;
          if (fresh && revoke) throw Object.assign(new Error('inactive'), { status: 403 });
          return { workbook: { year: '2026' }, user: { id: '1', role: fresh && roleChange ? 'shareholder' : 'admin' } };
        }
      };
      if (name === 'node:timers/promises') return {
        async setTimeout(ms, _, { signal }) {
          assert.equal(ms, 3700);
          if (abort) controller.abort();
          signal.throwIfAborted();
        }
      };
      if (name.endsWith('cashflow-server')) return {
        async loadCashflowRevision() {
          calls.push('metadata');
          if (failAt === 'metadata') throw failure;
          return { revision: (++reads === changeAt ? 'b' : 'a').repeat(64) };
        },
        async loadCashflowSurface(_, workbook) {
          assert.equal(workbook.year, '2026');
          calls.push('payload');
          return { ok: true };
        }
      };
      return {};
    }
  });
  return { calls, warnings, request: (marker, full = false) => route.GET({
    url: 'https://qa.invalid/manage-data/?surface=cashflow&year=2026&view=loans&month=2026-12' + (full ? '' : '&revisionOnly=1'),
    signal: controller.signal, headers: new Headers(marker ? { 'X-Fund-Revision': marker } : {})
  }) };
}

test('revision wait is bounded and skips further checks as soon as the visible scope changes', async () => {
  const idle = revisionRoute();
  assert.equal((await idle.request('a'.repeat(64))).status, 200);
  assert.deepEqual(idle.calls, ['authenticate', ...Array(4).fill('metadata'), 'recheck']);
  const changed = revisionRoute({ changeAt: 2 });
  assert.equal((await (await changed.request('a'.repeat(64))).json()).revision, 'b'.repeat(64));
  assert.deepEqual(changed.calls, ['authenticate', 'metadata', 'metadata', 'recheck']);
  const full = revisionRoute();
  assert.equal((await full.request('', true)).status, 200);
  assert.deepEqual(full.calls, ['authenticate', 'payload']);
});

test('revocation, role change and cancellation during a pending watch cannot return metadata', async () => {
  for (const options of [{ revoke: true }, { roleChange: true }, { abort: true }]) {
    const h = revisionRoute({ changeAt: 2, ...options });
    const response = await h.request('a'.repeat(64));
    assert.equal(response.ok, false);
    if (!options.abort) assert.equal(response.status, 403);
    else assert.deepEqual(h.calls, ['authenticate', 'metadata']);
    assert.equal((await response.json()).revision, undefined);
  }
});

test('closed revision watches stop polling without reporting a server failure', async () => {
  const h = revisionRoute({ abort: true });
  const response = await h.request('a'.repeat(64));
  assert.equal(response.status, 499);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(h.calls, ['authenticate', 'metadata']);
  assert.equal((await response.json()).revision, undefined);
  assert.deepEqual(h.warnings, []);
});

for (const [phase, name, status] of [
  ['context', 'TimeoutError', 504], ['metadata', 'TimeoutError', 504],
  ['recheck', 'TimeoutError', 504], ['metadata', 'Error', 500],
  ['metadata', 'AbortError', 500], ['metadata', 'TypeError', 500]
]) {
  test('revision errors retain the stage and omit private fields: ' + phase + ' ' + name, async () => {
    const failure = Object.assign(new Error('private upstream details'), { name });
    const h = revisionRoute({ failAt: phase, failure });
    const response = await h.request('a'.repeat(64));
    assert.equal(response.status, status);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const body = await response.json();
    assert.equal(body.ok, false);
    assert.equal(body.revision, undefined);
    assert.doesNotMatch(JSON.stringify([body,h.warnings]), /private upstream details|qa\.invalid|2026-12/);
    assert.equal(h.warnings.length, 1);
    const [entry] = h.warnings;
    assert.equal(entry.scope, 'fund_revision');
    assert.equal(entry.phase, phase);
    assert.equal(entry.status, status);
    assert.ok(Number.isFinite(entry.elapsedMs));
  });
}

test('a failed watch does not acknowledge a revision or prevent the next visible refresh', async () => {
  let reads = 0;
  const markers = [];
  const h = watcher(async () => { reads++; return true; }, async (_, init) => {
    markers.push(init.headers['X-Fund-Revision']);
    return markers.length === 2 ? new Response(null, { status: 504 })
      : Response.json({ revision: (markers.length === 1 ? 'a' : 'b').repeat(64) });
  });
  await h.run(); await h.run(); await h.run(); await h.run();
  assert.equal(reads, 2);
  assert.deepEqual(markers, [undefined, 'a'.repeat(64), 'a'.repeat(64), 'b'.repeat(64)]);
  h.cleanup();
});

test('switching tabs aborts the pending watch and resumes from the last displayed version', async () => {
  let reads = 0, pendingSignal;
  const markers = [];
  const h = watcher(async () => { reads++; return true; }, async (_, init) => {
    markers.push(init.headers['X-Fund-Revision']);
    if (markers.length === 2) {
      pendingSignal = init.signal;
      return new Promise((_, reject) => pendingSignal.addEventListener('abort', () => reject(pendingSignal.reason), { once: true }));
    }
    return Response.json({ revision: (markers.length === 1 ? 'a' : 'b').repeat(64) });
  });
  await h.run(); await h.run();
  h.document.visibilityState = 'hidden';
  h.document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(pendingSignal.aborted, true);
  await h.run(30000);
  assert.equal(reads, 1);
  h.document.visibilityState = 'visible';
  h.document.dispatchEvent(new Event('visibilitychange'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 2);
  assert.deepEqual(markers, [undefined, 'a'.repeat(64), 'a'.repeat(64)]);
  h.cleanup();
});

test('a status returned by the upstream service takes precedence over its error name', async () => {
  for (const status of [401, 403, 502, 503]) {
    const failure = Object.assign(new Error('upstream'), { name: 'TimeoutError', status });
    const h = revisionRoute({ failAt: 'recheck', failure });
    const response = await h.request('a'.repeat(64));
    assert.equal(response.status, status);
    assert.equal((await response.json()).revision, undefined);
    assert.equal(h.warnings.length, status >= 500 ? 1 : 0);
  }
});

test('overview notices a new transaction before balance publication, then clears the notice with the matching capture', async () => {
  const early = '2026-12-15T05:00:00Z', late = '2026-12-15T05:00:10Z';
  let listStamp = early, balanceStamp = early, offline = false;
  const requests = [];
  const fetchImpl = async url => {
    const { pathname, searchParams } = new URL(url);
    requests.push(searchParams);
    if (pathname.endsWith('/fund_transaction_bundles')) {
      if (offline) return Response.json([], { status: 503 });
      return Response.json([{ filter_key: 'month:2026-12', synced_at: listStamp, updated_at: listStamp, source_version: listStamp }]);
    }
    return Response.json([{ month_key: '2026-12', updated_at: balanceStamp, synced_at: balanceStamp,
      payload: { metrics: [], fundSourceVersion: balanceStamp } }]);
  };
  const { loadCashflowRevision, loadCashflowSurface } = load('next-shell/lib/cashflow-server.ts', {
    AbortSignal, fetch: fetchImpl,
    require(name) {
      if (name === 'node:crypto') return require(name);
      if (name.endsWith('runtime-config.js')) return { runtimeConfig: () => ({ supabaseUrl: 'https://qa.invalid', serviceRoleKey: 'dummy' }) };
      if (name.endsWith('server-api-client')) return { createServerApiClient: () => ({}) };
      if (name.endsWith('fund-bundle-repository.js')) return {
        createFundBundleRepository: ({ httpError }) => require('../server/repositories/fund-bundle-repository').createFundBundleRepository({ httpError, fetchImpl })
      };
      if (name.startsWith('../../server/services/')) return require(name.slice(3));
      return {};
    }
  });
  const revision = async () => (await loadCashflowRevision('2026', new URLSearchParams('year=2026&view=overview&month=2026-12'))).revision;
  const read = async (period = { month: '2026-12' }) =>
    (await loadCashflowSurface({ surface: 'overview', ...period }, { year: '2026' })).publicationState;
  const v1 = await revision();
  assert.equal(await read(), 'current');
  assert.equal(requests.at(-1).get('select'), 'filter_key,updated_at,synced_at,source_version:payload->>fundSourceVersion');
  assert.equal(requests.at(-1).get('filter_key'), 'eq.month:2026-12');
  listStamp = late;
  const v2 = await revision();
  assert.notEqual(v2, v1);
  assert.equal(await read(), 'behind');
  assert.equal(await read({ startDate: '2026-12-01', endDate: '2026-12-15' }), 'behind');
  balanceStamp = late;
  assert.notEqual(await revision(), v2);
  assert.equal(await read(), 'current');
  offline = true;
  assert.equal(await read(), 'unknown');
});

test('loan range and month warn on a newer list, keep amounts on metadata failure and clear on match',async()=>{
  let version='v2';
  const {loadCashflowSurface}=load('next-shell/lib/cashflow-server.ts',{AbortSignal,require(name){
    if(name.endsWith('runtime-config.js'))return {runtimeConfig:()=>({supabaseUrl:'https://qa.invalid',serviceRoleKey:'dummy'})};
    if(name.endsWith('server-api-client'))return {createServerApiClient:async()=>({})};
    if(name.endsWith('fund-bundle-repository.js'))return {createFundBundleRepository:()=>({
      find:async()=>({payload:{fundSourceVersion:'v1',recentRows:[{type:'Vay',date:'2026-01-01',amount:400,code:'S1'}]},synced_at:'2026-12-10T00:00:00Z'}),
      findVersions:async(_cfg,table,year,keys,source)=>{
        assert.equal(table,'fund_transaction_bundles');assert.equal(year,'2026');
        assert.equal(keys.join(','),'month:2026-12');assert.ok(source);
        if(!version)throw Error('metadata unavailable');
        return [[keys[0],'','2026-12-11T00:00:00Z',version]];
      }
    })};
    if(name.startsWith('../../server/services/'))return require('../server/services/'+name.split('/').pop());
    if(name.endsWith('table-contracts'))return {TABLE_PAGE_SIZE:50};
    return {};
  }});
  const read=(p={startDate:'2026-12-01',endDate:'2026-12-15'})=>loadCashflowSurface({surface:'loans',...p},{year:'2026'});
  assert.equal((await read()).publicationState,'behind');
  assert.equal((await read({month:'2026-12'})).publicationState,'behind');
  version=null;
  const pending=await read();
  assert.equal(pending.publicationState,'unknown');
  assert.equal(pending.metrics.at(-1).value,400);
  version='v1';
  assert.equal((await read()).publicationState,'current');
});
