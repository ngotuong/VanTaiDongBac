const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');
const plain = (x) => JSON.parse(JSON.stringify(x));

function harness(empty = false, capturePageSize = 200, sourceRowCount = 450) {
  const s = vm.createContext({ Date });
  for (const f of ['FundTransactionRepository.gs', 'FundTransactionService.gs', 'FundTransactionSnapshotService.gs']) vm.runInContext(fs.readFileSync(f, 'utf8'), s);
  const headers = ['Số phiếu', 'Ngày', 'Mục thu', 'Mục chi', 'Hình thức', 'Số tiền', 'Người Thu/Chi', 'Đối tác', 'Nội dung', 'Công nợ', '2', 'Không qua Quỹ', 'Công nợ còn lại', 'Lọc'];
  const normalize = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const rows = empty ? [] : Array.from({ length: sourceRowCount }, (_, i) => [`V${i}`, '03/10/2026', i % 2 ? '' : 'Cước', i % 2 ? 'Dầu' : '', 'CK', '1.234.567,89', 'QA', 'Partner', 'Nội dung 😀', 'Có', '', 'TRUE', '234.567,89', '']);
  if (!empty) rows[20] = Array(14).fill('');
  const dates = rows.map((_, i) => i === 30 ? '' : new Date(`2026-${i % 2 || i === 200 ? '09' : '10'}-03T00:00:00Z`));
  let stamp = 'v1', uuid = 0, failPut = false;
  const scratch = new Map(), reads = [], published = [], logs = [];
  const sheet = { getLastRow: () => rows.length + 1, getLastColumn: () => headers.length,
    getRange: (row, col, count, width) => ({ getDisplayValues: () => row === 1 ? [headers] : rows.slice(row - 2, row - 2 + count), getValues: () => dates.slice(row - 2, row - 2 + count).map((d) => [d]) }) };
  const mapContext = { repository: s.FundTransactionRepository, spreadsheet: { getSheetByName: () => sheet }, headers, sheetName: 'NHAP_THUCHI', clean: (x) => String(x ?? '').trim(), normalizeHeader: normalize,
    normalizeMonth: (x) => x || '', parseNumber: (x) => Number(String(x).replace(/\./g, '').replace(',', '.')) || 0,
    parseDate: (x) => x instanceof Date && Number.isFinite(x.getTime()) ? x : null,
    formatDate: (d, p) => p === 'yyyy-MM' ? d.toISOString().slice(0, 7) : p === 'MM/yyyy' ? `${d.toISOString().slice(5, 7)}/${d.getUTCFullYear()}` : d.toISOString().slice(0, 10) };
  const ctx = { stamp: () => stamp, uuid: () => String(++uuid), log: (message) => logs.push(message), hash: (v) => crypto.createHash('sha256').update(v).digest('hex'),
    cache: { putAll: (values) => { Object.entries(values).forEach(([k, v]) => { assert.ok(Buffer.byteLength(v) < 100000); scratch.set(k, v); }); if (failPut) { failPut = false; throw Error('crash after cache put'); } }, getAll: (keys) => Object.fromEntries(keys.filter((k) => scratch.has(k)).map((k) => [k, scratch.get(k)])), removeAll: (keys) => keys.forEach((k) => scratch.delete(k)) },
    readPage: (row) => { reads.push(row); return s.FundTransactionRepository.readSnapshot(mapContext.spreadsheet, { sheetName: mapContext.sheetName, headers, normalizeHeader: normalize, startRow: row, pageSize: capturePageSize, capturePageSize }); },
    begin: (month) => s.FundTransactionService.beginCapture('2026', { month, limit: 3, completeCapture: Boolean(month) }, mapContext),
    append: (state, page, month) => s.FundTransactionService.appendCapture(state, page, { month }, mapContext), finish: s.FundTransactionService.finishCapture,
    publish: (month, payload) => { published.push({ month, payload: plain(payload) }); return { ok: true }; } };
  let item = {};
  const run = (task) => { const r = s.FundTransactionSnapshotService.run(task, item, ctx); item = plain(item); return r; };
  const capture = (month = '') => { let task = ['fundTransactions', month]; for (let i = 0; i < 30 && task; i++) task = run(task).added?.[0]; assert.equal(task, undefined); };
  return { s, ctx, rows, headers, dates, mapContext, scratch, reads, published, logs, run, capture, getItem: () => plain(item), restore: (x) => { item = plain(x); }, change: () => { stamp = 'v2'; }, crashPut: () => { failPut = true; } };
}

