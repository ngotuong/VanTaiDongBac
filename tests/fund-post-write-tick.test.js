const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');

function setup({flag=true, onWait, fail=false, busy=false, writeMs=0}={}) {
  const code = fs.readFileSync('SupabaseService.gs','utf8');
  let ms=100000, locked=false;
  const p = new Map([['FUND_REFRESH_EVENTS_ENABLED','true'],['FUND_COMMITTED_FAST_ADMISSION_ENABLED','true']]);
  if(flag)p.set('FUND_POST_WRITE_TICK_ENABLED','true');
  const trace=[], log=[], result={ok:true,processed:1}, source={ok:true};
  class Clock extends Date { constructor(...args){super(...(args.length?args:[ms]));} static now(){return ms;} }
  const props={getProperty:k=>p.get(k),setProperty:(k,v)=>p.set(k,v),deleteProperty:k=>p.delete(k),getProperties:()=>Object.fromEntries(p)};
  const sandbox=vm.createContext({
    Date:Clock, console:{log:s=>log.push(s)},PropertiesService:{getScriptProperties:()=>props},
    Utilities:{sleep:n=>{assert(!locked);trace.push(n);ms+=n;onWait?.(api);},getUuid:crypto.randomUUID},
    LockService:{getScriptLock:()=>({tryLock(){if(locked||busy)return false;return locked=true;},releaseLock(){locked=false;}})},
    SupabaseSyncStatusRepository:{},WriteJobWorker:{process(){trace.push('writer');ms+=writeMs;return result;}},
    writeJobWorkerContext_:()=>({}), activeWorkbookYear_:()=> '2026',yearPropertyKey_:k=>k+'_2026',
    REALTIME_TICK_RUNNING_CACHE_KEY:'RUN', REALTIME_TICK_RUNNING_TTL_SECONDS:420, REPORT_CACHE_E1_PARITY_RUNNING_PROP:'parity',
    REALTIME_STAGE_START_MIN_BUDGET_MS:20000, isTransientGoogleError_:()=>false,
    drainSheetChangeSignals_:()=>{}, sha256Hex_:String,
    fundRefreshQueueContext_:()=>({...props,propertyKey:'queue',nowMillis:()=>ms,nowISOString:()=>new Date(ms).toISOString(),withLock:fn=>fn(),normalizeYearMonthKey:String,debounceMs:15000}),
    enqueueRefreshWithFallback_:(opts,q)=>({...sandbox.ManualReportRefreshQueueService.enqueue(opts,q),queued:true}),
    runPendingFundSync_(item,budget,deadline,q){
      trace.push('turn');assert(!locked);assert.equal(deadline,Math.min(ms+40000,145000));assert.equal(budget,deadline-ms);
      if(fail){sandbox.ManualReportRefreshQueueService.requeue(item,q);throw Error('cache');}
      sandbox.ManualReportRefreshQueueService.acknowledge(item,q);return source;
    }
  });
  for(const file of ['ManualReportRefreshQueueService','FundRefreshEventService'])vm.runInContext(fs.readFileSync(file+'.gs','utf8'),sandbox);
  for(const name of ['fundEventContext_','fundPaymentSnapshot_','readBooleanProperty_','guardedRealtimeTick_','tryCommittedFundTick_','processWriteJobs']){
    const start=code.indexOf('  function '+name+'(');assert(start>=0);
    vm.runInContext(code.slice(start,code.indexOf('\n  }',start)+4),sandbox);
  }
  vm.runInContext(code.match(/  function fundRefreshEventsEnabled_\(\).*$/m)[0],sandbox);
  const events=sandbox.FundRefreshEventService,ctx=sandbox.fundEventContext_(),queue=sandbox.ManualReportRefreshQueueService,q=sandbox.fundRefreshQueueContext_();
  const api={p,trace,result,log,queue,q,advance:n=>ms+=n,
    record:(source,extra={})=>events.record({source,downstream:false,months:['2026-12'],...extra},ctx),
    drain:()=>events.drain(ctx),run:()=>assert.equal(sandbox.processWriteJobs(2),result)};
  return api;
}
test('Fund5: background worker takes only a due confirmed generation outside locks',()=>{
  for(const name of ['web:fund-write','job:updateFundTransaction']){
    const h=setup();h.record(name);h.drain();h.advance(1000);h.run();h.run();
    assert.deepEqual(h.trace,['writer',2000,'turn','writer']);assert.equal(h.p.has('RUN_2026'),false);
    assert.equal(h.queue.getPending(h.q),null);
  }
});
test('Fund5: disabled, catalog, sheet, mixed and busy remain with ordinary scheduler',()=>{
  for(const mode of ['disabled','catalog','sheet','mixed','busy','unacked','failed']){
    const h=setup({flag:mode!=='disabled',busy:mode==='busy'});
    h.record(mode==='sheet'?'sheet:EDIT':'web:fund-write',mode==='catalog'?{kind:'catalog'}:{});
    if(mode==='mixed')h.record('sheet:EDIT');h.drain();
    if(mode==='unacked')h.record('sheet:EDIT');
    if(mode==='failed')h.result.ok=false;
    h.run();assert(!h.trace.includes('turn'));assert(h.queue.getPending(h.q));
  }
});
test('Fund5: late generation, active lease and same-batch Sheet arrivals fence a stale wakeup',()=>{
  for(const mode of ['late','owner','sheet']){
    const h=setup({onWait:x=>{
      if(mode==='owner'){assert(x.queue.claimDue(x.q).due);return;}
      x.record(mode==='sheet'?'sheet:EDIT':'job:addFundLoan');x.drain();x.advance(16000);
    }});
    h.record('web:fund-write');h.drain();h.run();assert(!h.trace.includes('turn'));assert(h.queue.getPending(h.q));
  }
});
test('Fund5: cache failure preserves successful write response and retry quiet time',()=>{
  const h=setup({fail:true});h.record('job:addFundTransactions');h.drain();h.run();
  assert.deepEqual(h.trace,['writer',3000,'turn']);assert(h.log.includes('fund_post_write_tick_deferred'));
  assert.equal(h.queue.getPending(h.q).waitMs,30000);h.advance(30000);h.run();
  assert.equal(h.trace.filter(x=>x==='turn').length,1);assert(h.queue.claimDue(h.q).due);
});
test('Fund5: preserve proxy margin, relinquish slow and disabled follow-ups',()=>{
  for(const writeMs of [10000,16000]){
    const h=setup({writeMs});h.record('web:fund-write');h.drain();h.run();
    assert.equal(h.trace.includes('turn'),writeMs===10000);
    assert.equal(!!h.queue.getPending(h.q),writeMs===16000);
  }
  for(const key of ['WRITE_QUEUE_PAUSED','FUND_POST_WRITE_TICK_ENABLED','FUND_REFRESH_EVENTS_ENABLED','FUND_COMMITTED_FAST_ADMISSION_ENABLED']){
    const h=setup({onWait:x=>x.p.set(key,key==='WRITE_QUEUE_PAUSED'?'true':'false')});
    h.record('web:fund-write');h.drain();h.run();
    assert(!h.trace.includes('turn'));assert(h.queue.claimDue(h.q).due);
  }
});
test('Fund5: leave parity and active timer leases intact',()=>{
  for(const [key,value] of [['parity','true'],['RUN_2026',JSON.stringify({expiresAt:200000,token:'owned'})]]){
    const h=setup();h.p.set(key,value);h.record('job:addFundTransactions');h.drain();h.run();
    assert(!h.trace.includes('turn'));assert.equal(h.p.get(key),value);assert(h.queue.claimDue(h.q).due);
  }
});
