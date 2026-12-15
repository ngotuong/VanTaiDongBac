const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');

function harness({ rapid = false, full = true, months = [], failDiscovery = false, events = false, reuse = false, batchFallback = false, year = '2026', currentMonth = '2026-10', discovered = ['2026-10','2026-09'] } = {}) {
  let now = 1000000;
  const props = new Map(); const scratch = new Map(); const calls = []; const sourceReads = []; let failStage = ''; let slow = false; let drift = false;
  class ClockDate extends Date { static now() { return now; } constructor(...args) { super(...(args.length ? args : [now])); } }
  const context = { nowMillis: () => now, nowISOString: () => new Date(now).toISOString(), normalizeYearMonthKey: String,
    withLock: (fn) => fn(), getProperty: (k) => props.get(k), setProperty: (k, v) => props.set(k, v), deleteProperty: (k) => props.delete(k),
    propertyKey: 'SUPABASE_PENDING_FUND_SYNC_' + year };
  context.getProperties = () => Object.fromEntries(props);
  if (events) props.set('FUND_REFRESH_EVENTS_ENABLED', 'true');
  if (reuse) props.set('FUND_CAPTURE_REUSE_ENABLED','true');
  const record = (name, month = '') => {
    calls.push([name, month]); if (`${name}:${month}` === failStage) throw Error('cache unavailable');
    now += slow ? 61000 : (rapid ? 10 : 16000); return { ok: true };
  };
  const fundSync = {
    syncAllFundBundles: () => { throw Error('Unbounded full batch forbidden'); },
    syncFundOverviewBatch: (year, months, context) => { if(drift)props.set('FUND_DATA_VERSION_V1_2026','changed'); context.assertCurrent(); if(batchFallback)return {ok:true,requiresSingles:true}; months.forEach(month=>record('overview',month));return {ok:true}; },
    syncFundLoanOverviewBatch: (year, months, context) => { if(drift)props.set('FUND_DATA_VERSION_V1_2026','changed'); context.assertCurrent(); if(batchFallback)return {ok:true,requiresSingles:true}; months.forEach(month=>record('loans',month));return {ok:true}; },
    syncFundOverview: (year, month) => record('overview', month),
    syncFundTransactions: (_year, options) => record('transactions', options.month || ''), syncFundTransactionMonth: (year, month) => record('transactions', month),
    syncFundLoanOverview: (year, month, context) => { context.getFundLoanOverview(year, { month }); return record('loans', month); },
    syncFundFormOptionsBundle: () => record('options'), syncFundCatalogBundle: (year, group) => record('catalog', group),
    getFundWriteMonthKeys: () => months,
    normalizeFundMonthKey: String
  };
  const sandbox = vm.createContext({ Date: ClockDate, console: { log() {} }, normalizeCleanValue_: (s) => String(s ?? '').trim(),
    APP_CONFIG: { spreadsheetId: 'isolated', year },
    PropertiesService: { getScriptProperties: () => context },
    LockService: { getScriptLock: () => ({ waitLock() {}, tryLock: () => true, releaseLock() {} }) },
    Utilities: { formatDate: () => currentMonth, getUuid: () => crypto.randomUUID(), DigestAlgorithm: { SHA_256: 'sha256' }, computeDigest: (_algo, value) => Array.from(crypto.createHash('sha256').update(value).digest()) },
    CacheService: { getScriptCache: () => ({ getAll: (keys) => Object.fromEntries(keys.filter((key) => scratch.has(key)).map((key) => [key, scratch.get(key)])), putAll: (values) => Object.entries(values).forEach(([k, v]) => scratch.set(k, v)) }) },
    SupabaseSyncStatusRepository: { upsert() {} }, FundSyncService: fundSync,
    FundTransactionService: { finishCapture: () => ({ ok: true }) },
    FundService: { readTransactionSourcePage: () => { now += slow ? 61000 : (rapid ? 10 : 16000); return { headers: [], columns: {}, displayValues: [], rawDateValues: [], lastRow: 1, nextRow: 0 }; }, beginTransactionCapture: () => ({}), appendTransactionCapture() {}, getOverviewTransactionsFromPage: () => [], getFundLoanOverviewFromSnapshot: () => ({ ok: true }), getFundLoanOverview: () => { throw Error('duplicate full loan read'); }, readOverviewSourcePage: (_year, part) => { sourceReads.push(part); now += rapid ? 10 : 16000; return { rows: part === 'settings' ? {} : [], nextRow: 0 }; }, getFundOverviewFromSnapshot: () => { if (failDiscovery) throw Error('source unavailable'); return { ok: true, months: discovered.map(key=>({key})) }; } }
  });
  for (const file of ['FundRefreshEventService.gs', 'SheetChangeSignalService.gs', 'TransportSourceProbeService.gs', 'FundOverviewSnapshotService.gs', 'FundTransactionSnapshotService.gs', 'ManualReportRefreshQueueService.gs', 'TransportRefreshWorker.gs', 'SupabaseService.gs']) vm.runInContext(fs.readFileSync(file, 'utf8'), sandbox);
  const queue = sandbox.ManualReportRefreshQueueService;
  queue.enqueue({ full, months, includeAll: false, ...(events ? { source: 'signal:fund-event:data' } : {}) }, context); now += 15001;
  for (const key of ['SUPABASE_REALTIME_HEARTBEAT_NEXT_AT', 'SUPABASE_REALTIME_SWEEP_NEXT_AT', 'SUPABASE_TRIP_NOTIFICATION_NEXT_AT', 'SUPABASE_SOURCE_POLL_NEXT_AT', 'SUPABASE_REPORT_OUTPUT_POLL_NEXT_AT']) props.set(key + '_' + year, String(now + 3600000));
  return { sandbox, service: sandbox.SupabaseService, queue, context, calls, sourceReads, props, advance: (ms) => { now += ms; },
    drift: (value) => { drift = value; }, failure: (name) => { failStage = name; }, slow: (value) => { slow = value; },
    tick: () => { props.set('SUPABASE_REALTIME_FAIRNESS_' + year, '0'); return sandbox.SupabaseService.syncRealtimeCache(); } };
}

test('Fund2 actual staged worker refreshes all12 including empty/deleted months and retains financial priority', () => {
  const h = harness({full:false,months:['2026-11','2026-10'],events:true});let result;
  for(let i=0;i<80;i++){result=h.tick();assert.equal(result.ok,true);if(result.acknowledgement.acknowledged)break;}
  assert.equal(result.acknowledgement.acknowledged,true);
  for(let m=1;m<=12;m++)for(const name of ['overview','transactions','loans'])assert.equal(h.calls.filter(([n,key])=>n===name&&key===`2026-${String(m).padStart(2,'0')}`).length,1);
  assert.equal(h.calls.some(([n])=>n==='catalog'||n==='options'),false,'raw edits do not rescan catalog');
  assert.ok(h.calls.findIndex(([n,m])=>n==='transactions'&&m==='2026-11')<h.calls.findIndex(([n,m])=>n==='overview'&&m==='2026-01'));
});

test('Fund2 actual post-write facade admits both durable queues without synchronous cache/source reads', () => {
  const h=harness({events:true});
  const result=h.service.requestFundRefreshAfterWrite('2026',{transaction:{date:'2026-10-07',expectedTransaction:{date:'2026-11-07'}}});
  assert.equal(result.recorded,true);assert.equal(result.sourceCommitted,true);
  assert.equal(result.admissionDeferred,false);assert.equal(h.calls.length,0);assert.equal(h.sourceReads.length,0);
  assert.equal(JSON.parse(h.props.get('SUPABASE_PENDING_FUND_SYNC_2026')).full,true);
  assert.equal(JSON.parse(h.props.get('SUPABASE_PENDING_TRANSPORT_REPORT_SYNC_2026')).full,true);
  assert.equal([...h.props.keys()].filter(k=>k.startsWith('FUND_REFRESH_EVENT_V1_2026_')).length,0);
  assert.ok(h.props.get('FUND_REFRESH_EVENT_REVISION_2026'));
  assert.throws(()=>h.service.requestFundRefreshAfterWrite('2027',{}),/year mismatch/);
});

test('actual Fund timer splits full year into cache stages and ACKs only after months and all catalogs', () => {
  const h = harness(); const first = h.tick();
  assert.equal(first.step, 'fundPending');
  assert.ok(h.calls.some(([name, month]) => name === 'transactions' && month === ''));
  assert.equal(h.calls.some(([name]) => name === 'overview'), false, 'lists publish before overview capture');
  assert.equal(first.acknowledgement.acknowledged, false);
  let result = first;
  for (let i = 0; i < 30 && !result.acknowledgement.acknowledged; i++) result = h.tick();
  assert.equal(result.acknowledgement.acknowledged, true);
  assert.equal(h.props.has('SUPABASE_PENDING_FUND_SYNC_2026_LEASE'), false);
  for (const month of ['2026-09', '2026-10']) for (const name of ['overview', 'transactions', 'loans']) {
    assert.equal(h.calls.filter(([n, m]) => n === name && m === month).length, 1);
  }
  assert.equal(h.calls.filter(([n]) => n === 'catalog').length, 5);
});

test('shared capture survives lease rotation: no second transaction scan or full loan read, month list publishes first', () => {
  const h = harness(); let result;
  for (let i = 0; i < 30; i++) { result = h.tick(); assert.equal(result.ok, true); if (result.acknowledgement.acknowledged) break; }
  assert.equal(result.acknowledgement.acknowledged, true);
  assert.deepEqual(h.sourceReads, ['loans', 'settings']);
  const currentList = h.calls.findIndex(([name, month]) => name === 'transactions' && month === '2026-10');
  const firstLoan = h.calls.findIndex(([name]) => name === 'loans');
  assert.ok(currentList >= 0 && firstLoan > currentList);
});

test('slow Fund stage yields within one task; failed cursor resumes without losing a newer queued edit', () => {
  const h = harness({ full: false, months: ['2026-10'] }); h.slow(true);
  const slow = h.tick();
  assert.equal(slow.stages.at(-1).split(':')[0], 'fundTransactionsScan');
  assert.equal(slow.stages.length, 2, 'setup is free; a single slow native page ends the tick');
  h.slow(false);
  h.failure('loans:'); let failed;
  for (let i = 0; i < 15; i++) { failed = h.tick(); if (!failed.ok) break; }
  assert.equal(failed.ok, false);
  h.queue.enqueue({ months: ['2026-09'], includeAll: false }, h.context);
  h.failure(''); h.advance(30001);
  let result; for (let i = 0; i < 20; i++) { result = h.tick(); if (result.acknowledgement.acknowledged) break; }
  assert.equal(result.acknowledgement.acknowledged, true);
  assert.ok(JSON.parse(h.props.get('SUPABASE_PENDING_FUND_SYNC_2026')).months.includes('2026-09'));
  assert.equal(h.calls.filter(([n, m]) => n === 'overview' && m === '').length, 1);
});

test('Fund source discovery failure retries its cursor and never ACKs an incomplete full year', () => {
  const h = harness({ failDiscovery: true }); let result;
  for (let i = 0; i < 20; i++) { result = h.tick(); if (!result.ok) break; }
  assert.equal(result.ok, false); assert.equal(result.stage, 'fundDiscover');
  assert.equal(result.acknowledgement.acknowledged, false);
  const pending = JSON.parse(h.props.get('SUPABASE_PENDING_FUND_SYNC_2026_LEASE')).item;
  assert.deepEqual(pending.tasks[0], ['fundDiscover']);
  assert.equal(h.calls.some(([n, m]) => m === '2026-09'), false);
});

