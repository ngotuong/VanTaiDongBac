const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

function loadService(overrides = {}) {
  const vmContext = vm.createContext({});
  new vm.Script(read('ReportSyncService.gs'), { filename: 'ReportSyncService.gs#test' }).runInContext(vmContext);
  const calls = { bundles: [], dashboards: [], payrollExplanations: [], upserts: [], statuses: [], batchStarts: 0 };
  const syncTime = '2026-07-11T15:00:00.000Z';
  const dataVersion = 'data-version-1';
  const reportMonths = ['05/2026', '06/2026', '07/2026'];
  const context = {
    spreadsheetId: 'synthetic-transport-sheet',
    clean(value) {
      return value === null || value === undefined ? '' : String(value).trim();
    },
    nowISOString() { return syncTime; },
    getReportBundle(month, forceRefresh, options) {
      calls.bundles.push({ month, forceRefresh, options });
      return { overview: { months: [['Tháng'], ...reportMonths.map((item) => [item])] }, selected: month };
    },
    beginReportRefreshBatch() { calls.batchStarts += 1; return dataVersion; },
    getReportDataVersion() { return dataVersion; },
    beginPublicationRead() { return 'synthetic-read-token'; },
    getReportCacheVersion() { return 'v13'; },
    buildReportBundleRow(options) {
      return {
        spreadsheet_id: options.spreadsheetId,
        report_month: options.reportMonth,
        source_sheet_names: options.sourceSheetNames,
        payload: options.bundle,
        cache_version: options.cacheVersion,
        source_data_version: options.dataVersion,
        details_hash: 'synthetic-hash',
        synced_at: options.syncedAt
      };
    },
    upsertReportBundle(options) { calls.upserts.push({ operation: 'reportBundle', options }); },
    syncPayrollExplanations(month, version) { calls.payrollExplanations.push({ month, version }); return { ok: true }; },
    getDashboard(month, forceRefresh) {
      calls.dashboards.push({ month, forceRefresh });
      return { latestTrips: { date: '04/07/2026', trips: [] } };
    },
    getReportSheet() {
      return {
        getLastRow: () => 4,
        getLastColumn: () => 17,
        getRange: () => ({
          getDisplayValues: () => [['Tháng'], ...reportMonths.map((item) => [item])]
        })
      };
    },
    upsertRows(tableName, rows, onConflict) {
      calls.upserts.push({ tableName, rows, onConflict });
    },
    writeSyncStatus(...args) { calls.statuses.push(args); },
    runSyncStep(results, errors, name, fn) {
      try { results.push({ name, result: fn() }); }
      catch (error) { errors.push({ name, error: error.message }); }
    },
    isManageSheetName(name) { return /^NL_/.test(name); },
    getTransportRowsMonthKeys(rows) { return rows.length ? ['2026-07'] : []; },
    normalizeYearMonthKey(month) {
      const match = String(month).match(/^(\d{2})\/(\d{4})$/);
      return match ? `${match[2]}-${match[1]}` : '';
    },
    formatMonthKeyForReport(month) {
      const [year, value] = month.split('-');
      return `${value}/${year}`;
    },
    ...overrides
  };
  return { service: vmContext.ReportSyncService, context, calls, syncTime, dataVersion };
}

