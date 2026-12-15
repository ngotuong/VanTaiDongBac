const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

function loadService(overrides = {}) {
  const vmContext = vm.createContext({});
  new vm.Script(read('FundSyncService.gs'), { filename: 'FundSyncService.gs#test' }).runInContext(vmContext);
  const calls = { reads: [], upserts: [], deletes: [], statuses: [] };
  const syncTime = '2026-07-11T17:00:00.000Z';
  const context = {
    clean(value) { return value === null || value === undefined ? '' : String(value).trim(); },
    nowISOString() { return syncTime; },
    encodeSearch(value) { return Buffer.from(String(value), 'utf8').toString('base64url'); },
    getFundOverview(year, filter) {
      calls.reads.push(['overview', year, filter]);
      return { kind: 'overview', year, filter, months: [{ key: '2026-06' }, { key: '2026-07' }] };
    },
    getFundTransactions(year, filter) { calls.reads.push(['transactions', year, filter]); return { kind: 'transactions', year, filter }; },
    getFundLoanOverview(year, filter) { calls.reads.push(['loans', year, filter]); return { kind: 'loans', year, filter }; },
    getFundFormOptions(year, forceRefresh) { calls.reads.push(['formOptions', year, forceRefresh]); return { kind: 'formOptions', year }; },
    getFundCatalog(year, group, forceRefresh) { calls.reads.push(['catalog', year, group, forceRefresh]); return { kind: 'catalog', year, group }; },
    parseDateValue(value) {
      const date = new Date(value);
      return Number.isNaN(date.getTime()) ? null : date;
    },
    formatDate(date) { return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`; },
    upsertRows(tableName, rows, onConflict) { calls.upserts.push({ tableName, rows, onConflict }); },
    deleteRows(tableName, filters) { calls.deletes.push({ tableName, filters }); },
    writeSyncStatus(...args) { calls.statuses.push(args); },
    runSyncStep(results, errors, name, fn) {
      try { results.push({ name, result: fn() }); } catch (error) { errors.push({ name, error: error.message }); }
    },
    ...overrides
  };
  return { service: vmContext.FundSyncService, context, calls, syncTime };
}

test('fund overview, transaction, and loan sync preserve tables, keys, rows, and statuses', () => {
  const { service, context, calls, syncTime } = loadService();
  const overview = service.syncFundOverview('2026', '07/2026', context);
  const transactions = service.syncFundTransactions('2026', { month: '2026-07', limit: 1000 }, context);
  const loans = service.syncFundLoanOverview('2026', '', context);
  assert.deepEqual(JSON.parse(JSON.stringify([overview, transactions, loans])), [
    { ok: true, table: 'fund_overview_bundles', year: '2026', monthKey: '2026-07', syncedAt: syncTime },
    { ok: true, table: 'fund_transaction_bundles', year: '2026', filterKey: 'month:2026-07:recent_1000', syncedAt: syncTime },
    { ok: true, table: 'fund_loan_bundles', year: '2026', monthKey: '', syncedAt: syncTime }
  ]);
  assert.deepEqual(calls.upserts.map((call) => [call.tableName, call.onConflict]), [
    ['fund_overview_bundles', 'year,month_key'],
    ['fund_transaction_bundles', 'year,filter_key'],
    ['fund_loan_bundles', 'year,month_key']
  ]);
  assert.deepEqual(calls.statuses.map((row) => row[0]), [
    'fund_overview:2026:2026-07', 'fund_transactions:2026:month:2026-07:recent_1000', 'fund_loans:2026:latest'
  ]);
});

test('complete monthly capture publishes immutable pages before the canonical manifest', () => {
  const rows = Array.from({ length: 405 }, (_, index) => ({ rowIndex: index + 2, voucher: `V${index}`, date: '2026-07-01', amount: index }));
  const { service, context, calls } = loadService({
    getFundTransactions() {
      return { ok: true, fundSourceVersion: 'source-capture-1', selectedMonth: '2026-07', transactions: rows, totalRows: rows.length, completeCapture: true, cacheVersion: 'version-1', months: [{ key: '2026-07' }] };
    }
  });
  const result = service.syncFundTransactions('2026', { month: '2026-07', limit: 1000 }, context);
  assert.equal(result.pageCount, 3);
  assert.equal(calls.upserts.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(calls.upserts[0].rows.map((row) => row.filter_key))), [
    'month:2026-07:version:version-1:page:1',
    'month:2026-07:version:version-1:page:2',
    'month:2026-07:version:version-1:page:3'
  ]);
  const publishedManifest = calls.upserts[1].rows[0];
  assert.equal(publishedManifest.filter_key, 'month:2026-07');
  assert.equal(publishedManifest.payload.transactions.length, 200);
  assert.equal(publishedManifest.payload.totalRows, 405);
  assert.deepEqual(JSON.parse(JSON.stringify(publishedManifest.payload.pagination)), { version: 'version-1', cachePageSize: 200, pageCount: 3, totalRows: 405 });
  assert.equal(publishedManifest.payload.completeCapture, undefined);
  for (const row of calls.upserts.flatMap(call => call.rows)) assert.equal(row.payload.fundSourceVersion, 'source-capture-1');
  const reader = require('../server/services/fund-transaction-page-service').createFundTransactionPageService();
  assert.equal(reader.buildDirectPage(publishedManifest.payload, calls.upserts[0].rows.map(row=>row.payload), 1, 50).fundSourceVersion, 'source-capture-1');
  assert.deepEqual(JSON.parse(JSON.stringify(calls.deletes)), [{ tableName: 'fund_transaction_bundles', filters: {
    year: 'eq.2026',
    and: '(filter_key.like.month:2026-07:version:*,filter_key.not.like.month:2026-07:version:version-1:*)'
  } }]);
});

test('fund catalog sync preserves six targets and stable catalog keys', () => {
  const { service, context, calls } = loadService();
  const result = service.syncAllFundCatalogBundles('2026', context);
  assert.equal(result.ok, true);
  assert.equal(result.synced, 6);
  assert.deepEqual(calls.upserts.map((call) => call.rows[0].catalog_key), [
    'fund_form_options:2026',
    'fund_catalog:2026:incomeCategories', 'fund_catalog:2026:expenseCategories',
    'fund_catalog:2026:actors', 'fund_catalog:2026:partners', 'fund_catalog:2026:loanPartners'
  ]);
  assert.equal(calls.reads.every((call) => call[call.length - 1] === true), true);
});

test('full and after-write sync preserve month scope and orchestration result counts', () => {
  const full = loadService();
  const fullResult = full.service.syncAllFundBundles('2026', full.context);
  assert.deepEqual(JSON.parse(JSON.stringify(fullResult.months)), ['2026-06', '2026-07']);
  assert.equal(fullResult.synced, 10);
  assert.equal(fullResult.failed, 0);

  const afterWrite = loadService();
  const result = afterWrite.service.syncFundAfterWrite('2026', {}, afterWrite.context);
  assert.deepEqual(JSON.parse(JSON.stringify(result.months)), ['2026-07', '2026-06']);
  assert.equal(result.synced, 9);
  const transactionResult = afterWrite.service.syncFundTransactionsAfterWrite('2026', [{ date: '2026-07-11' }], afterWrite.context);
  assert.equal(transactionResult.synced, 4);
  assert.deepEqual(JSON.parse(JSON.stringify(transactionResult.months)), ['2026-07']);
});

test('SupabaseService retains fund facades while FundSyncService owns fund sync implementation', () => {
  const facade = read('SupabaseService.gs');
  const implementation = read('FundSyncService.gs');
  assert.match(facade, /FundSyncService\.syncFundOverview\(year, month, fundSyncContext_\(\)\)/);
  assert.match(facade, /FundSyncService\.syncAllFundBundles\(year, fundSyncContext_\(\)\)/);
  assert.match(facade, /FundSyncService\.syncFundAfterWrite\(year, input, fundSyncContext_\(\)\)/);
  assert.doesNotMatch(facade, /fund_overview:.*Fund overview cache synced/);
  assert.doesNotMatch(facade, /var explicitMonths = options\.months/);
  assert.match(implementation, /function getFundWriteMonthKeys\(year, options, context\)/);
  assert.match(implementation, /var DEFAULT_FUND_TRANSACTION_FILTER_KEY = 'recent_500'/);
});

test('Fund3 bounded financial batch preserves every single-month payload and status', () => {
  for (const [batch, single] of [['syncFundOverviewBatch','syncFundOverview'],['syncFundLoanOverviewBatch','syncFundLoanOverview']]) {
    const months=['2026-01','2026-05','2026-12']; const a=loadService(); const b=loadService(); let guards=0;
    a.context.assertCurrent=()=>{guards++;assert.equal(a.calls.reads.length,3);assert.equal(a.calls.upserts.length,0);};
    const r=a.service[batch]('2026',months,a.context);
    for(const m of months)b.service[single]('2026',m,b.context);
    assert.equal(r.ok,true);assert.equal(guards,1);assert.equal(a.calls.upserts.length,1);
    assert.deepEqual(JSON.parse(JSON.stringify(a.calls.upserts[0].rows)),JSON.parse(JSON.stringify(b.calls.upserts.flatMap(x=>x.rows))));
    assert.deepEqual(a.calls.statuses,b.calls.statuses);
  }
});

test('Fund3 batch rejects missing guard, invalid/mixed year/duplicate/oversized scope before HTTP', () => {
  for (const name of ['syncFundOverviewBatch','syncFundLoanOverviewBatch']) {
    const h=loadService();assert.throws(()=>h.service[name]('2026',['2026-01'],h.context),/guard/);
    h.context.assertCurrent=()=>{};
    for(const m of [[],[''],['latest'],['2027-01'],['2026-00'],['2026-13'],['2026-01','2026-01'],['2026-01','2026-02','2026-03','2026-04']])assert.throws(()=>h.service[name]('2026',m,h.context),/month/i);
    assert.equal(h.calls.upserts.length,0);assert.equal(h.calls.statuses.length,0);
  }
});

test('Fund3 late source change fails closed; HTTP ambiguity cannot emit a success status', () => {
  for (const name of ['syncFundOverviewBatch','syncFundLoanOverviewBatch']) {
    const h=loadService();h.context.assertCurrent=()=>{const e=Error('source changed');e.refreshDeferred=true;throw e;};
    assert.throws(()=>h.service[name]('2026',['2026-01','2026-02'],h.context),e=>e.refreshDeferred===true);
    assert.equal(h.calls.upserts.length,0);assert.equal(h.calls.statuses.length,0);
    h.context.assertCurrent=()=>{};h.context.upsertRows=()=>{throw Error('lost reply');};
    assert.throws(()=>h.service[name]('2026',['2026-01'],h.context),/lost reply/);assert.equal(h.calls.statuses.length,0);
  }
});

test('Fund3 oversized financial request expands into original stages without publishing partial rows', () => {
  const h=loadService({getFundOverview:()=>({value:'x'.repeat(600000)})});h.context.assertCurrent=()=>{throw Error('should not publish');};
  const r=h.service.syncFundOverviewBatch('2026',['2026-01','2026-02'],h.context);
  assert.equal(r.requiresSingles,true);assert.deepEqual(Array.from(r.months),['2026-01','2026-02']);assert.equal(h.calls.upserts.length,0);assert.equal(h.calls.statuses.length,0);
});


test('a wholly empty source still publishes a readable canonical month and one empty immutable page',()=>{
  const h=loadService({getFundTransactions:()=>({ok:true,year:'2026',months:[],transactions:[],totalRows:0,completeCapture:true,cacheVersion:'empty-source'})});
  h.service.syncFundTransactions('2026',{month:'2026-02'},h.context);
  const page=h.calls.upserts[0].rows[0],manifest=h.calls.upserts[1].rows[0];
  assert.equal(page.payload.selectedMonth,'2026-02');assert.equal(manifest.payload.selectedMonth,'2026-02');
  assert.equal(manifest.payload.pagination.pageCount,1);assert.equal(manifest.payload.pagination.totalRows,0);
  const reader=require('../server/services/fund-transaction-page-service').createFundTransactionPageService();
  const result=reader.buildDirectPage(JSON.parse(JSON.stringify(manifest.payload)),[JSON.parse(JSON.stringify(page.payload))],1,50);
  assert.equal(result.totalRows,0);assert.equal(result.transactions.length,0);assert.equal(result.selectedMonth,'2026-02');
});

test('a wrong captured month is rejected before any page, manifest or pruning request',()=>{
  const h=loadService({getFundTransactions:()=>({ok:true,selectedMonth:'2027-02',transactions:[],completeCapture:true,cacheVersion:'wrong-year'})});
  assert.throws(()=>h.service.syncFundTransactions('2026',{month:'2026-02'},h.context),/month mismatch/);
  assert.equal(h.calls.upserts.length,0);assert.equal(h.calls.deletes.length,0);
});

test('Fund4: a bounded monthly REST upsert preserves exact pages, manifest, versions and ordering', () => {
  for (const [n, width, requests] of [[0,1,1],[405,1,1],[1800,1,1],[1801,1,2],[2001,1,3],[200,3000,2]]) {
    const rows=Array.from({length:n},(_,i)=>({rowIndex:i+2,content:'a'.repeat(width),amount:i}));
    function run(fast) {
      const h=loadService({combineTransactionPages:fast,getFundTransactions:()=>({
        selectedMonth:'2026-09',completeCapture:true,cacheVersion:'v1',fundSourceVersion:'s1',transactions:rows
      })});
      h.service.syncFundTransactions('2026',{month:'2026-09'},h.context);
      return JSON.parse(JSON.stringify(h.calls));
    }
    const before=run(false),after=run(true);
    assert.equal(after.upserts.length,requests);
    assert.deepEqual(after.upserts.flatMap(x=>x.rows),before.upserts.flatMap(x=>x.rows));
    assert.deepEqual(after.deletes,before.deletes);
    assert.deepEqual(after.statuses,before.statuses);
  }
});

test('Fund4: an ambiguous combined write never triggers cleanup or success until retry succeeds',()=>{
  let attempts=0,first;
  const h=loadService({combineTransactionPages:true,getFundTransactions:()=>({
    selectedMonth:'2026-09',completeCapture:true,cacheVersion:'v1',transactions:[{rowIndex:2}]
  }),upsertRows(table,rows){
    assert.equal(rows.length,2);
    if(!attempts++){first=JSON.stringify(rows);throw Error('lost response');}
    assert.equal(JSON.stringify(rows),first);
  }});
  const run=()=>h.service.syncFundTransactions('2026',{month:'2026-09'},h.context);
  assert.throws(run,/lost response/);
  assert.equal(h.calls.deletes.length+h.calls.statuses.length,0);
  run();assert.equal(h.calls.deletes.length,1);assert.equal(h.calls.statuses.length,1);
});
