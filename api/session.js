const { createAppUserRepository } = require('../server/repositories/app-user-repository');
const { runtimeConfig } = require('../server/runtime-config');
const { createAuthService } = require('../server/services/auth-service');
const {
  accessTokenFromRequest,
  refreshTokenFromRequest,
  accessTokenExpiresWithin,
  sessionCookies,
  clearedSessionCookies,
  assertSameOrigin,
  refreshSession
} = require('../server/services/session-cookie-service');

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

function httpError(status, message) { return Object.assign(new Error(message), { status }); }

async function revokeCurrentSession(req, config) {
  const access = accessTokenFromRequest(req);
  const refresh = refreshTokenFromRequest(req);
  if (!access && !refresh) return true;
  const signal = AbortSignal.timeout(5000);
  const request = (url, init) => fetch(url, { ...init, signal, redirect: 'error' });
  const revoke = token => request(config.supabaseUrl + '/auth/v1/logout?scope=local', {
    method: 'POST',
    headers: { apikey: config.anonKey, Authorization: 'Bearer ' + token }
  });
  if (access) {
    const result = await revoke(access);
    if (result.ok) return true;
    if (![401, 403].includes(result.status)) return false;
  }
  if (!refresh) return false;
  // The access cookie can expire before the refresh cookie. Never send the
  // replacement credentials back to a browser that requested logout.
  const renewed = await refreshSession(request, config, refresh, httpError);
  return (await revoke(renewed.access_token)).ok;
}

module.exports = async function handler(req, res) {
  if (!['GET', 'POST', 'DELETE'].includes(req.method)) return send(res, 405, { ok: false, error: 'Method not allowed.' });
  const config = runtimeConfig();
  if (!config.supabaseUrl || !config.anonKey) return send(res, 503, { ok: false, error: 'Session server chưa được cấu hình đầy đủ.' });
  const repository = createAppUserRepository({ httpError });
  const auth = createAuthService({ appUserRepository: repository, httpError });
  try {
    if (req.method === 'DELETE') {
      assertSameOrigin(req, httpError);
      res.setHeader('Set-Cookie', clearedSessionCookies());
      if (!await revokeCurrentSession(req, config).catch(() => false)) {
        return send(res, 503, { ok: false, cookiesCleared: true, error: 'Đã xóa cookie nhưng chưa xác nhận thu hồi phiên trên máy chủ.' });
      }
      return send(res, 200, { ok: true });
    }
    if (req.method === 'POST') {
      assertSameOrigin(req, httpError);
      const session = req.body?.session || {};
      if (!session.access_token || !session.refresh_token) throw httpError(400, 'Thiếu Supabase session để tạo server cookie.');
      const user = await auth.getAuthenticatedUser({ headers: { authorization: `Bearer ${session.access_token}` } }, config);
      res.setHeader('Set-Cookie', sessionCookies(session));
      return send(res, 200, { ok: true, user });
    }
    let token = accessTokenFromRequest(req);
    let refreshed = null;
    let proactiveRefreshError = null;
    if (accessTokenExpiresWithin(token)) {
      try {
        refreshed = await refreshSession(fetch, config, refreshTokenFromRequest(req), httpError);
        token = refreshed.access_token;
      } catch (error) {
        proactiveRefreshError = error;
      }
    }
    let user;
    try {
      user = await auth.getAuthenticatedUser({ headers: { authorization: token ? `Bearer ${token}` : '' } }, config);
    } catch (error) {
      if (error.status !== 401) throw error;
      if (proactiveRefreshError) throw proactiveRefreshError;
      refreshed = await refreshSession(fetch, config, refreshTokenFromRequest(req), httpError);
      token = refreshed.access_token;
      user = await auth.getAuthenticatedUser({ headers: { authorization: `Bearer ${token}` } }, config);
    }
    if (refreshed) res.setHeader('Set-Cookie', sessionCookies(refreshed));
    return send(res, 200, { ok: true, user });
  } catch (error) {
    if (error.status === 401) res.setHeader('Set-Cookie', clearedSessionCookies());
    return send(res, error.status || 500, { ok: false, error: error.message || 'Lỗi session server.' });
  }
};
