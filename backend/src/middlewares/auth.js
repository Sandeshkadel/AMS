const {
  getSessionByToken,
  getSessionTokenFromCookieHeader,
} = require('../services/authService');
const { configuredOrigins, normalizeOrigin } = require('../config/cors');

const SESSION_COOKIE_NAME = process.env.AUTH_COOKIE_NAME || 'ams_session';

function authenticationError() {
  const error = new Error('Authentication required.');
  error.data = { code: 'AUTH_REQUIRED' };
  return error;
}

function authProviderUnavailable(cause) {
  const error = new Error('The configured sign-in service could not be reached.');
  error.statusCode = 503;
  error.code = 'AUTH_PROVIDER_UNAVAILABLE';
  error.cause = cause;
  return error;
}

function getAuthVerifyUrl() {
  const raw = String(process.env.AMS_AUTH_VERIFY_URL || '').trim();
  if (!raw) return '';
  let url;
  try { url = new URL(raw); } catch (cause) { throw authProviderUnavailable(cause); }
  const localHttp = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname.toLowerCase());
  if ((!localHttp && url.protocol !== 'https:') || url.username || url.password ||
      url.pathname !== '/api/auth/me' || url.search || url.hash) {
    throw authProviderUnavailable(new Error('AMS_AUTH_VERIFY_URL must point to the trusted HTTPS /api/auth/me endpoint.'));
  }
  return url.toString();
}

async function resolveSession(token) {
  if (!token) return null;
  const verifyUrl = getAuthVerifyUrl();
  if (!verifyUrl) return getSessionByToken(token);

  let response;
  try {
    response = await fetch(verifyUrl, {
      method: 'GET',
      headers: {
        Cookie: SESSION_COOKIE_NAME + '=' + encodeURIComponent(token),
        Accept: 'application/json',
      },
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
  } catch (error) { throw authProviderUnavailable(error); }

  if (response.status === 401 || response.status === 403) return null;
  if (!response.ok) throw authProviderUnavailable(new Error('Auth verification endpoint returned HTTP ' + response.status));

  let session;
  try { session = await response.json(); } catch (error) { throw authProviderUnavailable(error); }
  if (session?.ok !== true || !session.user || typeof session.user !== 'object') return null;

  return {
    user: session.user,
    sessionId: session.session_id ?? session.sessionId ?? session.user.id ?? null,
    expiresAt: session.expires_at ?? session.expiresAt ?? null,
  };
}

function rejectUnauthenticated(res) {
  return res.status(401).json({ error: 'Authentication required.', code: 'AUTH_REQUIRED' });
}

function attachRequestSession(req, token, session) {
  req.user = session.user;
  req.auth = { sessionId: session.sessionId, expiresAt: session.expiresAt, token };
}

function attachSocketSession(socket, session) {
  socket.data.user = session.user;
  socket.data.auth = { sessionId: session.sessionId, expiresAt: session.expiresAt };
}

function socketAuthError(error) {
  return error?.code === 'AUTH_PROVIDER_UNAVAILABLE'
    ? Object.assign(authenticationError(), { data: { code: 'AUTH_PROVIDER_UNAVAILABLE' } })
    : error;
}

function authenticate(req, res, next) {
  try {
    const token = getSessionTokenFromCookieHeader(req.headers.cookie);
    if (!token) return rejectUnauthenticated(res);

    // Keep the local desktop/test path synchronous. The hosted office backend
    // opts into remote validation by setting AMS_AUTH_VERIFY_URL.
    if (!process.env.AMS_AUTH_VERIFY_URL) {
      const session = getSessionByToken(token);
      if (!session) return rejectUnauthenticated(res);
      attachRequestSession(req, token, session);
      return next();
    }

    resolveSession(token).then((session) => {
      if (!session) return rejectUnauthenticated(res);
      attachRequestSession(req, token, session);
      return next();
    }).catch(next);
  } catch (error) {
    return next(error);
  }
}

function authenticateSocket(socket, next) {
  try {
    const token = getSessionTokenFromCookieHeader(socket.request?.headers?.cookie);
    if (!token) return next(authenticationError());

    if (!process.env.AMS_AUTH_VERIFY_URL) {
      const session = getSessionByToken(token);
      if (!session) return next(authenticationError());
      attachSocketSession(socket, session);
      return next();
    }

    resolveSession(token).then((session) => {
      if (!session) return next(authenticationError());
      attachSocketSession(socket, session);
      return next();
    }).catch((error) => next(socketAuthError(error)));
  } catch (error) {
    return next(socketAuthError(error));
  }
}

function enforceTrustedOrigin(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.get('origin');
  if (!origin) return next();
  if (!configuredOrigins().includes(normalizeOrigin(origin))) {
    return res.status(403).json({ error: 'Request origin is not allowed.', code: 'ORIGIN_NOT_ALLOWED' });
  }
  return next();
}

function authenticatedOnly(req, res, next) {
  if (req.user) return next();
  return authenticate(req, res, next);
}
function authorize() { return authenticatedOnly; }
function requirePermission() { return authenticatedOnly; }
function resolveTenant(req, res, next) { return authenticatedOnly(req, res, next); }
function requireOrg(req, res, next) { return authenticatedOnly(req, res, next); }

module.exports = {
  authenticate,
  authenticateSocket,
  enforceTrustedOrigin,
  authorize,
  requirePermission,
  resolveTenant,
  requireOrg,
  resolveSession,
};