test('Fund hard-crash lease replays only the persisted cursor and rejects the expired owner', () => {
  const h = harness({ full: false, months: ['2026-10'] }); h.tick(); h.tick();
  const old = h.queue.claimDue(h.context).item;
  h.advance(420001); const current = h.queue.claimDue(h.context).item;
  assert.notEqual(current.leaseId, old.leaseId);
  assert.throws(() => h.queue.saveProgress(old, h.context), /ownership changed/);
  assert.deepEqual(current.tasks, old.tasks);
  h.queue.saveProgress(current, h.context, 0);
  let result; for (let i = 0; i < 20; i++) { result = h.tick(); if (result.acknowledgement.acknowledged) break; }
  assert.equal(result.acknowledgement.acknowledged, true);
});

test('Fund staged lease converts to the legacy full scope only after drain and durable backup', () => {
  const h = harness(); h.tick(); const owner = h.queue.claimDue(h.context).item;
  h.queue.saveProgress(owner, h.context);
  assert.throws(() => h.queue.prepareLegacyRollback(h.context), /still active/);
  h.advance(420001); const plan = h.queue.prepareLegacyRollback(h.context);
  let saved; h.context.isRuntimePaused = () => true; h.context.backup = (value) => { saved = JSON.parse(JSON.stringify(value)); };
  h.queue.prepareLegacyRollback(h.context, { apply: true, expectedPendingRaw: plan.snapshot.pendingRaw, expectedLeaseRaw: plan.snapshot.leaseRaw });
  assert.equal(saved.snapshot.leaseRaw, plan.snapshot.leaseRaw);
  assert.equal(h.props.has('SUPABASE_PENDING_FUND_SYNC_2026_LEASE'), false);
  const legacy = JSON.parse(h.props.get('SUPABASE_PENDING_FUND_SYNC_2026'));
  assert.equal(legacy.full, true); assert.equal(legacy.tasks, undefined);
});

test('a newer Fund edit republishes its lists before resuming a yielded source capture', () => {
  const h = harness(); let lease;
  for (let i = 0; i < 10; i++) {
    h.tick(); lease = JSON.parse(h.props.get('SUPABASE_PENDING_FUND_SYNC_2026_LEASE'));
    if (lease.item.tasks[0][0] === 'fundCapture') break;
  }
  assert.equal(lease.checkpoint, true); assert.equal(lease.item.tasks[0][0], 'fundCapture');
  const before = h.calls.filter(([n, m]) => n === 'transactions' && m === '').length;
  h.queue.enqueue({ full: true, source: 'signal:fund:EDIT' }, h.context); h.advance(15001);
  const result = h.tick(); assert.equal(result.ok, true);
  assert.equal(h.calls.filter(([n, m]) => n === 'transactions' && m === '').length, before + 1);
  const updated = JSON.parse(h.props.get('SUPABASE_PENDING_FUND_SYNC_2026_LEASE'));
  assert.notEqual(updated.id, lease.id); assert.equal(updated.item.priorityRestarts, 1);
  assert.equal(h.calls.filter(([n]) => n === 'overview').length, 0, 'uncompleted capture cannot publish an overview');
});


test('Fund older checkpoint upgrades to calendar planner7 while preserving historical and full scope', () => {
  const h = harness(); const old = h.queue.claimDue(h.context).item;
  h.queue.saveProgress({ ...old, planVersion: 2, months: ['2026-05'], tasks: [['fundTransactions', '2026-05']], fundTransactionsCapture: { id: 'old' } }, h.context, 0);
  let r;
  for (let i = 0; i < 30; i++) { r = h.tick(); assert.equal(r.ok, true); if (r.acknowledgement.acknowledged) break; }
  assert.equal(r.acknowledgement.acknowledged, true); assert.equal(r.full, true);
  for (const name of ['overview', 'transactions', 'loans']) assert.ok(h.calls.some(([n, m]) => n === name && m === '2026-05'));
  assert.equal(h.calls.filter(([n]) => n === 'catalog').length, 5);
});


test('Fund calendar planner9 preserves all39 financial surfaces with batched history and single fallback', () => {
  for(const batchFallback of [false,true]){
    const h=harness({full:false,months:['2026-11'],events:true,reuse:true,batchFallback});let r;
    for(let i=0;i<100;i++){r=h.tick();assert.equal(r.ok,true);if(r.acknowledgement.acknowledged)break;}
    assert.equal(r.acknowledgement.acknowledged,true);
    for(const name of ['overview','transactions','loans'])for(const m of ['',...Array.from({length:12},(_,i)=>`2026-${String(i+1).padStart(2,'0')}`)])assert.equal(h.calls.filter(([n,k])=>n===name&&k===m).length,1,`${name}:${m}`);
    assert.deepEqual(h.sourceReads,['loans','settings']);assert.equal(h.props.has('SUPABASE_PENDING_FUND_SYNC_2026_LEASE'),false);
    assert.ok(h.calls.findIndex(([n,m])=>n==='transactions'&&m==='2026-11')<h.calls.findIndex(([n,m])=>n==='overview'&&m==='2026-01'));
  }
});

test('Fund3 batch failure retains owned cursor and cache-only retry without rereading source',()=>{
  const h=harness({events:true,reuse:true});h.failure('overview:2026-09');let r;
  for(let i=0;i<80;i++){r=h.tick();if(!r.ok)break;}
  assert.equal(r.ok,false);assert.match(r.stage,/fundOverviewBatch/);
  const lease=JSON.parse(h.props.get('SUPABASE_PENDING_FUND_SYNC_2026_LEASE'));
  assert.equal(lease.item.tasks[0][0],'fundOverviewBatch');const reads=h.sourceReads.length;
  h.queue.enqueue({months:['2026-05'],source:'new-edit'},h.context);h.failure('');h.advance(30001);
  for(let i=0;i<100;i++){r=h.tick();if(r.acknowledgement.acknowledged)break;}
  assert.equal(r.acknowledgement.acknowledged,true);assert.equal(h.sourceReads.length,reads);
  assert.ok(JSON.parse(h.props.get('SUPABASE_PENDING_FUND_SYNC_2026')).months.includes('2026-05'));
});


test('Fund3 actual late batch source drift defers cursor without publishing stale rows and recaptures',()=>{
  const h=harness({events:true,reuse:true});h.drift(true);let r;
  for(let i=0;i<80;i++){r=h.tick();if(!r.ok)break;}
  assert.equal(r.deferred,true);assert.match(r.stage,/Batch/);assert.equal(h.calls.some(([n,m])=>n==='overview'&&m==='2026-09'),false);
  const lease=JSON.parse(h.props.get('SUPABASE_PENDING_FUND_SYNC_2026_LEASE'));assert.match(lease.item.tasks[0][0],/Batch/);
  h.drift(false); // No lease-expiry or retry-delay advance is needed.
  for(let i=0;i<100;i++){r=h.tick();assert.equal(r.ok,true);if(r.acknowledgement.acknowledged)break;}
  assert.equal(r.acknowledgement.acknowledged,true);assert.equal(h.calls.filter(([n,m])=>n==='overview'&&m==='2026-09').length,1);
});

test('Fund disabling capture reuse rebuilds its calendar planner9 checkpoint using compatible singles',()=>{
  const h=harness({events:true,reuse:true});h.tick();const old=JSON.parse(h.props.get('SUPABASE_PENDING_FUND_SYNC_2026_LEASE'));
  assert.equal(old.item.planVersion,9);h.props.delete('FUND_CAPTURE_REUSE_ENABLED');let r;
  for(let i=0;i<100;i++){r=h.tick();assert.equal(r.ok,true);if(r.acknowledgement.acknowledged)break;}
  assert.equal(r.acknowledgement.acknowledged,true);for(let m=1;m<=12;m++)for(const name of ['overview','transactions','loans'])assert.ok(h.calls.some(([n,key])=>n===name&&key===`2026-${String(m).padStart(2,'0')}`));
});

test('legacy flags-off full sweep publishes all12 months, including observed February–April holes',()=>{
  const h=harness();let r;for(let i=0;i<80;i++){r=h.tick();assert.equal(r.ok,true);if(r.acknowledgement.acknowledged)break;}
  assert.equal(r.acknowledgement.acknowledged,true);
  for(let m=1;m<=12;m++)for(const name of ['overview','transactions','loans'])assert.equal(h.calls.filter(([n,k])=>n===name&&k===`2026-${String(m).padStart(2,'0')}`).length,1,`${name}:${m}`);
});


test('calendar sweep isolates the configured year even when source and wall clock belong to other years',()=>{
  const h=harness({year:'2027',currentMonth:'2026-12',months:['2025-01','2027-13'],discovered:['2025-11','2026-01','2027-00','2027-05']});let r;
  for(let i=0;i<100;i++){r=h.tick();assert.equal(r.ok,true);if(r.acknowledgement.acknowledged)break;}
  assert.equal(r.acknowledgement.acknowledged,true);
  for(const name of ['overview','transactions','loans']){const keys=h.calls.filter(([n,k])=>n===name&&k).map(([,k])=>k);assert.equal(keys.length,12);assert.ok(keys.every(k=>/^2027-(0[1-9]|1[0-2])$/.test(k)));}
});

test('Fund5.1: a workbook reroute between scan and publication invalidates the first capture', () => {
  const h = harness({events:true,reuse:true});
  h.props.set('FUND_OVERVIEW_PAGE_REUSE_ENABLED','true');
  h.props.set('FUND_SPREADSHEET_ID_2026','qa-first');
  h.slow(true);
  h.tick();
  const lease = () => JSON.parse(h.props.get('SUPABASE_PENDING_FUND_SYNC_2026_LEASE'));
  const before = lease().item.fundTransactionsCapture.id;
  assert.equal(h.calls.length,0);
  h.props.set('FUND_SPREADSHEET_ID_2026','qa-second');
  h.tick();
  assert.notEqual(lease().item.fundTransactionsCapture.id,before);
  assert.equal(h.calls.length,0);
  h.slow(false);
  for (let i=0; i<100; i++) {
    const result=h.tick();
    assert.equal(result.ok,true);
    if (result.acknowledgement.acknowledged) break;
  }
  assert.equal(h.calls.filter(([name,key])=>name==='transactions'&&!key).length,1);
  assert.equal(h.props.has('SUPABASE_PENDING_FUND_SYNC_2026_LEASE'),false);
});

for (const reuse of [false,true]) for (const interrupt of ['plan','read']) {
  test('payment starting during '+interrupt+' yields the Fund lease without losing work, reuse='+reuse,()=>{
    const h=harness({events:true,reuse});
    h.props.set('FUND_PAYMENT_BRIDGE_ENABLED','true');
    h.sandbox.FundService.resolveFundSpreadsheetId=()=> 'qa-book';
    let pending=interrupt==='plan';
    h.sandbox.FundWriteGate={paymentState:()=>({latest:{},pending})};
    const read=h.sandbox.FundService.readTransactionSourcePage;
    h.sandbox.FundService.readTransactionSourcePage=(...args)=>{
      pending=true;
      return read(...args);
    };
    const result=h.tick();
    assert.equal(result.deferred,true);
    assert.equal(result.stage,'fundPaymentPending');
    assert.equal(h.calls.length,0);
    assert.equal(h.queue.claimDue(h.context).waitMs,3000);
    h.sandbox.FundService.readTransactionSourcePage=read;
    pending=false;h.advance(3001);
    let resumed;
    for(let i=0;i<85;i++){
      resumed=h.tick();
      if(resumed.acknowledgement?.acknowledged)break;
    }
    assert.equal(resumed.acknowledgement.acknowledged,true);
    for(const name of ['transactions','loans','overview']){
      assert.equal(h.calls.filter(([n,m])=>n===name&&m==='2026-12').length,1);
    }
  });
}

