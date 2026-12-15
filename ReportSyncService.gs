/** Supabase sync implementation for Transport report and dashboard caches. */
var ReportSyncService = (function () {
  var TABLE_REPORT_BUNDLES = 'report_bundles';
  var DASHBOARD_REPORT_MONTH = '__dashboard_latest__';

  function parseOverviewRows(matrix, clean) {
    if (!matrix || matrix.length < 2) return [];
    return matrix.slice(1).map(function (row) {
      return clean(row && row[0]);
    }).filter(function (month) {
      return month && month !== 'Tháng';
    });
  }

  function resolveBundleMonth(requestedMonth, bundle, clean) {
    if (requestedMonth && requestedMonth !== 'latest') return requestedMonth;
    var rows = parseOverviewRows(bundle && bundle.overview && bundle.overview.months, clean);
    return rows.length ? rows[rows.length - 1] : 'latest';
  }

  function getReportMonths(context) {
    var sheet = context.getReportSheet();
    if (!sheet) return [];
    var rowCount = Math.min(sheet.getLastRow(), 24);
    if (rowCount < 2) return [];
    var lastColumn = sheet.getLastColumn();
    var numColumns = Math.max(11, lastColumn - 7 + 1);
    return parseOverviewRows(sheet.getRange(1, 7, rowCount, numColumns).getDisplayValues(), context.clean);
  }

  function getRecentReportMonths(maxCount, context) {
    var months = getReportMonths(context);
    return months.slice(Math.max(0, months.length - Math.max(1, maxCount || 1))).reverse();
  }

  function getRecentReportMonthKeys(maxCount, context) {
    return getRecentReportMonths(maxCount, context).map(function (month) {
      return context.normalizeYearMonthKey(month);
    }).filter(function (monthKey) {
      return monthKey;
    });
  }

  function syncReportBundle(month, context, options) {
    var syncOptions = options || {};
    var targetMonth = context.clean(month) || 'latest';
    if (targetMonth === 'latest') {
      var recentMonths = getRecentReportMonths(1, context);
      if (recentMonths.length) targetMonth = recentMonths[0];
    }
    var dataVersion = String(syncOptions.dataVersion || (syncOptions.skipInvalidation === true
      ? context.getReportDataVersion() : context.beginReportRefreshBatch()));
    assertSourceVersion_(context, dataVersion);
    var readToken = context.beginPublicationRead(dataVersion);
    var bundle = context.getReportBundle(targetMonth, true, {
      skipInvalidation: true,
      dataVersion: dataVersion,
      suppressSupabaseWrite: true
    });
    return upsertPreparedReportBundle_(targetMonth, bundle, context, dataVersion, readToken);
  }

  function assertSourceVersion_(context, dataVersion) {
    if (String(context.getReportDataVersion()) !== String(dataVersion)) {
      var error = new Error('Nguồn Báo cáo đổi phiên bản trong lúc đồng bộ; cần thử lại.');
      error.code = 'REPORT_SOURCE_VERSION_CHANGED';
      throw error;
    }
  }

  function upsertPreparedReportBundle_(targetMonth, bundle, context, dataVersion, readToken) {
    assertSourceVersion_(context, dataVersion);
    var resolvedMonth = resolveBundleMonth(targetMonth, bundle, context.clean);
    var syncedAt = context.nowISOString();
    if (/^(0[1-9]|1[0-2])\/20\d{2}$/.test(resolvedMonth)) {
      var explanationResult = context.syncPayrollExplanations(resolvedMonth, dataVersion);
      if (!explanationResult || explanationResult.ok === false) {
        throw new Error('Không đồng bộ được giải trình lương ' + resolvedMonth + ': ' +
          ((explanationResult && explanationResult.error) || 'Không có kết quả đồng bộ.'));
      }
    }
    assertSourceVersion_(context, dataVersion);
    context.upsertReportBundle({
      spreadsheetId: context.spreadsheetId,
      reportMonth: resolvedMonth,
      sourceSheetNames: ['BC_TongQuan', 'BC_BangLuong', 'BC_TongHopXe', 'BC_TongHopDuAn'],
      bundle: bundle,
      cacheVersion: context.getReportCacheVersion(),
      dataVersion: dataVersion,
      readToken: readToken,
      syncedAt: syncedAt
    });
    return {
      ok: true,
      table: TABLE_REPORT_BUNDLES,
      spreadsheetId: context.spreadsheetId,
      reportMonth: resolvedMonth,
      dataVersion: dataVersion,
      syncedAt: syncedAt
    };
  }

  function syncDashboard(context) {
    var dataVersion = String(context.getReportDataVersion());
    var readToken = context.beginPublicationRead(dataVersion);
    var dashboard = context.getDashboard('', true, { skipInvalidation: true });
    assertSourceVersion_(context, dataVersion);
    var syncedAt = context.nowISOString();
    context.upsertRows(TABLE_REPORT_BUNDLES, [context.buildReportBundleRow({
      spreadsheetId: context.spreadsheetId,
      reportMonth: DASHBOARD_REPORT_MONTH,
      sourceSheetNames: ['BC_TongQuan', 'NL_VanChuyen'],
      bundle: dashboard,
      cacheVersion: context.getReportCacheVersion(),
      dataVersion: dataVersion,
      readToken: readToken,
      syncedAt: syncedAt
    })], 'spreadsheet_id,report_month');
    context.writeSyncStatus('dashboard', 'transport', 'ok', 'Dashboard cache synced.', syncedAt);
    return { ok: true, table: TABLE_REPORT_BUNDLES, reportMonth: DASHBOARD_REPORT_MONTH,
      dataVersion: dataVersion, syncedAt: syncedAt };
  }

  // Publish the two user-facing read models as one Supabase statement. Payroll
  // explanations are intentionally not rebuilt here: their API hides a stale
  // source_data_version and the UI queues the dedicated refresh on demand.
  function syncReportDashboardPair(month, context) {
    var targetMonth = context.clean(month) || 'latest';
    var dataVersion = String(context.getReportDataVersion());
    var readToken = context.beginPublicationRead(dataVersion);
    var dashboard = context.getDashboard('', true, { skipInvalidation: true });
    if (targetMonth === 'latest') {
      var recentMonths = getRecentReportMonths(1, context);
      if (recentMonths.length) targetMonth = recentMonths[0];
    }
    assertSourceVersion_(context, dataVersion);
    var bundle = context.getReportBundle(targetMonth, true, {
      skipInvalidation: true,
      dataVersion: dataVersion,
      suppressSupabaseWrite: true
    });
    assertSourceVersion_(context, dataVersion);
    var resolvedMonth = resolveBundleMonth(targetMonth, bundle, context.clean);
    if (!/^(0[1-9]|1[0-2])\/20\d{2}$/.test(resolvedMonth)) {
      throw new Error('Publication pair requires one exact report month.');
    }
    var syncedAt = context.nowISOString();
    var cacheVersion = context.getReportCacheVersion();
    var rows = [
      context.buildReportBundleRow({
        spreadsheetId: context.spreadsheetId,
        reportMonth: resolvedMonth,
        sourceSheetNames: ['BC_TongQuan', 'BC_BangLuong', 'BC_TongHopXe', 'BC_TongHopDuAn'],
        bundle: bundle,
        cacheVersion: cacheVersion,
        dataVersion: dataVersion,
        readToken: readToken,
        syncedAt: syncedAt
      }),
      context.buildReportBundleRow({
        spreadsheetId: context.spreadsheetId,
        reportMonth: DASHBOARD_REPORT_MONTH,
        sourceSheetNames: ['BC_TongQuan', 'NL_VanChuyen'],
        bundle: dashboard,
        cacheVersion: cacheVersion,
        dataVersion: dataVersion,
        readToken: readToken,
        syncedAt: syncedAt
      })
    ];
    assertSourceVersion_(context, dataVersion);
    context.upsertRows(TABLE_REPORT_BUNDLES, rows, 'spreadsheet_id,report_month');
    try {
      context.writeSyncStatus('dashboard', 'transport', 'ok', 'Dashboard/report publication pair synced.', syncedAt);
    } catch (ignored) {}
    return {
      ok: true,
      table: TABLE_REPORT_BUNDLES,
      spreadsheetId: context.spreadsheetId,
      reportMonth: resolvedMonth,
      dataVersion: dataVersion,
      syncedAt: syncedAt,
      payrollExplanationDeferred: true,
      publications: [
        { cacheKey: resolvedMonth, publishedAt: syncedAt },
        { cacheKey: DASHBOARD_REPORT_MONTH, publishedAt: syncedAt }
      ]
    };
  }

  function syncAllReportBundles(context) {
    var months = getReportMonths(context);
    if (!months.length) throw new Error('Không tìm thấy tháng báo cáo trong BC_TongQuan.');
    var dataVersion = context.beginReportRefreshBatch();
    var results = [];
    var errors = [];
    var batchOptions = {
      skipInvalidation: true,
      dataVersion: dataVersion,
      suppressSupabaseWrite: true
    };
    var allResult = null;
    try {
      var allReadToken = context.beginPublicationRead(dataVersion);
      var allBundle = context.getReportBundle('Tất cả', true, batchOptions);
      allResult = upsertPreparedReportBundle_('Tất cả', allBundle, context, dataVersion, allReadToken);
    } catch (err) {
      errors.push({ reportMonth: 'Tất cả', error: err && err.message ? err.message : String(err) });
    }
    months.forEach(function (month) {
      try {
        results.push(syncReportBundle(month, context, {
          skipInvalidation: true,
          dataVersion: dataVersion
        }));
      } catch (err) {
        errors.push({ reportMonth: month, error: err && err.message ? err.message : String(err) });
      }
    });
    if (allResult) results.push(allResult);
    return {
      ok: errors.length === 0,
      spreadsheetId: context.spreadsheetId,
      dataVersion: dataVersion,
      synced: results.length,
      failed: errors.length,
      months: results.map(function (item) { return item.reportMonth; }),
      errors: errors
    };
  }

  function syncTransportReportsAfterWrite(sheetName, rows, options, context) {
    var safeSheetName = context.clean(sheetName);
    var results = [];
    var errors = [];
    if (!context.isManageSheetName(safeSheetName)) {
      return { ok: true, skipped: true, synced: 0, failed: 0, reason: 'Sheet is not a transport manage sheet.' };
    }
    var monthKeys = context.getTransportRowsMonthKeys(rows);
    if (!monthKeys.length) monthKeys = getRecentReportMonthKeys(2, context);
    monthKeys.forEach(function (monthKey) {
      context.runSyncStep(results, errors, 'report:' + monthKey, function () {
        return syncReportBundle(context.formatMonthKeyForReport(monthKey), context);
      });
    });
    if (options && options.includeAll === true) {
      context.runSyncStep(results, errors, 'report:Tất cả', function () {
        return syncReportBundle('Tất cả', context);
      });
    }
    var syncedAt = context.nowISOString();
    context.writeSyncStatus(
      'transport_reports_after_write:' + safeSheetName,
      'transport',
      errors.length ? 'error' : 'ok',
      errors.length ? JSON.stringify(errors) : 'Transport report cache synced after write.',
      syncedAt
    );
    return {
      ok: errors.length === 0,
      sheetName: safeSheetName,
      months: monthKeys,
      synced: results.length,
      failed: errors.length,
      results: results,
      errors: errors
    };
  }

  return {
    syncReportBundle: syncReportBundle,
    syncDashboard: syncDashboard,
    syncReportDashboardPair: syncReportDashboardPair,
    syncAllReportBundles: syncAllReportBundles,
    syncTransportReportsAfterWrite: syncTransportReportsAfterWrite,
    getReportMonths: getReportMonths,
    getRecentReportMonths: getRecentReportMonths,
    getRecentReportMonthKeys: getRecentReportMonthKeys,
    resolveBundleMonth: resolveBundleMonth
  };
})();
