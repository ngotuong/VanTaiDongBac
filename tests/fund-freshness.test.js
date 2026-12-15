const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const { verifiedBalance } = require('../server/repositories/fund-balance-repository');
const { createFundRangeService } = require('../server/services/fund-range-service');
const pages = require('../server/services/fund-transaction-page-service').createFundTransactionPageService();
const ui = {};
const code = fs.readFileSync('next-shell/lib/platform/fund-freshness.ts', 'utf8');
Function('exports', ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText)(ui);
const now = new Date('2026-12-11T17:30:00Z');
const at = '2026-12-11T17:02:00.000Z';
const good = { fundSourceVersion: 'v1', fundCapturedAt: at };
const before = { ...good, fundCapturedAt: '2026-12-11T17:01:00.000Z' };
function rows() {
  return ['2026-12', ''].map(month_key => ({
    month_key, synced_at: now.toISOString(), payload: { ...good, metrics: [{ key: 'currentBalance', value: 0 }] }
  }));
}
const check = (items, jobs = []) => verifiedBalance(items, jobs, '2026', '2026-12', now);

test('Fund4.1: Vietnamese day, zero and negative balances, independent of row order', () => {
  const items = rows();
  assert.equal(check(items.reverse()).month_key, '2026-12');
  for (const item of items) item.payload.metrics[0].value = -200;
  assert.equal(check(items).payload.metrics[0].value, -200);
  assert.equal(verifiedBalance(items, [], '2025', '2026-12', now), null);
  assert.equal(check(items.slice(1)), null);
});

for (const [reason, mutate] of Object.entries({
  'previous local day': row => { row.payload.fundCapturedAt = '2026-12-11T16:59:59Z'; },
  'missing capture': row => { delete row.payload.fundCapturedAt; },
  'unknown version': row => { delete row.payload.fundSourceVersion; },
  'different version': row => { row.payload.fundSourceVersion = 'v2'; },
  'different amount': row => { row.payload.metrics[0].value = 20_000_000; },
  'future sync': row => { row.synced_at = '2026-12-11T17:31:00Z'; },
  'duplicate metric': row => { row.payload.metrics.push(row.payload.metrics[0]); },
  'null amount': row => { row.payload.metrics[0].value = null; },
  'empty amount': row => { row.payload.metrics[0].value = ''; },
  'invalid clock': row => { row.synced_at = 'bad'; }
})) test('Fund4.1: defer on ' + reason, () => {
  for (const index of [0, 1]) {
    const items = rows();
    mutate(items[index]);
    assert.equal(check(items), null);
  }
});

test('Fund4.1: processing and late publication of a pre-write capture do not clear the guard', () => {
  assert.equal(check(rows(), [{ status: 'processing' }]), null);
  const job = { status: 'synced', synced_at: now.toISOString() };
  assert.equal(check(rows(), [job]), null);
  assert.ok(check(rows(), [{ ...job, fundCommittedAt: at }]));
});

test('Fund4.1: use most recent same-year commit across reordered jobs, not publication time', () => {
  const synced = { status: 'synced', result: { fundCommittedAt: at } };
  const floor = ui.committedThrough([synced, { ...synced, result: {}, syncedAt: before.fundCapturedAt },
    { status: 'failed', syncedAt: now.toISOString() }, { ...synced, payload: { year: '2027' }, result: {}, syncedAt: now.toISOString() }], '2026');
  assert.equal(floor, Date.parse(at));
  for (const view of ['transactions','overview','loans']) {
    assert.equal(ui.acceptsFundRead(view, { ...before, supabaseSyncedAt: now.toISOString() }, floor), false);
    assert.equal(ui.acceptsFundRead(view, { fundCapturedAt: at }, floor), false);
    assert.equal(ui.acceptsFundRead(view, good, floor), true);
    assert.equal(ui.acceptsFundRead('range', { overview: good, loans: good, transactions: good, [view]: before }, floor), false);
  }
  assert.equal(ui.acceptsFundRead('range', { overview: good, loans: good, transactions: good }, floor), true);
});

