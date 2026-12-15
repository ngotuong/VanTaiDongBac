const test=require('node:test');
const assert=require('node:assert/strict');
const {assertFundSourceCoherence:check}=require('../server/services/fund-source-coherence');
const ranges=require('../server/services/fund-range-service').createFundRangeService();
const pages=require('../server/services/fund-transaction-page-service').createFundTransactionPageService();
test('Fund reader accepts uniform legacy or a shared capture, rejects mixed captures',()=>{
  assert.deepEqual(check([{},{}]),{});
  assert.deepEqual(check([{fundSourceVersion:'a'},{fundSourceVersion:'a'}]),{fundSourceVersion:'a'});
  for(const pair of [[{}, {fundSourceVersion:'a'}],[{fundSourceVersion:'a'},{}],[{fundSourceVersion:'a'},{fundSourceVersion:'b'}]]){
    assert.throws(()=>check(pair),e=>e.status===503);
    assert.throws(()=>ranges.buildOverviewRange(pair,'2026-01-01','2026-12-31'),e=>e.status===503);
    assert.throws(()=>ranges.mergeTransactionBundles(pair,'2026-01-01','2026-12-31'),e=>e.status===503);
    assert.throws(()=>pages.build({manifests:[pair[0]],pageBundles:[pair[1]]}),e=>e.status===503);
    assert.throws(()=>pages.buildDirectPage(pair[0],[pair[1]],1,50),e=>e.status===503);
  }
});
test('Fund range and pagination preserve source identity for final cross-surface check',()=>{
  const payload={fundSourceVersion:'capture',transactions:[],pagination:{version:'page',cachePageSize:200,totalRows:0}};
  for(const result of [ranges.buildOverviewRange([payload],'2026-01-01','2026-12-31'),ranges.buildLoansRange(payload,'2026-01-01','2026-12-31'),ranges.mergeTransactionBundles([payload],'2026-01-01','2026-12-31'),pages.build({manifests:[payload],pageBundles:[payload]}),pages.buildDirectPage(payload,[payload],1,50)])assert.equal(result.fundSourceVersion,'capture');
});

test('balance warning is scoped to the same month and distinguishes older lists from newer edits',()=>{
  const state=require('../server/services/fund-source-coherence').overviewPublicationState;
  const early='2026-12-15T03:50:00Z',late='2026-12-15T05:08:00Z';
  const row=(time,v)=>({supabaseSyncedAt:time,fundSourceVersion:v});
  const dec=(time,v)=>['month:2026-12',time,time,v];
  const check=(overview,rows)=>state(['2026-12'],[overview],rows);
  assert.equal(check(row(early,'a'),[dec(late,'b')]),'behind');
  assert.equal(check(row(early,'a'),[dec(late,'a')]),'current');
  assert.equal(check(row(late,'b'),[dec(early,'a')]),'different');
  assert.equal(check(row(early),[dec(late)]),'behind');
  assert.equal(check(row(late),[dec(early)]),'current');
  assert.equal(check(row(early),[dec('2026-12-15T03:50:03Z')]),'current');
  assert.equal(check(row(early),[['month:2026-11',late,late]]),'unknown');
  assert.equal(check(row(early),[]),'unknown');
  assert.equal(state(['2026-11','2026-12'],[row(late,'b'),row(early,'a')],[dec(late,'b'),['month:2026-11',late,late,'b']]),'behind');
});
