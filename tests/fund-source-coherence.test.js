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
