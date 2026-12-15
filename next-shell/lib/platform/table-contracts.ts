export const TABLE_PAGE_SIZE = 50;

type RecordRow = { rowIndex?: number | string; values?: unknown[] };

const normalize = (value: unknown) => String(value ?? '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/đ/g, 'd')
  .toLowerCase()
  .trim();

function dateKey(value: unknown) {
  const text = String(value ?? '').trim();
  const iso = text.match(/^(20\d{2})-(\d{1,2})-(\d{1,2})/);
  if (iso) return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
  const vi = text.match(/^(\d{1,2})\/(\d{1,2})\/(20\d{2})$/);
  if (vi) return `${vi[3]}-${vi[2].padStart(2, '0')}-${vi[1].padStart(2, '0')}`;
  const month = text.match(/^(?:01\/)?(\d{1,2})\/(20\d{2})$/);
  return month ? `${month[2]}-${month[1].padStart(2, '0')}-01` : '';
}

function dateColumn(headers: string[]) {
  const priorities = [
    /^(ngay|ngay ap dung|ngay vay|ngay vao|tu ngay|hieu luc tu|thoi gian)$/,
    /ngay/,
    /^(thang|ky)$/,
  ];
  for (const pattern of priorities) {
    const index = headers.findIndex((header) => pattern.test(normalize(header)));
    if (index >= 0) return index;
  }
  return -1;
}

/** Stable newest-first ordering for record/history tables. */
export function sortRowsNewestFirst<T extends RecordRow>(rows: T[], headers: string[]): T[] {
  const index = dateColumn(headers);
  return rows.map((row, order) => ({ row, order })).sort((left, right) => {
    const leftDate = index >= 0 ? dateKey(left.row.values?.[index]) : '';
    const rightDate = index >= 0 ? dateKey(right.row.values?.[index]) : '';
    const byDate = rightDate.localeCompare(leftDate);
    if (byDate) return byDate;
    const leftIndex = Number(left.row.rowIndex);
    const rightIndex = Number(right.row.rowIndex);
    if (Number.isFinite(leftIndex) && Number.isFinite(rightIndex) && leftIndex !== rightIndex) return rightIndex - leftIndex;
    return left.order - right.order;
  }).map(({ row }) => row);
}
