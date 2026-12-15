const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');

function harness(longContent = false, telemetry = false) {
  const headers = ['Số phiếu', 'Ngày', 'MỤC THU', 'MỤC CHI', 'Hình thức', 'Số tiền', 'Người Thu/Chi', 'Đối tác', 'Nội dung', 'Công nợ', '', 'Không qua Quỹ', '', ''];
  const transactions = Array.from({ length: 473 }, () => Array(14).fill(''));
  const t = (date, income, expense, amount, debt = '', offset = false) => ['v', date, income, expense, '', String(amount), 'actor', '', '', debt, '', offset ? 'TRUE' : 'FALSE', '', ''];
  transactions[0] = t('03/08/2026', 'Thu', '', 50);
  transactions[199] = t('05/08/2026', '', 'Chi', 20);
  transactions[200] = t('03/09/2026', 'Thu', '', 80);
  transactions[399] = t('05/09/2026', '', 'Chi', 10);
  transactions[400] = t('05/09/2026', 'Thu', '', 100000, '', true);
  transactions[401] = t('05/09/2026', '', 'Chi', 100000, 'Có');
  transactions[402] = t('05/09/2026', 'Rút tiền', '', 100000);
  transactions[403] = t('05/09/2026', '', 'Nộp vào TK', 100000);
  transactions[472] = t('08/10/2026', 'Thu', '', 100000);
  if (longContent) transactions[200][8] = '🚚Đông北'.repeat(20000);
  const l = (date, type, amount, nonFund = false) => ['loan', date, type, '', 'partner', String(amount), '', '', '', '', '', nonFund ? 'TRUE' : 'FALSE', '', ''];
  const loans = [l('03/08/2026', 'Vay', 100), l('05/08/2026', 'Trả nợ', 30), l('03/09/2026', 'Vay', 200), l('05/09/2026', 'Trả nợ', 40), l('06/09/2026', 'Trả lãi', 5), l('07/09/2026', 'Vay', 100000, true), l('01/01/2026', 'Vay', 100000)];
  const requests = [], logs = []; let marker = null;
  const sheets = Object.fromEntries([['NHAP_THUCHI', transactions], ['NHAP_VAY', loans]].map(([name, rows]) => [name, {
    getLastRow: () => rows.length + 1, getLastColumn: () => 14,
    getRange(row, col, height, width) {
      requests.push({ name, row, col, height, width });
      const cells = row === 1 ? [headers] : rows.slice(row - 2, row - 2 + height);
      return { getDisplayValues: () => cells.map((v) => v.slice(col - 1, col - 1 + width)),
        getValues: () => cells.map((v) => v.slice(col - 1, col - 1 + width).map((x) => /^\d{2}\/\d{2}\/\d{4}$/.test(x) ? new Date(x.slice(6), Number(x.slice(3, 5)) - 1, x.slice(0, 2)) : x)) };
    }
  }]));
  const named = { TMDK: '500', TKDK: '400', NGAYNHAPLIEU: '01/01/2026', NGAYTINHVAY: '07/01/2026', NOPTIEN: 'Nộp vào TK', RUTTIEN: 'Rút tiền', KHOANVAY: 'Khoản vay' };
  const ss = { getSheetByName: (name) => sheets[name], getRangeByName: (name) => named[name] === undefined ? null : ({ getDisplayValue: () => named[name], getValue: () => named[name] }) };
  class Today extends Date { constructor(...args) { super(...(args.length ? args : [2026, 9, 7, 12])); } }
  const sandbox = vm.createContext({ Date: Today, console: { log: line => logs.push(line) }, APP_CONFIG: { year: '2026', timezone: 'Asia/Ho_Chi_Minh' },
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => null }) }, SpreadsheetApp: { openById: () => ss },
    CacheService: { getScriptCache: () => ({ get: () => marker ? '1' : null, put() {}, getAll: (keys) => marker ? Object.fromEntries(keys.map((k) => [k, marker])) : {}, putAll(values) { Object.values(values).forEach((value) => assert.ok(Buffer.byteLength(value) < 100000)); } }) },
    Utilities: { formatDate: (d, _tz, pattern) => {
      const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, '0'), day = String(d.getDate()).padStart(2, '0');
      return pattern === 'yyyy-MM' ? `${y}-${m}` : pattern === 'MM/yyyy' ? `${m}/${y}` : `${y}-${m}-${day}`;
    } }
  });
  for (const f of ['NormalizationUtils.gs', ...(telemetry ? ['FundSourceProbeService.gs', 'FundTransactionRepository.gs'] : []), 'FundService.gs']) vm.runInContext(fs.readFileSync(f, 'utf8'), sandbox);
  return { sandbox, service: sandbox.FundService, requests, logs, marker: (v) => { marker = JSON.stringify(v); } };
}