test('report bundle and dashboard sync preserve rows, conflict key, status, and response', () => {
  const { service, context, calls, syncTime, dataVersion } = loadService();
  const report = service.syncReportBundle('latest', context);
  const dashboard = service.syncDashboard(context);
  assert.deepEqual(JSON.parse(JSON.stringify(report)), {
    ok: true, table: 'report_bundles', spreadsheetId: 'synthetic-transport-sheet',
    reportMonth: '07/2026', dataVersion, syncedAt: syncTime
  });
  assert.deepEqual(calls.payrollExplanations, [{ month: '07/2026', version: dataVersion }]);
  assert.deepEqual(JSON.parse(JSON.stringify(dashboard)), {
    ok: true, table: 'report_bundles', reportMonth: '__dashboard_latest__', dataVersion, syncedAt: syncTime
  });
  assert.deepEqual(JSON.parse(JSON.stringify(calls.upserts)), [
    {
      operation: 'reportBundle',
      options: {
        spreadsheetId: 'synthetic-transport-sheet', reportMonth: '07/2026',
        sourceSheetNames: ['BC_TongQuan', 'BC_BangLuong', 'BC_TongHopXe', 'BC_TongHopDuAn'],
        bundle: { overview: { months: [['Tháng'], ['05/2026'], ['06/2026'], ['07/2026']] }, selected: '07/2026' },
        cacheVersion: 'v13', dataVersion, readToken: 'synthetic-read-token', syncedAt: syncTime
      }
    },
    {
      tableName: 'report_bundles',
      rows: [{
        spreadsheet_id: 'synthetic-transport-sheet', report_month: '__dashboard_latest__',
        source_sheet_names: ['BC_TongQuan', 'NL_VanChuyen'],
        payload: { latestTrips: { date: '04/07/2026', trips: [] } },
        cache_version: 'v13', source_data_version: dataVersion,
        details_hash: 'synthetic-hash', synced_at: syncTime
      }],
      onConflict: 'spreadsheet_id,report_month'
    }
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(calls.statuses)), [
    ['dashboard', 'transport', 'ok', 'Dashboard cache synced.', syncTime]
  ]);
  assert.equal(calls.bundles[0].month, '07/2026');
});

test('full report sync preserves Sheet month order, all target, and isolated errors', () => {
  const original = loadService();
  const result = original.service.syncAllReportBundles(original.context);
  assert.deepEqual(JSON.parse(JSON.stringify(result.months)), ['05/2026', '06/2026', '07/2026', 'Tất cả']);
  assert.equal(result.synced, 4);
  assert.equal(result.failed, 0);
  assert.equal(result.dataVersion, original.dataVersion);
  assert.equal(original.calls.batchStarts, 1);
  assert.deepEqual(original.calls.payrollExplanations, [
    { month: '05/2026', version: original.dataVersion },
    { month: '06/2026', version: original.dataVersion },
    { month: '07/2026', version: original.dataVersion }
  ]);
  assert.deepEqual(original.calls.bundles.map((call) => call.month), ['Tất cả', '05/2026', '06/2026', '07/2026']);
  assert.equal(new Set(original.calls.bundles.map((call) => call.options.dataVersion)).size, 1);
  assert.equal(original.calls.bundles.every((call) => call.options.skipInvalidation === true), true);
  assert.equal(original.calls.bundles.every((call) => call.options.suppressSupabaseWrite === true), true);

  const failed = loadService({
    getReportBundle(month) {
      if (month === '06/2026') throw new Error('synthetic report failure');
      return { overview: { months: [['Tháng'], ['07/2026']] } };
    }
  });
  const failedResult = failed.service.syncAllReportBundles(failed.context);
  assert.equal(failedResult.ok, false);
  assert.equal(failedResult.synced, 3);
  assert.deepEqual(JSON.parse(JSON.stringify(failedResult.errors)), [
    { reportMonth: '06/2026', error: 'synthetic report failure' }
  ]);
});

test('after-write report sync preserves explicit/fallback month selection, includeAll, and status key', () => {
  const explicit = loadService();
  const result = explicit.service.syncTransportReportsAfterWrite('NL_VanChuyen', [{}], { includeAll: true }, explicit.context);
  assert.deepEqual(JSON.parse(JSON.stringify(result.months)), ['2026-07']);
  assert.equal(result.synced, 2);
  assert.deepEqual(explicit.calls.bundles.map((call) => call.month), ['07/2026', 'Tất cả']);
  assert.deepEqual(JSON.parse(JSON.stringify(explicit.calls.statuses)), [[
    'transport_reports_after_write:NL_VanChuyen', 'transport', 'ok',
    'Transport report cache synced after write.', explicit.syncTime
  ]]);

  const fallback = loadService();
  const fallbackResult = fallback.service.syncTransportReportsAfterWrite('NL_TaiXe', [], {}, fallback.context);
  assert.deepEqual(JSON.parse(JSON.stringify(fallbackResult.months)), ['2026-07', '2026-06']);
  assert.deepEqual(fallback.calls.bundles.map((call) => call.month), ['07/2026', '06/2026']);
  const skipped = fallback.service.syncTransportReportsAfterWrite('DM_Xe', [], {}, fallback.context);
  assert.deepEqual(JSON.parse(JSON.stringify(skipped)), {
    ok: true, skipped: true, synced: 0, failed: 0, reason: 'Sheet is not a transport manage sheet.'
  });
});

