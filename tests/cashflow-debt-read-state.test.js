const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const base = process.env.VTDB_CASHFLOW_TEST_SOURCE || process.cwd();
const file = p => fs.readFileSync(path.join(base, p), 'utf8');
const status = {};
vm.runInNewContext(ts.transpileModule(file('next-shell/lib/platform/cashflow-read-status.ts'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, { exports: status });
const source = file('next-shell/components/cashflow/CashflowModule.tsx');
const ast = ts.createSourceFile('CashflowModule.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function fn(name) {
  const node = ast.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === name);
  assert.ok(node, name);
  return node.getText(ast);
}
const input = { year: '2026', startDate: '2026-01-01', endDate: '2026-12-12', search: '', partner: '', page: 1 };
test('debt is unavailable until a successful read, and an HTTP error never becomes a confirmed zero', () => {
  const s = status.createCashflowReadStatus(), id = status.cashflowReadIdentity('debts', input);
  assert.equal(s.view('debts', id), 'idle');
  const first = s.begin('debts', id);
  assert.equal(s.view('debts', id), 'loading');
  s.fail(first, 'coverage incomplete');
  assert.equal(s.view('debts', id), 'error');
  const retry = s.begin('debts', id);
  assert.equal(s.view('debts', id), 'error', 'retain error until a valid recovery');
  s.succeed(retry);
  assert.equal(s.view('debts', id), 'ready');
  s.fail(first, 'late failure');
  assert.equal(s.view('debts', id), 'ready');
});
test('changed search/partner/page never reuses prior totals; same-query background refresh can keep valid data', () => {
  const s = status.createCashflowReadStatus(), id = status.cashflowReadIdentity('debts', input);
  s.succeed(s.begin('debts', id));
  for (const patch of [{ page: 2 }, { partner: 'new partner' }, { search: 'new search' }, { year: '2027' }]) assert.equal(s.view('debts', status.cashflowReadIdentity('debts', { ...input, ...patch })), 'idle');
  const token = s.begin('debts', id);
  assert.equal(s.view('debts', id), 'refreshing');
  s.end(token);
  assert.equal(s.view('debts', id), 'ready');
});
test('late completion cannot replace a newer page readiness or leave an abandoned request loading forever', () => {
  const s = status.createCashflowReadStatus(), firstId = status.cashflowReadIdentity('debts', input), secondId = status.cashflowReadIdentity('debts', { ...input, page: 2 });
  const a = s.begin('debts', firstId), b = s.begin('debts', secondId);
  s.succeed(b); s.succeed(a); s.end(a);
  assert.equal(s.view('debts', secondId), 'ready');
  assert.equal(s.view('debts', firstId), 'idle');
  const abandoned = s.begin('debts', firstId); s.end(abandoned);
  assert.equal(s.view('debts', firstId), 'idle');
});

test('actual Transactions render suppresses summary, empty text, footer and pager while unavailable; preserves filters/retry', () => {
  const context = vm.createContext({ require, exports: {}, money: value => Number(value || 0).toLocaleString('vi-VN'), amount: value => Number(value || 0), PAGE_SIZE: 50,
    dateKey: row => row.date, formatDisplayDate: d => d, Pager: props => React.createElement('div', { 'data-pager': true }, String(props.total)) });
  const compilerOptions = { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 };
  const placeholder = ast.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === 'CashflowReadPlaceholder');
  vm.runInContext(ts.transpileModule("import {jsx as x} from 'react/jsx-runtime';\n" + (placeholder?.getText(ast) || '') + '\n' + fn('Transactions'), { compilerOptions }).outputText, context);
  const props = { rows: [], debtMode: true, debtSummary: { receivable: 0, payable: 0, net: 0 }, total: 0, page: 1, canWrite: false, setPage() {}, edit() {}, remove() {}, retry() {}, reload() {} };
  for (const readState of ['idle', 'loading', 'error']) {
    const html = renderToStaticMarkup(React.createElement(context.Transactions, { ...props, readState }));
    assert.match(html, /Tìm công nợ/);
    assert.doesNotMatch(html, /Tổng hợp công nợ|Phải thu:|Phải trả:|Cân bằng:|Không có công nợ phù hợp|data-pager|<table|<tfoot/);
    assert.match(html, /role="status"/);
    if (readState === 'error') assert.match(html, /Thử tải lại/);
  }
  const empty = renderToStaticMarkup(React.createElement(context.Transactions, { ...props, readState: 'ready' }));
  assert.match(empty, /Không có công nợ phù hợp/);
  assert.match(empty, /Tổng hợp công nợ/);
  const signed = renderToStaticMarkup(React.createElement(context.Transactions, { ...props, readState: 'ready', debtSummary: { receivable: 100, payable: 150, net: -50 } }));
  assert.match(signed, /Phải trả ròng/);
  assert.match(signed, />50</);
});

test('HTTP 200 with an application failure cannot enter the client success cache', async () => {
  const cache = new Map();
  const context = vm.createContext({ URL, window: { location: { origin: 'http://127.0.0.1:4350' } }, cashflowResponseCache: cache, cashflowInflight: new Map(),
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: false, error: 'fixture application failure' }) }) });
  vm.runInContext(ts.transpileModule(fn('readSurface'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, context);
  await assert.rejects(context.readSurface('2026', 'transactions'), /fixture application failure/);
  assert.equal(cache.size, 0);
});

test('SSR surface failures stay distinct from a valid empty surface and an options-only error', async () => {
  const server = file('next-shell/lib/cashflow-server.ts');
  const serverAst = ts.createSourceFile('cashflow-server.ts', server, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const declaration = serverAst.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === 'loadCashflowInitial');
  const context = vm.createContext({ Error, exports: {}, TABLE_PAGE_SIZE: 50, loadServerWorkbookContext: async () => ({ year: '2026' }), validYear: x => x,
    cashflowInitialRange: () => ({ start: '2026-12-01', end: '2026-12-12' }), cashflowPeriodParams: r => r,
    assertFundSourceCoherence() {}, loadCashflowSurface: async ({ surface }) => {
      if (surface === 'overview' || surface === 'options') throw Error(surface + ' unavailable');
      return surface === 'transactions' ? { transactions: [], totalRows: 0, page: 1 } : { metrics: [], loans: [] };
    } });
  vm.runInContext(ts.transpileModule(declaration.getText(serverAst), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, context);
  const data = await context.loadCashflowInitial('2026');
  assert.equal(data.readErrors.overview, 'overview unavailable');
  assert.equal(data.readErrors.options, 'options unavailable');
  assert.equal(data.readErrors.transactions, undefined);
  let initializer;
  function visit(n) { if (ts.isVariableDeclaration(n) && n.name.getText(ast) === '[readStatus]') initializer = n.initializer.arguments[0]; ts.forEachChild(n, visit); } visit(ast);
  const initContext = vm.createContext({ createCashflowReadStatus: status.createCashflowReadStatus, cashflowReadIdentity: status.cashflowReadIdentity, year: '2026', initialRange: { start: '2026-12-01', end: '2026-12-12' }, initialData: data, initialError: '' });
  const seeded = vm.runInContext(ts.transpileModule('(' + initializer.getText(ast) + ')()', { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, initContext);
  assert.equal(seeded.view('overview', status.cashflowReadIdentity('overview', { ...input, startDate: '2026-12-01' })), 'error');
  assert.equal(seeded.view('transactions', status.cashflowReadIdentity('transactions', { ...input, startDate: '2026-12-01' })), 'ready');
});