test('1000-row worker source batches reduce5000-row reads25→5 with identical complete monthly payload and bounded chunks', () => {
  const old = harness(false, 200, 5000), batched = harness(false, 1000, 5000);
  old.capture('2026-10'); batched.capture('2026-10');
  assert.equal(old.reads.length, 25);
  assert.deepEqual(batched.reads, [2, 1002, 2002, 3002, 4002]);
  assert.deepEqual(batched.published, old.published);
});

test('Overview reuse receives complete verified pages and dates without another source read or durable mutation', () => {
  const h = harness(); h.capture('2026-10');
  const before = h.getItem();
  const pages = h.s.FundTransactionSnapshotService.loadPages(before, h.ctx);
  assert.deepEqual(Array.from(pages, (p) => p.startRow), [2, 202, 402]);
  assert.equal(pages.reduce((n, p) => n + p.displayValues.length, 0), 450);
  assert.ok(pages[0].rawDateValues[0][0] instanceof Date);
  assert.deepEqual(h.reads, [2, 202, 402]);
  assert.deepEqual(h.getItem(), before);
  // The returned materialized page cannot mutate the hash-verified cache.
  pages[0].displayValues[0][0] = 'changed';
  assert.equal(h.s.FundTransactionSnapshotService.loadPages(before, h.ctx)[0].displayValues[0][0], 'V0');
});

test('Overview reuse rejects missing/corrupt source blocks and a source change while materializing', () => {
  for (const mode of ['missing', 'corrupt', 'changed', 'mid-read']) {
    const h = harness(); h.capture();
    const key = [...h.scratch.keys()].find((k) => k.includes(':page:2:'));
    if (mode === 'missing') h.scratch.delete(key);
    if (mode === 'corrupt') h.scratch.set(key, 'bad');
    if (mode === 'changed') h.change();
    if (mode === 'mid-read') { let calls = 0; h.ctx.stamp = () => ++calls === 1 ? 'v1' : 'v2'; }
    assert.equal(h.s.FundTransactionSnapshotService.loadPages(h.getItem(), h.ctx), null, mode);
  }
});

test('paged list preserves row identity, Date sorting, money/debt/offset and filters; months reuse one capture', () => {
  const h = harness(); h.capture('2026-10');
  const p = h.published[0].payload;
  assert.deepEqual(h.reads, [2, 202, 402]);
  assert.equal(p.transactions.length, 222);
  assert.deepEqual(p.transactions.slice(0, 3).map((r) => r.rowIndex), [450, 448, 446]);
  assert.equal(p.totalRows, 222); assert.equal(p.limited, false); assert.equal(p.completeCapture, true);
  assert.deepEqual(p.months.map((m) => m.key), ['2026-10', '2026-09']);
  for (const r of p.transactions) { assert.equal(r.amount, 1234567.89); assert.equal(r.remainingDebt, 234567.89); assert.equal(r.offset, true); assert.equal(r.debt, 'Có'); assert.equal(r.type, 'Thu'); assert.equal(r.date, '2026-10-03'); }
  h.capture('2026-09'); h.capture('');
  assert.deepEqual(h.reads, [2, 202, 402]);
  assert.equal(h.published[1].payload.totalRows, 226); assert.equal(h.published[2].payload.totalRows, 449);
  assert.deepEqual(h.published[1].payload.transactions.slice(0, 3).map((r) => r.rowIndex), [451, 449, 447]);
  assert.ok(JSON.stringify(h.getItem()).length < 1000, 'Script Property contains only immutable manifest pointer');
  const normal = plain(h.s.FundTransactionService.getTransactions('2026', { month: '2026-10', limit: 3 }, h.mapContext));
  assert.equal(normal.limited, true);
  assert.deepEqual(p.transactions.slice(0, 3), normal.transactions);
});

