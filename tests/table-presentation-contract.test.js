const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('record tables share a 50-row newest-first presentation contract', async () => {
  const contract = read('next-shell/lib/platform/table-contracts.ts');
  const manage = read('next-shell/components/manage/ManageReadOnlyModule.tsx');
  const catalog = read('next-shell/components/catalog/CatalogModule.tsx');
  const cashflow = read('next-shell/components/cashflow/CashflowModule.tsx');
  assert.match(contract, /TABLE_PAGE_SIZE = 50/);
  assert.match(contract, /rightDate\.localeCompare\(leftDate\)/);
  assert.match(contract, /return rightIndex - leftIndex/);
  assert.match(manage, /sortRowsNewestFirst\([\s\S]*data\?\.headers\|\|\[\]\)/);
  assert.match(catalog, /sortRowsNewestFirst\([\s\S]*data\?\.headers\|\|\[\]\)/);
  for (const source of [manage, catalog, cashflow]) assert.match(source, /PAGE_SIZE=TABLE_PAGE_SIZE|PAGE_SIZE = TABLE_PAGE_SIZE/);
  const { pathToFileURL } = require('node:url');
  const module = await import(pathToFileURL(path.join(root, 'next-shell/lib/platform/table-contracts.ts')).href);
  const sorted = module.sortRowsNewestFirst([
    { rowIndex: 2, values: ['2026-01-15', 21000] },
    { rowIndex: 4, values: ['2026-11-28', 24000] },
    { rowIndex: 3, values: ['2026-11-28', 23000] },
  ], ['Ngày áp dụng', 'Giá dầu áp dụng']);
  assert.deepEqual(sorted.map((row) => row.rowIndex), [4, 3, 2]);
});

test('debt totals subtract payables and label the net result explicitly', () => {
  const cashflow = read('next-shell/components/cashflow/CashflowModule.tsx');
  assert.match(cashflow, /row\.type === 'Thu' \? 1 : -1/);
  assert.match(cashflow, /Phải thu ròng/);
  assert.match(cashflow, /Phải trả ròng/);
  assert.match(cashflow, /Ròng trang/);
  assert.doesNotMatch(cashflow, /pageRemainingDebt = props\.rows\.reduce\(\(sum, row\) => sum \+ Number/);
});

test('report, manage, catalog and cashflow tabs share the overflow affordance', () => {
  const css = read('next-shell/app/platform.css');
  for (const file of [
    'next-shell/components/report/ReportModule.tsx',
    'next-shell/components/manage/ManageReadOnlyModule.tsx',
    'next-shell/components/catalog/CatalogModule.tsx',
    'next-shell/components/cashflow/CashflowModule.tsx',
  ]) {
    assert.match(read(file), /useHorizontalScrollAffordance/);
  }
  assert.match(css, /\.platform-scroll-tabs/);
  assert.match(css, /data-scroll-right="true"/);
});
