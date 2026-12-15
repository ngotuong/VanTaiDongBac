'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { acceptsFundRead, committedThrough, coversCommit, verifiedJobStatus } from '../../lib/platform/fund-freshness';
import { createPortal } from 'react-dom';
import { BusinessButton, BusinessGrid, BusinessFieldControl, BusinessInput } from '../platform/BusinessPrimitives';
import { createClientApiClient } from '../../lib/platform/client-api-client';
import { exportCardAsImage } from '../../lib/platform/export-card';
import { publishDataSourceMeta } from '../../lib/platform/data-source-meta';
import { formatVietnameseNumberInput } from '../../lib/platform/numeric-input';
import { matchesSearchQuery } from '../../lib/platform/search';
import { showToast } from '../../lib/platform/toast';
import type { ApiRequestOptions } from '../../lib/platform/types';
import type { CashflowInitialData, CashflowTab, FundCatalog, FundCatalogRow, FundLoan, FundLoans, FundOptions, FundOverview, FundSettings, FundTransaction, FundTransactions, FundWriteJob } from '../../lib/platform/cashflow-types';
import { createRetrySafeWriteClient, requiresWriteReconciliation } from '../../lib/platform/retry-safe-write-client';
import { useWorkbookContext } from '../platform/WorkbookContextProvider';
import { useDialogFocusTrap } from '../platform/useDialogFocusTrap';
import { useSwipeDismiss } from '../platform/useSwipeDismiss';
import { confirmDiscardUnsavedChanges } from '../platform/unsaved-form';
import { useVisibleRevalidation } from '../platform/useVisibleRevalidation';
import { useHorizontalScrollAffordance } from '../platform/useHorizontalScrollAffordance';
import { TABLE_PAGE_SIZE } from '../../lib/platform/table-contracts';
import { cashflowToday, cashflowInitialRange, cashflowPeriodParams } from '../../lib/platform/cashflow-period';
import { cashflowReadIdentity, createCashflowReadStatus } from '../../lib/platform/cashflow-read-status';
import type { CashflowReadCoverage, CashflowReadInput, CashflowReadScope, CashflowReadToken, CashflowReadView } from '../../lib/platform/cashflow-read-status';

const api = createClientApiClient();
const FUND_COMMAND_LABELS: Record<string, string> = { addFundTransactions: 'Thêm giao dịch', updateFundTransaction: 'Sửa giao dịch', deleteFundTransaction: 'Xóa giao dịch', addFundDebtPayment: 'Thanh toán công nợ', addFundLoan: 'Thêm khoản vay', addFundLoanPayment: 'Thanh toán khoản vay', saveFundCatalogItem: 'Lưu danh mục', deleteFundCatalogItem: 'Xóa danh mục', updateFundSettings: 'Lưu thiết lập' };
const PAGE_SIZE = TABLE_PAGE_SIZE;
const CUSTOM_RANGE_DEBOUNCE_MS = 280;
const committedByYear = new Map<string, number>();
function observeFundWrites(year: string, jobs: FundWriteJob[]) {
  const floor = Math.max(committedByYear.get(year) || 0, committedThrough(jobs, year));
  if (floor > (committedByYear.get(year) || 0)) {
    committedByYear.set(year, floor);
    cashflowResponseCache.clear();
    cashflowInflight.clear();
  }
  return floor;
}
const cashflowResponseCache = new Map<string, unknown>();
const cashflowInflight = new Map<string, Promise<unknown>>();
const GROUPS = [
  ['incomeCategories', 'Mục Thu'],
  ['expenseCategories', 'Mục Chi'],
  ['actors', 'Người Thu/Chi'],
  ['partners', 'Đối tác'],
  ['loanPartners', 'Nơi vay'],
] as const;
const TABS: Array<[CashflowTab, string]> = [
  ['overview', 'Tổng quan'],
  ['transactions', 'Danh sách thu chi'],
  ['debts', 'Công nợ'],
  ['loans', 'Khoản vay'],
  ['catalog', 'Danh mục'],
];
const money = (value: unknown) => Number(value || 0).toLocaleString('vi-VN');
const amount = (value: unknown) => Number(String(value || '').replace(/[^\d-]/g, '')) || 0;
const localDateKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const today = cashflowToday;
const requestId = () => `next-${Date.now()}-${crypto.randomUUID()}`;
const dateKey = (row: FundTransaction) => {
  const raw = String(row.date || row.dateText || '');
  const match = raw.match(/^(\d{2})\/(\d{2})\/(20\d{2})$/);
  return match ? `${match[3]}-${match[2]}-${match[1]}` : raw.slice(0, 10);
};
const fundOverviewMetricTone = (key: string, value: number) => (key === 'periodIncome' ? 'fund-tone-positive' : key === 'periodExpense' ? 'fund-tone-negative' : key === 'periodNet' ? (value < 0 ? 'fund-tone-negative' : value > 0 ? 'fund-tone-positive' : 'fund-tone-neutral') : key === 'openingBalance' ? 'fund-tone-opening' : key === 'closingBalance' ? 'fund-tone-closing' : key === 'currentBalance' ? 'fund-tone-current' : 'fund-tone-neutral');
const fundLoanMetricTone = (key: string) => (key === 'principalPaid' ? 'fund-tone-principal-paid' : key === 'interestPaid' ? 'fund-tone-interest-paid' : key === 'outstanding' ? 'fund-tone-negative' : 'fund-tone-borrowed');
const fundLoanHistoryTone = (type: string) => (type === 'Vay' ? 'emerald' : 'rose');
const fundLoanAmountTone = (type: string) => (type === 'Vay' ? 'cash-in' : 'cash-out');
const compareLoans = (left: FundLoan, right: FundLoan) => {
  if (Boolean(left.isCurrentlySettled) !== Boolean(right.isCurrentlySettled)) return left.isCurrentlySettled ? 1 : -1;
  const dateOrder = String(right.loanDate || '').localeCompare(String(left.loanDate || ''));
  if (dateOrder) return dateOrder;
  const partnerOrder = String(left.partner || '').localeCompare(String(right.partner || ''), 'vi');
  if (partnerOrder) return partnerOrder;
  return String(left.code || '').localeCompare(String(right.code || ''));
};
const normalizeJob = (value: unknown): FundWriteJob => {
  const raw = value as FundWriteJob & { job?: FundWriteJob };
  return verifiedJobStatus(raw.job || raw);
};
const blankTransaction = (): FundTransaction => ({
  date: today(),
  type: 'Chi',
  category: '',
  amount: '',
  actor: '',
  partner: '',
  content: '',
  debt: false,
  offset: false,
});
type LoanForm = {
  date: string;
  partner: string;
  amount: string;
  termMonths: string;
  annualRate: string;
  interestPeriodMonths: string;
  firstInterestDate: string;
  content: string;
  nonFund: boolean;
};
const blankLoan = (): LoanForm => ({
  date: today(),
  partner: '',
  amount: '',
  termMonths: '',
  annualRate: '',
  interestPeriodMonths: '',
  firstInterestDate: '',
  content: '',
  nonFund: false,
});
type PaymentForm = {
  date: string;
  code: string;
  type: string;
  partner: string;
  amount: string;
  content: string;
  nonFund: boolean;
};
type DebtPaymentForm = {
  expectedTransaction: FundTransaction;
  sourceRowIndex: number;
  voucher: string;
  date: string;
  type: 'Thu' | 'Chi';
  category: string;
  partner: string;
  remainingDebt: number;
  amount: string;
  actor: string;
  content: string;
  offset: boolean;
};
type Drawer = 'transactions' | 'debtPayment' | 'loan' | 'payment' | 'category' | null;
type Period = 'recent' | 'today' | '7days' | 'thisMonth' | 'lastMonth' | 'custom';
type FundRangePayload = {
  overview: FundOverview;
  transactions: FundTransactions;
  loans: FundLoans;
};
type FundLoanWriteResult = {
  ok?: boolean;
  rowIndex?: number;
  jobId?: string;
  code?: string;
};

function adjustMetrics(metrics: FundOverview['metrics'] | FundLoans['metrics'], deltas: Record<string, number>) {
  return (metrics || []).map((metric) => ({
    ...metric,
    value: Number(metric.value || 0) + Number(deltas[metric.key] || 0),
  }));
}

function applyOptimisticLoan(bundle: FundLoans, value: LoanForm, result: FundLoanWriteResult, startDate: string, endDate: string): FundLoans {
  const loanAmount = amount(value.amount);
  const isInRange = value.date >= startDate && value.date <= endDate;
  const isInSummary = value.date <= endDate;
  const code = result.code || `pending-${result.jobId || result.rowIndex || crypto.randomUUID()}`;
  const nextLoan: FundLoan = {
    code,
    loanDate: value.date,
    loanDateText: formatDisplayDate(value.date),
    partner: value.partner,
    borrowed: loanAmount,
    principalPaid: 0,
    interestPaid: 0,
    outstanding: loanAmount,
    currentOutstanding: loanAmount,
    isCurrentlySettled: false,
    content: value.content,
  };
  const nextHistory = {
    rowIndex: result.rowIndex,
    code,
    loanKey: code,
    date: value.date,
    dateText: formatDisplayDate(value.date),
    type: 'Vay',
    partner: value.partner,
    amount: loanAmount,
    content: value.content,
    nonFund: value.nonFund,
    isSettled: false,
    statusLabel: '',
  };
  return {
    ...bundle,
    metrics: adjustMetrics(bundle.metrics, {
      borrowed: isInRange ? loanAmount : 0,
      outstanding: isInSummary ? loanAmount : 0,
    }),
    loans: isInSummary ? [nextLoan, ...(bundle.loans || []).filter((item) => item.code !== code)] : bundle.loans,
    recentRows: isInRange ? [nextHistory, ...(bundle.recentRows || []).filter((item) => item.rowIndex !== result.rowIndex)] : bundle.recentRows,
  };
}

function applyOptimisticLoanToOverview(bundle: FundOverview, value: LoanForm, startDate: string, endDate: string): FundOverview {
  if (value.nonFund) return bundle;
  const loanAmount = amount(value.amount);
  const beforeRange = value.date < startDate;
  const inRange = value.date >= startDate && value.date <= endDate;
  const deltas: Record<string, number> = {
    openingBalance: beforeRange ? loanAmount : 0,
    periodIncome: inRange ? loanAmount : 0,
    periodNet: inRange ? loanAmount : 0,
    closingBalance: value.date <= endDate ? loanAmount : 0,
    currentBalance: value.date <= today() ? loanAmount : 0,
  };
  return { ...bundle, metrics: adjustMetrics(bundle.metrics, deltas) };
}

function BodyPortal({ children }: { children: React.ReactNode }) {
  return typeof document === 'undefined' ? null : createPortal(children, document.body);
}