test('evicted/corrupt cache and an edit between pages restart capture without partial publication', () => {
  for (const kind of ['evict', 'corrupt', 'edit']) {
    const h = harness(); let task = h.run(['fundTransactions', '']).added[0];
    task = h.run(task).added[0];
    if (kind === 'edit') h.change();
    else {
      while (task[0] !== 'fundTransactionsPublish') task = h.run(task).added[0];
      const key = [...h.scratch.keys()].find((k) => k.includes(':page:2:'));
      if (kind === 'evict') h.scratch.delete(key); else h.scratch.set(key, 'broken');
    }
    const result = h.run(task);
    assert.equal(result.added[0][0], 'fundTransactionsScan'); assert.equal(result.added[0][2], 2);
    assert.equal(h.published.length, 0);
    h.capture(); assert.equal(h.published.length, 1); assert.equal(h.published[0].payload.totalRows, 449);
  }
});

test('crash after cache write resumes from durable pointer and does not double-count rows', () => {
  const h = harness(); const task = h.run(['fundTransactions', '']).added[0]; const saved = h.getItem();
  h.crashPut(); assert.throws(() => h.run(task), /crash after cache put/); h.restore(saved);
  let next = task; while (next) next = h.run(next).added?.[0];
  assert.deepEqual(h.reads, [2, 2, 202, 402]); assert.equal(h.published.length, 1); assert.equal(h.published[0].payload.totalRows, 449);
});

test('source row-count or header change restarts rather than combining incompatible pages', () => {
  for (const kind of ['count', 'header']) {
    const h = harness(); let task = h.run(['fundTransactions', '']).added[0]; task = h.run(task).added[0];
    if (kind === 'count') h.rows.push(Array(14).fill('')); else h.headers[8] = 'Changed header';
    const result = h.run(task); assert.equal(result.added[0][2], 2); assert.equal(h.published.length, 0);
  }
});

test('empty source preserves the legacy empty payload rather than fabricated financial zeros', () => {
  const h = harness(true); h.capture(); const p = h.published[0].payload;
  assert.deepEqual(p.transactions, []); assert.deepEqual(p.months, []);
  assert.equal(p.totalRows, undefined); assert.equal(p.ok, true);
});

test('publication timing exposes fixed metadata without leaking source, month, hashes or payload', () => {
  const h = harness(); h.capture('2026-10');
  const records = h.logs.filter((s) => s.startsWith('fund_transactions_publish_phase:'))
    .map((s) => JSON.parse(s.slice(s.indexOf(':') + 1)));
  assert.ok(records.length > 0);
  assert.ok(records.some((r) => r.phase === 'cacheGetAll' && r.event === 'end'));
  assert.ok(records.some((r) => r.phase === 'append' && r.event === 'end'));
  assert.ok(records.some((r) => r.phase === 'publish' && r.event === 'end' && r.ok));
  for (const r of records) {
    assert.deepEqual(Object.keys(r).sort(), r.event === 'start' ? ['event', 'phase'] : ['event', 'ms', 'ok', 'phase']);
    if (r.event === 'end') assert.ok(Number.isFinite(r.ms) && r.ms >= 0);
  }
  assert.doesNotMatch(JSON.stringify(records), /Partner|QA|Nội dung|NHAP_THUCHI|2026-10|1234567|234567|dateISO/);
  assert.deepEqual(h.reads, [2, 202, 402]);
});

test('capture timing isolates serialization, chunking, CacheService writes and hashing without source values', () => {
  const h = harness(); h.capture('2026-10');
  const records = h.logs.filter((s) => s.startsWith('fund_transactions_capture_phase:'))
    .map((s) => JSON.parse(s.slice(s.indexOf(':') + 1)));
  for (const phase of ['serialize', 'chunk', 'cachePutAll', 'hash']) {
    assert.ok(records.some((r) => r.phase === phase && r.event === 'end' && r.ok));
  }
  for (const r of records) {
    assert.deepEqual(Object.keys(r).sort(), r.event === 'start' ? ['event', 'phase'] : ['event', 'ms', 'ok', 'phase']);
  }
  assert.doesNotMatch(JSON.stringify(records), /Partner|QA|Nội dung|NHAP_THUCHI|2026-10|1234567|234567|dateISO/);
});

