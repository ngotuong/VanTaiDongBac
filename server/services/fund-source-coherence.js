// Fund publication remains staged. Never combine different source captures.
function assertFundSourceCoherence(payloads) {
  const versions = (payloads || []).map(payload => String(payload?.fundSourceVersion || '').trim());
  if (versions.some(Boolean) && versions.some(version => version !== versions[0])) {
    throw Object.assign(new Error('Cache Quỹ đang cập nhật giữa các kỳ; vui lòng thử lại sau khi đồng bộ hoàn tất.'), { status: 503 });
  }
  if (!versions[0]) return {};
  const times = payloads.map(item => Date.parse(item?.fundCapturedAt));
  // A composite view is only as fresh as its oldest contributing capture.
  return { fundSourceVersion: versions[0], ...(times.some(Number.isFinite)
    ? { fundCapturedAt: times.every(Number.isFinite) ? new Date(Math.min(...times)).toISOString() : null }
    : {}) };
}

module.exports = { assertFundSourceCoherence };

// Compare each month with its own transaction manifest. Older installations
// lack a source version, so timestamps can only indicate a possible lag.
function overviewPublicationState(months, overviews, manifests) {
  let result = 'current';
  for (let i = 0; i < months.length; i++) {
    const list = manifests.find(row => row[0] === 'month:' + months[i]);
    const overview = overviews[i];
    const current = String(overview?.fundSourceVersion || '').trim();
    const other = String(list?.[3] || '').trim();
    if (current && current === other) continue;
    const lag = Date.parse(list?.[2]) - Date.parse(overview?.supabaseSyncedAt);
    if (!Number.isFinite(lag)) {
      if (result === 'current') result = 'unknown';
    } else if (current || other) {
      if (lag > 0) return 'behind';
      result = 'different';
    } else if (lag > 60000) return 'behind';
  }
  return result;
}
module.exports.overviewPublicationState = overviewPublicationState;
