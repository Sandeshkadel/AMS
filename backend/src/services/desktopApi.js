'use strict';

const http = require('http');
const { Readable } = require('stream');
const express = require('express');
const { createApiRouter } = require('../routes/apiRouter');
const { isDatabaseAvailable } = require('../config/database');
const {
  PASSWORD_MAX_LENGTH,
  normalizeUsername,
  findUserByUsername,
  verifyPassword,
  publicUser,
  authUserCount,
  createInitialUser,
  createSession,
  getSessionByToken,
  destroySession,
  markLogin,
  getLoginAttempt,
  saveLoginAttempt,
  clearLoginAttempt,
  cleanupLoginAttempts,
} = require('./authService');

function desktopLimiterConfig() {
  const maxAttempts = Math.min(Math.max(Number.parseInt(process.env.AUTH_LOGIN_MAX_ATTEMPTS || '5', 10) || 5, 3), 20);
  const windowMinutes = Math.min(Math.max(Number.parseInt(process.env.AUTH_LOGIN_WINDOW_MINUTES || '15', 10) || 15, 1), 120);
  return { maxAttempts, windowMs: windowMinutes * 60 * 1000 };
}

function response(status = 200, data = null, headers = {}) {
  return { status, data, headers };
}

function createDesktopExpressApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use('/api', createApiRouter());
  app.use((err, _req, res, _next) => {
    if (res.headersSent) return;
    res.status(err.statusCode || 500).json({
      error: err.message || 'Internal desktop API error',
    });
  });
  return app;
}

const desktopExpressApp = createDesktopExpressApp();

function buildQueryString(params) {
  if (!params || typeof params !== 'object') return '';
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item !== undefined && item !== null) search.append(key, String(item));
      }
    } else {
      search.append(key, String(value));
    }
  }
  const qs = search.toString();
  return qs ? `?${qs}` : '';
}

function normalizeBody(data) {
  if (data === undefined || data === null) return {};
  if (data instanceof Uint8Array && !Buffer.isBuffer(data)) return Buffer.from(data);
  return data;
}

/**
 * Dispatches an authenticated Desktop IPC request directly through the shared Express
 * router without binding a TCP port. Preserves all route paths, params, and 405 guards.
 */
function dispatchExpress({ method, path, params, body, user, auth }) {
  return new Promise((resolve) => {
    const queryString = buildQueryString(params);
    const req = new Readable({ read() { this.push(null); } });
    Object.setPrototypeOf(req, http.IncomingMessage.prototype);

    req.method = method;
    req.url = `/api${path}${queryString}`;
    req.originalUrl = req.url;
    req.headers = { 'user-agent': 'AMS Desktop' };
    req.socket = { remoteAddress: 'desktop', encrypted: false };
    req.connection = req.socket;
    req.body = normalizeBody(body);
    // Mark body already parsed so express.raw/json middleware does not wait on the empty stream.
    req._body = true;
    req.user = user;
    req.auth = auth;

    const headers = {};
    const chunks = [];
    let settled = false;
    let headersSent = false;
    let writableEnded = false;

    const finish = (explicitBody) => {
      if (settled) return;
      settled = true;
      headersSent = true;
      writableEnded = true;
      let payload = null;
      if (explicitBody !== undefined) {
        payload = Buffer.isBuffer(explicitBody) ? new Uint8Array(explicitBody) : explicitBody;
      } else if (chunks.length > 0) {
        const merged = Buffer.concat(chunks);
        const contentType = String(headers['content-type'] || '').toLowerCase();
        if (contentType.includes('application/json')) {
          try {
            payload = JSON.parse(merged.toString('utf8'));
          } catch {
            payload = merged.toString('utf8');
          }
        } else if (contentType.startsWith('text/')) {
          payload = merged.toString('utf8');
        } else {
          payload = new Uint8Array(merged);
        }
      }
      resolve(response(res.statusCode || 200, payload, headers));
    };

    const res = Object.create(http.ServerResponse.prototype);
    res.statusCode = 200;
    Object.defineProperty(res, 'headersSent', { get: () => headersSent, configurable: true });
    Object.defineProperty(res, 'writableEnded', { get: () => writableEnded, configurable: true });
    res.locals = Object.create(null);
    res.req = req;
    res.setHeader = (name, value) => {
      headers[String(name).toLowerCase()] = value;
      return res;
    };
    res.getHeader = (name) => headers[String(name).toLowerCase()];
    res.getHeaders = () => ({ ...headers });
    res.hasHeader = (name) => Object.prototype.hasOwnProperty.call(headers, String(name).toLowerCase());
    res.removeHeader = (name) => {
      delete headers[String(name).toLowerCase()];
    };
    res.writeHead = (code, reasonOrHeaders, maybeHeaders) => {
      res.statusCode = Number(code) || res.statusCode;
      const hdrs = typeof reasonOrHeaders === 'object' && reasonOrHeaders !== null
        ? reasonOrHeaders
        : maybeHeaders;
      if (hdrs && typeof hdrs === 'object') {
        for (const [k, v] of Object.entries(hdrs)) res.setHeader(k, v);
      }
      return res;
    };
    res.write = (chunk) => {
      if (chunk !== undefined && chunk !== null) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      return true;
    };
    res.end = (chunk) => {
      if (chunk !== undefined && chunk !== null) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      finish();
      return res;
    };
    res.status = (code) => {
      res.statusCode = Number(code) || 200;
      return res;
    };
    res.json = (data) => {
      if (!res.hasHeader('content-type')) res.setHeader('content-type', 'application/json; charset=utf-8');
      finish(data);
      return res;
    };
    res.send = (data) => {
      finish(data);
      return res;
    };

    desktopExpressApp.handle(req, res, (err) => {
      if (err) {
        resolve(response(err.statusCode || 500, {
          error: err.message || 'Internal desktop API error',
        }));
        return;
      }
      resolve(response(404, {
        error: 'AMS API route not found.',
        code: 'DESKTOP_API_NOT_FOUND',
        method,
        path,
      }));
    });
  });
}