test('a broken publication logger cannot interrupt publication or alter payload', () => {
  const baseline = harness(); baseline.capture('2026-10');
  const h = harness();
  h.ctx.log = (message) => { if (message.startsWith('fund_transactions_publish_phase:')) throw Error('logger failed'); };
  h.capture('2026-10');
  assert.deepEqual(h.published, baseline.published);
  assert.deepEqual(h.reads, baseline.reads);
});

test('mapping failure preserves its exception and capture for retry without logging sensitive error text', () => {
  const h = harness(); let task = ['fundTransactions', '2026-10'];
  while (task[0] !== 'fundTransactionsPublish') task = h.run(task).added[0];
  const before = h.getItem(), original = h.ctx.append, failure = Error('PRIVATE_SOURCE_CONTENT');
  h.ctx.append = () => { throw failure; };
  assert.throws(() => h.run(task), (error) => error === failure);
  assert.deepEqual(h.getItem().fundTransactionsCapture.manifest, before.fundTransactionsCapture.manifest);
  assert.equal(h.published.length, 0);
  const logs = h.logs.filter((s) => s.startsWith('fund_transactions_publish_phase:'));
  assert.doesNotMatch(logs.join('\n'), /PRIVATE_SOURCE_CONTENT/);
  assert.ok(logs.some((s) => /"phase":"append"/.test(s) && /"ok":false/.test(s)));
  h.ctx.append = original; h.run(task);
  assert.equal(h.published.length, 1);
  assert.deepEqual(h.reads, [2, 202, 402]);
});

test('publication timing preserves the stamp method receiver and final source drift rejection', () => {
  const h = harness(); h.ctx.sourceStamp = 'v1';
  h.ctx.stamp = function () { assert.equal(this, h.ctx); return this.sourceStamp; };
  let task = ['fundTransactions', '2026-10'];
  while (task[0] !== 'fundTransactionsPublish') task = h.run(task).added[0];
  const append = h.ctx.append;
  h.ctx.append = (...args) => { const result = append(...args); h.ctx.sourceStamp = 'v2'; return result; };
  const result = h.run(task);
  assert.equal(h.published.length, 0);
  assert.equal(result.added[0][0], 'fundTransactionsScan');
  assert.equal(result.added[0][2], 2);
});

function dateMappingFixture(zone = 'Asia/Ho_Chi_Minh') {
  const h = harness();
  const formatCalls = [];
  const locale = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
  h.mapContext.formatDate = (d, pattern) => {
    formatCalls.push(pattern);
    const parts = Object.fromEntries(locale.formatToParts(d).map((p) => [p.type, p.value]));
    return pattern === 'yyyy-MM' ? `${parts.year}-${parts.month}` : pattern === 'MM/yyyy' ? `${parts.month}/${parts.year}` : `${parts.year}-${parts.month}-${parts.day}`;
  };
  const row = (voucher, dateText) => [voucher, dateText, 'Cước', '', 'CK', '1.234.567,89', 'QA', 'Partner', 'Nội dung 😀', 'Có', '', 'TRUE', '234.567,89', ''];
  const dates = [new Date('2026-09-30T17:00:00Z'), new Date('2026-09-30T17:00:00Z'), new Date('2026-09-30T16:59:59Z'), new Date('2024-02-28T17:00:00Z'), null];
  const page = { empty: false, headers: h.headers, columns: h.s.FundTransactionRepository.getColumns(h.headers, h.mapContext.normalizeHeader), startRow: 202,
    displayValues: dates.map((_, i) => row(`SYN${i}`, i === 4 ? 'ngày không hợp lệ' : 'display date')), rawDateValues: dates.map((d) => [d]) };
  const map = (filter = {}) => {
    const state = h.s.FundTransactionService.beginCapture('2026', filter, h.mapContext);
    h.s.FundTransactionService.appendCapture(state, page, filter, h.mapContext);
    return { state, payload: plain(h.s.FundTransactionService.finishCapture(state)) };
  };
  return { ...h, page, map, formatCalls };
}

