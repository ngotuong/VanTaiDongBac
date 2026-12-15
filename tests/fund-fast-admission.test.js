const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');

function fixture(enabled) {
  let clock = 100000;
  const values = new Map();
  if (enabled !== undefined) values.set('FUND_COMMITTED_FAST_ADMISSION_ENABLED', String(enabled));
  const queue = {
    year:'2026', propertyKey:'QA', debounceMs:15000, nowMillis:()=>clock,
    nowISOString:()=>new Date(clock).toISOString(), normalizeYearMonthKey:x=>x, withLock:fn=>fn(),
    getProperty:k=>values.get(k), getProperties:()=>Object.fromEntries(values),
    setProperty:(k,v)=>values.set(k,v), deleteProperty:k=>values.delete(k)
  };
  const sandbox = vm.createContext({
    PropertiesService:{getScriptProperties:()=>queue}, activeWorkbookYear_:()=>queue.year,
    Utilities:{getUuid:crypto.randomUUID}, sha256Hex_:v=>crypto.createHash('sha256').update(v).digest('hex'),
    fundRefreshQueueContext_:()=>({...queue}), enqueueRefreshWithFallback_:(opts,ctx)=>{
      assert.equal(ctx.propertyKey,'QA');
      return {...sandbox.ManualReportRefreshQueueService.enqueue(opts,ctx),queued:true};
    },
    enqueueManualReportRefresh_:opts=>{assert.equal(opts.delayMs,30000);return {queued:true};},
    FUND_TO_TRANSPORT_DELAY_MS:30000
  });
  for (const f of ['FundRefreshEventService.gs','ManualReportRefreshQueueService.gs']) vm.runInContext(fs.readFileSync(f,'utf8'),sandbox);
  const source = fs.readFileSync('SupabaseService.gs','utf8');
  for (const name of ['fundEventContext_', 'fundPaymentSnapshot_', 'readBooleanProperty_']) {
    const start = source.indexOf('  function '+name+'(');
    assert.ok(start>0);
    vm.runInContext(source.slice(start, source.indexOf('\n  }', start)+4),sandbox);
  }
  const context = sandbox.fundEventContext_();
  context.nowMillis = queue.nowMillis;
  const events = sandbox.FundRefreshEventService;
  return {
    sandbox,context,events,ack:item=>sandbox.ManualReportRefreshQueueService.acknowledge(item,queue),
    record:(source,extra={})=>events.record({source,months:['2026-12'],...extra},context),
    drain:()=>events.drain(context), tick:ms=>{clock+=ms;},
    claim:()=>sandbox.ManualReportRefreshQueueService.claimDue(queue),
    retry:item=>sandbox.ManualReportRefreshQueueService.requeue(item,queue)
  };
}

test('Fund4.2: fast admission is opt-in for verified web and job data only',()=>{
  for (const [source,flag,expected,extra] of [
    ['web:fund-write',undefined,15000],['web:fund-write',false,15000],
    ['web:fund-write',true,3000],['job:updateFundTransaction',true,3000],
    ['job:addFundLoan',true,3000],['job:unknown',true,15000],['sheet:EDIT',true,15000],
    ['web:fund-write',true,15000,{kind:'catalog'}]
  ]) {
    const h=fixture(flag);
    h.record(source,extra);assert.equal(h.drain().admitted,1);
    assert.equal(h.claim().waitMs,expected,source);
    h.tick(expected-1);assert.equal(h.claim().due,false);
    h.tick(1);assert.equal(h.claim().due,true);
    assert.equal(h.claim().leased,true);
  }
});

test('Fund4.2: mixed, partial and overlapping Sheet work preserve quiet time',()=>{
  const h=fixture(true);
  h.record('web:fund-write');h.record('sheet:EDIT');h.drain();
  h.tick(2000);h.record('job:addFundTransactions');h.drain();
  assert.equal(h.claim().waitMs,13000);
  const burst=fixture(true);
  for(let i=0;i<101;i++)burst.record('web:fund-write');
  assert.equal(burst.drain().admitted,100);assert.equal(burst.claim().waitMs,15000);
  assert.equal(burst.drain().admitted,1);assert.equal(burst.claim().waitMs,15000);
});

test('Fund4.2: late admission starts from commit, never shortens a retry deadline',()=>{
  const h=fixture(true);
  h.record('job:addFundLoanPayment');h.tick(5000);h.drain();
  const claim=h.claim();assert.equal(claim.due,true);h.retry(claim.item);
  h.tick(2000);h.record('web:fund-write');h.drain();
  assert.equal(h.claim().waitMs,28000);
});

