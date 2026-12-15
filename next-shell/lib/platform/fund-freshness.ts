import type { FundWriteJob } from './cashflow-types';

type Capture = { fundSourceVersion?: string; fundCapturedAt?: string | null };
function commitMillis(job: FundWriteJob) {
  const recorded = Date.parse(job.result?.fundCommittedAt || '');
  return Number.isFinite(recorded) ? recorded : Date.parse(job.syncedAt || '');
}

// Poll the existing job for evidence. Never submit the command again.
export function verifiedJobStatus(job: FundWriteJob): FundWriteJob {
  if (job.status === 'synced' && !job.action?.includes('FundCatalogItem') && !Number.isFinite(commitMillis(job))) {
    return { ...job, status: 'processing' };
  }
  return job;
}

export function committedThrough(jobs: FundWriteJob[], year: string) {
  let floor = 0;
  for (const job of jobs) {
    if (job.status !== 'synced' || String(job.payload?.year || year) !== year ||
        job.action?.includes('FundCatalogItem')) continue;
    const time = commitMillis(job);
    if (Number.isFinite(time)) floor = Math.max(floor, time);
  }
  return floor;
}

export function coversCommit(payload: Capture | undefined, floor: number) {
  return !floor || Boolean(payload?.fundSourceVersion?.trim() && Date.parse(payload.fundCapturedAt || '') >= floor);
}

export function acceptsFundRead(view: string, payload: unknown, floor: number) {
  if (view === 'catalog' || !floor) return true;
  if (view !== 'range') return coversCommit(payload as Capture, floor);
  const range = payload as Record<string, Capture>;
  return ['overview', 'transactions', 'loans'].every(key => coversCommit(range?.[key], floor));
}