test('actual paged Fund readers retain row indexes, dates, non-fund flags and financial parity across 200-row boundaries', () => {
  const h = harness(); const snapshot = {};
  for (const part of ['transactions', 'loans', 'settings']) {
    let row = 2; const all = [];
    do { const page = h.service.readOverviewSourcePage('2026', part, row, 9999); if (part === 'settings') snapshot.settings = page.rows; else all.push(...page.rows); row = page.nextRow; } while (row);
    if (part !== 'settings') snapshot[part] = all;
  }
  assert.ok(h.requests.every((r) => r.height <= 200));
  assert.equal(snapshot.transactions.find((r) => r.rowIndex === 402).offset, true);
  assert.equal(snapshot.transactions.at(-1).rowIndex, 474);
  assert.equal(snapshot.loans.find((r) => r.rowIndex === 7).nonFund, true);
  const result = h.service.getFundOverviewFromSnapshot({ month: '2026-09' }, snapshot);
  assert.deepEqual(JSON.parse(JSON.stringify(result.metrics.map((m) => m.value))), [1000, 280, 55, 225, 1225, 1225]);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), JSON.parse(JSON.stringify(h.service.getFundOverview('2026', { month: '2026-09', forceRefresh: true }))));
});

test('a forced Fund source read bypasses the previous cached overview instead of republishing it as fresh', () => {
  const h = harness(); h.marker({ ok: true, stale: true });
  assert.equal(h.service.getFundOverview('2026', { month: '2026-09' }).stale, true);
  const result = h.service.getFundOverview('2026', { month: '2026-09', forceRefresh: true });
  assert.equal(result.stale, undefined); assert.equal(result.metrics.find((m) => m.key === 'closingBalance').value, 1225);
});

test('Overview uses captured transaction pages with exact financial parity and no second transaction scan', () => {
  const h = harness(false, true), snapshot = { transactions: [], loans: [] };
  let row = 2;
  do {
    const page = h.service.readTransactionSourcePage('2026', row);
    snapshot.transactions.push(...h.service.getOverviewTransactionsFromPage(page));
    row = page.nextRow;
  } while (row);
  const transactionReads = h.requests.filter((r) => r.name === 'NHAP_THUCHI').length;
  snapshot.loans = h.service.readOverviewSourcePage('2026', 'loans', 2, 200).rows;
  snapshot.settings = h.service.readOverviewSourcePage('2026', 'settings', 2, 200).rows;
  for (const month of ['', '2026-08', '2026-09', '2026-10']) {
    const actual = h.service.getFundOverviewFromSnapshot({ month }, snapshot);
    const direct = harness().service.getFundOverview('2026', { month, forceRefresh: true });
    assert.deepEqual(JSON.parse(JSON.stringify(actual)), JSON.parse(JSON.stringify(direct)), month);
  }
  assert.equal(h.requests.filter((r) => r.name === 'NHAP_THUCHI').length, transactionReads);
  assert.equal(snapshot.transactions.at(-1).rowIndex, 474);
});

test('Fund runtime cache respects UTF-8 byte limits for long Vietnamese and emoji content', () => {
  const h = harness(true);
  assert.equal(h.service.getFundOverview('2026', { month: '2026-09', forceRefresh: true }).ok, true);
});

