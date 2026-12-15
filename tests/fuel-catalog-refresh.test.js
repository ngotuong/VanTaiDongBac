const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');
const read = file => fs.readFileSync(file, 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };

// Run the actual hooks and Entry component with deterministic React lifecycles,
// timers and HTTP replies. No live jobs, Sheets or browser session are used.
function harness(fetch) {
  const slots = [], effects = [], intervals = new Map(), listeners = new Map(), requests = [], toasts = [];
  let cursor = 0, dirty = false, current, component, args, timerId = 0, now = 100000;
  const same = (a, b) => a && b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
  const react = {
    useState(initial) { const i = cursor++; if (!slots[i]) slots[i] = { value: typeof initial === 'function' ? initial() : initial };
      return [slots[i].value, value => { const next = typeof value === 'function' ? value(slots[i].value) : value;
        if (!Object.is(next, slots[i].value)) { slots[i].value = next; dirty = true; } }]; },
    useRef(initial) { const i = cursor++; return slots[i] || (slots[i] = { current: initial }); },
    useEffect(fn, deps) { const i = cursor++; if (!same(slots[i]?.deps, deps)) effects.push(() => {
      slots[i]?.cleanup?.(); slots[i] = { deps, cleanup: fn() };
    }); },
    useMemo(fn, deps) { const i = cursor++; if (!same(slots[i]?.deps, deps)) slots[i] = { deps, value: fn() }; return slots[i].value; }
  };
  react.useCallback = (fn, deps) => react.useMemo(() => fn, deps);
  const document = { visibilityState: 'visible', body: { classList: { toggle() {}, remove() {} } },
    addEventListener(key, fn) { if (!listeners.has(key)) listeners.set(key, new Set()); listeners.get(key).add(fn); },
    removeEventListener: (key, fn) => listeners.get(key)?.delete(fn) };
  const api = { get(action, options) {
    if (action !== 'getCatalogs') return Promise.resolve({ jobs: [] });
    const reply = deferred(); requests.push({ action, options, ...reply }); return reply.promise;
  }, post() { throw Error('QA must never submit a write'); } };
  const context = { user: { id: 'qa', role: 'admin' }, workbook: { year: '2026', activeYear: '2026', readOnly: false } };
  const cache = new Map();
  function load(file) {
    file = path.resolve(file);
    if (cache.has(file)) return cache.get(file).exports;
    const mod = { exports: {} }; cache.set(file, mod);
    const requireModule = id => {
      if (id === 'react') return react;
      if (id === 'react/jsx-runtime') return require(id);
      if (id.endsWith('/client-api-client')) return { createClientApiClient: () => api };
      if (id.endsWith('/WorkbookContextProvider')) return { useWorkbookContext: () => context };
      if (id.endsWith('/retry-safe-write-client')) return { createRetrySafeWriteClient: () => ({}) };
      if (id.endsWith('/data-source-meta')) return { publishDataSourceMeta() {} };
      if (id.endsWith('/toast')) return { showToast: (...values) => toasts.push(values) };
      if (id.endsWith('/BusinessPrimitives')) return new Proxy({}, { get: (_, key) => key });
      if (id.endsWith('/useSwipeDismiss')) return { useSwipeDismiss: ({ onDismiss }) => ({ close: onDismiss, forceClose: onDismiss, gestureProps: {} }) };
      if (id.endsWith('/useDialogFocusTrap')) return { useDialogFocusTrap: () => ({ current: null }) };
      if (id.endsWith('/useHorizontalScrollAffordance')) return { useHorizontalScrollAffordance: () => ({ left: false, right: false }) };
      if (id.startsWith('.')) {
        const base = path.resolve(path.dirname(file), id);
        const target = [base + '.ts', base + '.tsx'].find(fs.existsSync);
        if (target) return load(target);
      }
      return require(id);
    };
    class FakeDate extends Date { static now() { return now; } }
    vm.runInNewContext(ts.transpileModule(read(file), { compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX
    } }).outputText, { module: mod, exports: mod.exports, require: requireModule, AbortController,
      Date: FakeDate, Error, document, console, URL, fetch,
      window: { setInterval: fn => { intervals.set(++timerId, fn); return timerId; }, clearInterval: id => intervals.delete(id),
        location: { origin: 'https://qa.invalid', href: 'https://qa.invalid/manage' },
        setTimeout: () => ++timerId, clearTimeout() {}, confirm: () => { throw Error('No discard dialog expected'); } } }, { filename: file });
    return mod.exports;
  }
  function render() { cursor = 0; dirty = false; current = component(...args); while (effects.length) effects.shift()(); return current; }
  async function flush() { for (let i = 0; i < 12; i++) { await Promise.resolve(); if (dirty) render(); } return current; }
  return { load, context, requests, document, toasts,
    mount(fn, ...values) { component = fn; args = values; return render(); },
    update(...values) { args = values; return render(); }, flush, value: () => current,
    tick() { now += 30001; for (const fn of intervals.values()) fn(); return flush(); },
    reveal() { now += 16000; document.visibilityState = 'visible'; for (const fn of listeners.get('visibilitychange') || []) fn(); return flush(); },
    unmount() { for (const slot of slots) slot?.cleanup?.(); },
    intervals
  };
}

