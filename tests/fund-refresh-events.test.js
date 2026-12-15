const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');

function harness() {
  const sandbox = vm.createContext({});
  for (const file of ['FundRefreshEventService.gs','SheetChangeSignalService.gs','FundJobHandler.gs','PublicApi.gs']) vm.runInContext(fs.readFileSync(file,'utf8'), sandbox);
  const values = {}, fund = [], downstream = [];
  const context = {year:'2026', uuid:()=>crypto.randomUUID(), nowMillis:()=>100000,
    hash:s=>crypto.createHash('sha256').update(s).digest('hex'),
    getProperty:k=>values[k] || null, getProperties:()=>({...values}),
    setProperty:(k,v)=>{values[k]=v;}, deleteProperty:k=>{delete values[k];},
    enqueueFund:o=>{fund.push(o);return {queued:true};},
    enqueueDownstream:o=>{downstream.push(o);return {queued:true};}};
  return {sandbox, service:sandbox.FundRefreshEventService, values, context, fund, downstream};
}

test('Fund outbox preserves 120 scopes beyond legacy50 and isolates year/financial payload',()=>{
  const h=harness();
  for(let i=0;i<120;i++) h.service.record({id:'edit-'+i,gridId:0,startRow:i+2,numRows:1,months:['2026-11','2025-01'],amount:999,content:'PRIVATE'},h.context);
  assert.equal(h.service.entries(h.context).length,120);
  assert.equal(JSON.stringify(h.values).includes('PRIVATE'),false);
  assert.equal(JSON.stringify(h.values).includes('999'),false);
  assert.equal(h.service.entries({...h.context,year:'2027'}).length,0);
  assert.deepEqual(JSON.parse(JSON.stringify(h.service.entries(h.context)[0].event.months)),['2026-11']);
  assert.equal(h.service.drain(h.context).admitted,100);
  assert.equal(h.service.drain(h.context).admitted,20);
  assert.equal(h.service.entries(h.context).length,0);
  assert.equal(h.fund.every(o=>o.full&&o.includeAll),true);
});

test('Fund outbox rejects immutable ID reuse and malformed/foreign entries',()=>{
  const h=harness(); h.service.record({id:'same',months:['2026-11']},h.context);
  assert.throws(()=>h.service.record({id:'same',months:['2026-10']},h.context),/identity conflict/);
  h.values.FUND_REFRESH_EVENT_V1_2026_broken='bad';
  assert.throws(()=>h.service.drain(h.context),/Malformed/);
  assert.equal(h.fund.length,0);
});

for(const stage of ['fund','downstream','ack']) test('cache-only retry survives failure at '+stage,()=>{
  const h=harness(); let writes=0;
  const request=()=>{const result=h.service.record({id:'committed',months:['2026-10','2026-11']},h.context);try{h.service.drain(h.context);}catch{}return {...result,deferred:true};};
  if(stage==='fund')h.context.enqueueFund=()=>({deferred:true});
  if(stage==='downstream')h.context.enqueueDownstream=()=>{throw Error('HTTP503');};
  if(stage==='ack')h.context.deleteProperty=()=>{throw Error('crash before ACK');};
  const ctx={assertWorkbook(){},addFundTransactions(){writes++;return {ok:true,inserted:1};},requestFundRefreshAfterWrite:request};
  const result=h.sandbox.FundJobHandler.execute({action:'addFundTransactions',payload:{year:'2026',transactions:[{amount:1}]}},ctx);
  assert.equal(result.ok,true);assert.equal(writes,1);assert.equal(h.service.entries(h.context).length,1);
  h.context.enqueueFund=o=>{h.fund.push(o);return {queued:true};};
  h.context.enqueueDownstream=o=>{h.downstream.push(o);return {queued:true};};
  h.context.deleteProperty=k=>{delete h.values[k];};
  assert.equal(h.service.drain(h.context).admitted,1);
  assert.equal(writes,1,'cache retry never calls source mutation');
  assert.equal(h.service.drain(h.context).admitted,0,'crash after ACK cannot recreate source work');
});

test('event arriving during consumer admission is never ACKed by earlier snapshot',()=>{
  const h=harness(); h.service.record({id:'first'},h.context);
  h.context.enqueueFund=()=>{h.service.record({id:'later',months:['2026-09']},h.context);return {queued:true};};
  assert.equal(h.service.drain(h.context).admitted,1);
  assert.equal(h.service.entries(h.context)[0].event.id,'later');
});

test('producer metadata failure retains conservative legacy signal and reports failure',()=>{
  const h=harness();h.values.SUPABASE_SHEET_TRIGGER_BINDINGS_V1=JSON.stringify({u:{handler:'handleFundSheetEdit',spreadsheetId:'qa'}});
  const ctx={...h.context,createUuid:()=>crypto.randomUUID(),recordDurableEvent(){throw Error('outbox unavailable');}};
  assert.throws(()=>h.sandbox.SheetChangeSignalService.record({triggerUid:'u'},'fund','handleFundSheetEdit','qa',ctx),/outbox unavailable/);
  assert.ok(h.values.SUPABASE_SHEET_SIGNAL_FUND_2026);
  assert.equal(JSON.parse(h.values.SUPABASE_SHEET_SIGNAL_FUND_2026).fundEventRecorded,undefined);
});