test('registered checkbox through SupabaseService claims only after verified timestamp, without Sheet discovery',()=>{
  const h=harness({events:true,reuse:true});
  const book='qa-linked-payment-book';
  h.props.delete(h.context.propertyKey);
  h.props.set('FUND_PAYMENT_BRIDGE_ENABLED','true');
  h.props.set('FUND_COMMITTED_FAST_ADMISSION_ENABLED','true');
  h.props.set('SUPABASE_SHEET_TRIGGER_BINDINGS_V1',JSON.stringify({qa:{handler:'handleFundSheetEdit',spreadsheetId:book}}));
  h.sandbox.FundService.resolveFundSpreadsheetId=()=>book;
  const range={getGridId:()=>7,getRow:()=>19,getColumn:()=>22,getNumRows:()=>1,getNumColumns:()=>1};
  h.service.handleFundSheetEdit({triggerUid:'qa',range,value:'TRUE'});
  const edit=JSON.parse([...h.props].find(([k])=>k.startsWith('FUND_REFRESH_EVENT_V1_'))[1]);
  assert.equal(edit.cell,'7:19:22');
  h.advance(2000);
  const at=h.context.nowMillis();
  h.sandbox.FundWriteGate={paymentState:key=>{
    assert.equal(key,book);
    return {year:'2026',latest:{'2026-11:debt':{id:cryptoId,cell:'7:19:22',at,month:'2026-11'}}};
  }};
  const cryptoId=crypto.randomUUID();
  h.tick();
  assert.equal(h.calls.length,0);
  assert.equal(JSON.parse(h.props.get(h.context.propertyKey)).notBefore,at+3000);
  assert.equal(JSON.parse(h.props.get('SUPABASE_PENDING_TRANSPORT_REPORT_SYNC_2026')).notBefore,at+30000);
  h.advance(3000);
  const tick=h.tick();
  assert.equal(tick.step,'fundPending');
  assert.equal(h.calls[0][0],'transactions');
  assert(![...h.props.keys()].some(k=>k.startsWith('FUND_REFRESH_EVENT_V1_')));
});

test('library outage cannot publish an unverified Fund capture or consume the pending payment cursor',()=>{
  const h=harness({events:true,reuse:true});
  h.props.set('FUND_PAYMENT_BRIDGE_ENABLED','true');
  h.sandbox.FundService.resolveFundSpreadsheetId=()=> 'qa-linked-payment-book';
  h.sandbox.FundWriteGate={paymentState:()=>{throw Error('temporarily unavailable');}};
  assert.equal(h.tick().stage,'fundPaymentPending');
  assert.equal(h.calls.length,0);
  assert(![...h.props.keys()].some(k=>k.startsWith('FUND_PAYMENT_CURSOR')));
  h.advance(3000);
  h.sandbox.FundWriteGate.paymentState=()=>({latest:{}});
  assert.equal(h.tick().ok,true);
  assert.equal(h.calls[0][0],'transactions');
});

function paymentTick(mode, col=14, delay=2200, immediate=false, coordinated=false, priorWork=null, progress=false, beforePayment=null) {
  const h=harness({events:true,reuse:true,rapid:mode==='rapid'||mode.startsWith('prior')});
  const book='qa-payment-workbook', row=({14:10,22:19,6:4})[col];
  const started=h.context.nowMillis(),id=crypto.randomUUID(),sleep=[];
  h.props.delete(h.context.propertyKey);
  for(const flag of ['FUND_PAYMENT_BRIDGE_ENABLED','FUND_COMMITTED_FAST_ADMISSION_ENABLED','FUND_POST_WRITE_TICK_ENABLED','FUND_PAYMENT_TICK_ENABLED']) h.props.set(flag,'true');
  if(coordinated) for(const flag of ['FOREGROUND_COHERENCE','CAPTURE_REUSE','OVERVIEW_PAGE_REUSE','TRANSACTION_FAST_PATH'])
    h.props.set('FUND_'+flag+'_ENABLED','true');
  if(immediate)h.props.set('FUND_VERIFIED_LOAN_NOW_ENABLED','true');
  if(mode==='off')h.props.delete('FUND_PAYMENT_TICK_ENABLED');
  h.props.set('SUPABASE_SHEET_TRIGGER_BINDINGS_V1',JSON.stringify({qa:{handler:'handleFundSheetEdit',spreadsheetId:book}}));
  h.sandbox.FundService.resolveFundSpreadsheetId=()=>book;
  const range={getGridId:()=>7,getRow:()=>row,getColumn:()=>col,getNumRows:()=>1,getNumColumns:()=>1,
    getSheet:()=>({getName:()=>mode==='raw'?'NHAP_VAY':({14:'BC_VAY',22:'BC_THUCHI',6:'PHANBO_VAY'})[col]})};
  const receipt={id,at:started+delay,month:'2026-12',cell:[7,row,col].join(':')};
  if(mode==='old') receipt.at=started-1;
  if(mode==='foreign') receipt.cell='9:10:14';
  const state={year:'2026',latest:{}};
  if(mode.startsWith('prior')){
    const slot='2026-12:loan';
    state.latest[slot]=receipt;
    range.getValue=()=>mode==='priorChecked'?true:'';
    if(mode!=='priorOff')h.props.set('FUND_INDEPENDENT_LOAN_TICK_ENABLED','true');
    if(mode==='priorConsumed'){
      const hash=crypto.createHash('sha256').update(book).digest('hex');
      h.props.set('FUND_PAYMENT_CURSOR_V1_2026_'+hash,JSON.stringify({[slot]:id}));
    }
    if(mode==='priorCollision'){
      const save=h.queue.saveProgress;
      let injected=false;
      h.queue.saveProgress=(...args)=>{
        const result=save(...args);
        if(!injected){
          injected=true;
          h.sandbox.FundRefreshEventService.record({id:'parallel',source:'sheet:EDIT',downstream:false},
            {...h.context,year:'2026'});
        }
        return result;
      };
    }
    if(mode==='priorPending')state.pending={};
    if(mode==='priorMixed')h.sandbox.FundRefreshEventService.record({id:'other',source:'sheet:EDIT'},
      {...h.context,year:'2026'});
  }
  h.sandbox.FundWriteGate={paymentState:()=>state};
  h.sandbox.Utilities.sleep=ms=>{
    sleep.push(ms);h.advance(ms);
    if(mode==='overshoot'&&sleep.length===10)h.advance(50);
    if(h.context.nowMillis()>=receipt.at&&mode!=='timeout')state.latest['2026-12:'+(col===22?'debt':'loan')]=receipt;
    if(mode==='mixed'&&sleep.length===1)h.sandbox.FundRefreshEventService.record({id:'other',source:'sheet:EDIT',downstream:false},
      {...h.context,year:'2026'});
    if(mode==='pause')h.props.set('WRITE_QUEUE_PAUSED','true');
    if(mode==='disable')h.props.set('FUND_PAYMENT_TICK_ENABLED','false');
    if(mode==='pending')state.pending={};
    if(mode==='busy')h.sandbox.LockService.getScriptLock=()=>({tryLock:()=>false});
    if(mode==='fault')throw Error('timer interrupted');
    if(mode==='consumed') for(const key of h.props.keys())if(key.startsWith('FUND_REFRESH_EVENT_V1_'))h.props.delete(key);
    if(mode==='moved')h.sandbox.FundService.resolveFundSpreadsheetId=()=>book+'b';
  };
  if (progress) h.props.set('FUND_DIRECT_HISTORY_PROGRESS_ENABLED','true');
  if (priorWork) {
    h.queue.enqueue({full:true, months:['2026-11'], source:'signal:fund-event:data', delayMs:0, generationId:'old'},h.context);
    const old = h.queue.claimDue(h.context).item;
    Object.assign(old, {background:true, tasks:[['fundDiscover']], priorityRestarts:2}, priorWork);
    h.queue.saveProgress(old,h.context,priorWork.hold || 0);
  }
  if (beforePayment) beforePayment(h);
  const signal=h.service.handleFundSheetEdit({triggerUid:'qa',range,value:'TRUE'});
  assert.equal(signal.signaled,true);
  return {...h,sleep,signal,deliverLate:delay=>{
    const elapsed=h.context.nowMillis()-started;
    assert.ok(delay>=elapsed);
    h.advance(delay-elapsed);
    state.latest['2026-12:loan']={...receipt,at:h.context.nowMillis()};
  }};
}
for(const col of [14,22,6])test('verified checkbox wakes one bounded Fund turn for column '+col,()=>{
  const h=paymentTick('ok',col);
  assert.deepEqual(h.sleep,[1500,1500,2200]);
  assert.equal(h.calls[0]?.[0],'transactions');
  assert.equal(h.props.has('FUND_REFRESH_EVENT_V1_2026_'+h.signal.generationId),false);
  assert.equal(h.props.has('SUPABASE_PENDING_TRANSPORT_REPORT_SYNC_2026'),col===22);
});
for(const mode of ['off','raw','timeout','old','foreign','pause','disable','pending','busy','fault','moved'])test('payment wakeup falls back to timer on '+mode,()=>{
  const h=paymentTick(mode);
  assert.equal(h.calls.length,0);
  assert(h.props.has('FUND_REFRESH_EVENT_V1_2026_'+h.signal.generationId));
  assert(h.sleep.reduce((a,b)=>a+b,0)<=15000);
  if(mode==='off'||mode==='raw')assert.equal(h.sleep.length,0);
});

test('payment turn checkpoints before historical work, timer finishes the full calendar',()=>{
  const h=paymentTick('rapid');
  const lease=JSON.parse(h.props.get(h.context.propertyKey+'_LEASE'));
  assert(lease.checkpoint);
  assert.equal(lease.item.tasks[0][0],'fundDiscover');
  assert.equal(h.calls.length,9);
  assert(!h.calls.some(([,month])=>month==='2026-01'));
  for(let i=0;i<10;i++)if(h.tick().acknowledgement?.acknowledged)break;
  assert.equal(h.queue.getPending(h.context),null);
  for(const name of ['overview','loans','transactions'])for(let m=1;m<=12;m++){
    assert.equal(h.calls.filter(([n,k])=>n===name&&k==='2026-'+String(m).padStart(2,'0')).length,1);
  }
});

test('concurrent unrelated Sheet edit retains the full quiet window and regular timer',()=>{
  const h=paymentTick('mixed');
  assert.equal(h.calls.length,0);
  const item=JSON.parse(h.props.get(h.context.propertyKey));
  assert.equal(item.committedFund,undefined);
  assert.equal(item.notBefore-item.generationAt,15000);
  h.advance(15000);
  assert.equal(h.tick().step,'fundPending');
  assert.equal(h.calls[0][0],'transactions');
});