const seed = { fuelSources: ['Quang Minh'], fuelPaymentSources: ['Quỹ'] };
const updated = { fuelSources: ['Quang Minh', 'Quang Quân'], fuelPaymentSources: ['Quỹ', 'Nguồn mới'] };

test('catalog refresh deduplicates pending reads, revalidates only when visible, and preserves data on network failure', async () => {
  const h = harness(), hook = h.load('next-shell/components/platform/useEntryCatalogs.ts').useEntryCatalogs;
  h.mount(hook, seed, '2026'); assert.equal(h.requests.length, 1);
  await h.tick(); assert.equal(h.requests.length, 1, 'no overlapping request for the same mounted hook');
  h.requests[0].resolve(seed); await h.flush();
  h.document.visibilityState = 'hidden'; await h.tick(); assert.equal(h.requests.length, 1);
  await h.reveal(); assert.equal(h.requests.length, 2);
  h.requests[1].resolve({ catalogs: updated }); await h.flush();
  assert.deepEqual(plain(h.value().catalogs), updated); assert.equal(h.value().loading, false);
  await h.tick(); h.requests[2].reject(Error('offline')); await h.flush();
  assert.deepEqual(plain(h.value().catalogs), updated); assert.equal(h.value().error, '');
  await h.tick(); h.requests[3].resolve(seed); await h.flush();
  assert.deepEqual(plain(h.value().catalogs), seed, 'removed options also propagate');
  assert.ok(h.requests.every(r => r.options.params.formType === '' && !r.options.params.forceRefresh));
  h.unmount(); assert.equal(h.intervals.size, 0);
});

test('an old-year reply and an unmounted reply cannot replace the current catalog', async () => {
  const h = harness(), hook = h.load('next-shell/components/platform/useEntryCatalogs.ts').useEntryCatalogs;
  h.mount(hook, seed, '2026');
  h.update({}, '2027'); assert.deepEqual(plain(h.value().catalogs), {});
  assert.equal(h.requests[0].options.signal.aborted, true);
  h.requests[1].resolve({ fuelSources: ['Năm 2027'] }); await h.flush();
  h.requests[0].resolve(updated); await h.flush();
  assert.deepEqual(plain(h.value().catalogs.fuelSources), ['Năm 2027']);
  await h.tick(); h.unmount(); h.requests[2].resolve(seed); await h.flush();
  assert.deepEqual(plain(h.value().catalogs.fuelSources), ['Năm 2027']);
});

test('empty initial catalog exposes a load error and retries; disabled entry never fetches', async () => {
  const h = harness(), hook = h.load('next-shell/components/platform/useEntryCatalogs.ts').useEntryCatalogs;
  h.mount(hook, {}, '2026', false); assert.equal(h.requests.length, 0); assert.equal(h.value().loading, false);
  h.update({}, '2026', true); h.requests[0].reject(Error('catalog unavailable')); await h.flush();
  assert.equal(h.value().error, 'catalog unavailable'); assert.equal(h.value().loading, false);
  await h.tick(); h.requests[1].resolve(updated); await h.flush();
  assert.equal(h.value().error, ''); assert.deepEqual(plain(h.value().catalogs), updated);
  h.unmount();
});

function nodes(tree, predicate) {
  if (Array.isArray(tree)) return tree.flatMap(child => nodes(child, predicate));
  if (!tree || typeof tree !== 'object') return [];
  return [...(predicate(tree) ? [tree] : []), ...nodes(tree.props?.children, predicate)];
}