test('Fund4.2: deterministic minute timer simulation changes 12 out of 60 phases',()=>{
  const elapsed = flag=>Array.from({length:60},(_,seconds)=>{
    const h=fixture(flag);h.record('job:updateFundTransaction');h.drain();h.tick(seconds*1000);
    if (h.claim().due) return seconds;
    h.tick(60000);assert.equal(h.claim().due,true);return seconds+60;
  });
  const old=elapsed(false),fast=elapsed(true);
  assert.equal(old.filter((t,i)=>t>fast[i]).length,12);
  assert.equal(old.reduce((sum,t,i)=>sum+t-fast[i],0)/60,12);
});

function paymentFixture() {
  const h = fixture(true);
  h.sandbox.SpreadsheetApp={openById:()=>({getSheetByName:()=>({getName:()=>"BC_VAY"})})};
  h.sandbox.activeFundSpreadsheetId_=()=>"qa";
  h.sandbox.buildSignalSheetNameMap_=()=>({7:"BC_VAY"});
  const book = 'synthetic-payment-book-2026';
  const properties = new Map();
  const lib = vm.createContext({
    Date: {now: h.context.nowMillis}, Utilities: {getUuid:crypto.randomUUID,
      DigestAlgorithm:{},Charset:{},computeDigest:(_,s)=>crypto.createHash('sha256').update(s).digest(),
      base64EncodeWebSafe:b=>b.toString('base64url')},
    LockService: {getScriptLock:()=>({tryLock:()=>true,releaseLock(){}})},
    PropertiesService: {getScriptProperties:()=>({
      getProperty:k=>properties.get(k),setProperty:(k,v)=>properties.set(k,v)
    })}
  });
  vm.runInContext(fs.readFileSync('scripts/fund-write-gate/Code.js','utf8'),lib);
  h.context.payments = () => ({book,state:lib.paymentState(book)});
  function prepare(cell='7:10:14',month='2026-12') {
    const token=lib.acquire(100),id=crypto.randomUUID();
    lib.preparePayment(book,id,month,cell);
    return ()=>{lib.confirmPayment(id);lib.release(token);};
  }
  return {...h,book,lib,prepare,stamp:()=>h.events.stamp(h.context),
    edit:(cell='7:10:14')=>h.record('sheet:EDIT',{gridId:7,startRow:10,numRows:1,cell})};
}

test('bound payment accelerates only a matching single-cell edit after verification',()=>{
  for (const [cell,wait] of [['7:10:14',3000],['7:10:6',15000],['8:10:14',15000],['7:11:14',15000],['',15000]]) {
    const h=paymentFixture();
    h.edit(cell);
    const before=h.stamp(),finish=h.prepare();
    assert.throws(h.stamp,e=>e.refreshDeferred===true);
    h.tick(2000);finish();
    assert.notEqual(h.stamp(),before);
    assert.equal(h.drain().admitted,2);
    assert.equal(h.claim().waitMs,wait);
    assert.equal(h.drain().admitted,0);
  }
});

for (const delay of [15001,22000,45000]) test('payment committed at '+delay+' ms after early capture schedules fresh work',()=>{
  const h=paymentFixture();
  h.edit(); h.drain(); h.tick(15000);
  const early=h.claim();
  assert(early.due);
  const stale=h.stamp();
  h.ack(early.item);
  h.tick(delay-15000);
  h.prepare()();
  assert.notEqual(h.stamp(),stale);
  assert.equal(h.drain().admitted,1);
  assert.equal(h.claim().waitMs,3000);
  h.tick(3000);
  const next=h.claim();
  assert(next.due);
  assert.deepEqual([...next.item.priorityMonths],['2026-12']);
  h.ack(next.item);
  assert.equal(h.drain().admitted,0);
  assert(!h.claim().due);
});

test('two months and both payment domains survive coalescing and a lost cursor ACK',()=>{
  const h=paymentFixture();
  h.prepare('8:19:22','2026-01')(); h.prepare('8:20:22','2026-01')();
  h.prepare('9:4:6','2026-01')(); h.prepare()();
  let downstream=0;
  h.context.enqueueDownstream=()=>{downstream++;return {queued:true};};
  const set=h.context.setProperty;
  h.context.setProperty=(key,value)=>{
    if(key.includes('PAYMENT_CURSOR'))throw Error('cursor');
    set(key,value);
  };
  assert.throws(h.drain,/cursor/);
  assert.equal(h.events.entries(h.context).length,3);
  h.context.setProperty=set;
  assert.equal(h.drain().admitted,3);assert.equal(downstream,1);
  assert.equal(h.drain().admitted,0);
  h.tick(3000);
  assert.deepEqual([...h.claim().item.priorityMonths],['2026-01','2026-12']);
});

