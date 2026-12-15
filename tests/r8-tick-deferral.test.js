const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');

function harness({ sourceCost = 30000, failSource = '', failLock = false } = {}) {
  let now = 1000000; const p = new Map(); const sources = [], enqueues = [], enqueueScopes = [], logs = [], timeline = [], generationShadow = [];
  class Clock extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } }
  const props = { getProperty: (k) => p.get(k), setProperty: (k, v) => p.set(k, v), deleteProperty: (k) => p.delete(k) };
  const s = vm.createContext({ Date: Clock, console: { log: (x) => logs.push(x) }, normalizeCleanValue_: (x) => String(x ?? '').trim(), APP_CONFIG: { spreadsheetId: 'isolated', year: '2026', timezone: 'Asia/Ho_Chi_Minh' },
    PropertiesService: { getScriptProperties: () => props }, LockService: { getScriptLock: () => ({ tryLock: () => { if (failLock) throw Error('A server error occurred while reading from storage. Error code INTERNAL.'); return true; }, releaseLock() {}, waitLock() {} }) },
    Utilities: { formatDate: () => '2026-10', getUuid: () => crypto.randomUUID(), DigestAlgorithm: { SHA_256: 'sha256' }, computeDigest: (_algo, text) => [...crypto.createHash('sha256').update(text).digest()] },
    CacheService: { getScriptCache: () => ({}) },
    ManageSyncService: {
      isManageSheetName: (name) => name.startsWith('NL_'),
      getEditedManageMonthKeys: () => ['2026-10'],
      syncManageDataBundle: () => ({ ok: true })
    },
    SupabaseSyncStatusRepository: { upsert() {} },
    SupabaseSyncTimelineRepository: { upsert: (row) => timeline.push(row), withBatch: (work) => work() },
    SyncGenerationShadowService: { record: (row) => generationShadow.push(row) },
    NotificationPipelineService: { run: () => ({ checked: false }) },
    FundService: { resolveFundSpreadsheetId: () => 'fund' },
    ManualReportRefreshQueueService: { getPending: () => null, claimNextDue: () => ({ claims: {} }), enqueue: (scope) => { enqueues.push(scope.source); enqueueScopes.push(scope); if (scope.source === failSource) throw Error('queue unavailable'); return { queued: true }; } },
    SpreadsheetApp: { openById: () => ({
      getSheets: () => [{ getSheetId: () => 731, getName: () => 'NL_Dau' }],
      getSheetByName: (name) => { sources.push(name); now += sourceCost; return {
        getLastRow: () => 30, getLastColumn: () => 14,
        getRange: (row, _column, numRows) => ({
          getDisplayValues: () => row === 1 ? [['Ngày']] : [],
          getValues: () => Array.from({ length: numRows || 1 }, () => [new Date(2026, 9, 1)])
        })
      }; }
    }) } });
  for (const f of ['SheetChangeSignalService.gs', 'SourceFingerprintService.gs', 'TransportSourceProbeService.gs', 'TransportRefreshWorker.gs', 'SupabaseService.gs']) vm.runInContext(fs.readFileSync(f, 'utf8'), s);
  for (const key of ['SUPABASE_REALTIME_HEARTBEAT_NEXT_AT', 'SUPABASE_REALTIME_SWEEP_NEXT_AT', 'SUPABASE_REPORT_OUTPUT_POLL_NEXT_AT']) p.set(key + '_2026', '999999999');
  p.set('SUPABASE_REALTIME_FAIRNESS_2026', '3'); p.set('SUPABASE_REALTIME_HOUSEKEEPING_INDEX_2026', '1');
  return { s, props, p, sources, enqueues, enqueueScopes, logs, timeline, generationShadow,
    tick: () => s.SupabaseService.syncRealtimeCache(), advance: (ms) => { now += ms; } };
}

