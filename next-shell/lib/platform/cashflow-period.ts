export function cashflowToday(date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date);
  return ['year', 'month', 'day'].map((type) => parts.find((part) => part.type === type)?.value || '').join('-');
}

export function cashflowInitialRange(year: string, date = new Date()) {
  const currentDate = cashflowToday(date);
  return year === currentDate.slice(0, 4)
    ? { start: `${currentDate.slice(0, 7)}-01`, end: currentDate }
    : { start: `${year}-01-01`, end: `${year}-12-31` };
}

// Month cache is equivalent only when both visible dates cover that entire month.
export function cashflowPeriodParams(startDate: string, endDate: string): Record<string, string> {
  if (/^20\d{2}-(0[1-9]|1[0-2])-01$/.test(startDate)) {
    const month = startDate.slice(0, 7);
    const lastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
    if (endDate === `${month}-${lastDay}`) return { month };
  }
  return { startDate, endDate };
}