async function readSurface<T>(year: string, view: string, params: Record<string, string> = {}, forceRefresh = false, bypassClientCache = false) {
  const url = new URL('/manage-data/', window.location.origin);
  url.searchParams.set('surface', 'cashflow');
  url.searchParams.set('view', view);
  url.searchParams.set('year', year);
  Object.entries(params).forEach(([key, value]) => {
    if (value) url.searchParams.set(key, value);
  });
  if (forceRefresh) url.searchParams.set('forceRefresh', 'true');
  const key = url.toString().replace(/&forceRefresh=true$/, '');
  if (!forceRefresh && !bypassClientCache && cashflowResponseCache.has(key)) return cashflowResponseCache.get(key) as T;
  if (!forceRefresh && !bypassClientCache && cashflowInflight.has(key)) return cashflowInflight.get(key) as Promise<T>;
  const request = (async () => {
    const response = await fetch(url, {
      credentials: 'same-origin',
      cache: 'no-store',
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.ok === false) throw new Error(payload.error || `Không tải được dữ liệu Thu chi (${response.status}).`);
    const previous = cashflowResponseCache.get(key) as FundTransactions | undefined;
    const floor = committedByYear.get(year) || 0;
    // Ignore a regressing replica response for the same query without hiding the verified result.
    if (previous?.fundCapturedAt && coversCommit(previous, floor) && !coversCommit(payload, Date.parse(previous.fundCapturedAt))) return previous;
    if (!acceptsFundRead(view, payload, floor)) {
      throw new Error('Đang chờ dữ liệu Quỹ sau khi ghi.');
    }
    cashflowResponseCache.set(key, payload);
    return payload;
  })();
  if (!forceRefresh && !bypassClientCache) cashflowInflight.set(key, request);
  try {
    return (await request) as T;
  } finally {
    if (cashflowInflight.get(key) === request) cashflowInflight.delete(key);
  }
}

function rangeFor(period: Period) {
  const end = new Date(`${today()}T12:00:00`);
  const start = new Date(end);
  if (period === 'today') return { start: today(), end: today() };
  if (period === '7days') start.setDate(end.getDate() - 6);
  if (period === 'thisMonth') start.setDate(1);
  if (period === 'lastMonth') {
    start.setMonth(end.getMonth() - 1, 1);
    end.setDate(0);
  }
  return period === 'recent' ? { start: '', end: '' } : { start: localDateKey(start), end: localDateKey(end) };
}
function clampRangeToYear(range: { start: string; end: string }, year: string) {
  const first = `${year}-01-01`;
  const last = `${year}-12-31`;
  return {
    start: range.start < first ? first : range.start,
    end: range.end > last ? last : range.end,
  };
}

function IconButton({ label, onClick, disabled, kind = 'refresh' }: { label: string; onClick: (button: HTMLButtonElement) => void; disabled?: boolean; kind?: 'refresh' | 'image' | 'add' | 'close' }) {
  return (
    <button type="button" className="sub-tab c2-card-action-button cashflow-icon-button" aria-label={label} title={label} disabled={disabled} onClick={(event) => onClick(event.currentTarget)}>
      {kind === 'refresh' ? (
        <svg className="btn-svg" viewBox="0 0 24 24" aria-hidden="true">
          <polyline points="23 4 23 10 17 10" />
          <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
        </svg>
      ) : kind === 'image' ? (
        <svg className="btn-svg" viewBox="0 0 24 24" aria-hidden="true">
          <rect x="3" y="3" width="18" height="18" rx="2" />
          <circle cx="8.5" cy="8.5" r="1.5" />
          <polyline points="21 15 16 10 5 21" />
        </svg>
      ) : kind === 'close' ? (
        <span aria-hidden="true">×</span>
      ) : (
        <svg className="btn-svg" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 5v14M5 12h14" />
        </svg>
      )}
    </button>
  );
}

function Pager({ page, total, setPage }: { page: number; total: number; setPage: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const current = Math.min(page, pages);
  if (!total) return null;
  const candidates = pages <= 7
    ? Array.from({ length: pages }, (_, index) => index + 1)
    : Array.from(new Set([1, pages, current - 2, current - 1, current, current + 1, current + 2].filter((value) => value >= 1 && value <= pages))).sort((left, right) => left - right);
  const slots: Array<number | string> = [];
  candidates.forEach((value, index) => {
    if (index && value - candidates[index - 1] > 1) slots.push(`ellipsis-${value}`);
    slots.push(value);
  });
  return (
    <div className="manage-react-pagination cashflow-pagination">
      <span>{`Đang hiển thị ${(current - 1) * PAGE_SIZE + 1}-${Math.min(current * PAGE_SIZE, total)} trên ${total}`}</span>
      {pages > 1 ? <div className="cashflow-page-controls" aria-label="Phân trang">
        <button type="button" className="secondary cashflow-page-arrow" aria-label="Trang trước" disabled={current <= 1} onClick={() => setPage(current - 1)}>
          <span aria-hidden="true">‹</span><span className="cashflow-page-button-label">Trước</span>
        </button>
        <span className="cashflow-mobile-page-status" aria-live="polite">{current} / {pages}</span>
        <span className="cashflow-desktop-page-slots">
          {slots.map((slot) => typeof slot === 'number' ? (
            <button type="button" className={`secondary cashflow-page-number${slot === current ? ' active' : ''}`} aria-current={slot === current ? 'page' : undefined} onClick={() => setPage(slot)} key={slot}>{slot}</button>
          ) : <span className="cashflow-page-ellipsis" aria-hidden="true" key={slot}>…</span>)}
        </span>
        <button type="button" className="secondary cashflow-page-arrow" aria-label="Trang sau" disabled={current >= pages} onClick={() => setPage(current + 1)}>
          <span className="cashflow-page-button-label">Sau</span><span aria-hidden="true">›</span>
        </button>
      </div> : null}
    </div>
  );
}

const publicationMessages = {
  overview: {
    behind: 'Danh sách thu chi vừa cập nhật. Số dư có thể chưa tính đủ các phiếu mới.',
    different: 'Tổng quan và danh sách thu chi đang dùng hai phiên bản khác nhau.',
    unknown: 'Chưa kiểm tra được số dư đã khớp với danh sách thu chi hay chưa.',
  },
  loans: {
    behind: 'Dư nợ có thể chưa tính khoản thanh toán mới. Hãy kiểm tra sổ gốc trước khi nhập lại.',
    different: 'Khoản vay và danh sách thu chi đang dùng hai phiên bản khác nhau.',
    unknown: 'Chưa xác minh được dữ liệu khoản vay đã cập nhật hay chưa.',
  },
};

export function FundPublicationNotice({ view, state }: { view: 'overview' | 'loans'; state: FundOverview['publicationState'] }) {
  if (!state || state === 'current') return null;
  return <aside className="table-card" role="status">{publicationMessages[view][state]}</aside>;
}

export function CashflowModule({ initialData, initialError = '' }: { initialData: CashflowInitialData; initialError?: string }) {
  const context = useWorkbookContext();
  const year = initialData.year || context.workbook.year;
  const canWrite = !context.workbook.readOnly && (context.user.role === 'admin' || context.user.role === 'operator');
  const currentYear = today().slice(0, 4);
  const initialPeriod: Period = year === currentYear ? 'thisMonth' : 'recent';
  const initialRange = cashflowInitialRange(year);
  const [tab, setTab] = useState<CashflowTab>('overview');
  const [overview, setOverview] = useState(initialData.overview);
  const [transactions, setTransactions] = useState(initialData.transactions);
  // Start empty (not initialData.transactions, which is the all-transactions
  // surface) so no debtSummary-less mismatched totals are computed and shown
  // before the dedicated debt-mode fetch below resolves.
  const [debtTransactions, setDebtTransactions] = useState<FundTransactions>({ transactions: [] });
  const [loans, setLoans] = useState(initialData.loans);
  const options = initialData.options;
  const [settingsEdit, setSettingsEdit] = useState<FundSettings>(initialData.options.settings || { cashOpening: 0, bankOpening: 0, dataStartDate: '', loanStartDate: '' });
  const [catalog, setCatalog] = useState<FundCatalog>(initialData.catalog || { rows: [] });
  const [group, setGroup] = useState('incomeCategories');
  const [commandBusy, setBusy] = useState(false);
  const [readPending, setReadPending] = useState(0);
  const busy = commandBusy || readPending > 0;
  const [message, setMessage] = useState(initialError || initialData.warnings[0] || '');
  const [error, setError] = useState(false);
  const [formError, setFormError] = useState('');
  const [commitTime, setCommitTime] = useState(() => committedByYear.get(year) || 0);
  const [jobs, setJobs] = useState<FundWriteJob[]>([]);
  const [period, setPeriod] = useState<Period>(initialPeriod);
  const [startDate, setStartDate] = useState(initialRange.start);
  const [endDate, setEndDate] = useState(initialRange.end);
  const [query, setQuery] = useState('');
  const [txPage, setTxPage] = useState(1);
  const [loanPage, setLoanPage] = useState(1);
  const [loanSummaryPage, setLoanSummaryPage] = useState(1);
  const [catalogPage, setCatalogPage] = useState(1);
  const [loanPartner, setLoanPartner] = useState('');
  const [debtPartner, setDebtPartner] = useState('');
  const [historyPartner, setHistoryPartner] = useState('');
  const [historyType, setHistoryType] = useState('');
  const [drawer, setDrawer] = useState<Drawer>(null);
  const [drawerCloseRequest, setDrawerCloseRequest] = useState(0);
  const [drawerBaseline, setDrawerBaseline] = useState('');
  const [transactionRows, setTransactionRows] = useState<FundTransaction[]>([blankTransaction()]);
  const [loanRows, setLoanRows] = useState<LoanForm[]>([blankLoan()]);
  const [payment, setPayment] = useState<PaymentForm>({
    date: today(),
    code: '',
    type: 'Trả nợ',
    partner: '',
    amount: '',
    content: '',
    nonFund: false,
  });
  const [debtPayment, setDebtPayment] = useState<DebtPaymentForm | null>(null);
  const [category, setCategory] = useState<{
    title: string;
    rows: FundTransaction[];
  } | null>(null);
  const [categoryPartner, setCategoryPartner] = useState('');
  const [catalogEdit, setCatalogEdit] = useState<FundCatalogRow>({
    rowIndex: '',
    value: '',
  });
  const [deletingTransaction, setDeletingTransaction] = useState<FundTransaction | null>(null);
  const [deletingCatalogRow, setDeletingCatalogRow] = useState<FundCatalogRow | null>(null);
  const transactionDeleteDialogRef = useDialogFocusTrap<HTMLElement>({ active: Boolean(deletingTransaction), disabled: busy, onClose: () => setDeletingTransaction(null) });
  const catalogDeleteDialogRef = useDialogFocusTrap<HTMLElement>({ active: Boolean(deletingCatalogRow), disabled: busy, onClose: () => setDeletingCatalogRow(null) });
  const [pageMetaPayload, setPageMetaPayload] = useState<FundOverview | FundTransactions | FundLoans | FundCatalog>(() => initialData.overview);
  const catalogPrefetchStarted = useRef(false);
  const expectedTransactionRef = useRef<FundTransaction | null>(null);
  const refreshAfterJobRef = useRef<(quiet?: boolean) => Promise<void>>(async () => {});
  const loadSharedRangeRef = useRef<(range: { start: string; end: string }, force?: boolean, background?: boolean) => Promise<void>>(async () => {});
  const sharedRangeRequestRef = useRef(0);
  const foregroundReadsRef = useRef(new Set<number>());
  const transactionPageRequestRef = useRef(0);
  const transactionFilterMountedRef = useRef(false);
  const transactionFilterViewRef = useRef<CashflowTab>(tab);
  const loadTransactionPageRef = useRef<(view: 'transactions' | 'debts', page: number, search: string, partner: string) => Promise<void>>(async () => {});
  const appliedRangeRef = useRef(`${initialRange.start}|${initialRange.end}`);
  const intentIdsRef = useRef<Record<string, string>>({});
  const visibleQueryRef = useRef({ year, tab, startDate, endDate, group, search: query, partner: debtPartner, page: txPage });
  const [readStatus] = useState(() => {
    const status = createCashflowReadStatus();
    const input = { year, startDate: initialRange.start, endDate: initialRange.end, page: 1, search: '' };
    for (const scope of ['overview', 'transactions', 'loans'] as const) {
      const identity = cashflowReadIdentity(scope, input);
      const failure = initialError || initialData.readErrors?.[scope] || (!initialData.readErrors ? initialData.warnings[0] : '');
      if (failure) status.fail(status.begin(scope, identity), failure);
      else status.seed(scope, identity);
    }
    return status;
  });
  const [readFailures, setReadFailures] = useState(() => readStatus.list());
  const readInput: CashflowReadInput = { year, startDate, endDate, group, search: query, partner: debtPartner, page: txPage };
  const readFailure = readFailures.find((failure) => failure.scope === tab && failure.key === cashflowReadIdentity(tab, readInput).key)
    || (['overview', 'transactions', 'loans'].includes(tab) ? readFailures.find((failure) => failure.scope === 'range' && failure.context === cashflowReadIdentity('range', readInput).context) : undefined);
  const invalidPeriod = tab !== 'debts' && tab !== 'catalog' && !(startDate && endDate && startDate <= endDate && startDate.startsWith(`${year}-`) && endDate.startsWith(`${year}-`));
  const displayed = tab === 'overview' ? overview : tab === 'loans' ? loans : tab === 'debts' ? debtTransactions : transactions;
  const waitingForCache = tab !== 'catalog' && !invalidPeriod && !coversCommit(displayed, commitTime);
  const readView: CashflowReadView = waitingForCache ? 'loading' : readFailure || invalidPeriod ? 'error' : readStatus.view(tab, cashflowReadIdentity(tab, readInput));
  const financialReady = readView === 'ready' || readView === 'refreshing';
  const beginRead = (scope: CashflowReadScope, overrides: Partial<CashflowReadInput> = {}) => {
    const token = readStatus.begin(scope, cashflowReadIdentity(scope, { ...readInput, ...overrides }));
    setReadFailures(readStatus.list());
    return token;
  };
  const currentRead = (token: CashflowReadToken) => readStatus.current(token)
    && (token.scope === 'range' || token.scope === visibleQueryRef.current.tab)
    && token.key === cashflowReadIdentity(token.scope, visibleQueryRef.current).key;
  const finishRead = (token: CashflowReadToken, failure?: unknown, covered: CashflowReadCoverage[] = []) => {
    if (!currentRead(token)) return;
    if (failure === undefined) readStatus.succeed(token, covered);
    else readStatus.fail(token, failure instanceof Error ? failure.message : String(failure));
    setReadFailures(readStatus.list());
  };
  const startReadLoading = (token: CashflowReadToken) => {
    foregroundReadsRef.current.add(token.sequence);
    setReadPending(foregroundReadsRef.current.size);
  };
  const finishReadLoading = (token: CashflowReadToken) => {
    readStatus.end(token);
    setReadFailures(readStatus.list());
    foregroundReadsRef.current.delete(token.sequence);
    setReadPending(foregroundReadsRef.current.size);
  };
  const [writeApi] = useState(() => createRetrySafeWriteClient(api, undefined, { userId: context.user.id, year }));
  const trackJob = (job: FundWriteJob) => {
    if (!job.jobId) return;
    if (!job.action?.includes('FundCatalogItem')) readStatus.trackWrite(job.jobId, job.status);
    // Replaying an idempotent submission can return a completed job directly.
    if (job.status === 'synced') {
      setCommitTime(observeFundWrites(year, [job]));
      setJobs(old => old.filter(item => item.jobId !== job.jobId));
      void refreshAfterJobRef.current(true);
      return;
    }
    setJobs(old => [job, ...old.filter(item => item.jobId !== job.jobId)]);
  };
  const postFundCommand = async <T,>(action: string, options: ApiRequestOptions): Promise<T> => {
    const result = await writeApi.post<T & FundWriteJob>(action, options);
    const job = normalizeJob(result);
    trackJob({ ...job, action });
    return result;
  };
  const getIntentId = (key: string) => {
    if (!intentIdsRef.current[key]) intentIdsRef.current[key] = requestId();
    return intentIdsRef.current[key];
  };
  const clearIntentId = (key: string) => {
    delete intentIdsRef.current[key];
  };
  const report = (text: string, isError = false) => {
    setMessage(text);
    setError(isError);
    showToast(text, isError ? 'error' : 'success');
  };
  const reportFormError = (text: string) => {
    setFormError(text);
    showToast(text, 'error');
  };
  const closeBusinessDrawer = () => {
    setFormError('');
    setDrawer(null);
  };

  useEffect(() => {
    publishDataSourceMeta(pageMetaPayload);
  }, [pageMetaPayload]);
  useEffect(() => {
    visibleQueryRef.current = { year, tab, startDate, endDate, group, search: query, partner: debtPartner, page: txPage };
  }, [year, tab, startDate, endDate, group, query, debtPartner, txPage]);
  useEffect(() => {
    if (!canWrite) return;
    let active = true;
    api
      .get<{ jobs?: FundWriteJob[] }>('getRecentWriteJobs', {
        params: {
          module: 'fund',
          limit: '50',
          year,
        },
      })
      .then((result) => {
        if (!active) return;
        const recent = (result.jobs || []).map(normalizeJob).filter(job => String(job.payload?.year || year) === year);
        setCommitTime(observeFundWrites(year, recent));
        setJobs(old => [...old, ...recent.filter(job => ['pending', 'processing', 'failed'].includes(job.status) &&
          !old.some(existing => existing.jobId === job.jobId))]);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [canWrite, year]);
  useEffect(() => {
    if (!canWrite || catalogPrefetchStarted.current || (catalog.rows || []).length) return;
    catalogPrefetchStarted.current = true;
    let active = true;
    readSurface<FundCatalog>(year, 'catalog', { group: 'incomeCategories' })
      .then((next) => {
        if (active) setCatalog(next);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [canWrite, catalog.rows, year]);
  useEffect(() => {
    const pending = jobs.filter((job) => job.jobId && ['pending', 'processing'].includes(job.status));
    if (!pending.length) return;
    let active = true;
    const timer = window.setTimeout(
      () =>
        Promise.all(
          pending.map((job) =>
            api
              .get<FundWriteJob>('getWriteJobStatus', {
                params: { jobId: job.jobId },
              })
              .then(value => {
                const status = normalizeJob(value);
                if (status.jobId !== job.jobId || (status.payload?.year && String(status.payload.year) !== year)) {
                  throw new Error('Phản hồi không khớp lệnh ghi Quỹ.');
                }
                return status;
              })
              .catch(() => job),
          ),
        )
          .then((updated) => {
            if (!active) return;
            updated.forEach(job => readStatus.trackWrite(job.jobId, job.status));
            setCommitTime(observeFundWrites(year, updated));
            setJobs((old) => old.map((job) => updated.find((item) => item.jobId === job.jobId) || job).filter((job) => job.status !== 'synced'));
            const failed = updated.filter((job) => job.status === 'failed');
            if (updated.some((job) => ['synced', 'failed', 'canceled'].includes(job.status))) {
              cashflowResponseCache.clear();
              void refreshAfterJobRef.current(true).then(() => {
                if (failed.length) report('Lệnh ghi chưa hoàn tất. Dữ liệu đã tải lại; xem lỗi trong hàng chờ.', true);
              }).catch(() => report('Không tải lại được dữ liệu sau lệnh ghi; hãy làm mới.', true));
            }
          })
          .catch(() => { if (active) setJobs(old => [...old]); }),
      1800,
    );
    return () => { active = false; window.clearTimeout(timer); };
  }, [endDate, jobs, startDate, tab, year, readStatus]);
  useEffect(() => {
    document.body.classList.toggle('cashflow-modal-open', Boolean(drawer || deletingTransaction || deletingCatalogRow));
    return () => document.body.classList.remove('cashflow-modal-open');
  }, [drawer, deletingTransaction, deletingCatalogRow]);

  const refresh = async (view: CashflowTab = tab, force = false, bypassClientCache = false, pageOverride = txPage, quiet = false) => {
    if (readFailure?.scope === 'range' && ['overview', 'transactions', 'loans'].includes(view)) {
      return loadSharedRangeRef.current({ start: startDate, end: endDate }, force, true);
    }
    const readToken = beginRead(view, { page: pageOverride });
    startReadLoading(readToken);
    if (!quiet) showToast('Đang tải dữ liệu Thu chi…', 'loading');
    try {
      if (view === 'overview') {
        const next = await readSurface<FundOverview>(year, 'overview', cashflowPeriodParams(startDate, endDate), force, bypassClientCache);
        if (!currentRead(readToken)) return;
        setOverview(next);
        setPageMetaPayload(next);
    } else if (view === 'transactions') {
      const transactionPeriod = cashflowPeriodParams(startDate, endDate);
      const next = await readSurface<FundTransactions>(year, 'transactions', { ...transactionPeriod, search: query, page: String(pageOverride), pageSize: String(PAGE_SIZE) }, force, bypassClientCache);
      if (!currentRead(readToken)) return;
      setTransactions(next);
      setTxPage(next.page || pageOverride);
      setPageMetaPayload(next);
    } else if (view === 'debts') {
      const next = await readSurface<FundTransactions>(year, 'transactions', { startDate: `${year}-01-01`, endDate: year === today().slice(0, 4) ? today() : `${year}-12-31`, search: query, page: String(pageOverride), pageSize: String(PAGE_SIZE), transactionMode: 'debt', partner: debtPartner }, force, bypassClientCache);
      if (!currentRead(readToken)) return;
      setDebtTransactions(next);
      setTxPage(next.page || pageOverride);
      setPageMetaPayload(next);
      } else if (view === 'loans') {
        const next = await readSurface<FundLoans>(year, 'loans', cashflowPeriodParams(startDate, endDate), force, bypassClientCache);
        if (!currentRead(readToken)) return;
        setLoans(next);
        setPageMetaPayload(next);
      } else {
        const next = await readSurface<FundCatalog>(year, 'catalog', { group }, force, bypassClientCache);
        if (!currentRead(readToken)) return;
        setCatalog(next);
        setPageMetaPayload(next);
      }
      finishRead(readToken);
      if (!quiet) showToast('Dữ liệu Thu chi đã được cập nhật.', 'success');
    } catch (loadError) {
      finishRead(readToken, loadError);
      if (!quiet && currentRead(readToken)) showToast('Không tải được dữ liệu Thu chi. Vui lòng thử lại.', 'error');
    } finally {
      finishReadLoading(readToken);
    }
  };
  useEffect(() => { refreshAfterJobRef.current = (quiet = false) => refresh(tab, false, true, txPage, quiet || waitingForCache); });
  useEffect(() => {
    if (!waitingForCache || drawer || commandBusy) return;
    let stopped = false;
    let delay = 2500;
    let timer: number;
    const check = async () => {
      if (document.visibilityState !== 'hidden' && !foregroundReadsRef.current.size) await refreshAfterJobRef.current();
      delay = Math.min(30000, delay * 2);
      if (!stopped) timer = window.setTimeout(check, delay);
    };
    timer = window.setTimeout(check, delay);
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [waitingForCache, tab, commitTime, commandBusy, drawer]);
  const watchRevisions = process.env.NEXT_PUBLIC_FUND_REVISION === 'true' && tab !== 'catalog';
  const revisionUrl = watchRevisions && !invalidPeriod
    ? '/manage-data/?' + new URLSearchParams({
        surface: 'cashflow', revisionOnly: '1', year, view: tab === 'debts' ? 'transactions' : tab,
        ...(tab === 'debts'
          ? { startDate: year + '-01-01', endDate: year === today().slice(0, 4) ? today() : year + '-12-31' }
          : cashflowPeriodParams(startDate, endDate)),
      })
    : undefined;
  useVisibleRevalidation(async () => {
    if (busy || drawer || deletingTransaction || deletingCatalogRow) return;
    const target = visibleQueryRef.current;
    if (readFailure?.scope === 'range') {
      await loadSharedRangeRef.current({ start: target.startDate, end: target.endDate }, false, true);
      return;
    }
    const readToken = beginRead(target.tab, target);
    const isCurrent = () => {
      const current = visibleQueryRef.current;
      return current.tab === target.tab && currentRead(readToken);
    };
    try {
    if (target.tab === 'overview') {
      const next = await readSurface<FundOverview>(target.year, 'overview', cashflowPeriodParams(target.startDate, target.endDate), false, true);
      if (!isCurrent()) return;
      setOverview(next);
      setPageMetaPayload(next);
    } else if (target.tab === 'transactions') {
      const next = await readSurface<FundTransactions>(target.year, 'transactions', { ...cashflowPeriodParams(target.startDate, target.endDate), search: target.search, page: String(target.page), pageSize: String(PAGE_SIZE) }, false, true);
      if (!isCurrent()) return;
      setTransactions(next);
      if (next.page && next.page !== target.page) setTxPage(next.page);
      setPageMetaPayload(next);
    } else if (target.tab === 'debts') {
      const next = await readSurface<FundTransactions>(target.year, 'transactions', { startDate: `${target.year}-01-01`, endDate: target.year === today().slice(0, 4) ? today() : `${target.year}-12-31`, search: target.search, page: String(target.page), pageSize: String(PAGE_SIZE), transactionMode: 'debt', partner: target.partner }, false, true);
      if (!isCurrent()) return;
      setDebtTransactions(next);
      if (next.page && next.page !== target.page) setTxPage(next.page);
      setPageMetaPayload(next);
    } else if (target.tab === 'loans') {
      const next = await readSurface<FundLoans>(target.year, 'loans', cashflowPeriodParams(target.startDate, target.endDate), false, true);
      if (!isCurrent()) return;
      setLoans(next);
      setPageMetaPayload(next);
    } else {
      const next = await readSurface<FundCatalog>(target.year, 'catalog', { group: target.group }, false, true);
      if (!isCurrent()) return;
      setCatalog(next);
      setPageMetaPayload(next);
    }
    finishRead(readToken);
    return true;
    } catch (loadError) {
      if (isCurrent()) finishRead(readToken, loadError);
    } finally {
      readStatus.end(readToken);
      setReadFailures(readStatus.list());
    }
  }, !busy && (!watchRevisions || (!invalidPeriod && !drawer && !deletingTransaction && !deletingCatalogRow && !waitingForCache)), undefined, revisionUrl);
  const switchTab = (value: CashflowTab) => {
    if (value === tab) return;
    readStatus.reenter(value);
    setTab(value);
    setTxPage(1);
  };
  useEffect(() => {
    if (tab !== 'catalog' || !canWrite || (catalog.rows || []).length) return;
    const timer = window.setTimeout(() => { void refresh(tab); }, 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);
  const loadSharedRange = async (range: { start: string; end: string }, force = false, background = false) => {
    const requestVersion = ++sharedRangeRequestRef.current;
    const readToken = beginRead('range', { startDate: range.start, endDate: range.end });
    if (!background) {
      startReadLoading(readToken);
      showToast('Đang áp dụng bộ lọc Quỹ…', 'loading');
    }
    try {
      const params = cashflowPeriodParams(range.start, range.end);
      params.search = query;
      params.page = String(background ? txPage : 1);
      params.pageSize = String(PAGE_SIZE);
      const rangePayload = await readSurface<FundRangePayload>(year, 'range', params, force, background);
      if (requestVersion !== sharedRangeRequestRef.current || !currentRead(readToken)) return;
      const { overview: nextOverview, transactions: nextTransactions, loans: nextLoans } = rangePayload;
      setOverview(nextOverview);
      setTransactions(nextTransactions);
      setLoans(nextLoans);
      if (['overview', 'transactions', 'loans'].includes(visibleQueryRef.current.tab)) setPageMetaPayload(nextOverview);
      setTxPage(nextTransactions.page || (background ? txPage : 1));
      if (!background) {
        setLoanPage(1);
        setLoanSummaryPage(1);
      }
      appliedRangeRef.current = `${range.start}|${range.end}`;
      const coveredInput = { ...readInput, startDate: range.start, endDate: range.end, page: nextTransactions.page || (background ? txPage : 1) };
      finishRead(readToken, undefined, (['overview', 'transactions', 'loans'] as const).map((scope) => ({ scope, identity: cashflowReadIdentity(scope, coveredInput) })));
      if (!background) showToast('Đã áp dụng bộ lọc cho Tổng quan, Danh sách thu chi và Khoản vay.', 'success');
    } catch (loadError) {
      if (requestVersion !== sharedRangeRequestRef.current) return;
      finishRead(readToken, loadError);
      if (!background && currentRead(readToken)) showToast('Không áp dụng được bộ lọc Quỹ. Vui lòng thử lại.', 'error');
    } finally {
      if (!background) finishReadLoading(readToken);
      else {
        readStatus.end(readToken);
        setReadFailures(readStatus.list());
      }
    }
  };
  useEffect(() => { loadSharedRangeRef.current = loadSharedRange; });
  const loadTransactionPage = async (view: 'transactions' | 'debts', requestedPage: number, requestedSearch: string, requestedPartner: string) => {
    const requestVersion = ++transactionPageRequestRef.current;
    const readToken = beginRead(view, { page: requestedPage, search: requestedSearch, partner: requestedPartner });
    startReadLoading(readToken);
    try {
      const params: Record<string, string> = view === 'debts'
        ? { startDate: `${year}-01-01`, endDate: year === today().slice(0, 4) ? today() : `${year}-12-31`, transactionMode: 'debt', partner: requestedPartner }
        : cashflowPeriodParams(startDate, endDate);
      params.search = requestedSearch;
      params.page = String(requestedPage);
      params.pageSize = String(PAGE_SIZE);
      const next = await readSurface<FundTransactions>(year, 'transactions', params, false, true);
      if (requestVersion !== transactionPageRequestRef.current || !currentRead(readToken)) return;
      const current = view === 'debts' ? debtTransactions : transactions;
      if (requestedPage > 1 && current.cacheVersion && next.cacheVersion && current.cacheVersion !== next.cacheVersion) {
        report('Dữ liệu Thu chi vừa được cập nhật; đã quay lại trang đầu để giữ thứ tự chính xác.');
        setTxPage(1);
        void loadTransactionPageRef.current(view, 1, requestedSearch, requestedPartner);
        return;
      }
      if (view === 'debts') setDebtTransactions(next);
      else setTransactions(next);
      setTxPage(next.page || requestedPage);
      setPageMetaPayload(next);
      finishRead(readToken);
    } catch (loadError) {
      if (requestVersion !== transactionPageRequestRef.current) return;
      finishRead(readToken, loadError);
    } finally {
      finishReadLoading(readToken);
    }
  };
  useEffect(() => { loadTransactionPageRef.current = loadTransactionPage; });
  useEffect(() => {
    const enteringTab = transactionFilterViewRef.current !== tab;
    transactionFilterViewRef.current = tab;
    if (enteringTab && !invalidPeriod && (tab === 'overview' || tab === 'loans')) {
      void refreshAfterJobRef.current(true);
      return;
    }
    if (!transactionFilterMountedRef.current) {
      transactionFilterMountedRef.current = true;
      return;
    }
    if (invalidPeriod || (tab !== 'transactions' && tab !== 'debts')) return;
    const timer = window.setTimeout(() => {
      void loadTransactionPageRef.current(tab, 1, query, tab === 'debts' ? debtPartner : '');
    }, enteringTab ? 0 : CUSTOM_RANGE_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [debtPartner, query, tab, invalidPeriod]);
  useEffect(() => {
    if (period !== 'custom') return;
    const rangeKey = `${startDate}|${endDate}`;
    const validRange = Boolean(startDate && endDate && startDate <= endDate && startDate.startsWith(`${year}-`) && endDate.startsWith(`${year}-`));
    if (!validRange || rangeKey === appliedRangeRef.current) return;
    sharedRangeRequestRef.current += 1;
    const timer = window.setTimeout(() => {
      void loadSharedRangeRef.current({ start: startDate, end: endDate });
    }, CUSTOM_RANGE_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [endDate, period, startDate, year]);
  const changePeriod = (value: Period) => {
    setPeriod(value);
    if (value === 'custom') return;
    const rawRange =
      value === 'recent'
        ? {
            start: `${year}-01-01`,
            end: year === today().slice(0, 4) ? today() : `${year}-12-31`,
          }
        : rangeFor(value);
    const range = clampRangeToYear(rawRange, year);
    setStartDate(range.start);
    setEndDate(range.end);
    void loadSharedRange(range);
  };
  const changeCustomStartDate = (value: string) => {
    setStartDate(value);
    if (value && (!endDate || value > endDate)) setEndDate(value);
    setPeriod('custom');
  };
  const changeCustomEndDate = (value: string) => {
    setEndDate(value);
    if (value && (!startDate || value < startDate)) setStartDate(value);
    setPeriod('custom');
  };
  const queued = useMemo(
    () =>
      jobs
        .filter((job) => ['pending', 'processing', 'failed'].includes(job.status))
        .flatMap((job) =>
          (job.payload?.transactions || job.transactions || []).map((item) => ({
            ...item,
            pending: true,
            jobId: job.jobId,
          })),
        ),
    [jobs],
  );
  const queuedTransactions = useMemo(
    () => queued.filter((item) => {
        const date = dateKey(item);
        if (startDate && date < startDate) return false;
        if (endDate && date > endDate) return false;
        return matchesSearchQuery([item.voucher, item.dateText || item.date, item.type, item.category, item.actor, item.partner, item.content], query);
      }), [queued, query, startDate, endDate]
  );
  const shownTransactions = useMemo(() => [
    ...(txPage === 1 ? queuedTransactions.filter((item) => !(transactions.transactions || []).some((saved) => saved.jobId && saved.jobId === item.jobId)) : []),
    ...(transactions.transactions || []),
  ], [queuedTransactions, transactions, txPage]);
  const transactionTotal = transactions.page ? Number(transactions.totalRows || 0) + queuedTransactions.length : shownTransactions.length;
  const txRows = transactions.page ? shownTransactions : shownTransactions.slice((txPage - 1) * PAGE_SIZE, txPage * PAGE_SIZE);
  const debtPartners = useMemo(() => debtTransactions.partners || Array.from(new Set((debtTransactions.transactions || []).filter((item) => item.debt === true || item.debt === 'Có').map((item) => item.partner || '').filter(Boolean))).sort((left, right) => left.localeCompare(right, 'vi')), [debtTransactions]);
  const queuedDebts = useMemo(() => queued.filter((item) => {
    if (!(item.debt === true || item.debt === 'Có')) return false;
    if (debtPartner && item.partner !== debtPartner) return false;
    return matchesSearchQuery([item.voucher, item.dateText || item.date, item.type, item.category, item.actor, item.partner, item.content], query);
  }), [debtPartner, query, queued]);
  const shownDebts = useMemo(() => [...(txPage === 1 ? queuedDebts : []), ...(debtTransactions.transactions || [])], [debtTransactions, queuedDebts, txPage]);
  const debtTotal = debtTransactions.page ? Number(debtTransactions.totalRows || 0) + queuedDebts.length : shownDebts.length;
  const debtRows = debtTransactions.page ? shownDebts : shownDebts.slice((txPage - 1) * PAGE_SIZE, txPage * PAGE_SIZE);
  const queuedDebtReceivable = queuedDebts.filter((item) => item.type === 'Thu').reduce((sum, item) => sum + Number(item.remainingDebt || 0), 0);
  const queuedDebtPayable = queuedDebts.filter((item) => item.type === 'Chi').reduce((sum, item) => sum + Number(item.remainingDebt || 0), 0);
  const debtSummary = debtTransactions.debtSummary ? {
    receivable: debtTransactions.debtSummary.receivable + queuedDebtReceivable,
    payable: debtTransactions.debtSummary.payable + queuedDebtPayable,
    net: debtTransactions.debtSummary.net + queuedDebtReceivable - queuedDebtPayable,
  } : undefined;
  const changeTransactionPage = (nextPage: number) => {
    setTxPage(nextPage);
    if (tab === 'transactions' || tab === 'debts') void loadTransactionPageRef.current(tab, nextPage, query, tab === 'debts' ? debtPartner : '');
  };
  const loanPartners = useMemo(() => Array.from(new Set((loans.loans || []).map((item) => item.partner).filter(Boolean))).sort(), [loans]);
  const filteredLoans = useMemo(() => (loans.loans || []).filter((item) => !loanPartner || item.partner === loanPartner).sort(compareLoans), [loans, loanPartner]);
  const filteredLoanMetrics = useMemo(() => {
    if (!loanPartner) return loans.metrics || [];
    const partnerRows = (loans.recentRows || []).filter((item) => item.partner === loanPartner);
    const values: Record<string, number> = {
      borrowed: partnerRows.filter((item) => item.type === 'Vay').reduce((sum, item) => sum + Number(item.amount || 0), 0),
      principalPaid: partnerRows.filter((item) => item.type === 'Trả nợ' || item.type === 'Trả gốc').reduce((sum, item) => sum + Number(item.amount || 0), 0),
      interestPaid: partnerRows.filter((item) => item.type === 'Trả lãi').reduce((sum, item) => sum + Number(item.amount || 0), 0),
      outstanding: filteredLoans.reduce((sum, item) => sum + Number(item.outstanding || 0), 0),
    };
    return (loans.metrics || []).map((item) => ({
      ...item,
      value: values[item.key] ?? item.value,
    }));
  }, [filteredLoans, loanPartner, loans.metrics, loans.recentRows]);
  const filteredHistory = useMemo(() => (loans.recentRows || []).filter((item) => (!historyPartner || item.partner === historyPartner) && (!historyType || item.type === historyType)), [loans, historyPartner, historyType]);
  const categoryRows = useMemo(() => (category?.rows || []).filter((row) => !categoryPartner || row.partner === categoryPartner), [category, categoryPartner]);
  const drawerDirty = drawer === 'transactions'
    ? JSON.stringify(transactionRows) !== drawerBaseline
    : drawer === 'loan'
      ? JSON.stringify(loanRows) !== drawerBaseline
      : drawer === 'payment'
        ? JSON.stringify(payment) !== drawerBaseline
        : drawer === 'debtPayment'
          ? JSON.stringify(debtPayment) !== drawerBaseline
        : false;

  const openTransactions = (row?: FundTransaction) => {
    setFormError('');
    setMessage('');
    setError(false);
    expectedTransactionRef.current = row ? { ...row, date: dateKey(row) } : null;
    const nextRows = [row ? { ...row, amount: formatVietnameseNumberInput(String(row.amount), false) } : blankTransaction()];
    setTransactionRows(nextRows);
    setDrawerBaseline(JSON.stringify(nextRows));
    clearIntentId(row?.rowIndex ? `transaction:update:${row.rowIndex}` : 'transaction:add');
    setDrawer('transactions');
  };
  const submitTransactions = async () => {
    const invalid = transactionRows.some((row) => !row.date || !row.category || !row.actor || amount(row.amount) <= 0);
    if (invalid) return reportFormError('Vui lòng điền ngày, mục thu/chi, số tiền và người Thu/Chi.');
    setFormError('');
    setBusy(true);
    showToast('Đang lưu giao dịch…', 'loading');
    try {
      const prepared = transactionRows.map((row) => ({
        ...row,
        amount: String(amount(row.amount)),
      }));
      if (prepared[0].rowIndex) {
        const job = normalizeJob(await writeApi.post<FundWriteJob>('updateFundTransaction', {
          body: {
            year,
            rowIndex: prepared[0].rowIndex,
            transaction: { ...prepared[0], expectedTransaction: expectedTransactionRef.current },
            clientRequestId: getIntentId(`transaction:update:${prepared[0].rowIndex}`),
          },
        }));
        trackJob(job);
        const nextTransactions = {
          ...transactions,
          transactions: (transactions.transactions || []).map((item) =>
            item.rowIndex === prepared[0].rowIndex
              ? { ...item, ...prepared[0], dateText: formatDisplayDate(prepared[0].date), pending: true, jobId: job.jobId }
              : item,
          ),
        };
        setTransactions(nextTransactions);
        setDebtTransactions((current) => ({
          ...current,
          transactions: (current.transactions || []).map((item) =>
            item.rowIndex === prepared[0].rowIndex
              ? { ...item, ...prepared[0], dateText: formatDisplayDate(prepared[0].date), pending: true, jobId: job.jobId }
              : item,
          ),
        }));
        if (tab === 'transactions') setPageMetaPayload(nextTransactions);
        if (tab === 'debts') setPageMetaPayload(nextTransactions);
      } else {
        const job = normalizeJob(
          await writeApi.post<FundWriteJob>('addFundTransactions', {
            body: {
              year,
              transactions: prepared,
              useQueue: true,
              clientRequestId: getIntentId('transaction:add'),
            },
          }),
        );
        if (job.jobId) {
          trackJob({ ...job, payload: job.payload || { transactions: prepared } });
          const pendingRows = prepared.filter((item) => item.date >= startDate && item.date <= endDate).map((item, index) => ({
            ...item,
            amount: amount(item.amount),
            amountText: money(amount(item.amount)),
            dateText: formatDisplayDate(item.date),
            rowIndex: -(Date.now() + index),
            pending: true,
            jobId: job.jobId,
          }));
          const nextTransactions = { ...transactions, transactions: [...pendingRows, ...(transactions.transactions || [])] };
          setTransactions(nextTransactions);
          if (tab === 'transactions') setPageMetaPayload(nextTransactions);
        }
      }
      setDrawerCloseRequest((value) => value + 1);
      clearIntentId(prepared[0].rowIndex ? `transaction:update:${prepared[0].rowIndex}` : 'transaction:add');
      report(prepared[0].rowIndex ? 'Đã nhận thay đổi giao dịch; đang đồng bộ nền.' : 'Đã nhận giao dịch và đưa vào hàng chờ đồng bộ.');
      void api.post('processWriteJobs', { body: { maxJobs: 2 } }).catch(() => {});
    } catch (writeError) {
      reportFormError(writeError instanceof Error ? writeError.message : String(writeError));
    } finally {
      setBusy(false);
    }
  };
  const deleteTransaction = (row: FundTransaction) => {
    setDeletingTransaction(row);
  };
  const openDebtPayment = (row: FundTransaction) => {
    if (!row.rowIndex || !row.voucher || Number(row.remainingDebt || 0) <= 0) {
      report('Khoản công nợ này không thể thanh toán.', true);
      return;
    }
    setFormError('');
    setMessage('');
    setError(false);
    const nextPayment: DebtPaymentForm = {
      expectedTransaction: { ...row, date: dateKey(row) },
      sourceRowIndex: row.rowIndex,
      voucher: row.voucher,
      date: today(),
      type: row.type,
      category: row.category,
      partner: row.partner || '',
      remainingDebt: Number(row.remainingDebt || 0),
      amount: formatVietnameseNumberInput(String(row.remainingDebt || 0), false),
      actor: row.actor || '',
      content: `Thanh toán công nợ ${row.voucher}`,
      offset: false,
    };
    setDebtPayment(nextPayment);
    clearIntentId(`debt-payment:${row.rowIndex}`);
    setDrawerBaseline(JSON.stringify(nextPayment));
    setDrawer('debtPayment');
  };
  const submitDebtPayment = async () => {
    if (!debtPayment) return;
    const paymentAmount = amount(debtPayment.amount);
    if (!debtPayment.date || !debtPayment.actor || paymentAmount <= 0) return reportFormError('Vui lòng nhập ngày, số tiền và người Thu/Chi.');
    if (paymentAmount > debtPayment.remainingDebt) return reportFormError('Số tiền thanh toán không được vượt quá công nợ còn lại.');
    setFormError('');
    setBusy(true);
    showToast('Đang thanh toán công nợ…', 'loading');
    try {
      await postFundCommand<FundWriteJob>('addFundDebtPayment', {
        body: {
          year,
          rowIndex: debtPayment.sourceRowIndex,
          expectedTransaction: debtPayment.expectedTransaction,
          clientRequestId: getIntentId(`debt-payment:${debtPayment.sourceRowIndex}`),
          payment: {
            date: debtPayment.date,
            amount: String(paymentAmount),
            actor: debtPayment.actor,
            content: debtPayment.content,
            offset: debtPayment.offset,
          },
        },
      });
      const remainingDebt = Math.max(0, debtPayment.remainingDebt - paymentAmount);
      clearIntentId(`debt-payment:${debtPayment.sourceRowIndex}`);
      const nextDebts = {
        ...debtTransactions,
        transactions: (debtTransactions.transactions || []).map((item) => item.rowIndex === debtPayment.sourceRowIndex ? { ...item, remainingDebt } : item),
      };
      setDebtTransactions(nextDebts);
      setPageMetaPayload(nextDebts);
      setDrawerCloseRequest((value) => value + 1);
      report('Đã nhận lệnh thanh toán công nợ; đang ghi và đối chiếu nền.');
      void api.post('processWriteJobs', { body: { maxJobs: 2 } }).catch(() => {});
    } catch (writeError) {
      reportFormError(writeError instanceof Error ? writeError.message : String(writeError));
    } finally {
      setBusy(false);
    }
  };
  const confirmDeleteTransaction = async () => {
    if (!deletingTransaction) return;
    const row = deletingTransaction;
    setDeletingTransaction(null);
    if (!row.rowIndex) return;
    setBusy(true);
    try {
      await postFundCommand<FundWriteJob>('deleteFundTransaction', {
        body: {
          year,
          rowIndex: row.rowIndex,
          expectedTransaction: {
            voucher: row.voucher,
            date: dateKey(row),
            type: row.type,
            category: row.category,
            amount: row.amount,
            actor: row.actor,
            partner: row.partner,
            content: row.content,
            debt: row.debt,
            offset: row.offset,
          },
          clientRequestId: getIntentId(`transaction:delete:${row.rowIndex}:${row.voucher || ''}`),
        },
      });
      setTransactions((current) => ({ ...current, transactions: (current.transactions || []).filter((item) => item.rowIndex !== row.rowIndex) }));
      clearIntentId(`transaction:delete:${row.rowIndex}:${row.voucher || ''}`);
      setDebtTransactions((current) => ({ ...current, transactions: (current.transactions || []).filter((item) => item.rowIndex !== row.rowIndex) }));
      report('Đã nhận lệnh xóa giao dịch; đang đồng bộ nền.');
      void api.post('processWriteJobs', { body: { maxJobs: 2 } }).catch(() => {});
    } catch (e) {
      report(e instanceof Error ? e.message : String(e), true);
    } finally {
      setBusy(false);
    }
  };
  const retry = async (jobId: string) => {
    if (jobs.some((job) => job.jobId === jobId && requiresWriteReconciliation(job.lastError || job.last_error))) return;
    try {
      const job = normalizeJob(await api.post<FundWriteJob>('retryWriteJob', { body: { jobId } }));
      trackJob(job);
      void api.post('processWriteJobs', { body: { maxJobs: 2 } }).catch(() => {});
      report(`Đã đưa job ${jobId} về hàng chờ.`);
    } catch (e) {
      report(e instanceof Error ? e.message : String(e), true);
    }
  };

  const openLoan = () => {
    setFormError('');
    setMessage('');
    setError(false);
    const nextRows = [blankLoan()];
    Object.keys(intentIdsRef.current).filter((key) => key.startsWith('loan:add:')).forEach(clearIntentId);
    setLoanRows(nextRows);
    setDrawerBaseline(JSON.stringify(nextRows));
    setDrawer('loan');
  };
  const submitLoan = async () => {
    if (loanRows.some((loan) => !loan.date || !loan.partner || amount(loan.amount) <= 0)) return reportFormError('Vui lòng nhập ngày vay, nơi vay và số tiền hợp lệ cho mọi khoản vay.');
    setFormError('');
    setBusy(true);
    showToast(loanRows.length > 1 ? `Đang lưu ${loanRows.length} khoản vay…` : 'Đang lưu khoản vay…', 'loading');
    let nextLoans = loans;
    let nextOverview = overview;
    let savedCount = 0;
    try {
      for (let loanIndex = 0; loanIndex < loanRows.length; loanIndex += 1) {
        const loan = loanRows[loanIndex];
        const saved = await postFundCommand<FundLoanWriteResult>('addFundLoan', {
          body: { year, loan: { ...loan, amount: String(amount(loan.amount)) }, clientRequestId: getIntentId(`loan:add:${loanIndex}`) },
        });
        clearIntentId(`loan:add:${loanIndex}`);
        nextLoans = applyOptimisticLoan(nextLoans, loan, saved, startDate, endDate);
        nextOverview = applyOptimisticLoanToOverview(nextOverview, loan, startDate, endDate);
        savedCount += 1;
      }
      setLoans(nextLoans);
      setOverview(nextOverview);
      setLoanPage(1);
      setLoanSummaryPage(1);
      if (tab === 'loans') setPageMetaPayload(nextLoans);
      setDrawerCloseRequest((value) => value + 1);
      report(loanRows.length > 1 ? `Đã nhận ${loanRows.length} khoản vay; đang đồng bộ nền.` : 'Đã nhận khoản vay; đang đồng bộ nền.');
      void api.post('processWriteJobs', { body: { maxJobs: Math.min(5, Math.max(2, loanRows.length)) } }).catch(() => {});
    } catch (e) {
      if (savedCount > 0) {
        const remainingIntentIds = loanRows.slice(savedCount).map((_loan, index) => intentIdsRef.current[`loan:add:${savedCount + index}`] || '');
        Object.keys(intentIdsRef.current).filter((key) => key.startsWith('loan:add:')).forEach(clearIntentId);
        remainingIntentIds.forEach((id, index) => { if (id) intentIdsRef.current[`loan:add:${index}`] = id; });
        setLoans(nextLoans);
        setOverview(nextOverview);
        setLoanRows(loanRows.slice(savedCount));
        if (tab === 'loans') setPageMetaPayload(nextLoans);
      }
      const detail = e instanceof Error ? e.message : String(e);
      reportFormError(savedCount > 0 ? `Đã nhận ${savedCount}/${loanRows.length} khoản vay. Các dòng chưa gửi vẫn còn trong biểu mẫu. ${detail}` : detail);
    } finally {
      setBusy(false);
    }
  };
  const openPayment = (item: FundLoan) => {
    setFormError('');
    setMessage('');
    setError(false);
    const nextPayment: PaymentForm = {
      date: today(),
      code: item.code || '',
      type: 'Trả nợ',
      partner: item.partner,
      amount: '',
      content: `Trả một phần khoản vay [${item.partner}] mã vay [${item.code || ''}]`,
      nonFund: false,
    };
    setPayment(nextPayment);
    clearIntentId(`loan:payment:${item.code || ''}`);
    setDrawerBaseline(JSON.stringify(nextPayment));
    setDrawer('payment');
  };
  const submitPayment = async () => {
    if (!payment.date || !payment.code || !payment.partner || amount(payment.amount) <= 0) return reportFormError('Vui lòng nhập đủ thông tin thanh toán khoản vay.');
    setFormError('');
    setBusy(true);
    try {
      await postFundCommand<FundWriteJob>('addFundLoanPayment', {
        body: {
          year,
          payment: { ...payment, amount: String(amount(payment.amount)) },
          clientRequestId: getIntentId(`loan:payment:${payment.code}`),
        },
      });
      setDrawerCloseRequest((value) => value + 1);
      const paid = amount(payment.amount);
      clearIntentId(`loan:payment:${payment.code}`);
      setLoans((current) => ({ ...current, loans: (current.loans || []).map((item) => item.code === payment.code ? {
        ...item,
        outstanding: payment.type === 'Trả nợ' ? Math.max(0, Number(item.outstanding || 0) - paid) : item.outstanding,
        currentOutstanding: payment.type === 'Trả nợ' ? Math.max(0, Number(item.currentOutstanding || 0) - paid) : item.currentOutstanding,
        principalPaid: Number(item.principalPaid || 0) + (payment.type === 'Trả nợ' ? paid : 0),
        interestPaid: Number(item.interestPaid || 0) + (payment.type === 'Trả lãi' ? paid : 0),
      } : item) }));
      report('Đã nhận thanh toán khoản vay; đang đồng bộ nền.');
      void api.post('processWriteJobs', { body: { maxJobs: 2 } }).catch(() => {});
    } catch (e) {
      reportFormError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const selectGroup = (value: string) => {
    setGroup(value);
    setCatalogPage(1);
    setCatalogEdit({ rowIndex: '', value: '' });
    setBusy(true);
    readSurface<FundCatalog>(year, 'catalog', { group: value })
      .then(setCatalog)
      .catch((e) => report(e instanceof Error ? e.message : String(e), true))
      .finally(() => setBusy(false));
  };
  const saveCatalog = async () => {
    if (!catalogEdit.value.trim()) return report('Vui lòng nhập giá trị danh mục.', true);
    setBusy(true);
    try {
      const catalogWrite = await postFundCommand<FundWriteJob>('saveFundCatalogItem', {
        body: {
          year,
          clientRequestId: getIntentId(`catalog:save:${group}:${catalogEdit.rowIndex || 'new'}:${catalogEdit.value}`),
          payload: {
            group,
            rowIndex: catalogEdit.rowIndex || '',
            value: catalogEdit.value,
            note: '',
          },
        },
      });
      const nextRows = catalogEdit.rowIndex
        ? (catalog.rows || []).map((row) => row.rowIndex === catalogEdit.rowIndex ? { ...row, value: catalogEdit.value } : row)
        : [...(catalog.rows || []), { rowIndex: `pending-${normalizeJob(catalogWrite).jobId || catalogEdit.value}`, value: catalogEdit.value, note: '' }];
      setCatalog({ ...catalog, rows: nextRows });
      setCatalogEdit({ rowIndex: '', value: '' });
      report('Đã nhận thay đổi Danh mục Quỹ; đang đồng bộ nền.');
      void api.post('processWriteJobs', { body: { maxJobs: 2 } }).catch(() => {});
    } catch (e) {
      report(e instanceof Error ? e.message : String(e), true);
    } finally {
      setBusy(false);
    }
  };
  const deleteCatalog = (row: FundCatalogRow) => {
    setDeletingCatalogRow(row);
  };
  const confirmDeleteCatalog = async () => {
    if (!deletingCatalogRow) return;
    const row = deletingCatalogRow;
    setDeletingCatalogRow(null);
    setBusy(true);
    try {
      await postFundCommand<FundWriteJob>('deleteFundCatalogItem', {
        body: { year, payload: { rowIndex: row.rowIndex }, clientRequestId: getIntentId(`catalog:delete:${row.rowIndex}`) },
      });
      setCatalog((current) => ({ ...current, rows: (current.rows || []).filter((item) => item.rowIndex !== row.rowIndex) }));
      report('Đã nhận lệnh xóa nội dung danh mục; đang đồng bộ nền.');
      void api.post('processWriteJobs', { body: { maxJobs: 2 } }).catch(() => {});
    } catch (e) {
      report(e instanceof Error ? e.message : String(e), true);
    } finally {
      setBusy(false);
    }
  };

  const saveFundSettings = async () => {
    if (!settingsEdit.dataStartDate || !settingsEdit.loanStartDate) return report('Vui lòng nhập đủ hai ngày bắt đầu.', true);
    setBusy(true);
    showToast('Đang lưu thiết lập Quỹ…', 'loading');
    try {
      const result = await postFundCommand<{ settings?: FundSettings }>('updateFundSettings', { body: { year, settings: settingsEdit, clientRequestId: getIntentId(`settings:${JSON.stringify(settingsEdit)}`) } });
      if (result.settings) setSettingsEdit(result.settings);
      report('Đã nhận thay đổi thiết lập Quỹ; đang đồng bộ nền.');
      void api.post('processWriteJobs', { body: { maxJobs: 2 } }).catch(() => {});
    } catch (e) {
      report(e instanceof Error ? e.message : String(e), true);
    } finally {
      setBusy(false);
    }
  };

  const visibleTabs = [...TABS.filter(([value]) => value !== 'catalog'), ...(canWrite ? [['catalog', 'Danh mục']] : [])] as Array<[CashflowTab, string]>;
  const fundTabsScrollerRef = useRef<HTMLElement | null>(null);
  const fundTabsScroll = useHorizontalScrollAffordance(fundTabsScrollerRef, tab);
  const fundTabRefs = useRef<Partial<Record<CashflowTab, HTMLButtonElement | null>>>({});
  const moveFundTab = (event: React.KeyboardEvent<HTMLButtonElement>, current: CashflowTab) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const currentIndex = visibleTabs.findIndex(([value]) => value === current);
    const nextIndex = event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? visibleTabs.length - 1
        : (currentIndex + (event.key === 'ArrowRight' ? 1 : -1) + visibleTabs.length) % visibleTabs.length;
    const next = visibleTabs[nextIndex]?.[0];
    if (!next) return;
    switchTab(next);
    window.requestAnimationFrame(() => fundTabRefs.current[next]?.focus());
  };
  return (
    <section id="cashflowView" className="view active cashflow-c2" data-next-cashflow="true" aria-label="Thu chi">
      <button type="button" data-shell-refresh hidden onClick={() => void refresh(tab, false, true)}>
        Làm mới
      </button>
      {financialReady && (tab === 'loans' || tab === 'overview') ? (
        <FundPublicationNotice view={tab} state={tab === 'loans' ? loans.publicationState : overview.publicationState} />
      ) : null}
      {waitingForCache ? <aside className="table-card" role="status">
        Đã ghi vào sổ Quỹ. Đang chờ dữ liệu mới, không cần nhập lại.
        <button type="button" className="secondary" disabled={busy} onClick={() => void refreshAfterJobRef.current()}>Kiểm tra lại</button>
      </aside> : null}
      {jobs.length ? <aside aria-label="Hàng chờ Thu chi" className="table-card"><details open={jobs.some((job) => job.status === 'failed')}><summary aria-live="polite">{jobs.filter((job) => job.status !== 'failed').length} lệnh đang xử lý · {jobs.filter((job) => job.status === 'failed').length} lệnh lỗi</summary>{jobs.map((job) => <div key={job.jobId}><strong>{FUND_COMMAND_LABELS[job.action || ''] || 'Lệnh Thu chi'}: {job.status === 'failed' ? 'Lỗi' : 'Đang xử lý'}</strong>{job.lastError || job.last_error ? <p>{requiresWriteReconciliation(job.lastError || job.last_error) ? 'Cần đối soát giao dịch đã ghi; chưa thể thử lại tự động.' : job.lastError || job.last_error}</p> : null}{job.status === 'failed' && !requiresWriteReconciliation(job.lastError || job.last_error) ? <button type="button" onClick={() => void retry(job.jobId)}>Thử lại</button> : null}</div>)}</details></aside> : null}
      <nav
        ref={fundTabsScrollerRef}
        id="fundTabsBar"
        className="sub-tabs-bar app-sticky-tabs cashflow-scroll-tabs"
        role="tablist"
        aria-label="Phân hệ Thu chi"
        data-scroll-left={fundTabsScroll.left ? 'true' : undefined}
        data-scroll-right={fundTabsScroll.right ? 'true' : undefined}
      >
        {visibleTabs.map(([value, label]) => (
          <button
            ref={(node) => { fundTabRefs.current[value] = node; }}
            type="button"
            role="tab"
            aria-selected={tab === value}
            tabIndex={tab === value ? 0 : -1}
            className={`sub-tab${tab === value ? ' active' : ''}`}
            onKeyDown={(event) => moveFundTab(event, value)}
            onClick={() => switchTab(value)}
            key={value}
          >
            {label}
          </button>
        ))}
      </nav>
      {message && error ? (
        <div className="status show err" role="alert" aria-live="assertive">
          {message}
        </div>
      ) : null}
      {readFailure ? <div className="status show err" role="alert" aria-live="assertive">{readFailure.message}</div> : null}
      {invalidPeriod ? <div className="status show err" role="alert">Chọn đủ ngày bắt đầu và ngày kết thúc trong năm {year}.</div> : null}
      {(tab === 'transactions' || tab === 'debts') && ((tab === 'transactions' ? transactions : debtTransactions).limited || (tab === 'transactions' ? transactions : debtTransactions).incomplete) ? (
        <div className="status show warn" role="status" aria-live="polite">
          Dữ liệu cache Thu chi đang bị giới hạn. Danh sách và kết quả tìm kiếm hiện chỉ dựa trên {(tab === 'transactions' ? transactions : debtTransactions).displayedRows ?? (tab === 'transactions' ? transactions : debtTransactions).transactions?.length ?? 0} dòng đã tải; hãy làm mới để đối chiếu dữ liệu đầy đủ từ Google Sheet.
        </div>
      ) : null}
      {tab !== 'catalog' && tab !== 'debts' ? (
        <SharedCashflowFilter
          year={year}
          period={period}
          startDate={startDate}
          endDate={endDate}
          query={tab === 'transactions' ? query : undefined}
          setQuery={
            tab === 'transactions'
              ? (value) => {
                  setQuery(value);
                  setTxPage(1);
                }
              : undefined
          }
          canAdd={canWrite && (tab === 'transactions' || tab === 'loans')}
          add={tab === 'loans' ? openLoan : () => openTransactions()}
          addLabel={tab === 'loans' ? 'Nhập khoản vay mới' : 'Nhập giao dịch mới'}
          setPeriod={changePeriod}
          setStartDate={changeCustomStartDate}
          setEndDate={changeCustomEndDate}
        />
      ) : null}
      {['overview', 'loans'].includes(tab) && !financialReady ? <CashflowReadPlaceholder state={readView} retry={invalidPeriod ? undefined : () => void refresh(tab, false, true)} /> : null}
      {tab === 'overview' && financialReady ? (
        <Overview
          data={overview}
          openCategory={(title, rows) => {
            setCategory({ title, rows });
            setCategoryPartner('');
            setDrawer('category');
          }}
        />
      ) : null}
      {tab === 'transactions' ? <Transactions readState={readView} reload={invalidPeriod ? undefined : () => void refresh(tab, false, true)} rows={txRows} total={transactionTotal} page={txPage} setPage={changeTransactionPage} canWrite={canWrite} edit={openTransactions} remove={deleteTransaction} retry={retry} /> : null}
      {tab === 'debts' ? <Transactions readState={readView} reload={() => void refresh(tab, false, true)} rows={debtRows} total={debtTotal} page={txPage} setPage={changeTransactionPage} canWrite={canWrite} edit={openTransactions} remove={deleteTransaction} retry={retry} settle={openDebtPayment} debtMode debtSummary={debtSummary} query={query} setQuery={(value)=>{setQuery(value);setTxPage(1);}} partner={debtPartner} partners={debtPartners} setPartner={(value)=>{setDebtPartner(value);setTxPage(1);}} /> : null}
      {tab === 'loans' && financialReady ? (
        <Loans
          metrics={filteredLoanMetrics}
          rows={filteredLoans.slice((loanSummaryPage - 1) * PAGE_SIZE, loanSummaryPage * PAGE_SIZE)}
          rowsTotal={filteredLoans.length}
          summaryPage={loanSummaryPage}
          setSummaryPage={setLoanSummaryPage}
          history={filteredHistory.slice((loanPage - 1) * PAGE_SIZE, loanPage * PAGE_SIZE)}
          historyTotal={filteredHistory.length}
          page={loanPage}
          setPage={setLoanPage}
          loanPartner={loanPartner}
          setLoanPartner={(value) => {
            setLoanPartner(value);
            setLoanSummaryPage(1);
          }}
          historyPartner={historyPartner}
          setHistoryPartner={(value) => {
            setHistoryPartner(value);
            setLoanPage(1);
          }}
          historyType={historyType}
          setHistoryType={(value) => {
            setHistoryType(value);
            setLoanPage(1);
          }}
          partners={loanPartners}
          canWrite={canWrite}
          pay={openPayment}
        />
      ) : null}
      {tab === 'catalog' && canWrite ? <><FundSettingsCard value={settingsEdit} setValue={setSettingsEdit} save={() => void saveFundSettings()} busy={busy} /><Catalog data={catalog} group={group} edit={catalogEdit} setEdit={setCatalogEdit} selectGroup={selectGroup} save={() => void saveCatalog()} remove={deleteCatalog} busy={busy} page={catalogPage} setPage={setCatalogPage} /></> : null}
      {drawer === 'transactions' ? <TransactionDrawer rows={transactionRows} setRows={setTransactionRows} options={options} busy={busy} dirty={drawerDirty} error={formError} closeRequest={drawerCloseRequest} close={closeBusinessDrawer} submit={() => void submitTransactions()} /> : null}
      {drawer === 'debtPayment' && debtPayment ? <DebtPaymentDrawer value={debtPayment} setValue={setDebtPayment} options={options} busy={busy} dirty={drawerDirty} error={formError} closeRequest={drawerCloseRequest} close={closeBusinessDrawer} submit={() => void submitDebtPayment()} /> : null}
      {drawer === 'loan' ? <LoanDrawer rows={loanRows} setRows={setLoanRows} options={options} busy={busy} dirty={drawerDirty} error={formError} closeRequest={drawerCloseRequest} close={closeBusinessDrawer} submit={() => void submitLoan()} /> : null}
      {drawer === 'payment' ? <PaymentDrawer value={payment} setValue={setPayment} busy={busy} dirty={drawerDirty} error={formError} closeRequest={drawerCloseRequest} close={closeBusinessDrawer} submit={() => void submitPayment()} /> : null}
      {drawer === 'category' && category ? <CategoryDrawer title={category.title} rows={categoryRows} allRows={category.rows} partner={categoryPartner} setPartner={setCategoryPartner} closeRequest={drawerCloseRequest} close={() => setDrawer(null)} /> : null}
      {deletingTransaction ? (
        <BodyPortal>
          <div
            className="modal-overlay active cashflow-delete-confirm-overlay"
            role="presentation"
            onMouseDown={(e) => {
              if (e.currentTarget === e.target && !busy) setDeletingTransaction(null);
            }}
          >
            <section ref={transactionDeleteDialogRef} tabIndex={-1} className="modal-container cashflow-delete-confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="cashflowTxDeleteTitle" aria-describedby="cashflowTxDeleteDescription">
              <header className="modal-header cashflow-delete-header">
                <div className="cashflow-delete-warning-icon">
                  <svg viewBox="0 0 24 24" width="24" height="24" stroke="currentColor" strokeWidth="2" fill="none">
                    <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                    <line x1="12" y1="9" x2="12" y2="13" />
                    <line x1="12" y1="17" x2="12.01" y2="17" />
                  </svg>
                </div>
                <h3 id="cashflowTxDeleteTitle">Xác nhận xóa giao dịch</h3>
                <button type="button" className="modal-close-btn" onClick={() => setDeletingTransaction(null)} disabled={busy}>
                  ×
                </button>
              </header>
              <div className="modal-body cashflow-delete-body">
                <p id="cashflowTxDeleteDescription">
                  Bạn có chắc chắn muốn xóa <strong>giao dịch {deletingTransaction.voucher || `dòng thứ ${deletingTransaction.rowIndex}`}</strong> không?
                </p>
                <div className="cashflow-delete-preview">
                  <div className="cashflow-delete-preview-item">
                    <span>Ngày:</span>
                    <strong>{deletingTransaction.dateText || deletingTransaction.date}</strong>
                  </div>
                  <div className="cashflow-delete-preview-item">
                    <span>Mục:</span>
                    <strong>{deletingTransaction.category}</strong>
                  </div>
                  <div className="cashflow-delete-preview-item">
                    <span>Số tiền:</span>
                    <strong className={deletingTransaction.type === 'Thu' ? 'fund-income tabular-nums' : 'fund-expense tabular-nums'}>{money(deletingTransaction.amount)} đ</strong>
                  </div>
                </div>
                <p className="cashflow-delete-subtext">Hành động này sẽ xóa giao dịch trên Google Sheet và không thể hoàn tác.</p>
              </div>
              <footer className="modal-footer">
                <button type="button" className="outline" data-dialog-initial-focus onClick={() => setDeletingTransaction(null)} disabled={busy}>
                  Hủy bỏ
                </button>
                <button type="button" className="danger-btn" onClick={() => void confirmDeleteTransaction()} disabled={busy}>
                  {busy ? 'Đang xóa…' : 'Xóa giao dịch'}
                </button>
              </footer>
            </section>
          </div>
        </BodyPortal>
      ) : null}
      {deletingCatalogRow ? (
        <BodyPortal>
          <div
            className="modal-overlay active cashflow-delete-confirm-overlay"
            role="presentation"
            onMouseDown={(e) => {
              if (e.currentTarget === e.target && !busy) setDeletingCatalogRow(null);
            }}
          >
            <section ref={catalogDeleteDialogRef} tabIndex={-1} className="modal-container cashflow-delete-confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="cashflowCatalogDeleteTitle" aria-describedby="cashflowCatalogDeleteDescription">
              <header className="modal-header cashflow-delete-header">
                <div className="cashflow-delete-warning-icon">
                  <svg viewBox="0 0 24 24" width="24" height="24" stroke="currentColor" strokeWidth="2" fill="none">
                    <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                    <line x1="12" y1="9" x2="12" y2="13" />
                    <line x1="12" y1="17" x2="12.01" y2="17" />
                  </svg>
                </div>
                <h3 id="cashflowCatalogDeleteTitle">Xác nhận xóa danh mục</h3>
                <button type="button" className="modal-close-btn" onClick={() => setDeletingCatalogRow(null)} disabled={busy}>
                  ×
                </button>
              </header>
              <div className="modal-body cashflow-delete-body">
                <p id="cashflowCatalogDeleteDescription">
                  Bạn có chắc chắn muốn xóa mục “<strong>{deletingCatalogRow.value}</strong>” khỏi danh mục không?
                </p>
                <p className="cashflow-delete-subtext">Hành động này sẽ xóa nội dung ô danh mục trong vùng CAIDAT và không dịch chuyển dòng Sheet.</p>
              </div>
              <footer className="modal-footer">
                <button type="button" className="outline" data-dialog-initial-focus onClick={() => setDeletingCatalogRow(null)} disabled={busy}>
                  Hủy bỏ
                </button>
                <button type="button" className="danger-btn" onClick={() => void confirmDeleteCatalog()} disabled={busy}>
                  {busy ? 'Đang xóa…' : 'Xóa danh mục'}
                </button>
              </footer>
            </section>
          </div>
        </BodyPortal>
      ) : null}
    </section>
  );
}

function SharedCashflowFilter({ year, period, startDate, endDate, query, setQuery, canAdd, add, addLabel, setPeriod, setStartDate, setEndDate }: { year: string; period: Period; startDate: string; endDate: string; query?: string; setQuery?: (value: string) => void; canAdd: boolean; add: () => void; addLabel: string; setPeriod: (value: Period) => void; setStartDate: (value: string) => void; setEndDate: (value: string) => void }) {
  const isCurrentYear = year === today().slice(0, 4);
  return (
    <section className="panel cashflow-overview-filter-panel cashflow-shared-filter" data-can-add={canAdd ? 'true' : 'false'} aria-label="Bộ lọc chung của module Quỹ">
      <div className="cashflow-filter-stack cashflow-filter-grid">
        <div className="cashflow-filter-row-bottom">
          <div className="custom-date-box cashflow-date-input">
            <span className="date-display-text">{formatDisplayDate(startDate)}</span>
            <input
              type="date"
              min={`${year}-01-01`}
              max={`${year}-12-31`}
              aria-label="Từ ngày"
              className="native-date-input vi-date-input"
              value={startDate}
              onChange={(event) => {
                setStartDate(event.target.value);
                setPeriod('custom');
              }}
            />
          </div>
          <span className="date-range-separator">→</span>
          <div className="custom-date-box cashflow-date-input">
            <span className="date-display-text">{formatDisplayDate(endDate)}</span>
            <input
              type="date"
              min={`${year}-01-01`}
              max={`${year}-12-31`}
              aria-label="Đến ngày"
              className="native-date-input vi-date-input"
              value={endDate}
              onChange={(event) => {
                setEndDate(event.target.value);
                setPeriod('custom');
              }}
            />
          </div>
        </div>
        <select aria-label="Bộ lọc nhanh thời gian" className="cashflow-quick-period-select platform-content-select" data-fixed-filter-width="true" value={period} onChange={(event) => setPeriod(event.target.value as Period)}>
            <option value="thisMonth" disabled={!isCurrentYear}>
              Tháng này
            </option>
            <option value="today" disabled={!isCurrentYear}>
              Hôm nay
            </option>
            <option value="7days" disabled={!isCurrentYear}>
              7 ngày
            </option>
            <option value="lastMonth" disabled={!isCurrentYear || today().slice(5, 7) === '01'}>
              Tháng trước
            </option>
            <option value="recent">Năm {year}</option>
            <option value="custom">Tùy chọn</option>
        </select>
        {query !== undefined && setQuery ? <input type="search" className="cashflow-filter-search-input" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Mục, người, đối tác, nội dung…" aria-label="Tìm kiếm giao dịch thu chi" /> : null}
        {canAdd ? (
          <span className="cashflow-filter-actions">
            <button type="button" className="primary cashflow-filter-add touch-action-btn" aria-label={addLabel} onClick={add}>
              ＋ Nhập mới
            </button>
          </span>
        ) : null}
      </div>
    </section>
  );
}

function Overview({ data, openCategory }: { data: FundOverview; openCategory: (title: string, rows: FundTransaction[]) => void }) {
  const metric = (key: string) => data.metrics?.find((item) => item.key === key)?.value || 0;

  return (
    <>
      <div className="fund-kpi-grid">
        {(data.metrics || []).map((item) => {
          const colorClass = fundOverviewMetricTone(item.key, item.value);
          return (
            <article className={`fund-kpi-card kpi-card ${colorClass}`} key={item.key}>
              <div className="kpi-card-header">
                <div className="kpi-label">{item.label}</div>
              </div>
              <div className={`kpi-value tabular-nums ${colorClass}`}>{money(item.value)}</div>
            </article>
          );
        })}
      </div>
      <section className="table-card fund-export-card" aria-labelledby="fund-report-title">
        <div className="table-card-head">
          <div>
            <div className="table-title" id="fund-report-title">
              Báo cáo thu chi
            </div>
          </div>
          <IconButton kind="image" label="Xuất ảnh báo cáo thu chi" onClick={(button) => void exportCardAsImage(button, 'bao-cao-thu-chi')} />
        </div>
        <div className="cashflow-report-body">
          <div className="fund-export-grid">
            <ReportSection
              title="Tổng hợp"
              tone="teal"
              rows={[
                ['Số dư đầu kỳ', metric('openingBalance'), 'fund-tone-opening'],
                ['TỔNG THU TRONG KỲ', metric('periodIncome'), 'fund-tone-positive'],
                ['Chi trong kỳ', metric('periodExpense'), 'fund-tone-negative'],
                ['Tổng thu-chi', metric('periodNet'), fundOverviewMetricTone('periodNet', metric('periodNet'))],
                ['Số dư cuối kỳ', metric('closingBalance'), 'fund-tone-closing'],
                ['Số dư hiện tại', metric('currentBalance'), 'fund-tone-current'],
              ]}
            />
            <CategorySection title="Các khoản thu" tone="blue" valueClass="fund-income" rows={data.incomeCategories || []} open={(row) => openCategory(`Chi tiết khoản thu — ${row.category}`, row.details || [])} />
            <CategorySection title="Các khoản chi" tone="amber" valueClass="fund-expense" rows={data.expenseCategories || []} open={(row) => openCategory(`Chi tiết khoản chi — ${row.category}`, row.details || [])} />
          </div>
        </div>
      </section>
    </>
  );
}
function ReportSection({ title, tone, rows }: { title: string; tone: string; rows: Array<[string, number, string?]> }) {
  return (
    <section className="fund-export-section">
      <div className={`fund-export-section-title ${tone}`}>{title}</div>
      <table className="fund-export-table">
        <tbody>
          {rows.map(([label, value, className]) => (
            <tr key={label}>
              <td>{label}</td>
              <td className={`fund-export-value tabular-nums ${className || ''}`}>{money(value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
function CategorySection({
  title,
  tone,
  valueClass,
  rows,
  open,
}: {
  title: string;
  tone: string;
  valueClass?: string;
  rows: Array<{
    category: string;
    amount: number;
    details?: FundTransaction[];
  }>;
  open: (row: { category: string; amount: number; details?: FundTransaction[] }) => void;
}) {
  const [page, setPage] = useState(1);
  const currentPage = Math.min(page, Math.max(1, Math.ceil(rows.length / PAGE_SIZE)));
  const pageRows = rows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  return (
    <section className="fund-export-section">
      <div className={`fund-export-section-title ${tone}`}>{title}</div>
      <table className="fund-export-table">
        <tbody>
          {pageRows.length ? (
            pageRows.map((row) => (
              <tr key={row.category}>
                <td>{row.category}</td>
                <td className={`fund-export-value tabular-nums ${valueClass || ''}`}>{money(row.amount)}</td>
                <td className="fund-export-action">
                  <button type="button" className="btn-table-action touch-action-btn fund-view-icon-button" aria-label={`Xem chi tiết ${row.category}`} title={`Xem chi tiết ${row.category}`} onClick={() => open(row)}>
                    <svg className="btn-svg" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z" />
                      <circle cx="12" cy="12" r="3" />
                    </svg>
                  </button>
                </td>
              </tr>
            ))
          ) : (
            <tr>
              <td className="fund-export-empty">Không có dữ liệu</td>
            </tr>
          )}
        </tbody>
      </table>
      {rows.length > PAGE_SIZE ? <Pager page={currentPage} total={rows.length} setPage={setPage} /> : null}
    </section>
  );
}

function CategoryDrawer({ title, rows, allRows, partner, setPartner, closeRequest, close }: { title: string; rows: FundTransaction[]; allRows: FundTransaction[]; partner: string; setPartner: (value: string) => void; closeRequest: number; close: () => void }) {
  const partners = Array.from(new Set(allRows.map((row) => row.partner || '').filter(Boolean))).sort();
  const [page, setPage] = useState(1);
  const currentPage = Math.min(page, Math.max(1, Math.ceil(rows.length / PAGE_SIZE)));
  const pageRows = rows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  return (
    <DrawerShell
      id="fundCategoryDetailDrawer"
      title={title}
      close={close}
      closeRequest={closeRequest}
      hideHeaderClose
      footer={(requestClose) => (
        <button type="button" className="outline primary grow touch-action-btn" onClick={requestClose}>
          Đóng chi tiết
        </button>
      )}
    >
      <div className="cashflow-category-filter">
        <label className="compact-filter">
          <select
            className="platform-content-select"
            aria-label="Lọc theo đối tác"
            value={partner}
            onChange={(event) => {
              setPartner(event.target.value);
              setPage(1);
            }}
          >
            <option value="">Tất cả đối tác</option>
            {partners.map((value) => (
              <option key={value}>{value}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="table-wrap">
        <table className="report-table table-wide">
          <thead>
            <tr>
              <th className="sticky-col">Ngày</th>
              <th>Loại</th>
              <th>Số tiền</th>
              <th>Người Thu/Chi</th>
              <th>Đối tác</th>
              <th>Nội dung</th>
            </tr>
          </thead>
          <tbody>
            {pageRows.length ? (
              pageRows.map((row, index) => (
                <tr key={`${row.rowIndex || index}`}>
                  <td className="sticky-col">{row.dateText || row.date}</td>
                  <td>
                    <span className={`badge ${row.type === 'Thu' ? 'emerald' : 'rose'}`}>{row.type}</span>
                  </td>
                  <td className={`tabular-nums ${row.type === 'Thu' ? 'fund-income' : 'fund-expense'}`}>{money(row.amount)}</td>
                  <td>{row.actor}</td>
                  <td>{row.partner || '—'}</td>
                  <td>{row.content || '—'}</td>
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={6} className="cashflow-empty">
                  Không có chi tiết phù hợp.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <Pager page={currentPage} total={rows.length} setPage={setPage} />
    </DrawerShell>
  );
}

function CashflowReadPlaceholder({ state, retry }: { state: CashflowReadView; retry?: () => void }) {
  const failed = state === 'error';
  return <div className="cashflow-empty" role="status" aria-live="polite" aria-busy={!failed}>
    <p>{failed ? 'Chưa thể hiển thị số liệu. Dữ liệu chưa được xác nhận.' : 'Đang tải dữ liệu Thu chi…'}</p>
    {failed && retry ? <button type="button" className="secondary" onClick={retry}>Thử tải lại</button> : null}
  </div>;
}

function Transactions(props: { readState?: CashflowReadView; reload?: () => void; rows: FundTransaction[]; debtSummary?: FundTransactions['debtSummary']; total: number; page: number; setPage: (value: number) => void; canWrite: boolean; edit: (row: FundTransaction) => void; remove: (row: FundTransaction) => void; retry: (jobId: string) => void; settle?: (row: FundTransaction) => void; debtMode?: boolean; query?: string; setQuery?: (value: string) => void; partner?: string; partners?: string[]; setPartner?: (value: string) => void }) {
  const ready = !props.readState || props.readState === 'ready' || props.readState === 'refreshing';
  const pageTotalNet = props.rows.reduce((sum, r) => sum + (r.offset ? 0 : r.type === 'Thu' ? amount(r.amount) : -amount(r.amount)), 0);
  const pageRemainingDebtNet = props.rows.reduce((sum, row) => sum + (row.type === 'Thu' ? 1 : -1) * Number(row.remainingDebt || 0), 0);
  const receivable = props.debtSummary?.receivable ?? props.rows.filter((row) => row.type === 'Thu').reduce((sum, row) => sum + Number(row.remainingDebt || 0), 0);
  const payable = props.debtSummary?.payable ?? props.rows.filter((row) => row.type === 'Chi').reduce((sum, row) => sum + Number(row.remainingDebt || 0), 0);
  const netDebt = props.debtSummary?.net ?? receivable - payable;
  const netDebtLabel = netDebt > 0 ? 'Phải thu ròng' : netDebt < 0 ? 'Phải trả ròng' : 'Cân bằng';
  return (
    <section className="table-card">
      <div className="table-card-head cashflow-section-head">
        <div className="table-title">{props.debtMode ? 'Danh sách công nợ' : 'Danh sách thu chi'}</div>
      </div>
      {props.debtMode ? (
        <div className="cashflow-debt-toolbar">
          <div className="cashflow-debt-filters">
            <input type="search" value={props.query||''} onChange={(event)=>props.setQuery?.(event.target.value)} placeholder="Tìm công nợ..." aria-label="Tìm công nợ"/>
            <select value={props.partner||''} onChange={(event)=>props.setPartner?.(event.target.value)} aria-label="Lọc công nợ theo đối tác">
              <option value="">Tất cả đối tác</option>
              {(props.partners||[]).map((partner)=><option value={partner} key={partner}>{partner}</option>)}
            </select>
          </div>
          {ready ? <div className="cashflow-debt-summary" aria-label="Tổng hợp công nợ">
            <span className="cashflow-debt-receivable"><small>Phải thu:</small><strong>{money(receivable)}</strong></span>
            <span className="cashflow-debt-payable"><small>Phải trả:</small><strong>{money(payable)}</strong></span>
            <span className={`cashflow-debt-net ${netDebt > 0 ? 'cash-in' : netDebt < 0 ? 'cash-out' : 'balanced'}`}><small>{netDebtLabel}:</small><strong>{money(Math.abs(netDebt))}</strong></span>
          </div> : null}
        </div>
      ) : null}
      {!ready ? <CashflowReadPlaceholder state={props.readState || 'idle'} retry={props.reload} /> : <><div className="table-wrap fund-transactions-scroll" tabIndex={0} aria-label="Danh sách thu chi, cuộn ngang để xem đủ cột">
        <table className="report-table table-wide">
          <thead>
            <tr>
              <th className="sticky-col">Ngày</th>
              <th>Loại</th>
              <th>Mục thu/chi</th>
              <th>Số tiền</th>
              <th>Người Thu/Chi</th>
              <th>Đối tác</th>
              <th>Nội dung</th>
              {props.debtMode ? <th>Công nợ còn lại</th> : null}
              {props.canWrite ? <th className="sticky-col-right">Thao tác</th> : null}
            </tr>
          </thead>
          <tbody>
            {props.rows.length ? (
              props.rows.map((row, index) => (
                <tr className={row.pending ? 'cashflow-pending-row' : undefined} key={`${row.jobId || row.rowIndex || row.voucher || index}`}>
                  <td className="sticky-col">{row.dateText || row.date}</td>
                  <td>
                    <span className={`badge ${row.type === 'Thu' ? 'emerald' : 'rose'}`}>{row.type}</span>
                    {row.offset ? <small> · Không qua Quỹ</small> : null}
                    {row.pending ? <small> · {row.jobId ? 'Chờ đồng bộ' : 'Đang xử lý'}</small> : null}
                  </td>
                  <td>{row.category}</td>
                  <td className={`tabular-nums ${row.type === 'Thu' ? 'fund-income' : 'fund-expense'}`}>{money(row.amount)}</td>
                  <td>{row.actor}</td>
                  <td>{row.partner || '—'}</td>
                  <td>{row.content || '—'}</td>
                  {props.debtMode ? <td className="tabular-nums fund-expense"><strong>{money(row.remainingDebt || 0)}</strong></td> : null}
                  {props.canWrite ? (
                    <td className="sticky-col-right manage-row-actions">
                      {row.pending ? (
                        row.jobId ? (
                          <button type="button" className="secondary" onClick={() => props.retry(row.jobId!)}>
                            Thử lại
                          </button>
                        ) : null
                      ) : (
                        <>
                          {props.debtMode && Number(row.remainingDebt || 0) > 0 ? (
                            <button type="button" className="btn-table-action cashflow-debt-pay-btn touch-action-btn" aria-label={`Thanh toán công nợ ${row.voucher || ''}`} title="Thanh toán công nợ" onClick={() => props.settle?.(row)}>
                              <svg className="btn-svg" viewBox="0 0 24 24" aria-hidden="true">
                                <rect x="3" y="5" width="18" height="14" rx="2" />
                                <path d="M3 9h18M8 15h3M16 13v4M14 15h4" />
                              </svg>
                            </button>
                          ) : null}
                          <button type="button" className="btn-table-action edit touch-action-btn" aria-label="Sửa giao dịch" title="Sửa giao dịch" onClick={() => props.edit(row)}>
                            <svg className="btn-svg" viewBox="0 0 24 24" aria-hidden="true">
                              <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                              <path d="M18.5 2.5a2.121 2.121 0 1 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
                            </svg>
                          </button>
                          <button type="button" className="btn-table-action delete danger touch-action-btn" aria-label="Xóa giao dịch" title="Xóa giao dịch" onClick={() => props.remove(row)}>
                            <svg className="btn-svg" viewBox="0 0 24 24" aria-hidden="true">
                              <polyline points="3 6 5 6 21 6" />
                              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                            </svg>
                          </button>
                        </>
                      )}
                    </td>
                  ) : null}
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={(props.canWrite ? 8 : 7) + (props.debtMode ? 1 : 0)} className="cashflow-empty">
                  {props.debtMode ? 'Không có công nợ phù hợp.' : 'Không có giao dịch phù hợp.'}
                </td>
              </tr>
            )}
          </tbody>
          {props.rows.length ? (
            <tfoot className="sticky-total-foot">
              <tr>
                <td className="sticky-col">
                  <strong>{props.debtMode ? 'Ròng trang' : 'Thu − Chi trang'} ({props.rows.length})</strong>
                </td>
                <td colSpan={2}>—</td>
                <td className={`tabular-nums ${pageTotalNet >= 0 ? 'fund-income' : 'fund-expense'}`}>
                  <strong>{money(pageTotalNet)}</strong>
                </td>
                <td colSpan={3}>—</td>
                {props.debtMode ? <td className={`tabular-nums ${pageRemainingDebtNet >= 0 ? 'fund-income' : 'fund-expense'}`}><strong>{money(pageRemainingDebtNet)}</strong></td> : null}
                {props.canWrite ? <td>—</td> : null}
              </tr>
            </tfoot>
          ) : null}
        </table>
      </div>
      <Pager page={props.page} total={props.total} setPage={props.setPage} />
      </>}
    </section>
  );
}

function Loans(props: { metrics: FundLoans['metrics']; rows: FundLoan[]; rowsTotal: number; summaryPage: number; setSummaryPage: (value: number) => void; history: FundLoans['recentRows']; historyTotal: number; page: number; setPage: (value: number) => void; loanPartner: string; setLoanPartner: (value: string) => void; historyPartner: string; setHistoryPartner: (value: string) => void; historyType: string; setHistoryType: (value: string) => void; partners: string[]; canWrite: boolean; pay: (item: FundLoan) => void }) {
  const summaryScrollRef = useRef<HTMLDivElement | null>(null);
  const historyScrollRef = useRef<HTMLDivElement | null>(null);
  const summaryScroll = useHorizontalScrollAffordance(summaryScrollRef);
  const historyScroll = useHorizontalScrollAffordance(historyScrollRef);
  return (
    <>
      <div className="fund-kpi-grid">
        {(props.metrics || []).map((item) => {
          const colorClass = fundLoanMetricTone(item.key);
          return (
            <article className={`fund-kpi-card kpi-card ${colorClass}`} key={item.key}>
              <div className="kpi-card-header">
                <div className="kpi-label">{item.label}</div>
              </div>
              <div className={`kpi-value tabular-nums ${colorClass}`}>{money(item.value)}</div>
            </article>
          );
        })}
      </div>
      <section className="table-card cashflow-loan-summary">
        <div className="table-card-head fund-loan-summary-head">
          <div className="table-title">Các khoản vay</div>
          <label className="compact-filter" data-card-head-controls="true">
            <span className="platform-visually-hidden">Nơi vay</span>
            <select className="platform-content-select" aria-label="Lọc các khoản vay theo nơi vay" value={props.loanPartner} onChange={(event) => props.setLoanPartner(event.target.value)}>
              <option value="">Tất cả</option>
              {props.partners.map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </label>
        </div>
        <div className="cashflow-horizontal-scroll" data-scroll-left={summaryScroll.left ? 'true' : undefined} data-scroll-right={summaryScroll.right ? 'true' : undefined}>
          <div ref={summaryScrollRef} className="table-wrap" tabIndex={0} aria-label="Bảng các khoản vay, cuộn ngang để xem đủ cột">
            <table className="report-table table-wide">
            <thead>
              <tr>
                <th className="sticky-col">Ngày vay</th>
                <th>Nơi vay</th>
                <th>Số tiền</th>
                <th>Nội dung</th>
                <th>Trạng thái</th>
              </tr>
            </thead>
            <tbody>
              {props.rows.length ? (
                props.rows.map((item, index) => (
                  <tr key={item.code || index}>
                    <td className="sticky-col">{item.loanDateText || item.loanDate || '—'}</td>
                    <td className="fund-loan-partner-cell">{item.partner}</td>
                    <td className="tabular-nums fund-expense">{money(item.currentOutstanding ?? item.outstanding)}</td>
                    <td>{item.content || '—'}</td>
                    <td className="fund-loan-status-cell">
                      {item.isCurrentlySettled ? (
                        <span>Đã trả gốc{item.currentSettlementDateText ? ` · ${item.currentSettlementDateText}` : ''}</span>
                      ) : (
                        <>
                          <span>Đang nợ</span>
                          {props.canWrite ? (
                            <button type="button" className="btn-table-action touch-action-btn fund-loan-payment-icon" aria-label={`Thanh toán khoản vay ${item.partner}`} title="Thanh toán" onClick={() => props.pay(item)}>
                              <svg className="btn-svg" viewBox="0 0 24 24" aria-hidden="true">
                                <rect x="3" y="5" width="18" height="14" rx="2" />
                                <path d="M3 9h18M8 15h3M16 13v4M14 15h4" />
                              </svg>
                              <span className="desktop-action-label">Thanh toán</span>
                            </button>
                          ) : null}
                        </>
                      )}
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={5} className="cashflow-empty">
                    Không có khoản vay.
                  </td>
                </tr>
              )}
            </tbody>
            </table>
          </div>
          <span className="cashflow-scroll-edge cashflow-scroll-edge-left" aria-hidden="true" />
          <span className="cashflow-scroll-edge cashflow-scroll-edge-right" aria-hidden="true" />
        </div>
        <Pager page={props.summaryPage} total={props.rowsTotal} setPage={props.setSummaryPage} />
      </section>
      <section className="table-card cashflow-loan-history">
        <div className="table-card-head fund-loan-history-head">
          <div className="table-title">Lịch sử vay / trả</div>
          <div className="fund-loan-history-filters" data-card-head-controls="true">
            <label className="compact-filter">
              <span className="platform-visually-hidden">Loại</span>
              <select className="platform-content-select" aria-label="Lọc lịch sử theo loại giao dịch" value={props.historyType} onChange={(event) => props.setHistoryType(event.target.value)}>
                <option value="">Tất cả</option>
                <option>Vay</option>
                <option>Trả nợ</option>
                <option>Trả lãi</option>
              </select>
            </label>
            <label className="compact-filter">
              <span className="platform-visually-hidden">Nơi vay</span>
              <select className="platform-content-select" aria-label="Lọc lịch sử theo nơi vay" value={props.historyPartner} onChange={(event) => props.setHistoryPartner(event.target.value)}>
                <option value="">Tất cả</option>
                {props.partners.map((value) => (
                  <option key={value}>{value}</option>
                ))}
              </select>
            </label>
          </div>
        </div>
        <div className="cashflow-horizontal-scroll" data-scroll-left={historyScroll.left ? 'true' : undefined} data-scroll-right={historyScroll.right ? 'true' : undefined}>
          <div ref={historyScrollRef} className="table-wrap" tabIndex={0} aria-label="Bảng lịch sử vay và trả, cuộn ngang để xem đủ cột">
            <table className="report-table table-wide">
            <thead>
              <tr>
                <th className="sticky-col">Ngày</th>
                <th>Loại</th>
                <th>Nơi vay</th>
                <th>Số tiền</th>
                <th>Nội dung</th>
              </tr>
            </thead>
            <tbody>
              {(props.history || []).length ? (
                (props.history || []).map((item, index) => (
                  <tr key={`${item.rowIndex || index}`} data-loan-key={item.loanKey || item.code || ''}>
                    <td className="sticky-col">{item.dateText || item.date}</td>
                    <td>
                      <span className={`badge ${fundLoanHistoryTone(item.type)}`}>{item.type}</span>
                      {item.reconciledFromCode ? ' · Đã đối soát' : ''}
                      {item.nonFund ? ' · Không qua Quỹ' : ''}
                    </td>
                    <td className="fund-loan-partner-cell">{item.partner}</td>
                    <td className={`tabular-nums fund-loan-history-amount ${fundLoanAmountTone(item.type)}`}>
                      <strong>{money(item.amount)}</strong>
                    </td>
                    <td>{item.content || '—'}</td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={5} className="cashflow-empty">
                    Không có lịch sử phù hợp.
                  </td>
                </tr>
              )}
            </tbody>
            </table>
          </div>
          <span className="cashflow-scroll-edge cashflow-scroll-edge-left" aria-hidden="true" />
          <span className="cashflow-scroll-edge cashflow-scroll-edge-right" aria-hidden="true" />
        </div>
        <Pager page={props.page} total={props.historyTotal} setPage={props.setPage} />
      </section>
    </>
  );
}

function FundSettingsCard({ value, setValue, save, busy }: { value: FundSettings; setValue: (value: FundSettings) => void; save: () => void; busy: boolean }) {
  const set = (field: keyof FundSettings, next: string | number) => setValue({ ...value, [field]: next });
  return (
    <section className="table-card fund-settings-card" aria-labelledby="fundSettingsTitle">
      <div className="table-card-head cashflow-section-head">
        <div className="table-title" id="fundSettingsTitle">Thiết lập đầu kỳ</div>
      </div>
      <div className="panel-body"><BusinessGrid>
<BusinessFieldControl field={{key:'cashOpening',label:'Tiền mặt đầu kỳ',kind:'number',span:'half'}} value={formatVietnameseNumberInput(String(value.cashOpening || ''),false)} onChange={next=>set('cashOpening',amount(next))}/>
<BusinessFieldControl field={{key:'bankOpening',label:'Tài khoản đầu kỳ',kind:'number',span:'half'}} value={formatVietnameseNumberInput(String(value.bankOpening || ''),false)} onChange={next=>set('bankOpening',amount(next))}/>
<BusinessFieldControl field={{key:'dataStartDate',label:'Bắt đầu nhập liệu',kind:'date',span:'half'}} value={value.dataStartDate || ''} onChange={next=>set('dataStartDate',next)}/>
<BusinessFieldControl field={{key:'loanStartDate',label:'Bắt đầu tính vay',kind:'date',span:'half'}} value={value.loanStartDate || ''} onChange={next=>set('loanStartDate',next)}/>
</BusinessGrid></div>
      <div className="modal-footer"><BusinessButton onClick={save} busy={busy}>{busy ? 'Đang lưu…' : 'Lưu thiết lập'}</BusinessButton></div>
    </section>
  );
}

function Catalog({ data, group, edit, setEdit, selectGroup, save, remove, busy, page, setPage }: { data: FundCatalog; group: string; edit: FundCatalogRow; setEdit: (value: FundCatalogRow) => void; selectGroup: (value: string) => void; save: () => void; remove: (row: FundCatalogRow) => void; busy: boolean; page: number; setPage: (value: number) => void }) {
  const rows = data.rows || [];
  const currentPage = Math.min(page, Math.max(1, Math.ceil(rows.length / PAGE_SIZE)));
  const pageRows = rows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  return (
    <section className="table-card fund-catalog-card">
      <div className="cashflow-catalog-body">
        <div className="fund-catalog-head">
          <div className="table-title">Danh mục Thu chi</div>
          <div className="fund-catalog-chips">
            {GROUPS.map(([value, label]) => (
              <BusinessButton data-nowrap variant={group === value ? 'primary' : 'outline'} aria-pressed={group === value} onClick={() => selectGroup(value)} key={value}>
                {label}
              </BusinessButton>
            ))}
          </div>
        </div>
        <div className="fund-catalog-form">
          <label><span className="platform-visually-hidden">Nhập nội dung danh mục</span><BusinessInput aria-label="Nhập nội dung danh mục" value={edit.value} onChange={event=>setEdit({...edit,value:event.target.value})} placeholder={`Nhập ${GROUPS.find(([value])=>value===group)?.[1].toLocaleLowerCase('vi-VN')}`}/></label>
          <BusinessButton onClick={save} busy={busy}>{busy?'Đang lưu…':edit.rowIndex?'Cập nhật danh mục':'Lưu danh mục'}</BusinessButton>
          <BusinessButton variant="outline" onClick={()=>setEdit({rowIndex:'',value:''})}>Xóa nhập</BusinessButton>
        </div>
        <div className="table-wrap">
          <table className="fund-catalog-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Giá trị</th>
                <th>Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {pageRows.length ? (
                pageRows.map((row, index) => (
                  <tr key={String(row.rowIndex)}>
                    <td>{(currentPage - 1) * PAGE_SIZE + index + 1}</td>
                    <td>{row.value}</td>
                    <td>
                      {row.source !== 'fallback' ? (
                        <div className="manage-row-actions">
                          <button type="button" className="btn-table-action edit touch-action-btn" aria-label="Sửa danh mục" title="Sửa danh mục" onClick={() => setEdit(row)}>
                            <svg className="btn-svg" viewBox="0 0 24 24" aria-hidden="true">
                              <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                              <path d="M18.5 2.5a2.121 2.121 0 1 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
                            </svg>
                          </button>
                          <button type="button" className="btn-table-action delete danger touch-action-btn" aria-label="Xóa danh mục" title="Xóa danh mục" onClick={() => remove(row)}>
                            <svg className="btn-svg" viewBox="0 0 24 24" aria-hidden="true">
                              <polyline points="3 6 5 6 21 6" />
                              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                            </svg>
                          </button>
                        </div>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={3} className="cashflow-empty">
                    Chưa có danh mục.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <Pager page={currentPage} total={rows.length} setPage={setPage} />
      </div>
    </section>
  );
}

function DrawerShell({ id, title, children, footer, close, closeRequest = 0, dirty = false, dismissDisabled = false, hideHeaderClose = false, error = '' }: { id: string; title: string; children: React.ReactNode; footer?: React.ReactNode | ((requestClose: () => void) => React.ReactNode); close: () => void; closeRequest?: number; dirty?: boolean; dismissDisabled?: boolean; hideHeaderClose?: boolean; error?: string }) {
  const swipe = useSwipeDismiss({ canDismiss: () => confirmDiscardUnsavedChanges(dirty), disabled: dismissDisabled, onDismiss: close });
  const dialogRef = useDialogFocusTrap<HTMLElement>({ active: true, disabled: dismissDisabled, onClose: swipe.close });
  const isBusinessForm = id === 'fundTransactionAddDrawer' || id === 'fundDebtPaymentDrawer' || id === 'fundLoanAddDrawer' || id === 'fundLoanPaymentDrawer';
  const seenCloseRequest = useRef(closeRequest);
  const [entered, setEntered] = useState(false);
  useEffect(() => {
    if (closeRequest === seenCloseRequest.current) return;
    seenCloseRequest.current = closeRequest;
    swipe.forceClose();
  }, [closeRequest, swipe]);
  useEffect(() => {
    let enterFrame = 0;
    const prepareFrame = window.requestAnimationFrame(() => {
      enterFrame = window.requestAnimationFrame(() => setEntered(true));
    });
    return () => {
      window.cancelAnimationFrame(prepareFrame);
      if (enterFrame) window.cancelAnimationFrame(enterFrame);
    };
  }, []);


  return (
    <BodyPortal>
      <div className={`cashflow-drawer-backdrop open${swipe.closing ? ' closing' : ''}`} onClick={swipe.close} />
      <section
        ref={dialogRef}
        tabIndex={-1}
        id={id}
        className={`table-card fund-detail-drawer cashflow-c2 open swipe-dismiss-surface${swipe.closing ? ' closing' : ''}`}
        data-business-form-sheet={isBusinessForm ? 'cashflow' : undefined}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        style={
          {
            '--drawer-swipe-offset': entered ? '0px' : '100dvh',
          } as React.CSSProperties
        }
        {...swipe.gestureProps}
      >
        <header className="table-card-head cashflow-fb-drawer-head" data-swipe-dismiss-handle>
          {!hideHeaderClose ? (
            <button type="button" className="cashflow-back-btn" aria-label="Đóng" title="Đóng" onClick={swipe.close} disabled={dismissDisabled}>
              <svg className="btn-svg" viewBox="0 0 24 24" aria-hidden="true">
                <path d="m6 9 6 6 6-6" />
              </svg>
            </button>
          ) : null}
          <div className="table-title" id={`${id}-title`}>
            {title}
          </div>
        </header>
        {error ? (
          <div className="business-form-error" role="alert" aria-live="assertive">
            {error}
          </div>
        ) : null}
        <div className="cashflow-drawer-body" data-overlay-scroll="cashflow">
          {children}
        </div>
        {footer ? <footer className="modal-footer submit-bar">{typeof footer === 'function' ? footer(swipe.close) : footer}</footer> : null}
      </section>
    </BodyPortal>
  );
}
function formatDisplayDate(isoDate: string): string {
  if (!isoDate) return 'Chọn ngày';
  const parts = isoDate.split('-');
  if (parts.length === 3) {
    const [year, month, day] = parts;
    return `${day.padStart(2, '0')}/${month.padStart(2, '0')}/${year}`;
  }
  return isoDate;
}

function TransactionFields({ row, setRow, options }: { row: FundTransaction; setRow: (row: FundTransaction) => void; options: FundOptions }) {
  const set = (key: string, value: string | boolean) => setRow({ ...row, [key]: value });
  const categories = row.type === 'Thu' ? options.incomeCategories : options.expenseCategories;
  return (
<BusinessGrid>
<BusinessFieldControl field={{key:'date',label:'Ngày',kind:'date',span:'half',required:true}} value={row.date} onChange={next=>set('date',next)}/>
<BusinessFieldControl field={{key:'type',label:'Loại',kind:'select',span:'half',required:true}} value={row.type} onChange={next=>setRow({...row,type:next as 'Thu'|'Chi',category:'',offset:row.offset})} allowEmpty={false} options={['Thu','Chi']}/>
<BusinessFieldControl field={{key:'category',label:'Mục thu/chi',kind:'select',span:'half',required:true}} value={row.category} onChange={next=>set('category',next)} options={categories || []}/>
<BusinessFieldControl field={{key:'amount',label:'Số tiền',kind:'number',span:'half',required:true}} value={String(row.amount)} onChange={next=>set('amount',formatVietnameseNumberInput(next,false))}/>
<BusinessFieldControl field={{key:'actor',label:'Người Thu/Chi',kind:'select',span:'half',required:true}} value={row.actor} onChange={next=>set('actor',next)} options={options.actors || []}/>
<BusinessFieldControl field={{key:'partner',label:'Đối tác',kind:'select',span:'half'}} value={row.partner || ''} onChange={next=>set('partner',next)} options={options.partners || []}/>
<BusinessFieldControl field={{key:'content',label:'Nội dung',kind:'textarea',span:'full'}} value={row.content || ''} onChange={next=>set('content',next)}/>
</BusinessGrid>
  );
}

function TransactionDrawer({ rows, setRows, options, busy, dirty, error, closeRequest, close, submit }: { rows: FundTransaction[]; setRows: (rows: FundTransaction[]) => void; options: FundOptions; busy: boolean; dirty: boolean; error: string; closeRequest: number; close: () => void; submit: () => void }) {
  const editing = Boolean(rows[0]?.rowIndex);
  return (
    <DrawerShell
      id="fundTransactionAddDrawer"
      title={editing ? 'Sửa giao dịch' : 'Thêm giao dịch thu chi'}
      error={error}
      close={close}
      closeRequest={closeRequest}
      dirty={dirty}
      dismissDisabled={busy}
      footer={(requestClose) => (
        <>
          <BusinessButton variant="primary" type="button" className="grow" onClick={submit} disabled={busy}>
            <svg className="btn-svg" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z" />
            </svg>
            {busy ? 'Đang lưu…' : 'Lưu giao dịch'}
          </BusinessButton>
          {!editing ? (
            <>
              <BusinessButton variant="ghost" type="button" className="icon-button touch-action-btn" title="Nhân bản dòng cuối" aria-label="Nhân bản dòng cuối" onClick={() => setRows([...rows, { ...rows.at(-1)! }])}>
                <svg className="btn-svg" viewBox="0 0 24 24" aria-hidden="true">
                  <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                  <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                </svg>
              </BusinessButton>
              <BusinessButton variant="secondary" type="button" className="icon-button touch-action-btn" title="Thêm dòng mới" aria-label="Thêm dòng mới" onClick={() => setRows([...rows, blankTransaction()])}>
                <svg className="btn-svg" viewBox="0 0 24 24" aria-hidden="true">
                  <line x1="12" y1="5" x2="12" y2="19" />
                  <line x1="5" y1="12" x2="19" y2="12" />
                </svg>
              </BusinessButton>
            </>
          ) : null}
          <BusinessButton variant="outline" type="button" className="icon-button touch-action-btn" title="Hủy bỏ/Đóng" aria-label="Hủy bỏ/Đóng" onClick={requestClose}>
            <svg className="btn-svg" viewBox="0 0 24 24" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </BusinessButton>
        </>
      )}
    >
      <div className="fund-transaction-rows">
        {rows.map((row, index) => (
          <section className="fund-transaction-row table-card" key={index}>
            <div className="cashflow-transaction-row-head">
              <strong>Giao dịch {index + 1}</strong>
              <div className="cashflow-transaction-row-actions">
                <label className="fund-debt-toggle">
                  <input type="checkbox" checked={row.debt === true || row.debt === 'Có'} onChange={(event) => setRows(rows.map((item, rowIndex) => (rowIndex === index ? { ...item, debt: event.target.checked } : item)))} />
                  <span>Công nợ</span>
                </label>
                {row.type === 'Chi' ? (
                  <label className="fund-debt-toggle fund-offset-toggle" title="Không làm thay đổi số dư Quỹ nhưng vẫn giữ giao dịch cho báo cáo và đối soát">
                    <input type="checkbox" checked={Boolean(row.offset)} onChange={(event) => setRows(rows.map((item, rowIndex) => (rowIndex === index ? { ...item, offset: event.target.checked } : item)))} />
                    <span>Không qua Quỹ</span>
                  </label>
                ) : null}
                {rows.length > 1 ? (
                  <button type="button" className="danger btn-table-action touch-action-btn" aria-label="Xóa dòng" title="Xóa dòng" onClick={() => setRows(rows.filter((_, rowIndex) => rowIndex !== index))}>
                    <svg className="btn-svg" viewBox="0 0 24 24" aria-hidden="true">
                      <line x1="18" y1="6" x2="6" y2="18" />
                      <line x1="6" y1="6" x2="18" y2="18" />
                    </svg>
                  </button>
                ) : null}
              </div>
            </div>
            <TransactionFields row={row} options={options} setRow={(value) => setRows(rows.map((item, rowIndex) => (rowIndex === index ? value : item)))} />
          </section>
        ))}
      </div>
    </DrawerShell>
  );
}

function DebtPaymentDrawer({ value, setValue, options, busy, dirty, error, closeRequest, close, submit }: { value: DebtPaymentForm; setValue: (value: DebtPaymentForm) => void; options: FundOptions; busy: boolean; dirty: boolean; error: string; closeRequest: number; close: () => void; submit: () => void }) {
  const set = <K extends keyof DebtPaymentForm>(key: K, next: DebtPaymentForm[K]) => setValue({ ...value, [key]: next });
  return (
    <DrawerShell
      id="fundDebtPaymentDrawer"
      title={value.type === 'Thu' ? 'Thu công nợ' : 'Trả công nợ'}
      error={error}
      close={close}
      closeRequest={closeRequest}
      dirty={dirty}
      dismissDisabled={busy}
      footer={(requestClose) => (
        <>
          <BusinessButton variant="primary" type="button" className="grow" onClick={submit} disabled={busy}>
            <svg className="btn-svg" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z" />
            </svg>
            {busy ? 'Đang lưu…' : 'Xác nhận thanh toán'}
          </BusinessButton>
          <BusinessButton variant="outline" type="button" className="icon-button touch-action-btn" title="Hủy bỏ/Đóng" aria-label="Hủy bỏ/Đóng" onClick={requestClose}>
            <svg className="btn-svg" viewBox="0 0 24 24" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </BusinessButton>
        </>
      )}
    >
      <div className="cashflow-debt-payment-overview" aria-label="Khoản công nợ đang thanh toán">
        <span><small>Đối tác</small><strong>{value.partner}</strong></span>
        <span><small>Số phiếu</small><strong className="tabular-nums">{value.voucher}</strong></span>
        <span><small>Mục thu/chi</small><strong>{value.category}</strong></span>
        <span><small>Còn lại</small><strong className="tabular-nums fund-expense">{money(value.remainingDebt)}</strong></span>
      </div>
      <BusinessGrid>
<BusinessFieldControl field={{key:'date',label:'Ngày thanh toán',kind:'date',span:'half',required:true}} value={value.date} onChange={next=>set('date',next)}/>
<BusinessFieldControl field={{key:'actor',label:'Người Thu/Chi',kind:'select',span:'half',required:true}} value={value.actor} onChange={next=>set('actor',next)} options={options.actors || []}/>
<BusinessFieldControl field={{key:'amount',label:'Số tiền thanh toán',kind:'number',span:'half',required:true}} value={value.amount} onChange={next=>set('amount',formatVietnameseNumberInput(next,false))} hint={`Tối đa ${money(value.remainingDebt)} đ`}/>
<BusinessFieldControl field={{key:'content',label:'Nội dung',kind:'textarea',span:'full'}} value={value.content} onChange={next=>set('content',next)}/>
</BusinessGrid>
<label className="fund-debt-toggle full-width" title="Tick khi thanh toán bằng cấn trừ và không có tiền thực đi qua Quỹ.">
          <input type="checkbox" checked={value.offset} onChange={(event) => set('offset', event.target.checked)} />
          <span>Không qua Quỹ</span>
        </label>
    </DrawerShell>
  );
}

function LoanFields({ value, setValue, options }: { value: LoanForm; setValue: (value: LoanForm) => void; options: FundOptions }) {
  const set = <K extends keyof LoanForm>(key: K, next: LoanForm[K]) => setValue({ ...value, [key]: next });
  return <div className="loan-entry-form"><section className="loan-form-section"><h3>Thông tin khoản vay</h3><BusinessGrid>
<BusinessFieldControl field={{key:'date',label:'Ngày vay',kind:'date',span:'half',required:true}} value={value.date} onChange={next=>set('date',next)}/>
<BusinessFieldControl field={{key:'partner',label:'Nơi vay',kind:'select',span:'half',required:true}} value={value.partner} onChange={next=>set('partner',next)} options={options.loanPartners || []}/>
<BusinessFieldControl field={{key:'amount',label:'Số tiền',kind:'number',span:'half',required:true}} value={value.amount} onChange={next=>set('amount',formatVietnameseNumberInput(next,false))}/>
</BusinessGrid></section><section className="loan-form-section"><h3>Kỳ hạn và lãi suất</h3><BusinessGrid><BusinessFieldControl field={{key:'termMonths',label:'Kỳ hạn (tháng)',kind:'number',span:'half'}} value={value.termMonths} onChange={next=>set('termMonths',next)}/>
<BusinessFieldControl field={{key:'annualRate',label:'Lãi suất năm (%)',kind:'number',span:'half'}} value={value.annualRate} onChange={next=>set('annualRate',next)}/>
<BusinessFieldControl field={{key:'interestPeriodMonths',label:'Chu kỳ lãi (tháng)',kind:'number',span:'half'}} value={value.interestPeriodMonths} onChange={next=>set('interestPeriodMonths',next)}/>
<BusinessFieldControl field={{key:'firstInterestDate',label:'Ngày trả lãi đầu',kind:'date',span:'half'}} value={value.firstInterestDate} onChange={next=>set('firstInterestDate',next)}/>
<BusinessFieldControl field={{key:'content',label:'Nội dung',kind:'textarea',span:'full'}} value={value.content} onChange={next=>set('content',next)}/>
</BusinessGrid></section><label className="fund-debt-toggle full-width" title="Dùng cho nghiệp vụ bù trừ/đối soát: vẫn thay đổi dư nợ nhưng không làm tăng hoặc giảm số dư Quỹ."><input type="checkbox" checked={value.nonFund} onChange={event=>set('nonFund',event.target.checked)}/><span>Không qua Quỹ</span></label></div>;
}

function LoanDrawer({ rows, setRows, options, busy, dirty, error, closeRequest, close, submit }: { rows: LoanForm[]; setRows: (rows: LoanForm[]) => void; options: FundOptions; busy: boolean; dirty: boolean; error: string; closeRequest: number; close: () => void; submit: () => void }) {
  return (
    <DrawerShell
      id="fundLoanAddDrawer"
      title="Thêm khoản vay"
      error={error}
      close={close}
      closeRequest={closeRequest}
      dirty={dirty}
      dismissDisabled={busy}
      footer={(requestClose) => (
        <>
          <BusinessButton variant="primary" type="button" className="grow" onClick={submit} disabled={busy}>
            <svg className="btn-svg" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z" />
            </svg>
            {busy ? 'Đang lưu…' : rows.length > 1 ? `Lưu (${rows.length})` : 'Lưu'}
          </BusinessButton>
          <BusinessButton variant="ghost" type="button" className="icon-button touch-action-btn" title="Nhân bản khoản vay cuối" aria-label="Nhân bản khoản vay cuối" onClick={() => setRows([...rows, { ...rows.at(-1)! }])} disabled={busy}>
            <svg className="btn-svg" viewBox="0 0 24 24" aria-hidden="true">
              <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
            </svg>
          </BusinessButton>
          <BusinessButton variant="secondary" type="button" className="icon-button touch-action-btn" title="Thêm khoản vay" aria-label="Thêm khoản vay" onClick={() => setRows([...rows, blankLoan()])} disabled={busy}>
            <svg className="btn-svg" viewBox="0 0 24 24" aria-hidden="true">
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
          </BusinessButton>
          <BusinessButton variant="outline" type="button" className="icon-button touch-action-btn" title="Hủy bỏ/Đóng" aria-label="Hủy bỏ/Đóng" onClick={requestClose}>
            <svg className="btn-svg" viewBox="0 0 24 24" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </BusinessButton>
        </>
      )}
    >
      <div className="loan-entry-rows">
        {rows.map((row, index) => (
          <section className="fund-transaction-row loan-entry-row table-card" key={index}>
            <div className="cashflow-transaction-row-head">
              <strong>Khoản vay {index + 1}</strong>
              {rows.length > 1 ? (
                <button type="button" className="danger btn-table-action touch-action-btn" aria-label={`Xóa khoản vay ${index + 1}`} title="Xóa khoản vay" onClick={() => setRows(rows.filter((_, rowIndex) => rowIndex !== index))} disabled={busy}>
                  <svg className="btn-svg" viewBox="0 0 24 24" aria-hidden="true">
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              ) : null}
            </div>
            <LoanFields value={row} setValue={(value) => setRows(rows.map((item, rowIndex) => (rowIndex === index ? value : item)))} options={options} />
          </section>
        ))}
      </div>
    </DrawerShell>
  );
}

function PaymentDrawer({ value, setValue, busy, dirty, error, closeRequest, close, submit }: { value: PaymentForm; setValue: (value: PaymentForm) => void; busy: boolean; dirty: boolean; error: string; closeRequest: number; close: () => void; submit: () => void }) {
  const set = <K extends keyof PaymentForm>(key: K, next: PaymentForm[K]) => setValue({ ...value, [key]: next });
  return (
    <DrawerShell
      id="fundLoanPaymentDrawer"
      title="Thanh toán khoản vay"
      error={error}
      close={close}
      closeRequest={closeRequest}
      dirty={dirty}
      dismissDisabled={busy}
      footer={(requestClose) => (
        <>
          <BusinessButton variant="primary" type="button" className="grow" onClick={submit} disabled={busy}>
            <svg className="btn-svg" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z" />
            </svg>
            {busy ? 'Đang lưu…' : 'Lưu thanh toán'}
          </BusinessButton>
          <BusinessButton variant="outline" type="button" className="icon-button touch-action-btn" title="Hủy bỏ/Đóng" aria-label="Hủy bỏ/Đóng" onClick={requestClose}>
            <svg className="btn-svg" viewBox="0 0 24 24" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </BusinessButton>
        </>
      )}
    >
      <BusinessGrid>
<BusinessFieldControl field={{key:'date',label:'Ngày thanh toán',kind:'date',span:'half',required:true}} value={value.date} onChange={next=>set('date',next)}/>
<BusinessFieldControl field={{key:'code',label:'Mã vay',kind:'text',span:'half',required:true}} value={value.code} onChange={()=>{}} readOnly/>
<BusinessFieldControl field={{key:'type',label:'Loại',kind:'select',span:'half',required:true}} value={value.type} onChange={next=>set('type',next)} allowEmpty={false} options={['Trả nợ','Trả lãi']}/>
<BusinessFieldControl field={{key:'partner',label:'Nơi vay',kind:'text',span:'half',required:true}} value={value.partner} onChange={()=>{}} readOnly/>
<BusinessFieldControl field={{key:'amount',label:'Số tiền',kind:'number',span:'half',required:true}} value={value.amount} onChange={next=>set('amount',formatVietnameseNumberInput(next,false))}/>
<BusinessFieldControl field={{key:'content',label:'Nội dung',kind:'textarea',span:'full'}} value={value.content} onChange={next=>set('content',next)}/>
</BusinessGrid>
<label className="fund-debt-toggle full-width" title="Dùng cho nghiệp vụ bù trừ/đối soát: vẫn thay đổi dư nợ nhưng không làm tăng hoặc giảm số dư Quỹ.">
          <input type="checkbox" checked={value.nonFund} onChange={(event) => set('nonFund', event.target.checked)} />
          <span>Không qua Quỹ</span>
        </label>
    </DrawerShell>
  );
}