test('actual Fund source telemetry preserves overview pages/settings and instruments transaction-list native calls', () => {
  const baseline = harness(), timed = harness(false, true);
  for (const part of ['transactions', 'loans', 'settings']) {
    const original = baseline.service.readOverviewSourcePage('2026', part, 2, 200);
    const measured = timed.service.readOverviewSourcePage('2026', part, 2, 200);
    assert.deepEqual(JSON.parse(JSON.stringify(measured)), JSON.parse(JSON.stringify(original)));
  }
  assert.deepEqual(timed.requests, baseline.requests, 'telemetry must not add a Sheet read');
  timed.service.readTransactionSourcePage('2026', 202);
  const records = timed.logs.map(line => JSON.parse(line.split('fund_source_phase:')[1]));
  for (const scope of ['overviewTransactions', 'overviewLoans', 'overviewSettings', 'transactionPage']) {
    assert.ok(records.some(r => r.scope === scope && r.phase === 'openWorkbook' && r.event === 'end'));
  }
  for (const phase of ['getSheet', 'lastRow', 'lastColumn', 'headers', 'display', 'dates']) {
    assert.ok(records.some(r => r.scope === 'transactionPage' && r.phase === phase && r.event === 'end'));
  }
  assert.ok(records.every(r => r.event !== 'end' || r.ok === true));
  assert.ok(!timed.logs.join('\n').includes('actor'));
});

test('Fund5.1: reuse only the workbook handle, recheck routing and still read each page', () => {
  const h = harness(false, true);
  const reader = {}, opened = [];
  const book = h.sandbox.SpreadsheetApp.openById();
  let id = 'qa-a';
  h.sandbox.PropertiesService.getScriptProperties = () => ({ getProperty: () => id });
  h.sandbox.SpreadsheetApp.openById = value => { opened.push(value); return book; };
  for (const first of [2,202,402]) {
    const page = h.service.readTransactionSourcePage('2026', first, 200, reader);
    assert.equal(page.startRow, first);
    assert.equal(page.displayValues.length, first === 402 ? 73 : 200);
  }
  assert.deepEqual(opened,['qa-a']);
  id = 'qa-b';
  h.service.readTransactionSourcePage('2026', 2, 200, reader);
  h.service.readTransactionSourcePage('2027', 2, 200, reader);
  h.service.readTransactionSourcePage('2027', 2, 200, {});
  assert.deepEqual(opened,['qa-a','qa-b','qa-b','qa-b']);
});

test('Fund4.8: one workbook per worker route, fresh loan data and single last-row lookup per page', () => {
  const h = harness(false, true), reader = {}, opened = [];
  const book = h.sandbox.SpreadsheetApp.openById();
  const sheet = book.getSheetByName('NHAP_VAY');
  let id = 'qa-a', lastRowReads = 0;
  const getLastRow = sheet.getLastRow;
  sheet.getLastRow = () => { lastRowReads++; return getLastRow(); };
  h.sandbox.PropertiesService.getScriptProperties = () => ({ getProperty: () => id });
  h.sandbox.SpreadsheetApp.openById = value => { opened.push(value); return book; };
  h.service.readTransactionSourcePage('2026', 2, 200, reader);
  const page = () => h.service.readOverviewSourcePage('2026', 'loans', 2, 200, reader);
  assert.equal(page().rows[0].amount, 100);
  h.service.readOverviewSourcePage('2026', 'settings', 2, 200, reader);
  assert.deepEqual(opened, ['qa-a']);
  assert.equal(lastRowReads, 1);
  const requests = h.requests.length;
  assert.equal(page().rows[0].amount, 100);
  assert.ok(h.requests.length > requests);
  id = 'qa-b';
  page();
  h.service.readOverviewSourcePage('2027', 'loans', 2, 200, reader);
  h.service.readOverviewSourcePage('2027', 'loans', 2, 200, {});
  h.service.readOverviewSourcePage('2027', 'loans', 2, 200);
  assert.deepEqual(opened, ['qa-a', 'qa-b', 'qa-b', 'qa-b', 'qa-b']);
  assert.equal(lastRowReads, 6);
});