test('source polling saves its cursor between expensive sources and completes interval only after all six', () => {
  const h = harness(); const first = h.tick(); assert.equal(first.result.continuing, true);
  assert.deepEqual(h.sources, ['NL_VanChuyen', 'NL_Dau']); assert.equal(h.p.get('SUPABASE_SOURCE_POLL_CURSOR_V1_2026'), '2');
  assert.equal(h.p.get('SUPABASE_SOURCE_POLL_NEXT_AT_2026'), undefined);
  h.advance(60000); h.tick(); h.advance(60000); h.tick();
  assert.deepEqual(h.sources, ['NL_VanChuyen', 'NL_Dau', 'DM_LichSuNhanSu', 'SYS_AggThuongTuyen', 'NHAP_THUCHI', 'NHAP_VAY']);
  assert.equal(h.p.has('SUPABASE_SOURCE_POLL_CURSOR_V1_2026'), false);
  assert.ok(Number(h.p.get('SUPABASE_SOURCE_POLL_NEXT_AT_2026')) > 1000000);
  assert.ok(h.enqueues.includes('poll:fund-downstream'));
});

test('failed enqueue leaves fingerprint uncommitted and retries the same source', () => {
  const h = harness({ sourceCost: 1000, failSource: 'poll:fuel' }); const first = h.tick();
  assert.equal(first.ok, false); assert.equal(h.p.get('SUPABASE_SOURCE_POLL_CURSOR_V1_2026'), '1');
  assert.equal(h.p.has('SUPABASE_SOURCE_FINGERPRINT_FUEL_2026'), false);
  h.advance(60000); h.tick(); assert.equal(h.sources.filter((s) => s === 'NL_VanChuyen').length, 1);
  assert.equal(h.sources.filter((s) => s === 'NL_Dau').length, 2);
});

test('timer resolves trigger grid id to the exact sheet before durable enqueue', () => {
  const h = harness({ sourceCost: 1000 });
  h.p.set('SUPABASE_SHEET_SIGNAL_TRANSPORT_2026', JSON.stringify({ token: 'signal-1', at: 900000, eventType: 'EDIT', scopes: [{ gridId: 731, startRow: 25, numRows: 1 }] }));
  h.tick();
  assert.ok(h.enqueues.includes('sheet:NL_Dau:EDIT'));
  const scope = h.enqueueScopes.find((item) => item.source === 'sheet:NL_Dau:EDIT');
  assert.equal(scope.eventAtMillis, 900000); assert.equal(scope.generationId, 'signal-1');
  assert.equal(h.p.get('SUPABASE_SHEET_SIGNAL_TRANSPORT_2026_CONSUMED'), 'signal-1');
  assert.deepEqual(h.timeline.map((row) => row.event_name), ['signal', 'queued']);
  assert.ok(h.timeline.every((row) => row.generation_id === 'signal-1' && row.workbook_year === '2026'));
  assert.equal(h.generationShadow.length, 1);
  assert.equal(h.generationShadow[0].generationId, 'signal-1');
  assert.deepEqual(JSON.parse(JSON.stringify(h.generationShadow[0].sheetNames)), ['NL_Dau']);
  assert.deepEqual(JSON.parse(JSON.stringify(h.generationShadow[0].gridIds)), [731]);
  assert.equal(h.generationShadow[0].startRow, 25);
  assert.equal(h.generationShadow[0].numRows, 1);
});

test('a near-due priority generation yields before 87-second housekeeping and overrides Fund fairness', () => {
  const h = harness({ sourceCost: 87000 });
  const queue = h.s.ManualReportRefreshQueueService;
  let selectedKeys = [];
  let selectedPreference = '';
  queue.getPending = (context) => context.propertyKey.includes('TRANSPORT_REPORT')
    ? { priority: true, generationId: 'generation-near-due', waitMs: 8000 }
    : { priority: false, waitMs: 0 };
  queue.claimNextDue = (candidates, preferredKey) => {
    selectedKeys = candidates.map((candidate) => candidate.key);
    selectedPreference = preferredKey;
    return { due: false, claims: { transport: { due: false, pending: true, waitMs: 8000,
      item: { priority: true, generationId: 'generation-near-due' } } } };
  };
  h.p.set('SUPABASE_REALTIME_QUEUE_PREFERENCE_2026', 'fund');
  const result = h.tick();
  assert.equal(result.ok, true);
  assert.match(result.reason, /housekeeping deferred/);
  assert.equal(result.waitMs, 8000);
  assert.equal(selectedKeys.join(','), 'transport');
  assert.equal(selectedPreference, 'transport');
  assert.deepEqual(h.sources, [], 'unbounded source polling must not start before the generation is claimable');
});