test('source coherence stamp changes before and remains changed after admission',()=>{
  const h=harness(), empty=h.service.stamp(h.context);
  h.service.record({id:'first'},h.context); const pending=h.service.stamp(h.context);
  assert.notEqual(pending,empty); h.service.drain(h.context);
  assert.notEqual(h.service.stamp(h.context),empty);
  const admitted=h.service.stamp(h.context);h.service.record({id:'second'},h.context);
  assert.notEqual(h.service.stamp(h.context),admitted);
});

test('direct Fund facade emits event after success only; metadata outage does not replay source',()=>{
  const h=harness(), order=[];
  h.sandbox.SupabaseService={requestFundRefreshAfterWrite(){order.push('event');return {recorded:true};}};
  assert.equal(h.sandbox.withFundSync_('2026',{},()=>{order.push('source');return {ok:true};}).supabaseSync.recorded,true);
  assert.deepEqual(order,['source','event']);order.length=0;
  assert.equal(h.sandbox.withFundSync_('2026',{},()=>({ok:false})).ok,false);assert.equal(order.length,0);
  assert.throws(()=>h.sandbox.withFundSync_('2026',{},()=>{throw Error('write failed');}),/write failed/);
  let writes=0;h.sandbox.SupabaseService.requestFundRefreshAfterWrite=()=>{throw Error('properties down');};
  const result=h.sandbox.withFundSync_('2026',{},()=>{writes++;return {ok:true};});
  assert.equal(writes,1);assert.equal(result.ok,true);assert.equal(result.supabaseSync.sourceCommitted,true);assert.equal(result.supabaseSync.ok,false);
});

test('interleaved sheet producers keep immutable events despite overwritten legacy signal',()=>{
  const h=harness(); let count=0, interleave=false;
  h.values.SUPABASE_SHEET_TRIGGER_BINDINGS_V1=JSON.stringify({u:{handler:'handleFundSheetEdit',spreadsheetId:'qa'}});
  const ctx={...h.context,createUuid:()=>`producer-${++count}`,recordDurableEvent:e=>h.service.record({...e,months:[e.oldValue]},h.context)};
  const range=row=>({getGridId:()=>1,getRow:()=>row,getNumRows:()=>1,getColumn:()=>2});
  ctx.setProperty=(k,v)=>{if(k==='SUPABASE_SHEET_SIGNAL_FUND_2026'&&!interleave){interleave=true;h.sandbox.SheetChangeSignalService.record({triggerUid:'u',range:range(3),oldValue:'2026-10'},'fund','handleFundSheetEdit','qa',ctx);}h.values[k]=v;};
  h.sandbox.SheetChangeSignalService.record({triggerUid:'u',range:range(2),oldValue:'2026-11'},'fund','handleFundSheetEdit','qa',ctx);
  assert.equal(h.service.entries(h.context).length,2);
  assert.equal(JSON.parse(h.values.SUPABASE_SHEET_SIGNAL_FUND_2026).scopes.length,1,'negative control: legacy RMW loses one scope');
  h.service.drain(h.context);
  assert.deepEqual(JSON.parse(JSON.stringify(h.fund[0].months)),['2026-10','2026-11']);
});

test('loan priority requires a positively identified loan-only event set', () => {
  for (const [grids, expected] of [[[7],true], [[7,8],false], [[8,7],false], [[9],false]]) {
    const h = harness();
    h.context.isLoanGrid = event => event.gridId === 7;
    h.context.needsDownstream = event => event.gridId === 8;
    for (const gridId of grids) h.service.record({source:'sheet:EDIT',gridId,startRow:22,numRows:2},h.context);
    assert.equal(h.service.drain(h.context).admitted,grids.length);
    assert.equal(Boolean(h.fund[0].loansOnly),expected);
    assert.equal(h.downstream.length,grids.includes(8)?1:0);
  }
});

test('merging a non-loan event cancels priority in either order and after yielding', () => {
  for (const yielded of [true,false]) for (const pair of [[true,false],[false,true],[true,true]]) {
    const h = harness();
    vm.runInContext(fs.readFileSync('ManualReportRefreshQueueService.gs','utf8'),h.sandbox);
    const q = h.sandbox.ManualReportRefreshQueueService;
    const ctx = {...h.context,withLock:fn=>fn(),propertyKey:'qa',nowISOString:()=>new Date(100000).toISOString(),normalizeYearMonthKey:String};
    const add = loansOnly => q.enqueue({source:'signal:fund-event:data',loansOnly,full:true,delayMs:0},ctx);
    add(pair[0]);
    if (yielded) {
      const {item} = q.claimDue(ctx);
      item.tasks = [['fundTransactionsScan','',2]];
      q.saveProgress(item,ctx,0);
    }
    add(pair[1]);
    const item = q.claimDue(ctx).item;
    assert.equal(Boolean(item.loansOnly),pair.every(Boolean));
    assert.equal(item.priorityRestarts||0,yielded?1:0);
  }
});