for (const mode of ['timeout','old']) test('timer completes exactly one loan refresh after missed wakeup: '+mode,()=>{
  const h=paymentTick(mode);
  assert.equal(h.calls.length,0);
  const sheet={getSheetId:()=>7,getName:()=>'BC_VAY'};
  h.sandbox.SpreadsheetApp={openById:()=>({getSheets:()=>[sheet],getSheetByName:()=>sheet})};
  if(mode==='timeout') h.deliverLate(15001);
  h.advance(60000);
  let ack=false;
  for(let i=0;i<80&&!ack;i++){
    const result=h.tick();
    assert.equal(result.ok,true);
    ack=!!result.acknowledgement?.acknowledged;
    h.advance(60000);
  }
  assert.equal(ack,true);
  assert.equal(h.queue.getPending(h.context),null);
  assert.equal(h.props.has('FUND_REFRESH_EVENT_V1_2026_'+h.signal.generationId),false);
  assert.equal(h.sandbox.FundRefreshEventService.entries({...h.context,year:'2026'}).length,0);
  assert.equal(h.calls.filter(([name,month])=>name==='loans'&&month==='2026-12').length,1);
});

for (const delay of [8029,11940,15000]) test('late but verified payment still wakes one turn at '+delay+'ms',()=>{
  const h=paymentTick('rapid',14,delay);
  assert.equal(h.calls[0]?.[0],'transactions');
  assert.equal(h.sleep.reduce((a,b)=>a+b,0),delay+3000);
  assert.equal(h.props.has('FUND_REFRESH_EVENT_V1_2026_'+h.signal.generationId),false);
});
test('stop waiting immediately when timer already consumed payment event',()=>{
  const h=paymentTick('consumed',14,11940);
  assert.deepEqual(h.sleep,[1500]);
  assert.equal(h.calls.length,0);
});

test('late confirmation and slow source yield safely to the timer within the original budget',()=>{
  const h=paymentTick('ok',14,8029);
  const lease=JSON.parse(h.props.get(h.context.propertyKey+'_LEASE'));
  assert.equal(lease.checkpoint,true);
  assert.equal(h.calls.length,0);
  let ack=false;
  for(let i=0;i<80&&!ack;i++){
    h.advance(60000);
    ack=!!h.tick().acknowledgement?.acknowledged;
  }
  assert.equal(ack,true);
  assert.equal(h.queue.getPending(h.context),null);
  assert.equal(h.calls.filter(([name,key])=>name==='loans'&&key==='2026-12').length,1);
});

test('final read rejects a receipt after the deadline even if sleep overshoots',()=>{
  const h=paymentTick('overshoot',14,15001);
  assert.equal(h.sleep.length,10);
  assert.equal(h.calls.length,0);
  assert(h.props.has('FUND_REFRESH_EVENT_V1_2026_'+h.signal.generationId));
});

test('prior unconsumed loan receipt refreshes independently without acknowledging the late edit',()=>{
  const h=paymentTick('prior',14,-647);
  assert.deepEqual(h.sleep,[2353]);
  assert.equal(h.calls[0]?.[0],'transactions');
  const key='FUND_REFRESH_EVENT_V1_2026_'+h.signal.generationId;
  assert(h.props.has(key));
  assert.equal(h.sandbox.FundRefreshEventService.entries({...h.context,year:'2026'}).length,1);
  const sheet={getSheetId:()=>7,getName:()=>'BC_VAY'};
  h.sandbox.SpreadsheetApp={openById:()=>({getSheets:()=>[sheet],getSheetByName:()=>sheet})};
  for(let i=0;i<12;i++){
    h.advance(60000);
    h.tick();
    if(!h.props.has(key)&&!h.queue.getPending(h.context))break;
  }
  assert.equal(h.props.has(key),false);
  assert.equal(h.queue.getPending(h.context),null);
});

test('a cleared loan with an expired receipt skips polling and preserves the edit for the timer',()=>{
  for(const delay of [-3001,-9957]){
    const h=paymentTick('priorExpired',14,delay);
    assert.deepEqual(h.sleep,[]);
    assert.equal(h.calls.length,0);
    assert(h.props.has('FUND_REFRESH_EVENT_V1_2026_'+h.signal.generationId));
  }
  for(const mode of ['priorChecked','priorPending','priorOff']){
    const h=paymentTick(mode,14,-9957);
    assert.equal(h.sleep.length,10);
    assert.equal(h.calls.length,0);
    assert(h.props.has('FUND_REFRESH_EVENT_V1_2026_'+h.signal.generationId));
  }
});

for(const mode of ['priorChecked','priorPending','priorMixed','priorOff','priorExpired','priorConsumed']){
  test('independent loan receipt keeps edit on timer for '+mode,()=>{
    const h=paymentTick(mode,14,mode==='priorExpired'?-3001:-647);
    assert.equal(h.calls.length,0);
    assert(h.props.has('FUND_REFRESH_EVENT_V1_2026_'+h.signal.generationId));
  });
}

test('a concurrent edit interrupts the isolated payment turn without losing either edit',()=>{
  const h=paymentTick('priorCollision',14,-647);
  const events=()=>h.sandbox.FundRefreshEventService.entries({...h.context,year:'2026'});
  assert.deepEqual(Array.from(events(),x=>x.event.id).sort(),[h.signal.generationId,'parallel'].sort());
  assert.equal(h.calls.length,0);
  const sheet={getSheetId:()=>7,getName:()=>'BC_VAY'};
  h.sandbox.SpreadsheetApp={openById:()=>({getSheets:()=>[sheet],getSheetByName:()=>sheet})};
  for(let i=0;i<12;i++){
    h.advance(60000);
    h.tick();
    if(!events().length&&!h.queue.getPending(h.context))break;
  }
  assert.equal(events().length,0);
  assert.equal(h.queue.getPending(h.context),null);
  assert(h.calls.some(([name,month])=>name==='loans'&&month==='2026-12'));
});

test('Fund edit timing separates workbook routing and durable admission without cell data', () => {
  const h = harness({ events: true, reuse: true });
  const book = 'qa-timing-workbook';
  const phases = [];
  h.props.set('SUPABASE_SHEET_TRIGGER_BINDINGS_V1', JSON.stringify({ qa: { handler: 'handleFundSheetEdit', spreadsheetId: book } }));
  h.sandbox.FundService.resolveFundSpreadsheetId = () => book;
  h.sandbox.FundSourceProbeService = {
    measure(scope, phase, work) {
      assert.equal(scope, 'fundEdit');
      phases.push(phase);
      return work();
    }
  };
  const range = { getGridId: () => 1, getRow: () => 4, getColumn: () => 6, getNumRows: () => 2, getNumColumns: () => 1 };
  assert.equal(h.service.handleFundSheetEdit({ triggerUid: 'qa', range, value: 'private' }).signaled, true);
  assert.deepEqual(phases, ['resolveWorkbook', 'recordSignal']);
  assert.equal([...h.props].filter(([key]) => key.startsWith('FUND_REFRESH_EVENT_V1_')).length, 1);
  assert.throws(() => h.service.handleFundSheetEdit({ triggerUid: 'other', range }), /binding/);
  assert.equal([...h.props].filter(([key]) => key.startsWith('FUND_REFRESH_EVENT_V1_')).length, 1);
});

for (const scenario of ['unchanged', 'changed', 'disabled', 'replanned']) {
  test('loan publication across worker turns ' + scenario, () => {
    const h = harness({ events: true, reuse: true });
    h.props.set('FUND_OVERVIEW_PAGE_REUSE_ENABLED','true');
    h.props.set('FUND_SMALL_LOAN_FIRST_ENABLED','true');
    h.props.delete(h.context.propertyKey);
    h.queue.enqueue({full:true,source:'signal:fund-event:data',loansOnly:true,delayMs:0},h.context);
    let value = 1;
    const original = h.sandbox.FundService.readOverviewSourcePage;
    h.sandbox.FundService.readOverviewSourcePage = (year, part) =>
      part === 'loans' ? { rows: [{ amount: value }], nextRow: 0 } : original(year, part);
    h.sandbox.FundSyncService.publishSmallLoanBook = (year, capture) => {
      h.calls.push(['loans','']);
      return {version:capture.sourceVersion(capture.stamp()), rowsHash:capture.hash(JSON.stringify([{ amount:value }]))};
    };
    assert.equal(h.tick().ok, true);
    assert.equal(h.calls[0][0], 'loans');
    if (scenario === 'changed') value++;
    if (scenario === 'disabled') h.props.delete('FUND_SMALL_LOAN_FIRST_ENABLED');
    if (scenario === 'replanned') {
      h.props.set('FUND_DATA_VERSION_V1_2026','next');
      h.queue.enqueue({full:true, source:'signal:fund-event:data',delayMs:0},h.context);
    }
    let complete = false;
    for (let i = 0; i < 100; i++) {
      const result = h.tick();
      assert.equal(result.ok, true);
      if (result.acknowledgement.acknowledged) { complete = true; break; }
    }
    assert.equal(complete,true);
    assert.equal(h.calls.filter(([name,month])=>name==='loans'&&!month).length,scenario==='unchanged'?1:2);
    assert.equal(h.calls.filter(([name,month])=>name==='loans'&&month).length,12);
  });
}

for (const delay of [2200, 15000, 16500, 19500]) test('verified loan starts without a second wait at '+delay, () => {
  const h = paymentTick('rapid',14,delay,true);
  assert.equal(h.sleep.reduce((a,b)=>a+b,0),Math.ceil(delay/1500)*1500);
  assert.equal(h.calls[0]?.[0],'transactions');
  assert.equal(h.props.has('FUND_REFRESH_EVENT_V1_2026_'+h.signal.generationId),false);
});
for (const mode of ['mixed','busy','pending','pause','moved','foreign','consumed','timeout','disable','priorExpired']) {
  test('verified loan does not bypass '+mode, () => {
    const h=paymentTick(mode,14,mode==='priorExpired'?-4000:2200,true);
    assert.equal(h.calls.length,0);
    if(mode==='mixed') {
      const item=JSON.parse(h.props.get(h.context.propertyKey));
      assert.equal(item.notBefore-item.generationAt,15000);
    }
  });
}
test('verified loan option leaves debt debounce and deadline intact',()=>{
  assert.deepEqual(paymentTick('rapid',22,2200,true).sleep,[1500,1500,2200]);
  assert.equal(paymentTick('rapid',14,19501,true).calls.length,0);
});