test('Google lock admission failure defers without starting source work or clearing another lease', () => {
  const h = harness({ failLock: true }); h.p.set('SUPABASE_REALTIME_TICK_RUNNING_2026', '{"token":"other-owner","expiresAt":99999999}');
  const r = h.tick(); assert.equal(r.ok, false); assert.equal(r.deferred, true);
  assert.equal(h.sources.length, 0); assert.match(h.p.get('SUPABASE_REALTIME_TICK_RUNNING_2026'), /other-owner/);
});

test('loading the service does not read properties for optional Fund feature flags', () => {
  let reads = 0; const s = vm.createContext({ PropertiesService: { getScriptProperties: () => { reads++; throw Error('storage unavailable'); } } });
  vm.runInContext(fs.readFileSync('SupabaseService.gs', 'utf8'), s); assert.equal(reads, 0);
});


test('writer pause-property read failure fails closed before claim or Sheet work', () => {
  let claimed = 0;
  const s = vm.createContext({ console: { log() {} }, PropertiesService: { getScriptProperties: () => ({ getProperty: () => { throw Error('A server error occurred. Error code INTERNAL.'); } }) },
    EntryService: { releaseWriteJobReservation() {} }, WriteJobRepository: {}, SupabaseHttpClient: { callRpc: () => { claimed++; }, deferredResult: () => null } });
  for (const f of ['WriteJobWorker.gs', 'SupabaseService.gs']) vm.runInContext(fs.readFileSync(f, 'utf8'), s);
  const r = s.SupabaseService.processWriteJobs(5); assert.equal(r.ok, false); assert.equal(r.deferred, true);
  assert.equal(r.phase, 'admission'); assert.equal(claimed, 0);
});

test('sheet event storage outage is deferred without a trigger failure email', () => {
  const s = vm.createContext({ console: { log() {} }, normalizeCleanValue_: (x) => String(x ?? '').trim(),
    APP_CONFIG: { spreadsheetId: 'isolated', year: '2026', timezone: 'Asia/Ho_Chi_Minh' }, DEFAULT_FUND_SPREADSHEET_ID: 'fund',
    PropertiesService: { getScriptProperties: () => { throw Error('A server error occurred. Error code INTERNAL.'); } },
    SheetChangeSignalService: { record: () => { throw Error('must not reach record'); } } });
  vm.runInContext(fs.readFileSync('SupabaseService.gs', 'utf8'), s);
  const result = s.SupabaseService.handleTransportSheetEdit({ triggerUid: 'edit' });
  assert.equal(result.ok, false); assert.equal(result.deferred, true); assert.equal(result.category, 'google_platform');
  const structural = s.SupabaseService.handleTransportSheetChange({ triggerUid: 'change', changeType: 'INSERT_GRID' });
  assert.equal(structural.ok, false); assert.equal(structural.deferred, true); assert.equal(structural.category, 'google_platform');
});


test('a successful worker refresh retains a failed housekeeping result in the combined tick', () => {
  const h = harness({ sourceCost: 1000, failSource: 'poll:fuel' });
  const q = h.s.ManualReportRefreshQueueService;
  q.claimNextDue = () => ({ due: true, key: 'transport', nextPreferredKey: 'fund', claims: {}, item: { full: false, months: ['2026-10'], tasks: [['manage', 'NL_Dau']], planVersion: 5, skipVerification: true } });
  q.saveProgress = () => ({}); q.acknowledge = () => ({ acknowledged: true }); q.claimDue = () => ({ due: false });
  const r = h.tick(); assert.equal(r.stage, 'manage:NL_Dau'); assert.equal(r.acknowledgement.acknowledged, true);
  assert.equal(r.ok, false); assert.equal(r.housekeeping.result.source, 'fuel');
});