test('actual Entry component keeps dirty fuel rows and selected values while catalog options refresh', async () => {
  const h = harness(), Entry = h.load('next-shell/components/entry/EntryModule.tsx').EntryModule;
  const dirty = [];
  h.mount(Entry, { initialCatalogs: seed, initialForm: 'dau', onDirtyChange: value => dirty.push(value) });
  const field = key => nodes(h.value(), node => node.type === 'BusinessFieldControl' && node.props.field.key === key)[0];
  assert.ok(field('source')); field('source').props.onChange('Quang Minh'); await h.flush();
  field('note').props.onChange('Bản nháp chưa gửi'); field('liters').props.onChange('125,5'); await h.flush();
  h.requests[0].resolve(updated); await h.flush();
  assert.deepEqual(plain(field('source').props.options), updated.fuelSources);
  assert.equal(field('source').props.value, 'Quang Minh');
  assert.equal(field('note').props.value, 'Bản nháp chưa gửi'); assert.equal(field('liters').props.value, '125,5');
  assert.equal(dirty.at(-1), true);
  await h.tick(); h.requests[1].resolve({ ...updated, fuelSources: ['Quang Quân'] }); await h.flush();
  assert.equal(field('source').props.value, 'Quang Minh', 'removing an option must not rewrite the unsaved row');
  assert.equal(field('note').props.value, 'Bản nháp chưa gửi'); assert.equal(dirty.at(-1), true);
  h.unmount();
});

test('actual Manage component refreshes filter and edit options without resetting search, page, dates or dirty edit', async () => {
  const h = harness(), Manage = h.load('next-shell/components/manage/ManageReadOnlyModule.tsx').ManageReadOnlyModule;
  const data = { sheetName: 'NL_Dau', data: {
    headers: ['Ngày', 'Biển số', 'Nguồn dầu', 'Số lít', 'Giá dầu', 'Nguồn chi', 'Ghi chú'],
    rows: Array.from({ length: 60 }, (_, i) => ({ rowIndex: i + 3, values: ['01/12/2026', '20H-12345', 'Quang Minh', 100, 20000, 'Quỹ', ''] }))
  } };
  h.mount(Manage, { initialData: data, initialCatalogs: seed });
  const find = predicate => nodes(h.value(), predicate)[0];
  const filter = () => find(n => n.type === 'select' && n.props.value === 'Quang Minh');
  const search = () => find(n => n.type === 'input' && n.props.type === 'search');
  const sourceSelect = nodes(h.value(), n => n.type === 'select' && n.props.value === 'all')[0];
  sourceSelect.props.onChange({ target: { value: 'Quang Minh' } }); await h.flush();
  search().props.onChange({ target: { value: '20H-12345' } }); await h.flush();
  find(n => n.type === 'button' && n.props.children === 'Sau →').props.onClick(); await h.flush();
  const dateValues = () => nodes(h.value(), n => n.type === 'input' && n.props.type === 'date').map(n => n.props.value);
  const dates = dateValues();
  const pageText = () => find(n => n.type === 'span' && typeof n.props.children === 'string' && n.props.children.startsWith('Đang hiển thị')).props.children;
  assert.equal(pageText(), 'Đang hiển thị 51-60 trên 60');
  find(n => n.type === 'button' && n.props['aria-label']?.startsWith('Sửa dòng')).props.onClick(); await h.flush();
  const editField = label => find(n => n.type === 'BusinessFieldControl' && n.props.field.label === label);
  editField('Ghi chú').props.onChange('Đang sửa, chưa lưu'); await h.flush();
  h.requests[0].resolve(updated); await h.flush();
  assert.deepEqual(plain(editField('Nguồn dầu').props.options), updated.fuelSources);
  assert.equal(editField('Ghi chú').props.value, 'Đang sửa, chưa lưu');
  assert.equal(filter().props.value, 'Quang Minh'); assert.equal(search().props.value, '20H-12345');
  assert.equal(pageText(), 'Đang hiển thị 51-60 trên 60'); assert.deepEqual(dateValues(), dates);
  await h.tick(); h.requests[1].resolve({ fuelSources: ['Quang Quân'] }); await h.flush();
  assert.equal(filter().props.value, 'Quang Minh');
  assert.ok(nodes(filter(), n => n.type === 'option' && n.props.children === 'Quang Minh').length,
    'selected filter stays visible even if it is removed from the refreshed options');
  assert.equal(editField('Ghi chú').props.value, 'Đang sửa, chưa lưu');
  h.unmount();
});