function directEdit(mode='ok',name='NHAP_THUCHI') {
  const h=harness({events:true,reuse:true,rapid:true});
  const book='qa-direct-edit',sleep=[],timeline=[];
  h.props.delete(h.context.propertyKey);
  for(const flag of ['FUND_DIRECT_EDIT_TICK_ENABLED','FUND_POST_WRITE_TICK_ENABLED','FUND_COMMITTED_FAST_ADMISSION_ENABLED','FUND_PAYMENT_BRIDGE_ENABLED','FUND_TRANSACTION_FAST_PATH_ENABLED','FUND_OVERVIEW_PAGE_REUSE_ENABLED'])h.props.set(flag,'true');
  if(mode==='off')h.props.delete('FUND_DIRECT_EDIT_TICK_ENABLED');
  h.props.set('SUPABASE_SHEET_TRIGGER_BINDINGS_V1',JSON.stringify({qa:{handler:'handleFundSheetEdit',spreadsheetId:book}}));
  h.sandbox.SupabaseSyncTimelineRepository={upsert:r=>timeline.push(r)};
  h.sandbox.FundService.resolveFundSpreadsheetId=()=>book;
  h.sandbox.FundWriteGate={paymentState:()=>({year:'2026',latest:{},pending:mode==='pending'})};
  const sheet={getName:()=>name,getSheetId:()=>7,getLastRow:()=>90,getRange:()=>range};
  const range={getGridId:()=>7,getSheet:()=>sheet,getColumn:()=>6,getNumColumns:()=>1,getNumRows:()=>mode==='paste'?2:1,
    getRow:()=>mode==='header'?1:24,getValues:()=>[[new Date('2026-10-02')]]};
  h.sandbox.SpreadsheetApp={openById:id=>{assert.equal(id,book);return {getSheets:()=>[sheet],getSheetByName:k=>k===name?sheet:null}}};
  const emit=()=>h.service.handleFundSheetEdit({triggerUid:'qa',source:{getId:()=>book},range,value:mode==='paste'?undefined:'190'});
  h.sandbox.Utilities.sleep=ms=>{
    sleep.push(ms);h.advance(ms);
    if(mode==='busy')h.sandbox.LockService.getScriptLock=()=>({tryLock:()=>false});
    if(mode==='pause')h.props.set('WRITE_QUEUE_PAUSED','true');
    if(mode==='move')h.sandbox.FundService.resolveFundSpreadsheetId=()=>book+'x';
    if(mode==='newer'||mode==='mixed')h.sandbox.FundRefreshEventService.record({id:'another',source:'sheet:EDIT',gridId:mode==='mixed'?8:7,startRow:23,numRows:1,at:h.context.nowMillis()-(mode==='mixed'?4000:0)}, {...h.context,year:'2026'});
    if(mode==='consumed')for(const k of h.props.keys())if(k.startsWith('FUND_REFRESH_EVENT_V1_'))h.props.delete(k);
  };
  if(mode==='prior')h.queue.enqueue({source:'retry',delayMs:45000,full:true},h.context);
  if(mode==='error')h.failure('transactions:');
  const signal=emit();
  assert.equal(signal.signaled,true);
  return {...h,sleep,signal,timeline,emit};
}
for(const [mode,sheet] of [['ok','NHAP_THUCHI'],['paste','NHAP_VAY']])test('direct Fund edit wakes a bounded priority turn '+sheet,()=>{
  const h=directEdit(mode,sheet);
  assert.deepEqual(h.sleep,[3000]);
  assert.equal(h.calls[0]?.[0],'transactions');
  assert.equal(h.props.has('SUPABASE_PENDING_TRANSPORT_REPORT_SYNC_2026'),sheet==='NHAP_THUCHI');
  assert.ok(h.timeline.some(r=>r.event_name==='published'&&r.generation_id===h.signal.generationId&&r.stage==='fundTransactionsPublish:2026-10:0'));
  assert.ok(h.queue.getPending(h.context),'background retained');
  assert.equal(h.queue.committedFundCandidate(h.context),null);
  for(let i=0;i<10&&h.queue.getPending(h.context);i++)h.tick();
  assert.equal(h.queue.getPending(h.context),null);
  for(const kind of ['transactions','loans','overview'])assert.equal(h.calls.filter(([k])=>k===kind).length,13);
});
for(const mode of ['off','busy','pending','move','pause','header','mixed','newer','consumed','prior','report'])test('direct Fund edit preserves guards '+mode,()=>{
  const h=directEdit(mode,mode==='report'?'BC_THUCHI':'NHAP_THUCHI');
  assert.equal(h.calls.length,0);
  if(mode!=='consumed')assert(h.queue.getPending(h.context)||[...h.props.keys()].some(k=>k.startsWith('FUND_REFRESH_EVENT_V1_')));
  if(mode==='prior')assert(JSON.parse(h.props.get(h.context.propertyKey)).notBefore>h.context.nowMillis());
});
test('failed Fund publication never reports success and leaves retry work',()=>{
  const h=directEdit('error');
  assert.ok(h.calls.length);
  assert(!h.timeline.some(r=>r.event_name==='published'));
  assert(h.queue.getPending(h.context));
});

test('bursts replan only yielded background and leave the fourth interruption for timer',()=>{
  const h=directEdit();
  const foreground=()=>h.calls.filter(([kind,key])=>kind==='transactions'&&!key).length;
  for(let i=0;i<3;i++){
    const signal=h.emit();
    assert.equal(foreground(),i+2);
    assert.equal(h.timeline.filter(r=>r.event_name==='published'&&r.generation_id===signal.generationId).length,6);
  }
  h.emit();
  assert.equal(foreground(),4);
  assert(h.queue.getPending(h.context));
  for(let i=0;i<12&&h.queue.getPending(h.context);i++)h.tick();
  assert.equal(foreground(),5);
  assert.equal(h.queue.getPending(h.context),null);
});
test('direct edit cannot take an active lease or abandon an older edit on the same sheet',()=>{
  const h=directEdit('off');
  h.props.set('FUND_DIRECT_EDIT_TICK_ENABLED','true');
  h.queue.enqueue({source:'signal:fund-event:data',delayMs:0,full:true},h.context);
  const lease=h.queue.claimDue(h.context);
  const before=h.props.get(h.context.propertyKey+'_LEASE');
  h.advance(200);
  const next=h.emit();
  assert.equal(h.calls.length,0);
  assert.equal(h.props.get(h.context.propertyKey+'_LEASE'),before);
  assert.equal(JSON.parse(h.props.get(h.context.propertyKey)).generationId,next.generationId);
  assert.equal([...h.props.keys()].filter(k=>k.startsWith('FUND_REFRESH_EVENT_V1_')).length,0);
  assert.equal(h.queue.acknowledge(lease.item,h.context).acknowledged,true);
  h.tick();
  assert(h.calls.length);
});

for (const [task,allowed] of [['fundCapture',true],['fundTransactionsScan',true],['background',true],['fundOverview',true],['fundLoans',true],['fundTransactions',true],['fundCatalog',false]]) {
  test('direct edit respects existing checkpoint rules at '+task,()=>{
    const h=directEdit('off');
    h.queue.enqueue({source:'signal:fund-event:data',delayMs:0,full:true},h.context);
    const {item}=h.queue.claimDue(h.context);
    item.tasks=[[task,'']];
    h.queue.saveProgress(item,h.context,0);
    const before=h.props.get(h.context.propertyKey+'_LEASE');
    h.advance(1);
    h.props.set('FUND_DIRECT_EDIT_TICK_ENABLED','true');
    const next=h.emit();
    if(allowed){
      assert.equal(h.calls[0]?.[0],'transactions');
      assert(h.timeline.some(x=>x.event_name==='published'&&x.generation_id===next.generationId));
    }else{
      assert.equal(h.calls.length,0);
      assert.equal(h.props.get(h.context.propertyKey+'_LEASE'),before);
      assert.equal(JSON.parse(h.props.get(h.context.propertyKey)).generationId,next.generationId);
    }
  });
}

test('direct edit does not mistake restarted capture for a successful publication',()=>{
  const h=directEdit('off');
  const orig=h.sandbox.FundTransactionSnapshotService.run;
  let replaced=false;
  h.sandbox.FundTransactionSnapshotService.run=(task,item,ctx)=>{
    if(!replaced&&task[0]==='fundTransactionsPublish'){
      replaced=true;
      h.props.set('FUND_DATA_VERSION_V1_2026','newer');
    }
    return orig(task,item,ctx);
  };
  h.props.set('FUND_DIRECT_EDIT_TICK_ENABLED','true');
  h.emit();
  assert(replaced);
  const ack=h.timeline.filter(x=>x.event_name==='published'&&x.stage==='fundTransactionsPublish::0');
  assert.equal(ack.length,1);
  assert.equal(h.calls.filter(([kind,key])=>kind==='transactions'&&!key).length,1);
});

test('third direct restart makes real rotating historical progress before the next edit',()=>{
  const h=directEdit();
  h.props.set('FUND_DIRECT_HISTORY_PROGRESS_ENABLED','true');
  for(let i=1;i<=7;i++){
    const signal=h.emit();
    const tx=h.calls.filter(([k])=>k==='transactions').map(([,m])=>m);
    assert.equal(tx.filter(m=>m==='2026-10').length,i+1);
    assert.deepEqual(tx.filter(m=>m&&m!=='2026-10'),['2026-09','2026-08'].slice(0,Math.floor(i/3)));
    assert.equal(h.timeline.filter(e=>e.generation_id===signal.generationId&&e.event_name==='published'&&e.stage==='fundTransactionsPublish:2026-10:0').length,1);
  }
  for(let i=0;i<16&&h.queue.getPending(h.context);i++)h.tick();
  assert.equal(h.queue.getPending(h.context),null);
  for(const k of ['transactions','loans','overview'])assert.equal(new Set(h.calls.filter(([kind])=>kind===k).map(([,m])=>m)).size,13);
});

test('early historical publication appears once and leaves all other reports scheduled',()=>{
  const h=directEdit();
  h.props.set('FUND_DIRECT_HISTORY_PROGRESS_ENABLED','true');
  h.emit();h.emit();h.emit();
  assert.equal(h.calls.filter(([k,m])=>k==='transactions'&&m==='2026-09').length,1);
  for(let i=0;i<16&&h.queue.getPending(h.context);i++)h.tick();
  assert.equal(h.queue.getPending(h.context),null);
  for(const kind of ['transactions','loans','overview']){
    for(let i=1;i<=12;i++){
      const month='2026-'+String(i).padStart(2,'0');
      assert.equal(h.calls.filter(([k,m])=>k===kind&&m===month).length,month==='2026-10'?4:1);
    }
  }
});

test('failed early history does not grant another restart or acknowledge the missing month',()=>{
  const h=directEdit();
  h.props.set('FUND_DIRECT_HISTORY_PROGRESS_ENABLED','true');
  h.emit();h.emit();h.failure('transactions:2026-09');
  const id=h.emit().generationId;
  const lease=JSON.parse(h.props.get(h.context.propertyKey+'_LEASE'));
  assert.equal(lease.item.priorityRestarts,3);
  assert.equal(lease.item.tasks[0][0],'fundTransactionsPublish');
  assert.equal(lease.item.tasks[0][1],'2026-09');
  assert.equal(h.timeline.some(e=>e.generation_id===id&&e.event_name==='published'&&e.stage==='fundTransactionsPublish:2026-09:0'),false);
  const n=h.calls.length;h.emit();assert.equal(h.calls.length,n);
});

test('history rotation cannot skip a different version or earn credit when an edit races publication',()=>{
  const h=directEdit();
  h.props.set('FUND_DIRECT_HISTORY_PROGRESS_ENABLED','true');
  h.emit();h.emit();
  const publish=h.sandbox.FundSyncService.syncFundTransactions;
  let raced=false;
  h.sandbox.FundSyncService.syncFundTransactions=(year,options,ctx)=>{
    const result=publish(year,options,ctx);
    if(options.month==='2026-09'&&!raced){
      raced=true;
      h.props.set('FUND_DATA_VERSION_V1_2026','racing');
    }
    return result;
  };
  h.emit();
  const lease=JSON.parse(h.props.get(h.context.propertyKey+'_LEASE'));
  assert(raced);
  assert.equal(lease.item.priorityRestarts,3);
  assert.equal(lease.item.advancedHistoryVersion,undefined);
  for(let i=0;i<15&&h.queue.getPending(h.context);i++)h.tick();
  assert.equal(h.queue.getPending(h.context),null);
  assert.equal(h.calls.filter(([k,m])=>k==='transactions'&&m==='2026-09').length,2);
});