function makeControllerResponse(resolve) {
  let statusCode = 200;
  const headers = {};
  let settled = false;

  const finish = (data = null) => {
    if (settled) return;
    settled = true;
    const payload = Buffer.isBuffer(data) ? new Uint8Array(data) : data;
    resolve(response(statusCode, payload, headers));
  };

  return {
    status(code) {
      statusCode = Number(code) || 200;
      return this;
    },
    setHeader(name, value) {
      headers[String(name).toLowerCase()] = value;
      return this;
    },
    json(data) {
      finish(data);
      return this;
    },
    send(data) {
      finish(data);
      return this;
    },
    end() {
      finish(null);
      return this;
    },
  };
}

async function invokeController(handler, {
  query = {},
  params = {},
  body = {},
  user = null,
  auth = null,
} = {}) {
  return new Promise((resolve) => {
    const req = {
      query,
      params,
      body,
      user,
      auth,
      ip: 'desktop',
      socket: { remoteAddress: 'desktop' },
      get(name) {
        if (String(name).toLowerCase() === 'user-agent') return 'AMS Desktop';
        return undefined;
      },
    };

    const res = makeControllerResponse(resolve);
    const next = (error) => {
      if (!error) return;
      resolve(response(error.statusCode || 500, {
        error: error.message || 'Internal desktop API error',
      }));
    };

    Promise.resolve(handler(req, res, next)).catch(next);
  });
}

function desktopAttemptState(key, now = Date.now()) {
  const config = desktopLimiterConfig();
  const current = getLoginAttempt(key);

  if (current && Number(current.blocked_until) > now) {
    return {
      failures: Number(current.failures),
      startedAt: Number(current.started_at),
      blockedUntil: Number(current.blocked_until),
    };
  }

  if (!current || now - Number(current.started_at) >= config.windowMs || Number(current.blocked_until) > 0) {
    const fresh = { failures: 0, startedAt: now, blockedUntil: 0 };
    saveLoginAttempt(key, fresh);
    return fresh;
  }

  return {
    failures: Number(current.failures),
    startedAt: Number(current.started_at),
    blockedUntil: Number(current.blocked_until),
  };
}

function desktopBlockedForMs(key, now = Date.now()) {
  const state = desktopAttemptState(key, now);
  return Math.max(0, state.blockedUntil - now);
}

function desktopRecordFailure(key, now = Date.now()) {
  const config = desktopLimiterConfig();
  const state = desktopAttemptState(key, now);
  state.failures += 1;
  if (state.failures >= config.maxAttempts) state.blockedUntil = now + config.windowMs;
  saveLoginAttempt(key, state);
  return state;
}

class DesktopApi {
  constructor() {
    this.sessionToken = null;
  }

  currentSession() {
    return this.sessionToken ? getSessionByToken(this.sessionToken) : null;
  }