test('Fund4.1: composite and paged readers propagate oldest capture, never upgrade a missing timestamp', () => {
  const ranges = createFundRangeService();
  for (const older of [before, { fundSourceVersion: 'v1' }]) {
    const expected = older.fundCapturedAt || null;
    for (const result of [
      ranges.buildOverviewRange([older,good], '2026-01-01','2026-12-31'),
      ranges.mergeTransactionBundles([older,good], '2026-01-01','2026-12-31'),
      pages.build({manifests:[good],pageBundles:[older]}),
      pages.buildDirectPage({...good,pagination:{cachePageSize:200,totalRows:1}},[older],1,50)
    ]) assert.equal(result.fundCapturedAt, expected);
  }
});

test('Fund4.1: missing commit evidence keeps polling only that job, legacy syncedAt remains usable', () => {
  const raw = { jobId:'id', action:'updateFundTransaction', status:'synced' };
  const waiting = ui.verifiedJobStatus(raw);
  assert.equal(waiting.status, 'processing');
  assert.equal(waiting.jobId, raw.jobId);
  const fallback = ui.verifiedJobStatus({ ...raw, result:{fundCommittedAt:'invalid'}, syncedAt:at });
  assert.equal(fallback.status,'synced');
  assert.equal(ui.committedThrough([fallback],'2026'),Date.parse(at));
});

test('Quỹ: a newer Sheet receipt fences both low-balance notifications until overview catches up', async () => {
  const { createFundBalanceRepository } = require('../server/repositories/fund-balance-repository');
  const { createNotificationBundleRepository } = require('../server/repositories/notification-bundle-repository');
  const overview = rows();
  let manifests = [{ filter_key: 'month:2026-12', source_version: 'v2' }];
  const options = {
    httpError: (status, message) => Object.assign(new Error(message), { status }),
    fetchImpl: async url => {
      const u = new URL(url);
      if (u.pathname.endsWith('/fund_transaction_bundles')) {
        assert.equal(u.searchParams.get('year'), 'eq.2026');
        assert.equal(u.searchParams.get('filter_key'), 'eq.month:2026-12');
        assert.equal(u.searchParams.get('select'), 'filter_key,source_version:payload->>fundSourceVersion');
        if (manifests === null) return new Response(null, { status: 503 });
        return Response.json(manifests);
      }
      return Response.json(u.pathname.endsWith('/fund_overview_bundles') ? overview : []);
    }
  };
  const balance = createFundBalanceRepository(options), center = createNotificationBundleRepository(options);
  const config = { supabaseUrl: 'https://qa.invalid', serviceRoleKey: 'dummy' };
  const checkBalance = () => balance.currentBalance(config, '2026', '2026-12', now);
  const notification = async () => (await center.find(config, '2026-12-12', '2026', now)).fund.bundle;
  assert.equal(await checkBalance(), null);
  assert.equal(await notification(), null);
  for (const item of overview) item.payload.fundSourceVersion = 'v2';
  assert.equal((await checkBalance()).value, overview[0].payload.metrics[0].value);
  assert.equal((await notification()).payload.fundSourceVersion, 'v2');
  for (const invalid of [[], [manifests[0], manifests[0]], [{ filter_key:'month:2026-11',source_version:'v2' }], [{ filter_key:'month:2026-12' }]]) {
    manifests = invalid;
    assert.equal(await checkBalance(), null);
    assert.equal(await notification(), null);
  }
  manifests = null;
  await assert.rejects(checkBalance(), { status: 502 });
  const degraded = await center.find(config, '2026-12-12', '2026', now);
  assert.equal(degraded.fund.bundle, null);
  assert.deepEqual(degraded.syncStatuses, []);
  assert.deepEqual(degraded.writeJobs, []);
});
