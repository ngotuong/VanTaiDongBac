const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

function helpers() {
  const source = fs.readFileSync('next-shell/lib/platform/export-card.ts', 'utf8') + '\nexport { normalizeExportLayout, measureExportCardHeight };';
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  vm.runInNewContext(js, { exports, require: () => ({ showToast() {} }), URL, Blob, atob,
    window: { getComputedStyle: () => ({ borderLeftWidth: '0', borderRightWidth: '0', paddingRight: '0' }) } });
  return exports;
}
const normalizer = () => helpers().normalizeExportLayout;

test('hidden descendants at viewport origin do not widen an offscreen export stage', () => {
  const card = {
    getBoundingClientRect: () => ({ left: -100000, width: 720 }), offsetWidth: 720, scrollWidth: 718,
    querySelectorAll: () => [
      { getBoundingClientRect: () => ({ right: 0, width: 0, height: 0 }) },
      { getBoundingClientRect: () => ({ right: -99290, width: 100, height: 24 }) }
    ]
  };
  assert.equal(helpers().measureRenderedExportWidth(card), 720);
});

function disclosure(open) {
  const details = { open, children: [] };
  for (const tagName of ['SUMMARY', 'SECTION']) {
    const child = { tagName, remove() { details.children = details.children.filter(item => item !== child); } };
    details.children.push(child);
  }
  return details;
}

test('payroll PNG clone is opaque and omits closed evidence without opening it or changing the source', () => {
  const source = disclosure(false);
  const closed = disclosure(false);
  const open = disclosure(true);
  const styles = {};
  const card = {
    classList: { contains: name => name === 'payroll-explanation-modal' },
    style: { setProperty: (name, value) => { styles[name] = value; } },
    querySelectorAll: selector => selector === 'details:not([open])' ? [closed] : selector === 'details' ? [closed, open] : []
  };
  normalizer()(card);
  assert.equal(styles.animation, 'none');
  assert.equal(styles.opacity, '1');
  assert.equal(styles.transform, 'none');
  assert.equal(closed.open, false);
  assert.deepEqual(closed.children.map(child => child.tagName), ['SUMMARY']);
  assert.equal(open.children.length, 2);
  assert.equal(source.children.length, 2);
  assert.equal(source.open, false);
});

test('other report exports retain their existing expanded-detail behavior', () => {
  const details = disclosure(false);
  const styles = {};
  normalizer()({
    classList: { contains: () => false },
    style: { setProperty: (name, value) => { styles[name] = value; } },
    querySelectorAll: selector => selector === 'details' ? [details] : []
  });
  assert.equal(details.open, true);
  assert.equal(details.children.length, 2);
  assert.equal(styles.opacity, undefined);
});

test('payroll height uses the document box while ordinary cards retain their overflow safety margin', () => {
  const measure = helpers().measureExportCardHeight;
  const card = {
    classList: { contains: () => true },
    getBoundingClientRect: () => ({ height: 620.25 }),
    scrollHeight: 900, offsetHeight: 900,
    querySelector: () => null
  };
  assert.equal(measure(card), 623);
  card.classList.contains = () => false;
  assert.equal(measure(card), 924);
});

test('PNG matched badge contains a visible text tick without changing the live SVG or its label', () => {
  const live = { textContent: '', accessibleName: 'Đã khớp', children: ['svg'] };
  const styles = {};
  const clone = { ...live, style: { setProperty: (key, value) => { styles[key] = value; } } };
  normalizer()({
    classList: { contains: () => true }, style: { setProperty() {} },
    querySelectorAll: selector => selector === '.payroll-explanation-check' ? [clone] : []
  });
  assert.equal(clone.textContent, '✓');
  assert.equal(clone.accessibleName, 'Đã khớp');
  assert.equal(styles.color, '#047857');
  assert.equal(styles['font-family'], 'Arial, sans-serif');
  assert.deepEqual(live, { textContent: '', accessibleName: 'Đã khớp', children: ['svg'] });
});