for (const owner of ['scheduler','fund','unchanged','newer','paused','off']) {
  test('direct Fund handoff observes ownership outside the lock: '+owner,()=>{
    const h=directEdit('off');
    const running='SUPABASE_REALTIME_TICK_RUNNING_2026';
    const leaseKey=h.context.propertyKey+'_LEASE';
    h.props.set('FUND_DIRECT_EDIT_TICK_ENABLED','true');
    if(owner!=='off')h.props.set('FUND_DIRECT_HANDOFF_ENABLED','true');
    let item;
    if(owner==='fund'){
      h.queue.enqueue({source:'signal:fund-event:data',delayMs:0,full:true},h.context);
      item=h.queue.claimDue(h.context).item;
      item.tasks=[['fundTransactionsScan','']];
    }else h.props.set(running,JSON.stringify({token:'other',expiresAt:h.context.nowMillis()+90000}));
    const key=item?leaseKey:running,prior=h.props.get(key);
    const sleep=h.sandbox.Utilities.sleep;
    let locks=0;
    h.sandbox.LockService.getScriptLock=()=>({tryLock(){locks++;return true;},waitLock(){locks++;},releaseLock(){locks--;}});
    h.sandbox.Utilities.sleep=ms=>{
      assert.equal(locks,0);
      sleep(ms);
      if(h.sleep.length!==2)return;
      assert.equal(h.props.get(key),prior);
      if(owner==='fund')h.queue.saveProgress(item,h.context,0);
      else if(owner!=='unchanged')h.props.delete(running);
      if(owner==='newer')h.props.set('SUPABASE_SHEET_SIGNAL_FUND_2026',JSON.stringify({token:'later',fundEventRecorded:true}));
      if(owner==='paused')h.props.set('WRITE_QUEUE_PAUSED','true');
    };
    const signal=h.emit();
    const published=h.timeline.filter(x=>x.generation_id===signal.generationId&&x.event_name==='published'&&x.stage==='fundTransactionsPublish:2026-10:0');
    const success=['scheduler','fund'].includes(owner);
    assert.equal(published.length,success?1:0);
    assert.equal(locks,0);
    assert.equal(h.sleep.length>1,owner!=='off');
    assert.ok(h.sleep.reduce((sum,n)=>sum+n,0)<=11000);
    if(!success){
      assert.equal(h.calls.length,0);
      assert.ok([...h.props.keys()].some(k=>k.startsWith('FUND_REFRESH_EVENT_V1_')));
      if(owner==='unchanged'||owner==='off')assert.equal(h.props.get(key),prior);
    }
  });
}

for (const scenario of ['quiet','during-stage','abandoned','disabled','report','paused']) {
  test('real timer and direct edit share the same event once: '+scenario,()=>{
    const h=directEdit('off',scenario==='report'?'BC_THUCHI':'NHAP_THUCHI');
    h.props.set('FUND_DIRECT_EDIT_TICK_ENABLED','true');
    h.props.set('FUND_DIRECT_HANDOFF_ENABLED','true');
    if(scenario!=='disabled')h.props.set('FUND_DIRECT_YIELD_ENABLED','true');
    const pending=()=>[...h.props.keys()].filter(k=>k.startsWith('FUND_REFRESH_EVENT_V1_'));
    if(['abandoned','report','paused'].includes(scenario)){
      if(scenario==='paused')h.props.set('WRITE_QUEUE_PAUSED','true');
      if(scenario==='abandoned')h.advance(12000);
      h.tick();
      assert.equal(pending().length,0);
      assert.ok(h.queue.getPending(h.context));
      return;
    }
    if(scenario==='during-stage'){
      h.props.set('FUND_DIRECT_EDIT_TICK_ENABLED','false');
      h.advance(16000);
      const original=h.sandbox.FundService.readTransactionSourcePage;
      let first=true;
      h.sandbox.FundService.readTransactionSourcePage=(...args)=>{
        if(first){
          first=false;
          h.emit();
          h.props.set('FUND_DIRECT_EDIT_TICK_ENABLED','true');
        }
        return original(...args);
      };
      const result=h.tick();
      assert.equal(first,false);
      assert.equal(pending().length,1);
      assert.equal(result.fundEditHandoff,true);
      assert.equal(h.calls.length,0);
      h.advance(16000);h.tick();
      assert.equal(pending().length,0);
      return;
    }
    const sleep=h.sandbox.Utilities.sleep;
    let timer,retained;
    h.sandbox.Utilities.sleep=ms=>{
      if(!timer){
        timer=h.tick();
        retained=pending().length;
      }
      sleep(ms);
    };
    const s=h.emit();
    assert.equal(retained,scenario==='disabled'?0:2);
    assert.equal(pending().length,0);
    assert.equal(h.timeline.filter(x=>x.event_name==='published'&&x.generation_id===s.generationId&&x.stage==='fundTransactionsPublish:2026-10:0').length,scenario==='disabled'?0:1);
    if(scenario==='quiet')assert.equal(timer.fundEditHandoff,true);
    h.advance(16000);
    for(let i=0;i<18&&h.queue.getPending(h.context);i++)h.tick();
    assert.equal(h.queue.getPending(h.context),null);
    assert.equal(h.calls.filter(([k,m])=>k==='transactions'&&m==='2026-10').length,1);
  });
}

for(const scenario of ['short','lost','changed','failed','off','loan']){
  test('direct transaction plan saves two queue round trips: '+scenario,()=>{
    const h=directEdit('off',scenario==='loan'?'NHAP_VAY':'NHAP_THUCHI');
    const original=h.sandbox.FundTransactionSnapshotService.run;
    const steps=[];
    let injected=false;
    h.sandbox.FundTransactionSnapshotService.run=(task,item,ctx)=>{
      steps.push(task.join(':'));
      if(task[0]==='fundTransactionsPublish'&&task[1]&&!injected){
        if(scenario==='lost')item.fundTransactionsCapture.manifest.key='absent';
        if(scenario==='changed')h.props.set('FUND_DATA_VERSION_V1_2026','edit-during-month');
        injected=true;
      }
      return original(task,item,ctx);
    };
    h.props.set('FUND_DIRECT_EDIT_TICK_ENABLED','true');
    if(scenario!=='off')h.props.set('FUND_DIRECT_COMPACT_PLAN_ENABLED','true');
    if(scenario==='failed')h.failure('transactions:2026-10');
    const signal=h.emit();
    if(['off','loan'].includes(scenario)){
      assert.equal(steps[0],'fundTransactions:');
      return;
    }
    assert.deepEqual(steps.slice(0,3),['fundTransactionsScan::2','fundTransactionsPublish::0','fundTransactionsPublish:2026-10:0']);
    const ack=()=>h.timeline.filter(x=>x.generation_id===signal.generationId&&x.event_name==='published'&&x.stage==='fundTransactionsPublish:2026-10:0').length;
    assert.equal(ack(),scenario==='failed'?0:1);
    if(scenario==='failed'){
      const item=JSON.parse(h.props.get(h.context.propertyKey+'_LEASE')).item;
      assert.equal(item.tasks[0][0],'fundTransactionsPublish');
      assert.equal(item.tasks[0][1],'2026-10');
      h.failure('');h.advance(60000);
    }
    if(['changed','lost'].includes(scenario))assert.equal(steps[3],'fundTransactionsScan:2026-10:2');
    for(let i=0;i<25&&h.queue.getPending(h.context);i++)h.tick();
    assert.equal(h.queue.getPending(h.context),null);
    assert.equal(ack(),1);
    for(const k of ['transactions','loans','overview'])assert.equal(new Set(h.calls.filter(([kind])=>kind===k).map(([,m])=>m)).size,13);
  });
}

function monthFirstEdit(scenario) {
  const h = directEdit('off', scenario === 'loan' ? 'NHAP_VAY' : 'NHAP_THUCHI');
  const count = { sheets: 0, lookup: 0, last: 0, ranges: [], reads: 0, scans: 0 };
  const original = h.sandbox.SpreadsheetApp.openById;
  h.sandbox.SpreadsheetApp.openById = id => {
    const book = original(id);
    const sheet = book.getSheets()[0];
    const getRange = sheet.getRange;
    sheet.getSheetId = () => scenario === 'moved' ? 9 : 7;
    sheet.getLastRow = () => { count.last++; return scenario === 'deleted' ? 23 : 90; };
    sheet.getRange = (...args) => {
      count.ranges.push(args);
      return { ...getRange(), getValues: () => {
        count.reads++;
        return [[scenario === 'old' ? '2026-09-01' : '2026-10-01']];
      } };
    };
    return {
      getSheets: () => { count.sheets++; return [sheet]; },
      getSheetByName: name => { count.lookup++; return book.getSheetByName(name); }
    };
  };
  h.sandbox.Utilities.formatDate = date => date.getFullYear() === 2026
    ? '2026-' + String(date.getMonth() + 1).padStart(2, '0') : '2026-10';
  const read = h.sandbox.FundService.readTransactionSourcePage;
  h.sandbox.FundService.readTransactionSourcePage = (...args) => { count.scans++; return read(...args); };
  for (const name of ['DIRECT_EDIT_TICK', 'DIRECT_COMPACT_PLAN', 'DIRECT_MONTH_FIRST']) {
    h.props.set('FUND_' + name + '_ENABLED', 'true');
  }
  if (scenario === 'failed') h.failure('transactions:2026-10');
  if (scenario === 'recent-failed') h.failure('transactions:');
  const signal = h.emit();
  const published = () => h.timeline.filter(x => x.generation_id === signal.generationId &&
    x.event_name === 'published' && x.stage.startsWith('fundTransactionsPublish:')).map(x => x.stage);
  return { ...h, count, published };
}

