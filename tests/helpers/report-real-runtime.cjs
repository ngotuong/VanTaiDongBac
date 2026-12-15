const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');

// External Google/HTTP SDK boundaries only. Application builders, cache and
// version functions are the actual .gs sources, concatenated for GAS hoisting.
module.exports = function loadRuntime(sourceDir, { year = '2026' } = {}) {
  const spreadsheetId = 'synthetic-real-sheet-' + year;
  const versionKey = 'REPORT_DATA_VERSION_V1_' + year;
  const props = { ACTIVE_WORKBOOK_YEAR: year, ACTIVE_SPREADSHEET_ID: spreadsheetId,
    ['SPREADSHEET_ID_' + year]: spreadsheetId, [versionKey]: '1000' };
  const trace = [], writes = [], cache = {}, sheets = [];
  const state = { editOnRead: false, paused: false, emptyToken: false, liters: 100 };
  function matrix() {
    const amount = state.liters * 20000 + 3109890;
    return [
      ['', '12/' + year, '', '', '', '', 'Tháng', 'Số lít', 'Doanh thu', 'Thuế TNDN', 'Thuế VAT', 'Dầu QM', 'Dầu ngoài', 'Cầu đường', 'Lợi nhuận gộp', 'Chi quỹ', 'Lợi nhuận thực'],
      ['', '', '', '', '', '', '12/' + year, state.liters + 125.5, amount, 0, 0, 0, 0, 0, amount, 0, amount], [],
      ['Tháng', 'Số dòng', 'Số lít', 'Thành tiền'], ['12/' + year, 2, state.liters + 125.5, amount]
    ];
  }
  function sheet(name) {
    const obj = { getName: () => name, getSheetId: () => 123,
      getLastRow: () => 5, getLastColumn: () => 17,
      setName(n) { name = n; return obj; }, hideSheet() {},
      copyTo(ss) { assert.equal(ss, workbook); const copy = sheet('Copy of BC_TongQuan'); sheets.push(copy); trace.push({kind:'tempCopy'}); return copy; },
      getRange(row, col, n = 1, m = 1) {
        if (row === 'B1') { row = 1; col = 2; }
        assert.equal(typeof row, 'number');
        const read = display => {
          trace.push({kind:'sheetRead', row, col});
          if (state.editOnRead) { props[versionKey] = '2000'; state.editOnRead = false; }
          const data = matrix();
          return Array.from({length:n}, (_, i) => Array.from({length:m}, (_, j) => {
            const value = data[row + i - 1]?.[col + j - 1] ?? '';
            return display ? String(value) : value;
          }));
        };
        return {getValues:()=>read(false), getDisplayValues:()=>read(true),
          getDisplayValue:()=>read(true)[0][0], setValue() { assert.match(name, /^_TMP_/); }};
      }
    }; return obj;
  }
  const overview = sheet('BC_TongQuan'); sheets.push(overview);
  const workbook = { getSheetByName: name => sheets.find(s => s.getName() === name) || null,
    getSheets: () => sheets.slice(), deleteSheet(s) { assert.match(s.getName(), /^_TMP_/); sheets.splice(sheets.indexOf(s), 1); trace.push({kind:'tempDelete'}); }};
  const store = {getProperty:k=>props[k] ?? null, getProperties:()=>({...props}),
    setProperty(k,v) {trace.push({kind:'propertyWrite',key:k}); props[k]=String(v); return this;},
    setProperties(o) {Object.assign(props,o);return this;}, deleteProperty(k) {delete props[k];}};
  const ctx = vm.createContext({Date, console:{log(){},error(){}}, encodeURIComponent,
    PropertiesService:{getScriptProperties:()=>store},
    LockService:{getScriptLock:()=>({waitLock(){},releaseLock(){},tryLock:()=>true}),getUserLock:()=>({releaseLock(){},tryLock:()=>true})},
    CacheService:{getScriptCache:()=>({get:k=>cache[k]||null,put:(k,v)=>{cache[k]=v;},putAll:o=>Object.assign(cache,o),getAll:keys=>Object.fromEntries(keys.map(k=>[k,cache[k]])),removeAll:keys=>keys.forEach(k=>delete cache[k])})},
    Utilities:{getUuid:()=>crypto.randomUUID(),formatDate:()=> '08/12/' + year,
      DigestAlgorithm:{SHA_256:'sha256'},Charset:{UTF_8:'utf8'},
      computeDigest:(_a,s)=>Array.from(crypto.createHash('sha256').update(String(s)).digest())},
    SpreadsheetApp:{openById(id) {assert.equal(id,spreadsheetId); trace.push({kind:'sourceOpen',id});return workbook;},flush(){}},
    ScriptApp:{getProjectTriggers:()=>[]},UrlFetchApp:{fetch(){throw Error('Live HTTP prohibited in local regression');}}
  });
  const files = fs.readdirSync(sourceDir).filter(f=>f.endsWith('.gs')).sort();
  assert.equal(files.length,82);  assert.ok(files.includes('FundWriteCoordinator.gs'));
  assert.ok(files.includes('FundRefreshEventService.gs'));
  new vm.Script(files.map(f=>fs.readFileSync(path.join(sourceDir,f),'utf8')).join('\n')).runInContext(ctx);
  ctx.SupabaseHttpClient.callRpc = (name,input) => {
    trace.push({kind:'reservation',name,input:JSON.parse(JSON.stringify(input))});
    if(state.paused) {const e=Error('REPORT_PUBLICATION_PAUSED');e.publicationDeferred=true;throw e;}
    return state.emptyToken ? [] : [{read_token:'synthetic-reservation'}];
  };
  ctx.SupabaseHttpClient.readRows = () => [];
  ctx.SupabaseHttpClient.upsertRows = (table,rows) => writes.push({table,rows:JSON.parse(JSON.stringify(rows))});
  const pairContext = {spreadsheetId,clean:ctx.normalizeCleanValue_,getReportDataVersion:ctx.ReportService.getReportDataVersion,
    getReportCacheVersion:ctx.ReportService.getReportCacheVersion,
    beginPublicationRead:v=>ctx.SupabaseReportCacheRepository.beginRead(spreadsheetId,v),
    getDashboard:ctx.ReportService.getDashboard,getReportBundle:ctx.ReportService.getReportBundle,
    nowISOString:()=>new Date().toISOString(),buildReportBundleRow:ctx.SupabaseReportCacheRepository.buildBundleRow,
    upsertRows:ctx.SupabaseBundleRepository.upsertRows,writeSyncStatus(){}};
  return {ctx,props,versionKey,trace,writes,state,sheets,
    dashboard:()=>ctx.SupabaseService.syncDashboard(),
    pair:()=>ctx.ReportSyncService.syncReportDashboardPair('12/'+year,pairContext)};
};