test('new receipt arriving during queue admission remains visible next drain',()=>{
  const h=paymentFixture();
  h.prepare()();
  const enqueue=h.context.enqueueFund;
  h.context.enqueueFund=(o,f)=>{h.prepare()();return enqueue(o,f);};
  assert.equal(h.drain().admitted,1);
  h.context.enqueueFund=enqueue;
  assert.equal(h.drain().admitted,1);
  assert.equal(h.drain().admitted,0);
});

test('unverified request is fenced across executions and never crosses books or years',()=>{
  const h=paymentFixture(),id=crypto.randomUUID();
  assert.throws(()=>h.lib.preparePayment(h.book,id,'2026-12','7:10:14'),/OWNER/);
  const token=h.lib.acquire(100);
  h.lib.preparePayment(h.book,id,'2026-12','7:10:14');
  assert.throws(()=>h.lib.confirmPayment(crypto.randomUUID()),/OWNER/);
  h.lib.release(token);
  assert.equal(h.drain().admitted,0);
  assert.throws(h.stamp,/UNVERIFIED/);
  assert(!JSON.stringify(h.lib.paymentState(h.book)).includes(id));
  h.lib.acquire(100);
  assert.equal(h.lib.preparePayment(h.book,crypto.randomUUID(),'2026-12','7:10:14'),false);
  assert.equal(h.lib.paymentState(h.book+'b').pending,undefined);
  h.context.year='2027';
  assert.throws(h.drain,/YEAR/);
});

test('a single confirmation cannot accelerate repeated edits or a later edit',()=>{
  for (const later of [true,false]) {
    const h=paymentFixture();
    if(!later)h.edit();
    h.prepare()();h.tick(1);h.edit();
    assert.equal(h.drain().admitted,later?2:3);
    assert.equal(h.claim().waitMs,15000);
  }
  const h=paymentFixture();
  h.edit();h.edit();h.prepare()();h.drain();
  assert.equal(h.claim().waitMs,15000);
});

test('a verified debt checkbox supplies downstream month without reopening the workbook',()=>{
  const h=paymentFixture();
  h.sandbox.SpreadsheetApp.openById=()=>{throw Error('extra Sheet read');};
  h.edit('7:10:22');
  h.prepare('7:10:22','2026-11')();
  let propagated=[];
  h.context.enqueueDownstream=opts=>{propagated=[...opts.months];return {queued:true};};
  assert.equal(h.drain().admitted,2);
  assert.deepEqual(propagated,['2026-11']);
  assert.equal(h.claim().waitMs,3000);
});

test('late loan receipt after a drained edit schedules one verified refresh',()=>{
  const h=paymentFixture();
  h.edit();
  assert.equal(h.drain().admitted,1);
  h.tick(15000);
  const first=h.claim();
  assert.equal(first.due,true);
  assert.equal(h.ack(first.item).acknowledged,true);
  const finish=h.prepare();
  assert.throws(h.stamp,/UNVERIFIED/);
  h.tick(11000);
  finish();
  assert.equal(h.drain().admitted,1);
  assert.equal(h.drain().admitted,0);
  h.tick(3000);
  const next=h.claim();
  assert.equal(next.due,true);
  assert.deepEqual([...next.item.priorityMonths],['2026-12']);
  assert.equal(h.ack(next.item).acknowledged,true);
  assert.equal(h.claim().pending,false);
});

test('lost claim response preserves one lease and fences a stale acknowledgement',()=>{
  const h=paymentFixture();
  h.edit();
  h.prepare()();
  assert.equal(h.drain().admitted,2);
  h.tick(3000);
  const lost=h.claim();
  assert.equal(lost.due,true);
  const held=h.claim();
  assert.equal(held.leased,true);
  assert.equal(held.due,false);
  h.tick(held.waitMs+1);
  const recovered=h.claim();
  assert.equal(recovered.due,true);
  assert.equal(recovered.item.generationId,lost.item.generationId);
  assert.equal(h.ack(lost.item).acknowledged,false);
  assert.equal(h.ack(recovered.item).acknowledged,true);
  assert.equal(h.drain().admitted,0);
  assert.equal(h.claim().pending,false);
});