  async login(body = {}) {
    const username = normalizeUsername(body.username);
    const password = typeof body.password === 'string' ? body.password : '';

    if (!username || !password || password.length > PASSWORD_MAX_LENGTH) {
      return response(400, { error: 'Username and password are required.' });
    }

    const attemptKey = 'desktop-login';
    cleanupLoginAttempts(Date.now() - desktopLimiterConfig().windowMs * 2);
    const blocked = desktopBlockedForMs(attemptKey);
    if (blocked > 0) {
      return response(429, {
        error: 'Too many failed sign-in attempts. Try again later.',
        code: 'AUTH_RATE_LIMITED',
        retry_after_seconds: Math.max(1, Math.ceil(blocked / 1000)),
      });
    }

    const user = findUserByUsername(username);
    const passwordOk = await verifyPassword(password, user?.password_hash || '');
    if (!user || Number(user.is_active) !== 1 || !passwordOk) {
      desktopRecordFailure(attemptKey);
      return response(401, {
        error: 'Invalid username or password.',
        code: 'INVALID_CREDENTIALS',
      });
    }

    clearLoginAttempt(attemptKey);
    markLogin(user.id);
    const session = createSession(user.id, {
      ipAddress: 'desktop',
      userAgent: 'AMS Desktop',
    });
    this.sessionToken = session.token;

    return response(200, {
      user: publicUser(user),
      session: { expires_at: session.expiresAt },
    });
  }

  me() {
    const session = this.currentSession();
    if (!session) {
      this.sessionToken = null;
      return response(401, { error: 'Authentication required.', code: 'AUTH_REQUIRED' });
    }
    return response(200, {
      user: session.user,
      session: { expires_at: session.expiresAt },
    });
  }

  logout() {
    if (this.sessionToken) destroySession(this.sessionToken);
    this.sessionToken = null;
    return response(204, null);
  }

  async request({ method = 'GET', url = '', params = {}, data = {} } = {}) {
    const verb = String(method || 'GET').toUpperCase();
    const urlStr = String(url || '');
    const qIndex = urlStr.indexOf('?');
    const rawPath = qIndex >= 0 ? urlStr.slice(0, qIndex) : urlStr;
    const inlineQuery = qIndex >= 0 ? Object.fromEntries(new URLSearchParams(urlStr.slice(qIndex + 1))) : {};
    const mergedParams = { ...inlineQuery, ...(params || {}) };
    const path = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;

    if (verb === 'GET' && path === '/health') {
      return response(200, { status: 'ok', runtime: 'desktop-portless' });
    }
    if (!isDatabaseAvailable()) {
      return response(503, {
        code: 'AMS_DATABASE_UNAVAILABLE',
        error: 'Database unavailable. Stop editing and inspect the server before restarting.',
      });
    }

    if (verb === 'GET' && path === '/desktop/setup-status') {
      return response(200, { required: authUserCount() === 0 });
    }
    if (verb === 'POST' && path === '/desktop/setup-admin') {
      if (authUserCount() > 0) {
        return response(409, {
          error: 'Desktop authentication is already initialized.',
          code: 'AUTH_ALREADY_INITIALIZED',
        });
      }

      try {
        const user = await createInitialUser(data.username || 'admin', data.password);
        markLogin(user.id);
        const session = createSession(user.id, {
          ipAddress: 'desktop',
          userAgent: 'AMS Desktop',
        });
        this.sessionToken = session.token;
        return response(201, {
          user,
          session: { expires_at: session.expiresAt },
        });
      } catch (error) {
        return response(400, {
          error: error.message || 'Unable to create the Desktop administrator.',
          code: error.code || 'DESKTOP_SETUP_FAILED',
        });
      }
    }

    if (verb === 'POST' && path === '/auth/login') return this.login(data);
    if (verb === 'GET' && path === '/auth/me') return this.me();
    if (verb === 'POST' && path === '/auth/logout') return this.logout();

    const session = this.currentSession();
    if (!session) {
      this.sessionToken = null;
      return response(401, { error: 'Authentication required.', code: 'AUTH_REQUIRED' });
    }

    return dispatchExpress({
      method: verb,
      path,
      params: mergedParams,
      body: data,
      user: session.user,
      auth: {
        sessionId: session.sessionId,
        expiresAt: session.expiresAt,
      },
    });
  }
}

module.exports = {
  DesktopApi,
  invokeController,
  createDesktopExpressApp,
};