test('transaction dates use the configured timezone across midnight, month boundary and leap day', () => {
  const h = dateMappingFixture();
  const { payload, state } = h.map({ limit: 100 });
  assert.deepEqual(payload.transactions.map((t) => [t.voucher, t.date, t.month, t.monthLabel, t.rowIndex]), [
    ['SYN4', 'ngày không hợp lệ', '', '', 206],
    ['SYN1', '2026-10-01', '2026-10', '10/2026', 203],
    ['SYN0', '2026-10-01', '2026-10', '10/2026', 202],
    ['SYN2', '2026-09-30', '2026-09', '09/2026', 204],
    ['SYN3', '2024-02-29', '2024-02', '02/2024', 205]
  ]);
  assert.deepEqual(payload.months, [{ key: '2026-10', label: '10/2026' }, { key: '2026-09', label: '09/2026' }, { key: '2024-02', label: '02/2024' }]);
  for (const t of payload.transactions) { assert.equal(t.amount, 1234567.89); assert.equal(t.remainingDebt, 234567.89); assert.equal(t.offset, true); }
  assert.equal(h.formatCalls.length, 3, 'one native formatting operation per distinct parsed timestamp in this page');
  assert.doesNotMatch(JSON.stringify(state), /dateFormats/);
});

test('date coalescing retains unselected months, inclusive range, search, limits and original row identity', () => {
  const h = dateMappingFixture();
  const rangeDate = new Date('2026-09-30T17:00:00Z');
  const { payload } = h.map({ month: '2026-10', startDate: rangeDate, endDate: rangeDate, search: 'syn1', limit: 1 });
  assert.deepEqual(payload.transactions.map((t) => [t.voucher, t.rowIndex, t.date]), [['SYN1', 203, '2026-10-01']]);
  assert.equal(payload.totalRows, 1); assert.equal(payload.limited, false);
  assert.equal(payload.months.length, 3, 'month discovery precedes filters');
  const limited = h.map({ month: '2026-10', limit: 1 }).payload;
  assert.equal(limited.totalRows, 2); assert.equal(limited.limited, true);
  assert.deepEqual(limited.transactions.map((t) => t.rowIndex), [203]);
});

test('formatted dates are isolated to each append and a retry sees new dates and formatter context', () => {
  const h = dateMappingFixture(); h.map({}); const before = h.formatCalls.length;
  h.map({}); assert.equal(h.formatCalls.length, before * 2);
  h.page.rawDateValues[0][0] = new Date('2026-10-01T17:00:00Z');
  assert.equal(h.map({}).payload.transactions.find((t) => t.voucher === 'SYN0').date, '2026-10-02');
  const utc = dateMappingFixture('UTC');
  assert.deepEqual(utc.map({}).payload.months, [{ key: '2026-09', label: '09/2026' }, { key: '2024-02', label: '02/2024' }]);
});

test('nonstandard formatted years retain formatter month fields and formatter errors remain failures', () => {
  const h = dateMappingFixture();
  h.mapContext.formatDate = (_d, pattern) => pattern === 'yyyy-MM-dd' ? '10000-10-01' : pattern === 'yyyy-MM' ? '10000-10' : '10/10000';
  const p = h.map({}).payload;
  assert.equal(p.transactions.find((t) => t.voucher === 'SYN0').month, '10000-10');
  assert.equal(p.transactions.find((t) => t.voucher === 'SYN0').monthLabel, '10/10000');
  const error = Error('formatter unavailable');
  h.mapContext.formatDate = () => { throw error; };
  assert.throws(() => h.map({}), (e) => e === error);
});

