const {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  normalizeUsername,
  findUserByUsername,
  verifyPassword,
  resetUserPassword,
  publicUser,
  createSession,
  destroySession,
  markLogin,
  getSessionTokenFromCookieHeader,
  buildSessionCookie,
  buildClearSessionCookie,
  getLoginAttempt,
  saveLoginAttempt,
  clearLoginAttempt,
  cleanupLoginAttempts,
} = require('../services/authService');

function limiterConfig() {
  const maxAttempts = Math.min(Math.max(Number.parseInt(process.env.AUTH_LOGIN_MAX_ATTEMPTS || '5', 10) || 5, 3), 20);
  const windowMinutes = Math.min(Math.max(Number.parseInt(process.env.AUTH_LOGIN_WINDOW_MINUTES || '15', 10) || 15, 1), 120);
  return { maxAttempts, windowMs: windowMinutes * 60 * 1000 };
}

function attemptKey(req) {
  return String(req.ip || req.socket?.remoteAddress || 'unknown');
}

function getAttemptState(key, now = Date.now()) {
  const config = limiterConfig();
  const current = getLoginAttempt(key);

  if (current && Number(current.blocked_until) > now) {
    return {
      failures: Number(current.failures),
      startedAt: Number(current.started_at),
      blockedUntil: Number(current.blocked_until),
    };
  }

  if (
    !current ||
    now - Number(current.started_at) >= config.windowMs ||
    Number(current.blocked_until) > 0
  ) {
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

function blockedForMs(key, now = Date.now()) {
  const state = getAttemptState(key, now);
  return Math.max(0, state.blockedUntil - now);
}

function recordFailure(key, now = Date.now()) {
  const config = limiterConfig();
  const state = getAttemptState(key, now);
  state.failures += 1;
  if (state.failures >= config.maxAttempts) {
    state.blockedUntil = now + config.windowMs;
  }
  saveLoginAttempt(key, state);
  return state;
}

function clearFailures(key) {
  clearLoginAttempt(key);
}


function noStore(res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
}

async function login(req, res, next) {
  noStore(res);

  const username = normalizeUsername(req.body?.username);
  const password = typeof req.body?.password === 'string' ? req.body.password : '';

  if (!username || !password || password.length > PASSWORD_MAX_LENGTH) {
    return res.status(400).json({ error: 'Username and password are required.' });
  }

  const key = attemptKey(req);
  cleanupLoginAttempts(Date.now() - limiterConfig().windowMs * 2);
  const blocked = blockedForMs(key);
  if (blocked > 0) {
    const retryAfter = Math.max(1, Math.ceil(blocked / 1000));
    res.setHeader('Retry-After', String(retryAfter));
    return res.status(429).json({
      error: 'Too many failed sign-in attempts. Try again later.',
      code: 'AUTH_RATE_LIMITED',
      retry_after_seconds: retryAfter,
    });
  }

  try {
    const user = findUserByUsername(username);
    const passwordOk = await verifyPassword(password, user?.password_hash || '');

    if (!user || Number(user.is_active) !== 1 || !passwordOk) {
      recordFailure(key);
      return res.status(401).json({
        error: 'Invalid username or password.',
        code: 'INVALID_CREDENTIALS',
      });
    }

    clearFailures(key);
    markLogin(user.id);
    const session = createSession(user.id, {
      ipAddress: req.ip || req.socket?.remoteAddress || '',
      userAgent: req.get('user-agent') || '',
    });

    res.setHeader('Set-Cookie', buildSessionCookie(session.token));
    return res.status(200).json({
      user: publicUser(user),
      session: { expires_at: session.expiresAt },
    });
  } catch (error) {
    return next(error);
  }
}

function me(req, res) {
  noStore(res);
  return res.json({
    user: req.user,
    session: {
      expires_at: req.auth?.expiresAt || null,
    },
  });
}

function logout(req, res, next) {
  noStore(res);
  try {
    const token = getSessionTokenFromCookieHeader(req.headers.cookie);
    if (token) destroySession(token);
    res.setHeader('Set-Cookie', buildClearSessionCookie());
    return res.status(204).end();
  } catch (error) {
    return next(error);
  }
}

async function changePassword(req, res, next) {
  noStore(res);
  const currentPassword = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
  const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
  const minLen = Number(PASSWORD_MIN_LENGTH) || 8;

  if (!currentPassword || !newPassword) {
    return res.status(400).json({ error: 'Current password and new password are required.' });
  }
  if (newPassword.length < minLen || newPassword.length > PASSWORD_MAX_LENGTH) {
    return res.status(400).json({
      error: `New password must be between ${minLen} and ${PASSWORD_MAX_LENGTH} characters.`,
    });
  }
  if (currentPassword === newPassword) {
    return res.status(400).json({ error: 'New password must be different from your current password.' });
  }

  try {
    const user = findUserByUsername(req.user?.username);
    const ok = await verifyPassword(currentPassword, user?.password_hash || '');
    if (!user || !ok) {
      return res.status(403).json({
        error: 'Current password is incorrect.',
        code: 'INVALID_CURRENT_PASSWORD',
      });
    }

    await resetUserPassword(user.username, newPassword);
    const session = createSession(user.id, {
      ipAddress: req.ip || req.socket?.remoteAddress || '',
      userAgent: req.get('user-agent') || '',
    });
    res.setHeader('Set-Cookie', buildSessionCookie(session.token));
    return res.status(200).json({
      message: 'Password updated successfully.',
      session: { expires_at: session.expiresAt },
    });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  login,
  me,
  logout,
  changePassword,
  _limiterConfig: limiterConfig,
  _blockedForMs: blockedForMs,
  _recordFailure: recordFailure,
  _clearFailures: clearFailures,
};
