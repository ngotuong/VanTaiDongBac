const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

// Render the real component and context; no browser, live API or Sheet writes.
const modules = new Map();
function load(file) {
  file = path.resolve(file);
  if (modules.has(file)) return modules.get(file).exports;
  const module = { exports: {} }; modules.set(file, module);
  const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true }
  }).outputText;
  const localRequire = (name) => {
    if (name.endsWith('.css')) return {};
    if (!name.startsWith('.')) return require(name);
    const base = path.resolve(path.dirname(file), name);
    const resolved = [base, base + '.ts', base + '.tsx', base + '.js'].find((item) => fs.existsSync(item) && fs.statSync(item).isFile());
    assert.ok(resolved, `Missing component dependency: ${name}`);
    return load(resolved);
  };
  vm.runInThisContext(`(function(require,module,exports){${source}\n})`, { filename: file })(localRequire, module, module.exports);
  return module.exports;
}
const { CashflowModule, FundPublicationNotice } = load('next-shell/components/cashflow/CashflowModule.tsx');
const { WorkbookContextProvider } = load('next-shell/components/platform/WorkbookContextProvider.tsx');

for (const [publicationState, expected] of [
  ['behind', 'Số dư có thể chưa tính đủ'],
  ['different', 'đang dùng hai phiên bản khác nhau'],
  ['unknown', 'Chưa kiểm tra được số dư'],
  ['current', ''], [undefined, '']
]) {
  test(`fund overview renders accessible publication status for ${publicationState}`, () => {
    const year = '2026';
    const initialData = {
      year, overview: { publicationState, metrics: [], months: [], incomeCategories: [], expenseCategories: [] }, transactions: { transactions: [] },
      loans: { metrics: [], months: [], loans: [], recentRows: [] }, options: {}, warnings: []
    };
    const html = renderToStaticMarkup(React.createElement(WorkbookContextProvider, {
      value: {
        user: { id: 'qa', displayName: 'QA', role: 'shareholder' },
        workbook: { module: 'cashflow', year, activeYear: year, availableYears: [year], readOnly: true },
        correlationId: 'qa'
      }
    }, React.createElement(CashflowModule, { initialData })));
    assert.match(html, /Tổng quan/);
    if (expected) assert.match(html, new RegExp('<aside[^>]+role="status">[^<]*' + expected));
    else assert.doesNotMatch(html, /Số dư có thể chưa tính đủ|đang dùng hai phiên bản|Chưa kiểm tra được số dư/);
  });
}

test('loan balance warnings are accessible and clear on matching data', () => {
  const render = state => renderToStaticMarkup(React.createElement(FundPublicationNotice, { view: 'loans', state }));
  assert.match(render('behind'), /role="status">Dư nợ có thể chưa tính khoản thanh toán mới/);
  assert.match(render('different'), /Khoản vay và danh sách thu chi/);
  assert.match(render('unknown'), /Chưa xác minh được dữ liệu khoản vay/);
  assert.equal(render('current'), '');
  assert.equal(render(undefined), '');
});