test('SupabaseService retains report facades while ReportSyncService owns report sync implementation', () => {
  const facade = read('SupabaseService.gs');
  const implementation = read('ReportSyncService.gs');
  assert.match(facade, /ReportSyncService\.syncReportBundle\(month, reportSyncContext_\(\)\)/);
  assert.match(facade, /ReportSyncService\.syncDashboard\(reportSyncContext_\(\)\)/);
  assert.match(facade, /ReportSyncService\.syncTransportReportsAfterWrite\(sheetName, rows, options, reportSyncContext_\(\)\)/);
  assert.doesNotMatch(facade, /source_sheet_names: \['BC_TongQuan', 'BC_BangLuong', 'BC_TongHopXe'\]/);
  assert.match(implementation, /var DASHBOARD_REPORT_MONTH = '__dashboard_latest__'/);
});

test('report bundle fails closed and is not published when payroll explanations fail', () => {
  const failed = loadService({
    syncPayrollExplanations() { return { ok: false, error: 'synthetic payroll failure' }; }
  });
  assert.throws(() => failed.service.syncReportBundle('07/2026', failed.context), /synthetic payroll failure/);
  assert.equal(failed.calls.upserts.length, 0);
});

test('dashboard data version can be reused by the following report without a second invalidation', () => {
  const shared = loadService();
  const dashboard = shared.service.syncDashboard(shared.context);
  const result = shared.service.syncReportBundle('07/2026', shared.context, {
    skipInvalidation: true,
    dataVersion: dashboard.dataVersion
  });
  assert.equal(result.ok, true);
  assert.equal(result.dataVersion, dashboard.dataVersion);
  assert.equal(shared.calls.batchStarts, 0);
  assert.deepEqual(shared.calls.payrollExplanations, [{ month: '07/2026', version: shared.dataVersion }]);
});

test('priority generation publishes Dashboard and Report in one versioned Supabase batch without blocking on payroll explanations', () => {
  const paired = loadService();
  const result = paired.service.syncReportDashboardPair('07/2026', paired.context);
  assert.equal(result.ok, true);
  assert.equal(result.reportMonth, '07/2026');
  assert.equal(result.dataVersion, paired.dataVersion);
  assert.equal(result.payrollExplanationDeferred, true);
  assert.deepEqual(paired.calls.payrollExplanations, []);
  assert.equal(paired.calls.upserts.length, 1);
  const batch = JSON.parse(JSON.stringify(paired.calls.upserts[0]));
  assert.equal(batch.tableName, 'report_bundles');
  assert.equal(batch.onConflict, 'spreadsheet_id,report_month');
  assert.deepEqual(batch.rows.map((row) => row.report_month), ['07/2026', '__dashboard_latest__']);
  assert.equal(new Set(batch.rows.map((row) => row.source_data_version)).size, 1);
  assert.equal(new Set(batch.rows.map((row) => row.synced_at)).size, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(result.publications)), [
    { cacheKey: '07/2026', publishedAt: paired.syncTime },
    { cacheKey: '__dashboard_latest__', publishedAt: paired.syncTime }
  ]);
});

test('priority generation publishes neither row when the source version changes during preparation', () => {
  let version = 'source-1';
  const changed = loadService({
    getReportDataVersion() { return version; },
    getReportBundle(month) {
      version = 'source-2';
      return { overview: { months: [['Tháng'], [month]] }, selected: month };
    }
  });
  assert.throws(() => changed.service.syncReportDashboardPair('07/2026', changed.context), /Nguồn Báo cáo đổi phiên bản/);
  assert.equal(changed.calls.upserts.length, 0);
});
