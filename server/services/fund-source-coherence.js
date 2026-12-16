// Fund publication remains staged. Never combine different source captures.
function assertFundSourceCoherence(payloads) {
  const versions = (payloads || []).map(payload => String(payload?.fundSourceVersion || '').trim());
  if (versions.some(Boolean) && versions.some(version => version !== versions[0])) {
    throw Object.assign(new Error('Cache Quỹ đang cập nhật giữa các kỳ; vui lòng thử lại sau khi đồng bộ hoàn tất.'), { status: 503 });
  }
  return versions[0] ? { fundSourceVersion: versions[0] } : {};
}

module.exports = { assertFundSourceCoherence };