test('Fund4: monthly projections match independent captures, including rows past the latest limit', () => {
  for (const [empty, count] of [[true,0],[false,5000],[false,6001]]) {
    const before = harness(empty,1000,count), after = harness(empty,1000,count);
    after.ctx.transactionMemo = {};
    for (const m of ['', '2026-10','2026-09','2026-02','2026-10']) {
      before.capture(m); after.capture(m);
      assert.deepEqual(after.published.at(-1), before.published.at(-1));
    }
    assert.ok(!JSON.stringify(after.getItem()).includes('Partner'));
    if (count > 6000) assert.equal(after.ctx.transactionMemo.rows, undefined);
    if (count === 5000) assert.equal(after.ctx.transactionMemo.rows.length,4999);
  }
});

test('Fund4: mutations, late edits and evicted pages across executions cannot leak projections', () => {
  const h = harness(), expected = harness();
  h.ctx.transactionMemo = {};
  const publish = h.ctx.publish;
  h.ctx.publish = (month, payload) => {
    const r = publish(month,payload);
    payload.transactions[0].amount = -99;
    payload.headers[0] = 'mutated';
    return r;
  };
  for (const m of ['', '2026-10','2026-10']) {
    expected.capture(m); h.capture(m);
    assert.deepEqual(h.published.at(-1),expected.published.at(-1));
  }
  h.change(); h.rows[0][5]='12'; h.capture('2026-10');
  assert.equal(h.published.at(-1).payload.transactions.find(r=>r.rowIndex===2).amount,12);
  h.ctx.transactionMemo = {};
  h.scratch.clear(); const reads = h.reads.length; h.capture('2026-10');
  assert.ok(h.reads.length>reads);
});

test('Fund4: a revision between lookup and publish restarts even on memo hit', () => {
  const h=harness(); h.ctx.transactionMemo={}; h.capture();
  const task=h.run(['fundTransactions','2026-10']).added[0];
  let count=0; h.ctx.stamp=()=>++count===1?'v1':'v2';
  assert.equal(h.run(task).added[0][0],'fundTransactionsScan');
  assert.equal(h.published.length,1);
  assert.equal(h.ctx.transactionMemo.rows,undefined);
});

test('Fund4: overlapping direct, queued and Sheet edits invalidate a warmed projection and preserve all 24 rows', () => {
  const h = harness(false, 1000, 5000);
  for (const file of ['FundRefreshEventService.gs','PublicApi.gs','FundJobHandler.gs','SheetChangeSignalService.gs'])
    vm.runInContext(fs.readFileSync(file,'utf8'), h.s);
  const events = h.s.FundRefreshEventService;
  const properties = new Map(), committed = new Map();
  const context = {
    year:'2026', nowMillis:()=>1000, uuid:crypto.randomUUID, createUuid:crypto.randomUUID,
    hash:h.ctx.hash, getProperty:k=>properties.get(k), setProperty:(k,v)=>properties.set(k,v),
    getProperties:()=>Object.fromEntries(properties), deleteProperty:k=>properties.delete(k),
    enqueueDownstream:()=>({queued:true}), enqueueFund:()=>({queued:true})
  };
  properties.set('SUPABASE_SHEET_TRIGGER_BINDINGS_V1',JSON.stringify({u:{handler:'handleFundSheetEdit',spreadsheetId:'qa'}}));
  h.ctx.stamp=()=>events.stamp(context);
  h.ctx.sourceVersion=h.ctx.hash;
  h.ctx.transactionMemo={};
  h.capture();
  const stale=h.published.at(-1).payload;
  function write(i) {
    const index=100+i*2;
    const commit=()=>{
      assert.ok(!committed.has(index+2));
      h.rows[index][5]=String(90000+i);
      committed.set(index+2,90000+i);
      return {ok:true};
    };
    const record=()=>{
      assert.ok(committed.has(index+2));
      return events.record({id:'qa-'+i,months:['2026-10'],startRow:index+2,numRows:1},context);
    };
    if(i%3===0){
      h.s.SupabaseService={requestFundRefreshAfterWrite:record};
      h.s.withFundSync_('2026',{},commit);
    }else if(i%3===1){
      h.s.FundJobHandler.execute({action:'updateFundTransaction',payload:{year:'2026',rowIndex:index+2,transaction:{amount:90000+i}}},
        {assertWorkbook:year=>assert.equal(year,'2026'),updateFundTransaction:commit,requestFundRefreshAfterWrite:record});
    }else{
      commit();
      const range={getGridId:()=>1,getRow:()=>index+2,getNumRows:()=>1,getColumn:()=>6};
      h.s.SheetChangeSignalService.record({triggerUid:'u',range},'fund','handleFundSheetEdit','qa',{...context,recordDurableEvent:record});
    }
  }
  for(let i=0;i<23;i++)write(i);
  context.enqueueFund=()=>{write(23);return {queued:true};};
  assert.equal(events.drain(context).admitted,23);
  context.enqueueFund=()=>({queued:true});
  assert.equal(events.drain(context).admitted,1);
  assert.equal(events.entries(context).length,0);
  h.capture();h.capture('2026-10');
  const fresh=h.published.at(-1).payload;
  const pages=require('../server/services/fund-transaction-page-service').createFundTransactionPageService();
  assert.throws(()=>pages.build({manifests:[stale],pageBundles:[fresh]}),{status:503});
  const all=[];
  for(let page=1;page<=Math.ceil(fresh.totalRows/50);page++){
    const result=pages.build({manifests:[fresh],pageBundles:[fresh],page,pageSize:50});
    assert.ok(result.transactions.length<=50);
    all.push(...result.transactions);
  }
  assert.equal(new Set(all.map(row=>row.rowIndex)).size,fresh.totalRows);
  assert.equal(committed.size,24);
  for(const [index,value] of committed) assert.equal(all.find(r=>r.rowIndex===index).amount,value);
});