test('fuel option dependency covers direct and probe-managed plans without refreshing unrelated catalogs', () => {
  const c = vm.createContext({});
  for (const file of ['TransportRefreshWorker.gs', 'TransportSourceProbeService.gs']) vm.runInContext(read(file), c);
  const context = { currentMonth: '2026-12', catalogForms: ['', 'vanChuyen', 'dau'] };
  for (const scope of [
    { sheets: ['NL_Dau'], catalogs: [], months: ['2026-12'], priority: true, refreshDashboard: true },
    { sheets: ['NL_Dau'], catalogs: [], months: ['2026-12'], full: true, fastManagedSheets: ['NL_Dau'], fastDashboard: true }
  ]) {
    const tasks = plain(c.TransportRefreshWorker.buildCacheTasks(scope, context));
    assert.deepEqual(tasks.filter(t => t[0] === 'catalogOptions'), [['catalogOptions', ''], ['catalogOptions', 'dau']]);
    assert.equal(tasks.some(t => t[0] === 'startup' || t[0] === 'catalog'), false);
    assert.ok(tasks.findIndex(t => t[0] === 'catalogOptions') < tasks.findIndex(t => t[0] === 'prepareReports'));
    if (scope.priority) assert.deepEqual(tasks.slice(0, 2), [['publishGeneration', '2026-12'], ['background']]);
    const probeItem = { sources: ['signal:transport:EDIT'], changedSheets: ['NL_Dau'], changedCatalogs: [], months: ['2026-12'], fastManagedSheets: ['NL_Dau'] };
    const planned = c.TransportSourceProbeService.run(['planInputs'], probeItem, {
      buildCacheTasks: plan => c.TransportRefreshWorker.buildCacheTasks(plan, context)
    });
    assert.deepEqual(plain(planned.added.filter(t => t[0] === 'catalogOptions')), [['catalogOptions', ''], ['catalogOptions', 'dau']]);
  }
  const unrelated = c.TransportRefreshWorker.buildCacheTasks({ sheets: ['NL_TaiXe'], months: ['2026-12'] }, context);
  assert.equal(unrelated.some(t => t[0] === 'catalogOptions'), false);
  const mixed = c.TransportRefreshWorker.buildCacheTasks({ sheets: ['NL_Dau'], catalogs: ['DM_Xe'], months: ['2026-12'] }, context);
  assert.deepEqual(plain(mixed.filter(t => t[0] === 'catalogOptions')), context.catalogForms.map(form => ['catalogOptions', form]));
});

function queueHarness() {
  const c = vm.createContext({});
  for (const file of ['ManualReportRefreshQueueService.gs', 'TransportRefreshWorker.gs']) vm.runInContext(read(file), c);
  const props = new Map(), calls = []; let now = 1000000;
  const q = c.ManualReportRefreshQueueService;
  const qc = { withLock: fn => fn(), normalizeYearMonthKey: String, nowMillis: () => now, nowISOString: () => new Date(now).toISOString(),
    getProperty: key => props.get(key), setProperty: (key, value) => props.set(key, value), deleteProperty: key => props.delete(key) };
  const worker = { planVersion: 5, maxStages: 1, currentMonth: '2026-12', nowMillis: qc.nowMillis, log() {}, writeStatus() {},
    saveProgress: (item, delay) => q.saveProgress(item, qc, delay), requeue: item => q.requeue(item, qc), acknowledge: item => q.acknowledge(item, qc),
    syncManage: () => ({ ok: true }), syncManageMonth: () => ({ ok: true }), syncDashboard: () => ({ ok: true }),
    syncReport: () => ({ ok: true }), syncPublicationPair: () => ({ ok: true }),
    syncCatalogOptions: form => { calls.push(form); return { ok: true }; } };
  const enqueue = () => q.enqueue({ sheets: ['NL_Dau'], catalogs: [], months: ['2026-12'], priorityMonths: ['2026-12'],
    includeAll: false, refreshDashboard: true, source: 'sheet:NL_Dau:EDIT' }, qc);
  return { c, q, qc, worker, calls, enqueue, advance: ms => { now += ms; },
    tick() { const claim = q.claimDue(qc); return claim.due ? c.TransportRefreshWorker.run(claim.item, worker) : null; } };
}