for (const count of [200, 201]) {
  test('priority loan snapshot requires all source rows at boundary ' + count, () => {
    const h = harness();
    for (const file of ['FundLoanRepository.gs', 'FundLoanService.gs', 'FundSyncService.gs']) {
      vm.runInContext(fs.readFileSync(file, 'utf8'), h.sandbox);
    }
    const sheet = h.sandbox.SpreadsheetApp.openById().getSheetByName('NHAP_VAY');
    sheet.getLastRow = () => count + 1;
    sheet.getRange = (row, column, height) => {
      assert.equal(row, 2);
      assert.equal(height, 200);
      return {
        getValues: () => Array.from({ length: height }, () => [new Date(2026, 9, 1)]),
        getDisplayValues: () => Array.from({ length: height }, (_, i) =>
          ['S' + i, '01/10/2026', 'Vay', '', 'QA', '400', '', '', '', '', '', 'FALSE', '', ''])
      };
    };
    const writes = [];
    const proof = h.sandbox.FundSyncService.publishSmallLoanBook('2026', {
      stamp: () => 'stable', sourceVersion: String, hash: String,
      read: (...args) => h.service.readOverviewSourcePage('2026', ...args)
    }, {
      clean: String, nowISOString: () => '2026-10-01T00:00:00Z',
      fromRows: loans => h.service.getFundLoanOverviewFromSnapshot({ month: '' }, { loans }),
      upsertRows: (_, [row]) => writes.push(row.payload), writeSyncStatus() {}
    });
    if (count === 201) {
      assert.equal(proof, null);
      assert.equal(writes.length, 0);
    } else {
      assert.equal(writes.length, 1);
      assert.equal(writes[0].loans.length, 200);
      assert.equal(writes[0].metrics.find(m => m.key === 'outstanding').value, 80000);
    }
  });
}

test('compact loan reads continue after 1200 rows and gaps, wide sheets retain the 200 row bound', () => {
  const h = harness(false, true);
  const sheet = h.sandbox.SpreadsheetApp.openById().getSheetByName('NHAP_VAY');
  sheet.getLastRow = () => 1203;
  sheet.getRange = (start, col, count) => ({
    getDisplayValues: () => Array.from({ length: count }, (_, i) => {
      const row = start + i;
      return [2, 1201, 1202, 1203].includes(row)
        ? ['L' + row, '05/12/2026', 'Vay', '', 'QA', String(row)]
        : Array(14).fill('');
    }),
    getValues: () => Array.from({ length: count }, () => [new Date(2026, 11, 5)])
  });
  const read = (compactLoans, start = 2) => h.service.readOverviewSourcePage('2026', 'loans', start, 200, { compactLoans });
  assert.equal(read(false).nextRow, 202);
  sheet.getLastColumn = () => 17;
  assert.equal(read(true).nextRow, 202);
  sheet.getLastColumn = () => 16;
  const page = read(true);
  assert.equal(page.nextRow, 1202);
  const last = read(true, page.nextRow);
  assert.equal(last.nextRow, 0);
  assert.deepEqual([...page.rows, ...last.rows].map(r => [r.rowIndex, r.amount]), [[2,2],[1201,1201],[1202,1202],[1203,1203]]);
});

function compactOverview() {
  const h = harness();
  vm.runInContext(fs.readFileSync('FundOverviewSnapshotService.gs', 'utf8'), h.sandbox);
  const service = h.sandbox.FundOverviewSnapshotService;
  const cache = new Map(), reads = [], gets = [];
  let revision = 1, id = 0;
  const context = {
    uuid: () => String(++id), stamp: () => '2026|' + revision, sourceVersion: String,
    hash: raw => require('node:crypto').createHash('sha256').update(raw).digest('hex'),
    cache: {
      putAll: entries => Object.entries(entries).forEach(([k, v]) => cache.set(k, v)),
      getAll: keys => { gets.push(keys.length); return Object.fromEntries(keys.map(k => [k, cache.get(k)])); }
    },
    readCapturedTransactions: () => {
      const rows = [];
      for (let row = 2; row;) {
        const page = h.service.readOverviewSourcePage('2026', 'transactions', row, 200);
        rows.push(...page.rows);
        row = page.nextRow;
      }
      return rows;
    },
    read: (part, row, limit) => {
      reads.push([part, row]);
      return h.service.readOverviewSourcePage('2026', part, row, limit);
    },
    canContinueCapture: () => true
  };
  const item = {}, first = service.start(item, context);
  return { ...h, item, context, reads, gets, cache, change: () => revision++,
    run: (task = first) => service.run(task, item, context).added[0],
    load: () => service.load(item, context) };
}