test('Fund4.1: monthly and latest publication keep the original source read time across stages', () => {
  const h = harness();
  h.ctx.sourceVersion = value => 'version-' + value;
  const start = Date.now();
  h.capture('');
  const first = h.published[0].payload;
  assert.ok(Date.parse(first.fundCapturedAt) >= start && Date.parse(first.fundCapturedAt) <= Date.now());
  h.capture('2026-10');
  assert.equal(h.published[1].payload.fundCapturedAt, first.fundCapturedAt);
  assert.equal(h.published[1].payload.fundSourceVersion, first.fundSourceVersion);
});

test('Fund5.1: hand overview the verified source once without a second page fetch', () => {
  const h = harness(false, 1000, 5000);
  h.ctx.transactionMemo = {};
  h.ctx.reuseOverviewPages = true;
  h.capture();
  h.capture('2026-10');
  const item = h.getItem();
  let fetched = 0;
  const get = h.ctx.cache.getAll;
  h.ctx.cache.getAll = keys => {
    if (keys.some(key => key.includes(':page:'))) fetched++;
    return get(keys);
  };
  const load = () => h.s.FundTransactionSnapshotService.loadPages(item, h.ctx);
  const first = load();
  assert.equal(fetched, 0);
  assert.equal(first.length, 5);
  assert(first[0].rawDateValues[0][0] instanceof Date);
  assert.equal(h.ctx.transactionMemo.overviewPages, undefined);
  const second = load();
  assert.equal(fetched, 1);
  assert.deepEqual(plain(first), plain(second));
  first[0].displayValues[0][0] = 'tampered';
  assert.equal(second[0].displayValues[0][0], 'V0');
  assert.deepEqual(h.getItem(), item);
});

test('Fund5.1: reject outdated, missing and mixed captures and bound page retention', () => {
  for (const mode of ['off', 'changed', 'during', 'missing', 'other', 'large']) {
    const h = harness(false, 1000, mode === 'large' ? 6001 : 450);
    h.ctx.transactionMemo = {};
    h.ctx.reuseOverviewPages = mode !== 'off';
    h.capture();
    const item = h.getItem();
    if (mode === 'off' || mode === 'large') {
      assert.equal(h.ctx.transactionMemo.overviewPages, undefined);
      continue;
    }
    if (mode === 'changed') h.change();
    if (mode === 'during') {
      let calls = 0;
      h.ctx.stamp = () => ++calls === 1 ? 'v1' : 'v2';
    }
    if (mode === 'missing') h.scratch.clear();
    if (mode === 'other') {
      item.fundTransactionsCapture.id = 'different';
      for (const key of h.scratch.keys()) if (key.includes(':page:')) h.scratch.delete(key);
    }
    assert.equal(h.s.FundTransactionSnapshotService.loadPages(item, h.ctx), null, mode);
  }
});

