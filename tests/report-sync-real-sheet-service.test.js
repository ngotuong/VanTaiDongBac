const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const loadRuntime = require('./helpers/report-real-runtime.cjs');
const source = process.env.REPORT_REAL_SOURCE_DIR || path.resolve(__dirname,'..');
for (const operation of ['dashboard','pair']) {
  test(`${operation}: actual SheetService reads nonempty source without invalidating reserved version`,()=>{
    const r=loadRuntime(source); const result=r[operation]();
    assert.equal(result.ok,true); assert.equal(r.props[r.versionKey],'1000');
    assert.equal(r.trace[0].kind,'reservation');
    assert.equal(r.trace[0].input.p_source_data_version,'1000');
    const publications=r.writes.filter(w=>w.table==='report_bundles');
    assert.equal(publications.length,1); assert.equal(publications[0].rows.length,operation==='pair'?2:1);
    for(const row of publications[0].rows) {
      assert.equal(row.source_data_version,'1000');
      assert.equal(row.payload.overview.kpis[0].revenue,5109890);
      assert.equal(Number(row.payload.overview.months[1][1]),225.5);
    }
    if(operation==='pair') {
      assert.equal(publications[0].rows[0].payload.overview.details[1][3],'5109890');
      assert.ok(r.trace.some(t=>t.kind==='tempCopy'));
      assert.ok(r.trace.some(t=>t.kind==='tempDelete'));
      assert.equal(r.sheets.length,1);
    }
    // A second invocation reads fresh source despite populated runtime cache.
    r.state.liters=101; r.props[r.versionKey]='1001'; r[operation]();
    const latest=r.writes.filter(w=>w.table==='report_bundles').at(-1);
    assert.equal(latest.rows.at(-1).payload.overview.kpis[0].revenue,5129890);
    assert.equal(r.props[r.versionKey],'1001');
  });
  test(`${operation}: real source version change during SDK read still blocks publication`,()=>{
    const r=loadRuntime(source);r.state.editOnRead=true;
    assert.throws(()=>r[operation](),e=>e.code==='REPORT_SOURCE_VERSION_CHANGED');
    assert.equal(r.writes.filter(w=>w.table==='report_bundles').length,0);
  });
  test(`${operation}: maintenance fence blocks before any source read`,()=>{
    const r=loadRuntime(source);r.state.paused=true;
    assert.throws(()=>r[operation](),/REPORT_PUBLICATION_PAUSED/);
    assert.equal(r.trace.filter(t=>t.kind==='sourceOpen').length,0);
    assert.equal(r.writes.length,0);
  });
  test(`${operation}: missing reservation token fails closed`,()=>{
    const r=loadRuntime(source);r.state.emptyToken=true;
    assert.throws(()=>r[operation]());assert.equal(r.writes.length,0);
  });
  test(`${operation}: actual year routing uses 2027 namespace`,()=>{
    const r=loadRuntime(source,{year:'2027'});r[operation]();
    assert.equal(r.props.REPORT_DATA_VERSION_V1_2026,undefined);
    assert.equal(r.props.REPORT_DATA_VERSION_V1_2027,'1000');
    assert.ok(r.trace.filter(t=>t.kind==='sourceOpen').every(t=>t.id==='synthetic-real-sheet-2027'));
  });
}