test('direct month priority uses one verified lookup and one date read for repeated edits', () => {
  const h = monthFirstEdit('current');
  assert.deepEqual(h.count, { sheets: 0, lookup: 1, last: 1, ranges: [[24, 2, 1, 1]], reads: 1, scans: 1 });
  assert.deepEqual(h.sleep, [3000]);
  assert.deepEqual(h.published().slice(0, 2), ['fundTransactionsPublish:2026-10:0','fundTransactionsPublish::0']);
  assert(h.props.has('SUPABASE_PENDING_TRANSPORT_REPORT_SYNC_2026'));
  for (let i = 0; i < 15 && h.queue.getPending(h.context); i++) h.tick();
  assert.equal(h.queue.getPending(h.context), null);
  for (const type of ['transactions', 'overview', 'loans']) {
    const rows = h.calls.filter(([k]) => k === type);
    assert.equal(rows.length, 13);
    assert.equal(new Set(rows.map(([,m]) => m)).size, 13);
  }
});
test('month priority refuses a different grid bound to the same tab name', () => {
  const h = monthFirstEdit('moved');
  assert.deepEqual(h.calls, []);
  assert.equal(h.count.reads, 0);
  assert.equal([...h.props.keys()].filter(k => k.startsWith('FUND_REFRESH_EVENT_V1_')).length, 2);
  assert(!h.props.has('SUPABASE_PENDING_TRANSPORT_REPORT_SYNC_2026'));
});
test('month priority keeps deleted rows out of the date read and retains annual refresh', () => {
  const h = monthFirstEdit('deleted');
  assert.equal(h.count.reads, 0);
  assert.equal(h.count.last, 1);
  assert(h.queue.getPending(h.context));
});
test('month priority preserves recent first when two months need coverage', () => {
  const h = monthFirstEdit('old');
  assert.deepEqual(h.published().slice(0, 3), ['fundTransactionsPublish::0','fundTransactionsPublish:2026-10:0','fundTransactionsPublish:2026-09:0']);
});
test('loan grid never gets a transaction-first override or transport work', () => {
  const h = monthFirstEdit('loan');
  assert.equal(h.published()[0], 'fundTransactionsPublish::0');
  assert(!h.props.has('SUPABASE_PENDING_TRANSPORT_REPORT_SYNC_2026'));
});
for (const scenario of ['failed', 'recent-failed']) test('month-first retries exactly the failed destination ' + scenario, () => {
  const h = monthFirstEdit(scenario);
  assert.deepEqual(h.published(), scenario === 'failed' ? [] : ['fundTransactionsPublish:2026-10:0']);
  const lease = JSON.parse(h.props.get(h.context.propertyKey + '_LEASE'));
  assert.deepEqual(lease.item.tasks[0], ['fundTransactionsPublish', scenario === 'failed' ? '2026-10' : '', 0]);
  h.failure('');
  h.advance(60000);
  for (let i = 0; i < 15 && h.queue.getPending(h.context); i++) h.tick();
  assert.equal(h.queue.getPending(h.context), null);
  for (const stage of ['fundTransactionsPublish::0', 'fundTransactionsPublish:2026-10:0']) {
    assert.equal(h.published().filter(x => x === stage).length, 1);
  }
});

for (const scenario of ['first', 'previous', 'off', 'expired', 'report', 'newer', 'abandoned']) {
  test('Fund timer between durable edit and signal publication: ' + scenario, () => {
    const h = directEdit('off', scenario === 'report' ? 'BC_THUCHI' : 'NHAP_THUCHI');
    const signalKey = 'SUPABASE_SHEET_SIGNAL_FUND_2026';
    const prefix = 'FUND_REFRESH_EVENT_V1_2026_';
    const pending = () => [...h.props.keys()].filter(k => k.startsWith(prefix));
    const prior = pending()[0];
    h.props.delete(prior);
    if (scenario !== 'previous') h.props.delete(signalKey);
    h.advance(2000);
    for (const flag of ['EDIT_TICK', 'HANDOFF', 'YIELD', 'SIGNAL_GRACE']) {
      if (flag !== 'SIGNAL_GRACE' || scenario !== 'off') h.props.set('FUND_DIRECT_' + flag + '_ENABLED', 'true');
    }
    const set = h.context.setProperty;
    let tick, retained;
    h.context.setProperty = (key, value) => {
      if (key === signalKey && !tick) {
        if (scenario === 'expired') h.advance(1500);
        if (scenario === 'newer') set(key, JSON.stringify({token:'newer', fundEventRecorded:true, at:h.context.nowMillis()+1}));
        tick = h.tick();
        retained = pending().length;
        if (scenario === 'abandoned') return;
      }
      set(key, value);
    };
    const signal = h.emit();
    const yielding = ['first', 'previous', 'abandoned'].includes(scenario);
    assert.equal(retained, yielding ? 1 : 0);
    assert.equal(Boolean(tick.fundEditHandoff), yielding);
    const count = () => h.timeline.filter(x => x.generation_id === signal.generationId &&
      x.event_name === 'published' && x.stage === 'fundTransactionsPublish:2026-10:0').length;
    assert.equal(count(), yielding && scenario !== 'abandoned' ? 1 : 0);
    h.advance(16000);
    for (let i = 0; i < 18 && (pending().length || h.queue.getPending(h.context)); i++) h.tick();
    assert.equal(pending().length, 0);
    assert.equal(h.queue.getPending(h.context), null);
    assert.equal(count(), 1);
    assert.equal(h.calls.filter(([kind, month]) => kind === 'transactions' && month === '2026-10').length, 1);
  });
}

test('direct edit checks flags together and takes a fresh snapshot before admission', () => {
  const h = directEdit('off');
  h.props.delete('FUND_REFRESH_EVENT_V1_2026_' + h.signal.generationId);
  h.props.set('FUND_DIRECT_EDIT_TICK_ENABLED', ' YeS ');
  const read = h.context.getProperty;
  const snapshot = h.context.getProperties;
  let reads = 0, batches = 0;
  h.context.getProperty = key => {
    if (key === 'FUND_POST_WRITE_TICK_ENABLED') reads++;
    return read(key);
  };
  h.context.getProperties = () => { batches++; return snapshot(); };
  const wait = h.sandbox.Utilities.sleep;
  h.sandbox.Utilities.sleep = ms => {
    assert.equal(reads, 0);
    assert.equal(batches, 1);
    wait(ms);
    h.props.set('WRITE_QUEUE_PAUSED', 'ON');
  };
  const signal = h.emit();
  assert.deepEqual(h.sleep, [3000]);
  assert.equal(h.calls.length, 0);
  assert.ok(h.props.has('FUND_REFRESH_EVENT_V1_2026_' + signal.generationId));
});

for (const kind of ['failed', 'revoked', 'missing', 'valid']) {
  test('direct edit configuration snapshot: ' + kind, () => {
    const h = directEdit('off');
    h.props.set('FUND_DIRECT_EDIT_TICK_ENABLED', 'true');
    const snapshot = h.context.getProperties;
    let reads = 0;
    h.context.getProperties = () => {
      const values = snapshot();
      if (++reads === 1) {
        if (kind === 'failed') throw Error('temporary settings error');
        if (kind === 'revoked') values.FUND_DIRECT_EDIT_TICK_ENABLED = 'off';
        if (kind === 'missing') delete values.FUND_PAYMENT_BRIDGE_ENABLED;
        if (kind === 'valid') values.FUND_PAYMENT_BRIDGE_ENABLED = ' On ';
      }
      return values;
    };
    const signal = h.emit();
    assert.ok(reads > 0);
    assert.equal(h.sleep.length, kind === 'valid' ? 1 : 0);
    assert.equal(h.calls.length > 0, kind === 'valid');
    assert.equal(h.props.has('FUND_REFRESH_EVENT_V1_2026_' + signal.generationId), kind !== 'valid');
  });
}

function coordinatedFund() {
  const h = harness({ events: true, reuse: true, rapid: true, currentMonth: '2026-12' });
  for (const flag of ['FOREGROUND_COHERENCE','OVERVIEW_PAGE_REUSE','TRANSACTION_FAST_PATH'])
    h.props.set('FUND_' + flag + '_ENABLED', 'true');
  const reads = [];
  const read = h.sandbox.FundService.readTransactionSourcePage;
  h.sandbox.FundService.readTransactionSourcePage = (...args) => { reads.push(args[2]); return read(...args); };
  return { ...h, reads };
}

test('Quỹ timer shares one bounded scan, publishes visible month first and keeps history', () => {
  const h = coordinatedFund();
  for (let i = 0; i < 12; i++) if (h.tick().acknowledgement?.acknowledged) break;
  assert.equal(h.reads[0], 5000);
  assert.deepEqual(h.calls.slice(0,4), [['transactions','2026-12'],['transactions',''],['overview','2026-12'],['overview','']]);
  for (const kind of ['transactions','overview','loans']) {
    assert.equal(h.calls.filter(([name]) => name === kind).length, 13);
  }
});

test('Quỹ edit between publications rebuilds recent and month together from the new source', () => {
  const h = coordinatedFund();
  const publish = h.sandbox.FundSyncService.syncFundTransactions;
  let changed = false;
  h.sandbox.FundSyncService.syncFundTransactions = (...args) => {
    const result = publish(...args);
    if (!changed) { changed = true; h.props.set('FUND_DATA_VERSION_V1_2026','new'); }
    return result;
  };
  for (let i = 0; i < 12; i++) if (h.tick().acknowledgement?.acknowledged) break;
  assert.deepEqual(h.calls.slice(0,4), [['transactions','2026-12'],['transactions','2026-12'],['transactions',''],['overview','2026-12']]);
  assert.equal(h.reads.length, 2);
  assert.equal(h.calls.filter(([kind]) => kind === 'overview').length, 13);
});

function drainFundFixture(h) {
  for (let n = 0; n < 35; n++) {
    h.advance(61000);
    if (!h.queue.getPending(h.context) && ![...h.props.keys()].some(k => k.startsWith('FUND_REFRESH_EVENT_V1_'))) break;
    h.tick();
  }
  assert.equal(h.queue.getPending(h.context), null);
  assert.equal([...h.props.keys()].filter(k => k.startsWith('FUND_REFRESH_EVENT_V1_')).length, 0);
  for (const kind of ['transactions','overview','loans']) {
    assert.equal(new Set(h.calls.filter(([name, month]) => name === kind && month).map(([,month]) => month)).size, 12, kind);
  }
}

for (const compact of [false, true]) for (const kind of ['single','paste','overlap','payment']) {
  test('Quỹ coordinated sync recovers at 20 distinct boundaries: ' + kind + ', compact=' + compact, () => {
    const configure = fixture => {
      if (compact) fixture.props.set('FUND_COMPACT_OVERVIEW_CAPTURE_ENABLED', 'true');
    };
    for (let i = 0; i < 20; i++) {
      let h;
      if (kind === 'payment') {
        h = paymentTick('ok', [14, 22, 6][i % 3], 150 + 137 * i, false, true, null, false, configure);
        assert.equal(h.props.has('SUPABASE_PENDING_TRANSPORT_REPORT_SYNC_2026'), i % 3 === 1);
      } else if (kind === 'overlap') {
        h = coordinatedFund();
        configure(h);
        const original = h.queue.saveProgress;
        let saves = 0;
        h.queue.saveProgress = (...args) => {
          const response = original(...args);
          if (++saves === i + 1) {
            h.props.set('FUND_DATA_VERSION_V1_2026', 'new-' + i);
            h.sandbox.FundRefreshEventService.record({id:'edit-' + i,source:'sheet:EDIT',months:['2026-12'],downstream:false},
              {...h.context, year:'2026'});
          }
          return response;
        };
        h.tick();
        assert.ok(saves >= i + 1);
      } else {
        h = directEdit('off');
        configure(h);
        for (const flag of ['FOREGROUND_COHERENCE','DIRECT_EDIT_TICK','DIRECT_COMPACT_PLAN','DIRECT_MONTH_FIRST','DIRECT_HANDOFF','DIRECT_HISTORY_PROGRESS'])
          h.props.set('FUND_' + flag + '_ENABLED', 'true');
        const range = h.sandbox.SpreadsheetApp.openById('qa-direct-edit').getSheets()[0].getRange();
        range.getNumRows = () => kind === 'single' ? 1 : i + 2;
        range.getRow = () => 3 + i;
        range.getValues = () => Array.from({length:range.getNumRows()}, () => [new Date('2026-10-02')]);
        h.advance(i * 125 + 1);
        h.emit();
        assert.ok(h.calls.some(([name, month]) => name === 'transactions' && month === '2026-10'));
      }
      drainFundFixture(h);
    }
  });
}

