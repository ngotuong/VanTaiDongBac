const { withDeadline } = require('../services/request-deadline');

const localDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' });
function verifiedBalance(rows, jobs, year, monthKey, now) {
  const day = localDay.format(now);
  if (monthKey !== day.slice(0, 7) || String(year) !== day.slice(0, 4) ||
      !Array.isArray(rows) || rows.length !== 2 || !Array.isArray(jobs)) return null;
  const month = rows.find(row => row.month_key === monthKey);
  const latest = rows.find(row => row.month_key === '');
  const version = month?.payload?.fundSourceVersion;
  if (typeof version !== 'string' || !version.trim() || latest?.payload?.fundSourceVersion !== version) return null;
  const job = jobs[0];
  const committed = job ? Date.parse(job.fundCommittedAt || job.synced_at) : 0;
  if (job && (job.status !== 'synced' || !Number.isFinite(committed))) return null;
  let value;
  for (const row of [month, latest]) {
    const start = Date.parse(row.payload.fundCapturedAt);
    const end = Date.parse(row.synced_at);
    if (!(committed <= start && start <= end && end <= now.getTime()) || localDay.format(start) !== day) return null;
    const metrics = row.payload.metrics;
    if (!Array.isArray(metrics)) return null;
    const balances = metrics.filter(item => item?.key === 'currentBalance');
    const amount = balances[0]?.value;
    if (balances.length !== 1 || !Number.isFinite(amount) || (value !== undefined && value !== amount)) return null;
    value = amount;
  }
  return month;
}

function createFundBalanceRepository({ fetchImpl = fetch, httpError }) {
  const request = withDeadline(fetchImpl);
  async function read(config, table, query) {
    const headers = { apikey: config.serviceRoleKey, Authorization: `Bearer ${config.serviceRoleKey}`, Accept: 'application/json' };
    const response = await request(`${config.supabaseUrl}/rest/v1/${table}?${new URLSearchParams(query)}`, { headers, cache: 'no-store' });
    if (!response.ok) throw httpError(502, 'Không đọc được số dư Quỹ từ Supabase.');
    return response.json().catch(() => null);
  }

  async function findVerified(config, year, monthKey, now) {
    // Fetch both keys in one statement so a partial publication cannot mix two reads.
    const rows = await read(config, 'fund_overview_bundles', {
      select: 'payload,synced_at,month_key', year: `eq.${year}`, month_key: `in.("",${monthKey})`, limit: '2'
    });
    const jobs = await read(config, 'write_jobs', {
      select: 'status,synced_at,result->fundCommittedAt', module: 'eq.fund', 'payload->>year': `eq.${year}`,
      status: 'in.(processing,synced)', order: 'synced_at.desc.nullsfirst', limit: '1'
    });
    const verified = verifiedBalance(rows, jobs, year, monthKey, now);
    if (!verified) return null;
    // Sheet edits can publish the list before either overview and have no write job.
    // Check the month again at the end, using only the transaction manifest.
    const key = 'month:' + monthKey;
    const manifests = await read(config, 'fund_transaction_bundles', {
      select: 'filter_key,source_version:payload->>fundSourceVersion',
      year: `eq.${year}`, filter_key: `eq.${key}`, limit: '2'
    });
    if (!Array.isArray(manifests) || manifests.length !== 1 ||
        manifests[0]?.filter_key !== key || manifests[0].source_version !== verified.payload.fundSourceVersion) return null;
    return verified;
  }

  async function currentBalance(config, year, monthKey, now = new Date()) {
    const row = await findVerified(config, year, monthKey, now);
    if (!row) return null;
    return { value: row.payload.metrics.find(item => item?.key === 'currentBalance').value, syncedAt: row.synced_at, monthKey };
  }
  return { currentBalance, findVerified };
}

module.exports = { createFundBalanceRepository, verifiedBalance };