test('fuel options failure retains its exact stage for retry and a source edit during publication remains queued', () => {
  const h = queueHarness(); h.enqueue(); h.advance(15001);
  let injectFailure = true, injectEdit = false;
  h.worker.syncCatalogOptions = form => {
    h.calls.push(form);
    if (form === 'dau' && injectFailure) { injectFailure = false; throw Error('HTTP 503'); }
    if (form === 'dau' && injectEdit) { injectEdit = false; h.enqueue(); }
    return { ok: true };
  };
  let failed;
  for (let i = 0; i < 10; i++) { const result = h.tick(); if (result && !result.ok) { failed = result; break; } }
  assert.equal(failed.stage, 'catalogOptions:dau'); assert.equal(failed.acknowledgement.retryQueued, true);
  assert.notEqual(h.q.getPending(h.qc), null); assert.deepEqual(h.calls, ['', 'dau']);
  injectEdit = true; h.advance(30001);
  const retry = h.tick(); assert.equal(retry.ok, true); assert.equal(retry.stage, 'catalogOptions:dau');
  assert.deepEqual(h.calls, ['', 'dau', 'dau'], 'already completed all-form stage is not replayed on retry');
  assert.equal(retry.acknowledgement.acknowledged, false);
  assert.notEqual(h.q.getPending(h.qc), null, 'edit arriving during publication stays durable until the next quiet-window plan');
  h.advance(15001);
  for (let i = 0; i < 20; i++) { const result = h.tick(); if (result?.acknowledgement.acknowledged) break; }
  assert.equal(h.q.getPending(h.qc), null); assert.deepEqual(h.calls, ['', 'dau', 'dau', '', 'dau']);
});

test('an interrupted plan version4 is rebuilt with the fuel dependency while retaining business scope', () => {
  const h = queueHarness(); h.enqueue(); h.advance(15001);
  const old = h.q.claimDue(h.qc).item;
  h.q.saveProgress({ ...old, planVersion: 4, background: true, tasks: [['prepareReports']] }, h.qc, 0);
  const first = h.tick(); assert.equal(first.ok, true);
  const upgraded = h.q.claimDue(h.qc).item;
  assert.equal(upgraded.planVersion, 5);
  assert.deepEqual(plain(upgraded.sheets), ['NL_Dau']); assert.deepEqual(plain(upgraded.months), ['2026-12']);
  assert.deepEqual(plain(upgraded.tasks.filter(t => t[0] === 'catalogOptions')), [['catalogOptions', ''], ['catalogOptions', 'dau']]);
});

test('Manage ignores an old poll after a manual refresh and will not regress a newer month on a delayed read', async () => {
  const reads = [];
  const h = harness(url => {
    const reply = deferred();
    reads.push({ url, answer: data => reply.resolve({ ok: true, json: async () => data }) });
    return reply.promise;
  });
  const Manage = h.load('next-shell/components/manage/ManageReadOnlyModule.tsx').ManageReadOnlyModule;
  const response = n => ({ sheetName:'NL_VanChuyen', data:{
    supabaseMonthlyCached:true, supabaseSyncedAt:new Date(1797308800000+n*1000).toISOString(),
    headers:['Ngày','Biển số','Số chuyến','Số phiếu'],
    rows:[{ rowIndex:3, values:['2026-12-14','QA12345', n,'marker'+n] }]
  }});
  h.mount(Manage, {initialData:response(1),initialCatalogs:seed});
  const sees = n => nodes(h.value(), x => x.type==='td' && x.props.children==='marker'+n).length;
  await h.tick();
  assert.equal(reads.length,1);
  nodes(h.value(),x=>x.type==='button'&&x.props['data-shell-refresh'])[0].props.onClick();
  await h.flush();
  assert.equal(reads.length,2);
  reads[1].answer(response(3));await h.flush();
  assert.equal(sees(3),1);
  reads[0].answer(response(2));await h.flush();
  assert.equal(sees(3),1);
  await h.tick();reads[2].answer(response(2));await h.flush();
  assert.equal(sees(3),1);
  await h.tick();reads[3].answer(response(4));await h.flush();
  assert.equal(sees(4),1);
  assert.ok(reads.every(r=>!r.url.searchParams.has('forceRefresh')));
  h.unmount();
});