test('direct edit reads a bounded narrow ledger once with the same full month and latest list',()=>{
  const prior=harness(false,1000,4100),direct=harness(false,5000,4100);
  for(const h of [prior,direct]){
    h.ctx.transactionMemo={}; h.ctx.reuseOverviewPages=true;
    h.capture(); h.capture('2026-10'); h.capture('2026-09');
  }
  assert.equal(prior.reads.length,5);
  assert.deepEqual(direct.reads,[2]);
  assert.deepEqual(direct.published,prior.published);
  const pages=direct.s.FundTransactionSnapshotService.loadPages(direct.getItem(),direct.ctx);
  assert.equal(pages[0].rawDateValues.length,4100);
  direct.change();
  assert.equal(direct.s.FundTransactionSnapshotService.loadPages(direct.getItem(),direct.ctx),null);
});
test('large or wide ledger keeps 1000-row reads and ordinary list requests stay at 200',()=>{
  const h=harness(false,5000,5001);
  assert.equal(h.ctx.readPage(2).nextRow,1002);
  h.rows.length=4000;
  h.mapContext.spreadsheet.getSheetByName().getLastColumn=()=>17;
  assert.equal(h.ctx.readPage(2).nextRow,1002);
  assert.equal(h.s.FundTransactionRepository.readSnapshot(h.mapContext.spreadsheet,{...h.mapContext,pageSize:5000,startRow:2}).nextRow,202);
});

for (const shape of ['empty', 'paged', 'large']) {
  test('month-first and recent-first produce the same rows, totals and full overview input: ' + shape, () => {
    const make = () => {
      const h = harness(shape === 'empty', 1000, shape === 'large' ? 4100 : 450);
      h.ctx.transactionMemo = {};
      h.ctx.reuseOverviewPages = true;
      h.ctx.sourceVersion = stamp => stamp;
      return h;
    };
    const ref = make(), candidate = make();
    ref.capture('');
    ref.capture('2026-10');
    ref.capture('2026-09');
    candidate.capture('2026-10');
    candidate.run(['fundTransactionsPublish', '', 0]);
    candidate.capture('2026-09');
    assert.deepEqual(candidate.reads, ref.reads);
    assert.equal(candidate.published.length, 3);
    const byMonth = h => Object.fromEntries(h.published.map(({ month, payload }) => {
      assert.equal(payload.fundSourceVersion, 'v1');
      delete payload.fundCapturedAt;
      return [month, payload];
    }));
    assert.deepEqual(byMonth(candidate), byMonth(ref));
    const overview = h => plain(h.s.FundTransactionSnapshotService.loadPages(h.getItem(), h.ctx));
    assert.deepEqual(overview(candidate), overview(ref));
  });
}

for (const mode of ['eviction', 'source change']) {
  test('month-first revalidates the source before writing the recent list after ' + mode, () => {
    const h = harness();
    h.ctx.transactionMemo = {};
    h.ctx.sourceVersion = stamp => stamp;
    h.capture('2026-10');
    if (mode === 'eviction') h.scratch.clear();
    else { h.change(); h.rows[448][5] = '543,21'; }
    let next = h.run(['fundTransactionsPublish', '', 0]).added[0];
    assert.deepEqual(plain(next), ['fundTransactionsScan', '', 2]);
    assert.equal(h.published.length, 1);
    for (let i = 0; next && i < 10; i++) next = h.run(next).added?.[0];
    assert.equal(h.published.length, 2);
    const payload = h.published[1].payload;
    assert.equal(payload.fundSourceVersion, mode === 'eviction' ? 'v1' : 'v2');
    assert.equal(payload.transactions[0].amount, mode === 'eviction' ? 1234567.89 : 543.21);
    assert.deepEqual(h.reads, [2, 202, 402, 2, 202, 402]);
  });
}
