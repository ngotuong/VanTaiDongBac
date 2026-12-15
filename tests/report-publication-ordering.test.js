const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const load = (file, globals = {}) => {
  const sandbox = vm.createContext({ ...globals });
  new vm.Script(fs.readFileSync(path.join(root, file), 'utf8'), { filename: file }).runInContext(sandbox);
  return sandbox;
};

test('legacy pair reserves one exact source version before either payload read', () => {
  const service = load('ReportSyncService.gs').ReportSyncService;
  const calls = [];
  let rows;
  const context = {
    spreadsheetId: 'synthetic-report-workbook', clean: String,
    getReportDataVersion: () => '1000', getReportCacheVersion: () => 'v13',
    beginPublicationRead(version) { calls.push(`reserve:${version}`); return 'read-token'; },
    getDashboard() { calls.push('dashboard'); return { overview: {} }; },
    getReportBundle() { calls.push('report'); return { overview: {} }; },
    nowISOString: () => '2026-12-05T00:00:00Z',
    buildReportBundleRow: input => input,
    upsertRows(_table, value) { calls.push('publish'); rows = value; }, writeSyncStatus() {}
  };
  assert.equal(service.syncReportDashboardPair('12/2026', context).ok, true);
  assert.deepEqual(calls, ['reserve:1000', 'dashboard', 'report', 'publish']);
  assert.equal(rows.length, 2); assert.ok(rows.every(row => row.readToken === 'read-token' && row.dataVersion === '1000'));
});

test('Dashboard source moving during preparation cannot publish under a newer version label', () => {
  const service = load('ReportSyncService.gs').ReportSyncService;
  let version = '1000', writes = 0;
  const context = {
    getReportDataVersion: () => version,
    beginPublicationRead: () => 'read-token',
    getDashboard() { version = '2000'; return {}; },
    upsertRows() { writes += 1; }
  };
  assert.throws(() => service.syncDashboard(context), /Nguồn Báo cáo đổi phiên bản/);
  assert.equal(writes, 0);
});

test('reservation outage fails before a legacy publisher starts expensive payload work', () => {
  const service = load('ReportSyncService.gs').ReportSyncService;
  let reads = 0;
  assert.throws(() => service.syncDashboard({
    getReportDataVersion: () => '1000',
    beginPublicationRead() { throw new Error('reservation unavailable'); },
    getDashboard() { reads += 1; }
  }), /reservation unavailable/);
  assert.equal(reads, 0);
});

test('read reservation RPC binds workbook/version, rejects an empty response, and never publishes', () => {
  const calls = [];
  let result = [{ read_token: 'reservation-token' }];
  const repository = load('SupabaseReportCacheRepository.gs', {
    SupabaseHttpClient: { callRpc(name, input) { calls.push([name, JSON.parse(JSON.stringify(input))]); return result; } }
  }).SupabaseReportCacheRepository;
  assert.equal(repository.beginRead('synthetic-workbook', '1000'), 'reservation-token');
  assert.deepEqual(calls, [['begin_report_publication', { p_spreadsheet_id: 'synthetic-workbook', p_source_data_version: '1000' }]]);
  result = [];
  assert.throws(() => repository.beginRead('synthetic-workbook', '1000'), /read reservation/);
});

for (const ambiguous of [false, true]) {
  test(`superseded generation remains terminal without shadow ACK/retry; ambiguous=${ambiguous}`, () => {
    const dispatcher = load('SyncGenerationForegroundDispatcher.gs').SyncGenerationForegroundDispatcher;
    let completions = 0, retries = 0;
    const result = dispatcher.dispatchRecorded({ recorded: true, eventKey: 'event', row: { module: 'transport' } }, {
      isEnabled: () => true, buildStamp: 'ordering-test', nowMillis: () => 1000, workerId: () => 'worker', sleep() {}, workerContext: {},
      repository: {
        requestDispatch: () => ({ not_before: new Date(1000).toISOString() }),
        claimOne: () => ({ event_key: 'event' }),
        findByEventKey: () => ({ event_key: 'event', status: 'superseded' }),
        completeShadow() { completions += 1; }, retryShadow() { retries += 1; }
      },
      worker: { run() {
        if (ambiguous) throw new Error('lost response after superseded commit');
        return { action: 'superseded', publication: { status: 'superseded', publication_id: null } };
      } }
    });
    assert.equal(result.ok, true); assert.equal(result.status, 'superseded');
    assert.equal(completions, 0); assert.equal(retries, 0);
    if (ambiguous) assert.equal(result.recovered, true);
  });
}

