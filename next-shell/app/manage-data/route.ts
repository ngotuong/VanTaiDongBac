import { setTimeout as delay } from 'node:timers/promises';
import { NextResponse } from 'next/server';
import { PlatformApiError } from '../../lib/platform/api-contract';
import { loadManageData } from '../../lib/manage-server';
import { loadCatalogData } from '../../lib/catalog-server';
import { loadCashflowSurface, loadCashflowRevision } from '../../lib/cashflow-server';
import { loadPlatformContext } from '../../lib/request-context.js';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const watchingFund = query.get('surface') === 'cashflow' && query.get('revisionOnly') === '1';
  const startedAt = Date.now();
  let phase = 'context';
  try {
    if (query.get('surface') === 'cashflow') {
      const context = await loadPlatformContext({ module: 'cashflow', year: query.get('year') || undefined });
      if (query.get('view') === 'catalog' && context.user.role === 'shareholder') {
        throw Object.assign(new Error('Tài khoản cổ đông không có quyền đọc Danh mục Quỹ.'), { status: 403 });
      }
      if (watchingFund) {
        if (process.env.NEXT_PUBLIC_FUND_REVISION !== 'true') return new NextResponse(null, { status: 404 });
        const known = request.headers.get('X-Fund-Revision');
        const year = context.workbook.year;
        phase = 'metadata';
        let revision = await loadCashflowRevision(year, query);
        if (known === revision.revision) {
          // Bound each wait to three more samples. Never share authorization across requests.
          for (let i = 0; i < 3 && known === revision.revision; i++) {
            phase = 'wait';
            await delay(3700, undefined, { signal: request.signal });
            phase = 'metadata';
            revision = await loadCashflowRevision(year, query);
          }
          phase = 'recheck';
          const current = await loadPlatformContext({ module: 'cashflow', year, fresh: true });
          if (current.user.id !== context.user.id || current.user.role !== context.user.role || current.workbook.year !== year) {
            throw Object.assign(new Error('Quyền truy cập Quỹ đã thay đổi.'), { status: 403 });
          }
        }
        return NextResponse.json(revision, { headers: { 'Cache-Control': 'no-store' } });
      }
      const data = await loadCashflowSurface({ year: query.get('year'), surface: query.get('view'), month: query.get('month'), group: query.get('group'), startDate: query.get('startDate'), endDate: query.get('endDate'), search: query.get('search'), page: query.get('page'), pageSize: query.get('pageSize'), transactionMode: query.get('transactionMode'), partner: query.get('partner'), forceRefresh: query.get('forceRefresh') === 'true' }, context.workbook);
      return NextResponse.json(data, { headers: { 'Cache-Control': 'no-store' } });
    }
    if (query.get('surface') === 'catalog') {
      const context = await loadPlatformContext({ module: 'transport', year: query.get('year') || undefined });
      if (context.user.role === 'shareholder') {
        throw Object.assign(new Error('Tài khoản cổ đông không có quyền đọc Danh mục Vận tải.'), { status: 403 });
      }
      const catalog = await loadCatalogData({ sheetName: query.get('sheetName'), year: context.workbook.year, forceRefresh: query.get('forceRefresh') === 'true' });
      return NextResponse.json(catalog, { headers: { 'Cache-Control': 'no-store' } });
    }
    const context = await loadPlatformContext({ module: 'transport', year: query.get('year') || undefined });
    const data = await loadManageData({ sheetName: query.get('sheetName'), year: context.workbook.year, startDate: query.get('startDate'), endDate: query.get('endDate'), forceRefresh: query.get('forceRefresh') === 'true' });
    return NextResponse.json(data, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const explicitStatus = error instanceof PlatformApiError ? error.status : Number((error as { status?: number })?.status);
    const status = explicitStatus || 500;
    if (watchingFund && status >= 500) {
      const name = (error as { name?: string })?.name;
      // Only a cancelled client wait is expected when a tab closes or changes scope.
      if (!explicitStatus && phase === 'wait' && request.signal.aborted && name === 'AbortError') {
        return NextResponse.json({ ok: false, error: 'Đã dừng theo dõi Quỹ.' },
          { status: 499, headers: { 'Cache-Control': 'no-store' } });
      }
      const code = !explicitStatus && name === 'TimeoutError' ? 504 : status;
      const kind = name === 'TimeoutError' ? 'timeout' : name === 'AbortError' ? 'abort' : 'error';
      console.warn(JSON.stringify({ scope: 'fund_revision', phase, kind, status: code, elapsedMs: Date.now() - startedAt }));
      return NextResponse.json({ ok: false, error: 'Không kiểm tra được phiên bản Quỹ.' },
        { status: code, headers: { 'Cache-Control': 'no-store' } });
    }
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : 'Không tải được dữ liệu Vận hành.' }, { status, headers: { 'Cache-Control': 'no-store' } });
  }
}
