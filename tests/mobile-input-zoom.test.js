import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(import.meta.dirname, '..');
const layout = fs.readFileSync(path.join(root, 'next-shell/app/layout.jsx'), 'utf8');
const platformCss = fs.readFileSync(path.join(root, 'next-shell/app/platform.css'), 'utf8');

test('viewport preserves manual zoom instead of disabling it globally', () => {
  assert.match(layout, /export const viewport = \{ width: 'device-width', initialScale: 1, themeColor:/);
  assert.doesNotMatch(layout, /maximumScale|userScalable/);
});

test('all mobile editable and selectable controls use the iOS-safe 16px minimum', () => {
  const guard = platformCss.slice(platformCss.indexOf('Mobile input zoom guard'));

  assert.match(guard, /@media \(max-width: 768px\)/);
  assert.match(guard, /input:not\(\[type='checkbox'\]\):not\(\[type='radio'\]\):not\(\[type='hidden'\]\)/);
  assert.match(guard, /html body select/);
  assert.match(guard, /html body textarea/);
  assert.match(guard, /\[contenteditable='true'\]/);
  assert.match(guard, /--platform-control-font-size: 16px/);
  assert.match(guard, /font-size: 16px !important/);
});

test('mobile zoom guard keeps the approved compact control geometry unchanged', () => {
  assert.match(platformCss, /--platform-control-height: 38px/);
  assert.doesNotMatch(
    platformCss.slice(platformCss.indexOf('Mobile input zoom guard')),
    /height:\s*16px|min-height:\s*16px|max-height:\s*16px/,
  );
});

test('final mobile period lock isolates Fund filter rows from the desktop display-contents grid', () => {
  const lock = platformCss.slice(platformCss.indexOf('Quỹ shared-filter grid contract'));

  assert.match(lock, /@media \(max-width: 480px\)/);
  assert.match(lock, /cashflow-shared-filter \.cashflow-filter-grid \{[\s\S]*display: grid !important;[\s\S]*grid-template-areas:[\s\S]*"dates quick"[\s\S]*"search action" !important/);
  assert.match(lock, /@media \(max-width: 480px\)[\s\S]*cashflow-shared-filter \.cashflow-filter-grid \{[\s\S]*--cashflow-mobile-separator-width: 11px;[\s\S]*grid-template-columns: minmax\(0, 1fr\) var\(--cashflow-mobile-separator-width\) minmax\(0, 1fr\) !important;[\s\S]*"dates dates dates"[\s\S]*"quick spacer action"[\s\S]*"search search search" !important/);
  assert.match(lock, /cashflow-shared-filter \.cashflow-filter-row-bottom \{[\s\S]*display: grid !important;[\s\S]*grid-template-columns: minmax\(0, 1fr\) var\(--cashflow-mobile-separator-width\) minmax\(0, 1fr\) !important/);
  assert.match(lock, /cashflow-shared-filter \.cashflow-date-input \{[\s\S]*width: 100% !important;[\s\S]*min-width: 0 !important;[\s\S]*max-width: none !important/);
  assert.match(lock, /cashflow-shared-filter \.cashflow-filter-actions \{[\s\S]*width: 100% !important;[\s\S]*min-width: 0 !important;[\s\S]*max-width: none !important/);
  assert.match(lock, /cashflow-shared-filter \.cashflow-quick-period-select\.platform-content-select[\s\S]*width: 100% !important;[\s\S]*max-width: none !important/);
});

test('final Report quick-period lock wins the late 14px rule on mobile', () => {
  const marker = platformCss.indexOf('Quỹ shared-filter grid contract');
  const lateCompactRule = platformCss.indexOf('font-size: 14px !important', platformCss.indexOf('Report month-filter contract'));
  const lock = platformCss.slice(marker);

  assert.ok(marker > lateCompactRule);
  assert.match(lock, /@media \(max-width: 768px\)/);
  assert.match(lock, /#reportsView \.report-quick-period-select\.platform-content-select[\s\S]*font-size: 16px !important/);
});