test('maintenance failure retains generation as retryable with a distinct reason',()=>{
  const dispatcher=load('SyncGenerationForegroundDispatcher.gs').SyncGenerationForegroundDispatcher;
  let metadata;
  const error=Object.assign(new Error('REPORT_PUBLICATION_PAUSED'),{publicationDeferred:true});
  const result=dispatcher.reconcile({isEnabled:()=>true,workerId:()=> 'worker',nowMillis:()=>1000,workerContext:{},
    repository:{claimBatch:()=>[{event_key:'event',lease_token:'lease'}],findByEventKey:()=>({status:'claimed'}),retryShadow(input){metadata=input;return {status:'retryable'};}},
    worker:{run(){throw error;}}});
  assert.equal(result.results[0].status,'retryable');
  assert.equal(metadata.errorClass,'publication_maintenance');
  assert.equal(metadata.terminal,false);
  assert.equal(metadata.shadowResult,'publication_deferred');
});

test('public live-compute still returns source data on reservation outage without publishing an unreserved cache', () => {
  const source = fs.readFileSync(path.join(root, 'SheetService.gs'), 'utf8');
  const start = source.indexOf('  function getReportBundle(');
  const end = source.indexOf('\n  function emptyReports_', start);
  const calls = [];
  const sandbox = vm.createContext({
    normalizeMonthKey_: () => '2026-12', cacheKey_: () => 'bundle', REPORT_TTL_SECONDS: 60,
    getSpreadsheet_: () => ({}), clean_: String, getReportDataVersion_: () => '1000',
    SupabaseReportCacheRepository: { beginRead() { calls.push('reserve'); throw new Error('injected outage'); } },
    readReportTables_() { calls.push('read'); return { payroll: [['source salary']], vehicles: [], projectGroups: [], projects: [] }; },
    Utilities: { formatDate: () => '05/12/2026' }, APP_CONFIG: { spreadsheetId: 'synthetic-workbook', timezone: 'Asia/Ho_Chi_Minh' },
    filterDisplayTableByMonth_: value => value, readOverviewReport_: () => ({ details: [['source total', 123]] }), reportLinks_: () => ({}),
    putChunkedCache_() { calls.push('runtime-cache'); }, writeReportBundleToSupabase_() { calls.push('publish'); },
    console: { log() {} }
  });
  new vm.Script(source.slice(start, end)).runInContext(sandbox);
  const bundle = sandbox.getReportBundle('12/2026', true, { skipInvalidation: true });
  assert.deepEqual(JSON.parse(JSON.stringify(bundle.payroll)), [['source salary']]);
  assert.deepEqual(calls, ['reserve', 'read', 'runtime-cache']);
});

test('direct report writer drops publication after payroll work observes a changed source version', () => {
  const source = fs.readFileSync(path.join(root, 'SheetService.gs'), 'utf8');
  const start = source.indexOf('  function writeReportBundleToSupabase_(');
  const end = source.indexOf('\n  function beginReportRefreshBatch', start);
  let version = '1000', writes = 0;
  const sandbox = vm.createContext({
    resolveReportMonth_: () => '12/2026', clean_: String, getReportDataVersion_: () => version,
    SupabaseService: { syncPayrollExplanationMonth() { version = '2000'; return { ok: true }; } },
    SupabaseReportCacheRepository: { upsertBundle() { writes += 1; } },
    APP_CONFIG: { spreadsheetId: 'synthetic-workbook' }, CACHE_VERSION: 'v13', console: { log() {} }
  });
  new vm.Script(source.slice(start, end)).runInContext(sandbox);
  sandbox.writeReportBundleToSupabase_('12/2026', { overview: { months: [] } }, '1000', 'read-token');
  assert.equal(writes, 0);
});