function publishedEdit({ versionRace, failedWrite, disabled, replaced, limited, badAck, sourceCost = 500 } = {}) {
  const h = harness({ sourceCost }), {s,p} = h;
  const key = 'SUPABASE_SHEET_SIGNAL_TRANSPORT_2026';
  const signal = { token: 'edit-16', at: 900000, eventType: 'EDIT', scopes: [{gridId:731,startRow:3,numRows:16}] };
  p.set(key, JSON.stringify(signal));
  if (!disabled) p.set('TRANSPORT_MONTH_FIRST_ENABLED', 'true');
  let version = '321';
  const saved = [], reads = [];
  const enqueue = s.ManualReportRefreshQueueService.enqueue;
  s.ManualReportRefreshQueueService.enqueue = o => ({...enqueue(o),generationId:o.generationId});
  s.SyncGenerationShadowService.record = () => ({recorded:true,eventKey:'ev'});
  s.SyncGenerationForegroundDispatcher = { dispatchRecorded: () => ({ok:true,status:'published',
    publication:{status:'published',event_key:'ev',generation_id:signal.token,source_data_version:'321',
      publication_id:5,report_month:'10/2026',published_at:new Date(990000).toISOString(),...badAck}}) };
  s.ReportService = { getReportDataVersion: () => version };
  s.ManageService = { readManageData(name,start,end,limit,options) {
    reads.push([name,start,end,limit,options.completeDateRange]);
    if (versionRace) version = '322';
    if (replaced) p.set(key,JSON.stringify({...signal,token:'new'}));
    return {ok:true,headers:['Ngày'],completeDateRange:true,isLimited:!!limited,
      rows:Array.from({length:531},(_,i)=>({rowIndex:i+2,values:['2026-10-01']}))};
  }};
  s.SupabaseBundleRepository = { upsertRows(table,rows) {
    if (failedWrite) throw Error('retry');
    saved.push(...rows);
  }};
  s.Utilities.formatDate = (_,tz,fmt)=>fmt==='yyyy-MM-dd'?'2026-10-31':'2026-10';
  vm.runInContext(fs.readFileSync('ManageSyncService.gs','utf8'),s);
  h.tick();
  assert.ok(h.enqueues.includes('sheet:NL_Dau:EDIT'));
  assert.equal(p.get(key+'_CONSUMED'),signal.token);
  if (replaced) assert.equal(JSON.parse(p.get(key)).token,'new');
  return {...h,saved,reads};
}

test('minute owner follows an exact publication with a complete month, including rows beyond 500', () => {
  const h=publishedEdit();
  assert.deepEqual(h.reads,[['NL_Dau','2026-10-01','2026-10-31',500,true]]);
  assert.equal(h.saved.length,1);
  assert.equal(h.saved[0].sheet_name,'2026:NL_Dau');
  assert.equal(h.saved[0].filter_key,'month:2026-10');
  assert.equal(h.saved[0].payload.rows.length,531);
  assert.deepEqual(h.timeline.map(x=>x.event_name),['signal','queued','stage_started','published']);
});

test('month acceleration requires matching proof, permission, time, fresh signal and version', () => {
  for(const arg of [{disabled:true},{sourceCost:45000},{versionRace:true},{replaced:true},{limited:true},
    ...[{event_key:'other'},{generation_id:'other'},{status:'superseded'},{source_data_version:'320'},
      {report_month:'10/2025'},{publication_id:null}].map(badAck=>({badAck}))]){
    const h=publishedEdit(arg);
    assert.equal(h.saved.length,0,JSON.stringify(arg));
    assert.ok(!h.timeline.some(x=>x.event_name==='published'));
  }
  const h=publishedEdit({failedWrite:true});
  assert.equal(h.timeline.at(-1).event_name,'failed');
  assert.equal(h.saved.length,0);
});
