const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const sync = Function(fs.readFileSync('FundSyncService.gs','utf8')+';return FundSyncService')()
for(const mode of ['ok','changed','paged','empty','failed','pending','writeFailure']){
 test('Single page loan priority '+mode,()=>{
  let count=0
  const writes=[],status=[]
  const capture={stamp(){if(++count===2&&mode==='pending')throw Error('pending');return count===2&&mode==='changed'?'new':'old'},
   sourceVersion:s=>'v'+s,hash:String,read(part,row,limit){assert.deepEqual([part,row,limit],['loans',2,200]);return {rows:mode==='empty'?[]:[1],nextRow:mode==='paged'?202:0}}}
  const writer={nowISOString:()=>new Date(0).toISOString(),clean:String,fromRows:rows=>({ok:mode!=='failed',rows}),
   upsertRows(t,[r]){if(mode==='writeFailure')throw Error('writeFailure');writes.push([t,r])},writeSyncStatus:k=>status.push(k)}
  const run=()=>sync.publishSmallLoanBook('2026',capture,writer)
  if(['pending','writeFailure'].includes(mode))assert.throws(run,new RegExp(mode))
  else if(mode==='ok'){
   assert.equal(run().version,'vold')
   assert.equal(writes[0][0],'fund_loan_bundles')
   assert.equal(writes[0][1].payload.fundSourceVersion,'vold')
   assert.equal(writes[0][1].month_key,'')
  }else assert.equal(run(),null)
  assert.equal(writes.length,mode==='ok'?1:0)
  assert.equal(status.length,writes.length)
 })
}