test('compact overview joins bounded reads, verifies cached blocks once and preserves financial results', () => {
  const h = compactOverview();
  assert.equal(h.run(), undefined);
  assert.deepEqual(h.reads, [['loans', 2], ['settings', 2]]);
  const snapshot = h.load();
  assert.equal(h.gets.length, 1);
  assert.equal(snapshot.transactions.length, 9);
  assert.equal(snapshot.loans.length, 7);
  assert.equal(snapshot.transactions[0].dateObj.getFullYear(), 2026);
  assert.deepEqual(Array.from(h.service.getFundOverviewFromSnapshot({month:'2026-09'}, snapshot).metrics, m=>m.value),
    [1000, 280, 55, 225, 1225, 1225]);
  h.cache.delete([...h.cache.keys()][0]);
  assert.equal(h.load(), null);
});

for (const part of ['loans', 'settings']) {
  test('compact capture discards changed source while reading ' + part, () => {
    const h = compactOverview(), read = h.context.read;
    h.context.read = (...args) => { const page = read(...args); if (args[0] === part) h.change(); return page; };
    assert.deepEqual(Array.from(h.run()), ['fundCapture','transactions',2]);
    assert.equal(h.item.fundCapture.ready, false);
    assert.equal(h.load(), null);
    assert.equal(h.reads.length, part === 'loans' ? 1 : 2);
  });
  test('compact retry after failure in ' + part + ' never duplicates an earlier block', () => {
    const h = compactOverview(), read = h.context.read;
    h.context.read = (...args) => { if (args[0] === part) throw Error('read failed'); return read(...args); };
    assert.throws(() => h.run(), /read failed/);
    assert.equal(h.item.fundCapture.counts.transactions, 0);
    h.context.read = read;
    assert.equal(h.run(), undefined);
    assert.equal(h.load().transactions.length, 9);
    assert.equal(h.load().loans.length, 7);
  });
}

test('compact capture yields the exact loan cursor when there is a second page', () => {
  const h = compactOverview(), read = h.context.read;
  h.context.read = (part,row,limit) => part === 'loans' && row===2 ?
    {rows:[{amount:1}], nextRow:3} : read(part,row,limit);
  const second = h.run();
  assert.deepEqual(Array.from(second), ['fundCapture','loans',3]);
  assert.equal(h.load(), null);
  const settings = h.run(second);
  assert.deepEqual(Array.from(settings), ['fundCapture','settings',2]);
  h.run(settings);
  assert.equal(h.load().loans.length, 7);
});

test('compact capture stops before settings if time runs short and never joins a new transaction scan', () => {
  const h = compactOverview();
  h.context.canContinueCapture = () => h.reads.length === 0;
  assert.deepEqual(Array.from(h.run()), ['fundCapture','settings',2]);
  assert.equal(h.load(), null);
  const miss = compactOverview();
  miss.context.readCapturedTransactions = () => null;
  assert.deepEqual(Array.from(miss.run()), ['fundCapture','transactions',202]);
  assert.deepEqual(miss.reads,[['transactions',2]]);
});

test('failed compact cache write keeps the durable cursor clean and retryable', () => {
  const h = compactOverview(), put = h.context.cache.putAll;
  h.context.cache.putAll = values => {
    const first = Object.keys(values)[0];
    put({[first]: values[first]});
    throw Error('cache interrupted');
  };
  assert.throws(() => h.run(), /cache interrupted/);
  assert.equal(h.item.fundCapture.ready, false);
  assert.equal(h.item.fundCapture.counts.transactions, 0);
  h.context.cache.putAll = put;
  assert.equal(h.run(), undefined);
  assert.equal(h.load().transactions.length, 9);
  h.cache.set([...h.cache.keys()][0], 'corrupt');
  assert.equal(h.load(), null);
});

test('large compact capture bounds cache writes and resumes loans separately', () => {
  const h = compactOverview(), put = h.context.cache.putAll, sizes = [];
  h.context.readCapturedTransactions = () => [{ content:'x'.repeat(128*16000) }];
  h.context.cache.putAll = values => {sizes.push(Object.keys(values).length);put(values);};
  const loans = h.run();
  assert.deepEqual(sizes, [128, 1]);
  assert.deepEqual(Array.from(loans), ['fundCapture','loans',2]);
  assert.deepEqual(h.reads, []);
  h.run(h.run(loans));
  assert.equal(h.load().transactions[0].content.length, 128*16000);
});