for (const stop of ['transactions:2026-12','transactions:','overview:2026-12','loans:2026-12']) {
  test('Quỹ resumes after one failed publication and flag rollback at ' + stop, () => {
    const h = coordinatedFund();
    h.failure(stop);
    const r = h.tick();
    assert.equal(r.ok, false);
    assert.ok(h.queue.getPending(h.context));
    h.failure('');
    h.props.set('FUND_FOREGROUND_COHERENCE_ENABLED', 'false');
    drainFundFixture(h);
  });
}

function delayedFundOverview(coordinated, delay) {
  const h = directEdit('off');
  for (const name of ['DIRECT_EDIT_TICK','DIRECT_MONTH_FIRST','DIRECT_COMPACT_PLAN']) h.props.set('FUND_' + name + '_ENABLED', 'true');
  if (coordinated) h.props.set('FUND_FOREGROUND_COHERENCE_ENABLED', 'true');
  const original = h.sandbox.FundService.readOverviewSourcePage;
  let delayed = false;
  h.sandbox.FundService.readOverviewSourcePage = (...args) => {
    if (!delayed && args[1] === 'loans') { delayed = true; h.advance(delay); }
    return original(...args);
  };
  h.emit();
  assert.equal(delayed, true);
  return h;
}

test('Quỹ direct edit can complete foreground after a 21s loan read while the legacy budget stays unchanged', () => {
  const legacy = delayedFundOverview(false, 21000), next = delayedFundOverview(true, 21000);
  assert.equal(legacy.calls.some(([name]) => name === 'overview'), false);
  assert.equal(next.calls.some(([name,month]) => name === 'overview' && month === '2026-10'), true);
  for (const h of [legacy,next]) drainFundFixture(h);
});

test('Quỹ slow-page guard still yields and resumes with no duplicate transaction publication', () => {
  const h = delayedFundOverview(true, 26000);
  assert.equal(h.calls.some(([name]) => name === 'overview'), false);
  drainFundFixture(h);
  assert.equal(h.calls.filter(([name,month]) => name === 'transactions' && month === '2026-10').length, 1);
});

test('Quỹ verified payment resumes a yielded financial background plan without waiting for the next timer', () => {
  const h = paymentTick('rapid',14,2200,true,true,{});
  assert.ok(h.calls.some(([kind,month])=>kind==='overview' && month==='2026-12'));
  const lease = JSON.parse(h.props.get(h.context.propertyKey+'_LEASE'));
  assert.equal(lease.item.priorityRestarts,3);
  assert.match(lease.item.generationId,/^payment_/);
  assert.ok(lease.item.priorityMonths.includes('2026-11'));
  drainFundFixture(h);
});

for (const [reason,prior] of Object.entries({
  disabled:{}, active:{hold:60000}, retry:{attempts:1}, admin:{sources:['manual']},
  foreground:{background:false}, exhausted:{priorityRestarts:3}, partial:{full:false,months:['2026-11']}
})) test('Quỹ payment leaves existing work alone on '+reason, () => {
  const h = paymentTick('rapid',14,2200,true,reason!=='disabled',prior);
  assert.equal(h.calls.length,0);
  assert.equal(JSON.parse(h.props.get(h.context.propertyKey+'_LEASE')).item.generationId,'old');
  assert.match(JSON.parse(h.props.get(h.context.propertyKey)).generationId,/^payment_/);
});

test('Quỹ background after newer edit reads bounded transaction pages and preserves the annual scope', () => {
  const h = paymentTick('rapid',14,2200,true,true);
  const property = h.context.propertyKey + '_LEASE';
  assert.equal(JSON.parse(h.props.get(property)).item.background,true);
  h.props.set('FUND_DATA_VERSION_V1_2026','after-payment');
  const reads = [], mapped = [];
  const service = h.sandbox.FundService;
  const read = service.readTransactionSourcePage;
  service.readTransactionSourcePage = (...args) => {
    reads.push(args.slice(1,3));
    return { ...read(...args), startRow:args[1], lastRow:5010, nextRow:args[1]===2?5002:0 };
  };
  service.getOverviewTransactionsFromPage = page => { mapped.push(page.startRow); return []; };
  h.sourceReads.length = 0;
  drainFundFixture(h);
  assert.equal(h.sourceReads.includes('transactions'),false);
  assert.deepEqual(reads.slice(0,2),[[2,5000],[5002,5000]]);
  assert.deepEqual(mapped.slice(0,2),[2,5002]);
});

test('verified payment on third restart earns another turn by publishing a rotating history month', () => {
  for (const [lastHistoryMonth, expected] of [['2026-10','2026-09'],['2026-09','2026-08']]) {
    const h = paymentTick('rapid',14,2200,true,true,{lastHistoryMonth},true);
    const lease = JSON.parse(h.props.get(h.context.propertyKey + '_LEASE'));
    assert.equal(lease.item.priorityRestarts,0);
    assert.equal(lease.item.lastHistoryMonth,expected);
    assert.ok(lease.item.advancedHistoryVersion);
    assert.equal(h.calls.filter(([kind,m]) => kind==='transactions' && m===expected).length,1);
    drainFundFixture(h);
    assert.equal(h.calls.filter(([kind,m]) => kind==='transactions' && m===expected).length,1);
  }
});

for (const task of ['fundOverview','fundLoans','background']) {
  test('verified payment can replace a yielded financial ' + task + ' without dropping the full year', () => {
    const h = paymentTick('rapid',14,2200,true,true,{background:false, tasks:[[task,'2026-11']]},true);
    assert.ok(h.calls.some(([kind,m])=>kind==='overview' && m==='2026-12'));
    drainFundFixture(h);
  });
}

for (const prior of [{attempts:1},{sources:['manual']},{hold:60000},{priorityRestarts:3},{full:false}]) {
  test('verified payment respects yielded overview guard ' + JSON.stringify(prior), () => {
    const h = paymentTick('rapid',14,2200,true,true,{background:false, tasks:[['fundOverview','2026-11']],...prior},true);
    assert.equal(h.calls.length,0);
    assert.equal(JSON.parse(h.props.get(h.context.propertyKey+'_LEASE')).item.generationId,'old');
  });
}

for (const progress of [false,true]) {
  test('third payment followed by a Sheet edit honors the history credit, enabled=' + progress, () => {
    const h = paymentTick('rapid',14,2200,true,true,{},progress);
    const count = h.calls.length;
    const sheet = { getName:()=> 'NHAP_THUCHI', getSheetId:()=>8, getLastRow:()=>90, getRange:()=>range };
    const range = { getGridId:()=>8, getSheet:()=>sheet, getColumn:()=>6, getNumColumns:()=>1, getNumRows:()=>1,
      getRow:()=>24, getValues:()=>[[new Date('2026-10-02')]] };
    const book = { getId:()=> 'qa-payment-workbook', getSheets:()=>[sheet], getSheetByName:()=>sheet };
    h.sandbox.SpreadsheetApp = { openById:id=>{assert.equal(id,book.getId());return book;} };
    h.sandbox.Utilities.sleep = ms=>h.advance(ms);
    h.props.set('FUND_DIRECT_EDIT_TICK_ENABLED','true');
    h.advance(3000);
    const signal = h.service.handleFundSheetEdit({triggerUid:'qa',source:book,range,value:'190'});
    assert.equal(signal.signaled,true);
    const published = h.calls.slice(count).some(([kind,m])=>kind==='overview' && m==='2026-10');
    assert.equal(published,progress);
    drainFundFixture(h);
  });
}

for (const fault of ['failed','raced']) {
  test('third payment requires confirmed progress after historical publication ' + fault, () => {
    const attempts=[];
    const h=paymentTick('rapid',14,2200,true,true,{},true,fixture=>{
      const service=fixture.sandbox.FundSyncService;
      const publish=service.syncFundTransactions;
      service.syncFundTransactions=(year,options,ctx)=>{
        if (options.month!=='2026-09') return publish(year,options,ctx);
        const item=JSON.parse(fixture.props.get(fixture.context.propertyKey+'_LEASE')).item;
        attempts.push([item.priorityRestarts,item.advancedHistoryVersion,item.fundPlanSource]);
        if (attempts.length>1) return publish(year,options,ctx);
        if(fault==='failed') throw Error('interrupted publication');
        const result=publish(year,options,ctx);
        fixture.props.set('FUND_DATA_VERSION_V1_2026','newer');
        return result;
      };
    });
    const saved=JSON.parse(h.props.get(h.context.propertyKey+'_LEASE')).item;
    assert.deepEqual(attempts[0].slice(0,2),[3,undefined]);
    if (fault==='failed') {
      assert.equal(saved.priorityRestarts,3);
      assert.equal(saved.advancedHistoryVersion,undefined);
    } else {
      // The coordinated worker may immediately replan and publish again.
      // Only that second, matching write can reset the counter.
      assert.equal(attempts.length,2);
      assert.deepEqual(attempts[1].slice(0,2),[3,undefined]);
      assert.notEqual(attempts[0][2],attempts[1][2]);
      assert.equal(saved.priorityRestarts,0);
      assert.equal(saved.advancedHistoryVersion,attempts[1][2]);
    }
    drainFundFixture(h);
    assert.equal(h.calls.filter(([kind,m])=>kind==='transactions' && m==='2026-09').length,fault==='failed'?1:2);
  });
}

for (const enabled of [false, true]) {
  test('coordinated overview uses bounded capture only when enabled=' + enabled, () => {
    const h = coordinatedFund();
    if (enabled) h.props.set('FUND_COMPACT_OVERVIEW_CAPTURE_ENABLED', 'true');
    const stages = h.tick().stages.filter(s => s.startsWith('fundCapture:'));
    assert.equal(stages.length, enabled ? 1 : 3);
    assert.deepEqual(h.sourceReads, ['loans','settings']);
    drainFundFixture(h);
  });
}

test('compact overview yields after a slow loan read then continues with settings without scanning again', () => {
  const h = coordinatedFund();
  h.props.set('FUND_COMPACT_OVERVIEW_CAPTURE_ENABLED', 'true');
  const read = h.sandbox.FundService.readOverviewSourcePage;
  h.sandbox.FundService.readOverviewSourcePage = (...args) => {
    const page = read(...args);
    if (args[1] === 'loans') h.advance(26000);
    return page;
  };
  h.tick();
  assert.deepEqual(h.sourceReads, ['loans']);
  assert.equal(h.calls.some(([kind])=>kind==='overview'), false);
  drainFundFixture(h);
  assert.deepEqual(h.sourceReads, ['loans','settings']);
  assert.equal(h.reads.length, 1);
});

test('compact overview replans on a change during loan read before publishing any stale total', () => {
  const h = coordinatedFund();
  h.props.set('FUND_COMPACT_OVERVIEW_CAPTURE_ENABLED', 'true');
  const read = h.sandbox.FundService.readOverviewSourcePage;
  let changed = false;
  h.sandbox.FundService.readOverviewSourcePage = (...args) => {
    const page = read(...args);
    if (!changed && args[1] === 'loans') {
      changed = true;
      h.props.set('FUND_DATA_VERSION_V1_2026','edited');
    }
    return page;
  };
  h.tick();
  drainFundFixture(h);
  assert.equal(h.reads.length, 2);
  assert.deepEqual(h.sourceReads, ['loans','loans','settings']);
  assert.deepEqual(h.calls.slice(0,5).map(x=>x[0]), ['transactions','transactions','transactions','transactions','overview']);
});
