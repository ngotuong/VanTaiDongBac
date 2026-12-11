const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.resolve(__dirname, '..', 'DailyBusinessSummaryService.gs'), 'utf8');

function sheet(headerRow, headers, rows) {
  return {
    getLastRow: () => headerRow + rows.length,
    getLastColumn: () => headers.length,
    getRange(row) {
      if (row === headerRow) return { getDisplayValues: () => [headers] };
      return { getValues: () => rows };
    }
  };
}

function context(overrides = {}) {
  return {
    nowDate: () => new Date(2026, 7, 15, 12),
    nowISOString: () => '2026-08-15T05:00:00.000Z',
    formatDate(date, pattern) {
      const y = date.getFullYear(); const m = String(date.getMonth() + 1).padStart(2, '0'); const d = String(date.getDate()).padStart(2, '0');
      return pattern === 'yyyy-MM-dd' ? `${y}-${m}-${d}` : `${d}/${m}/${y}`;
    },
    upsertRows() {}, writeSyncStatus() {},
    ...overrides
  };
}

test('a row with a blank/invalid Doanh thu does not throw and does not block the pipeline', () => {
  const headers = ['Ngày', 'Biển số', 'Dự án', 'Số chuyến', 'Khối lượng', 'Doanh thu'];
  const rows = [
    ['14/08/2026', '20H-001', 'A', 3, 75, 9000000],
    // Row 1824-style gap: trips/volume present, revenue blank -> not a number.
    ['14/08/2026', '20H-002', 'B', 2, 40, '']
  ];
  const sandbox = { APP_CONFIG: { spreadsheetId: 'transport-id' }, SpreadsheetApp: { openById: () => ({ getSheetByName: (name) => (name === 'XL_VanChuyen' ? sheet(1, headers, rows) : null) }), flush() {} } };
  vm.runInNewContext(source, sandbox);

  const upserts = [];
  const statuses = [];
  let result;
  assert.doesNotThrow(() => {
    result = sandbox.DailyBusinessSummaryService.sync(context({
      upsertRows: (table, values, conflict) => upserts.push({ table, values, conflict }),
      writeSyncStatus: (...args) => statuses.push(args)
    }));
  });

  assert.equal(result.ok, true);
  assert.equal(result.available, false);
  assert.equal(result.offendingRow, 3); // header row 1 + first data row 2 + second data row index
  assert.match(result.qualityReason, /dòng 3/);
  assert.equal(result.trips, undefined);
  assert.equal(result.revenue, undefined);
  // The unavailable marker is still published, so a stale prior digest
  // cannot linger silently without a reason.
  assert.equal(upserts.length, 1);
  assert.equal(upserts[0].values[0].payload.available, false);
  assert.equal(statuses.length, 1);
  assert.equal(statuses[0][2], 'ok');
});

test('a clean day with valid numbers still publishes the real financial digest', () => {
  const headers = ['Ngày', 'Biển số', 'Dự án', 'Số chuyến', 'Khối lượng', 'Doanh thu'];
  const rows = [['14/08/2026', '20H-001', 'A', 3, 75, 9000000]];
  const sandbox = { APP_CONFIG: { spreadsheetId: 'transport-id' }, SpreadsheetApp: { openById: () => ({ getSheetByName: (name) => (name === 'XL_VanChuyen' ? sheet(1, headers, rows) : null) }), flush() {} } };
  vm.runInNewContext(source, sandbox);
  const result = sandbox.DailyBusinessSummaryService.sync(context());
  assert.equal(result.available, true);
  assert.equal(result.trips, 3);
  assert.equal(result.revenue, 9000000);
  assert.equal(result.offendingRow, undefined);
});
