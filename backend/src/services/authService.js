const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { getDb, saveDatabase } = require('../config/database');

const scryptAsync = promisify(crypto.scrypt);

const PASSWORD_MIN_LENGTH = 8;
const PASSWORD_MAX_LENGTH = 256;
const USERNAME_MAX_LENGTH = 100;
const SESSION_COOKIE_NAME = process.env.AUTH_COOKIE_NAME || 'ams_session';

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;
const DUMMY_SALT = Buffer.from('ams-auth-dummy-salt-v1').toString('base64url');

function normalizeUsername(value) {
  return String(value || '').trim().toLowerCase();
}

function validateUsername(value) {
  const username = normalizeUsername(value);
  if (username.length < 3 || username.length > USERNAME_MAX_LENGTH) {
    throw new Error('Username must be between 3 and 100 characters.');
  }
  if (!/^[a-z0-9._@+-]+$/.test(username)) {
    throw new Error('Username contains unsupported characters.');
  }
  return username;
}

function validateNewPassword(value) {
  const password = String(value || '');
  if (password.length < PASSWORD_MIN_LENGTH || password.length > PASSWORD_MAX_LENGTH) {
    throw new Error(`Password must be between ${PASSWORD_MIN_LENGTH} and ${PASSWORD_MAX_LENGTH} characters.`);
  }
  return password;
}

function sessionTtlSeconds() {
  const hours = Number.parseInt(process.env.AUTH_SESSION_HOURS || '12', 10);
  const safeHours = Number.isFinite(hours) ? Math.min(Math.max(hours, 1), 168) : 12;
  return safeHours * 60 * 60;
}

function sessionCookieSameSite() {
  const value = String(process.env.AUTH_COOKIE_SAME_SITE || 'lax').trim().toLowerCase();
  if (value === 'strict') return 'Strict';
  if (value === 'none') return 'None';
  return 'Lax';
}

function secureCookieEnabled() {
  // SameSite=None requires Secure. Never let an explicit false weaken this.
  if (sessionCookieSameSite() === 'None') return true;
  if (process.env.AUTH_COOKIE_SECURE != null && process.env.AUTH_COOKIE_SECURE !== '') {
    return String(process.env.AUTH_COOKIE_SECURE).toLowerCase() === 'true';
  }
  return process.env.NODE_ENV === 'production';
}

async function deriveScrypt(password, salt, n = SCRYPT_N, r = SCRYPT_R, p = SCRYPT_P) {
  return scryptAsync(password, salt, SCRYPT_KEYLEN, {
    N: n,
    r,
    p,
    maxmem: SCRYPT_MAXMEM,
  });
}

async function hashPassword(password) {
  const validated = validateNewPassword(password);
  const salt = crypto.randomBytes(16).toString('base64url');
  const derived = await deriveScrypt(validated, salt);
  return ['scrypt', SCRYPT_N, SCRYPT_R, SCRYPT_P, salt, Buffer.from(derived).toString('base64url')].join('$');
}

async function verifyPassword(password, storedHash) {
  const value = String(password || '');
  const parts = String(storedHash || '').split('$');

  if (parts.length !== 6 || parts[0] !== 'scrypt') {
    // Perform the expensive operation even for an unknown username/invalid
    // stored hash so login timing does not cheaply reveal account existence.
    await deriveScrypt(value.slice(0, PASSWORD_MAX_LENGTH), DUMMY_SALT);
    return false;
  }

  const [, nRaw, rRaw, pRaw, salt, expectedRaw] = parts;
  const n = Number(nRaw);
  const r = Number(rRaw);
  const p = Number(pRaw);
  const expected = Buffer.from(expectedRaw, 'base64url');

  if (
    !Number.isInteger(n) ||
    !Number.isInteger(r) ||
    !Number.isInteger(p) ||
    expected.length !== SCRYPT_KEYLEN ||
    value.length > PASSWORD_MAX_LENGTH
  ) {
    await deriveScrypt(value.slice(0, PASSWORD_MAX_LENGTH), DUMMY_SALT);
    return false;
  }

  const actual = Buffer.from(await deriveScrypt(value, salt, n, r, p));
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function ensureAuthSchema() {
  getDb().exec(`
    CREATE TABLE IF NOT EXISTS auth_users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      last_login_at TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS auth_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      last_seen_at TEXT,
      ip_address TEXT,
      user_agent TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES auth_users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_auth_sessions_expiry ON auth_sessions(expires_at);

    CREATE TABLE IF NOT EXISTS auth_login_attempts (
      client_key TEXT PRIMARY KEY,
      failures INTEGER NOT NULL DEFAULT 0,
      started_at INTEGER NOT NULL,
      blocked_until INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT DEFAULT (datetime('now'))
    );
  `);
}

function publicUser(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    username: row.username,
  };
}

function findUserByUsername(username) {
  return getDb().prepare(
    'SELECT id, username, password_hash, is_active, last_login_at FROM auth_users WHERE username = ? LIMIT 1'
  ).get(normalizeUsername(username));
}

function hashSessionToken(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}

function cleanupExpiredSessions(now = new Date()) {
  const result = getDb().prepare('DELETE FROM auth_sessions WHERE expires_at <= ?').run(now.toISOString());
  if (result.changes > 0) saveDatabase();
  return result.changes;
}

function createSession(userId, { ipAddress = '', userAgent = '' } = {}) {
  cleanupExpiredSessions();

  const token = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashSessionToken(token);
  const expiresAt = new Date(Date.now() + sessionTtlSeconds() * 1000).toISOString();

  getDb().prepare(`
    INSERT INTO auth_sessions (user_id, token_hash, expires_at, last_seen_at, ip_address, user_agent)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    Number(userId),
    tokenHash,
    expiresAt,
    new Date().toISOString(),
    String(ipAddress || '').slice(0, 128),
    String(userAgent || '').slice(0, 500)
  );

  saveDatabase();
  return { token, expiresAt };
}

function getSessionByToken(token) {
  if (!token) return null;
  const tokenHash = hashSessionToken(token);
  const row = getDb().prepare(`
    SELECT
      s.id AS session_id,
      s.expires_at,
      s.last_seen_at,
      u.id AS user_id,
      u.username,
      u.is_active
    FROM auth_sessions s
    JOIN auth_users u ON u.id = s.user_id
    WHERE s.token_hash = ?
    LIMIT 1
  `).get(tokenHash);

  if (!row || Number(row.is_active) !== 1) return null;

  const expiresAt = Date.parse(row.expires_at);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    getDb().prepare('DELETE FROM auth_sessions WHERE token_hash = ?').run(tokenHash);
    saveDatabase();
    return null;
  }

  return {
    sessionId: Number(row.session_id),
    expiresAt: row.expires_at,
    user: {
      id: Number(row.user_id),
      username: row.username,
    },
  };
}

function destroySession(token) {
  if (!token) return 0;
  const result = getDb().prepare('DELETE FROM auth_sessions WHERE token_hash = ?').run(hashSessionToken(token));
  if (result.changes > 0) saveDatabase();
  return result.changes;
}

function destroyUserSessions(userId) {
  const result = getDb().prepare('DELETE FROM auth_sessions WHERE user_id = ?').run(Number(userId));
  if (result.changes > 0) saveDatabase();
  return result.changes;
}

function markLogin(userId) {
  getDb().prepare(
    "UPDATE auth_users SET last_login_at = ?, updated_at = datetime('now') WHERE id = ?"
  ).run(new Date().toISOString(), Number(userId));
}

async function resetUserPassword(usernameValue, passwordValue) {
  ensureAuthSchema();
  const username = validateUsername(usernameValue);
  const passwordHash = await hashPassword(passwordValue);
  const user = findUserByUsername(username);
  if (!user) throw new Error(`Authentication user "${username}" does not exist.`);

  getDb().prepare(
    "UPDATE auth_users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?"
  ).run(passwordHash, Number(user.id));
  destroyUserSessions(user.id);
  saveDatabase();
  return publicUser(user);
}

function authUserCount() {
  ensureAuthSchema();
  const row = getDb().prepare('SELECT COUNT(*) AS count FROM auth_users').get();
  return Number(row?.count || 0);
}

async function createInitialUser(usernameValue, passwordValue) {
  ensureAuthSchema();
  if (authUserCount() > 0) {
    const error = new Error('Authentication has already been initialized.');
    error.code = 'AUTH_ALREADY_INITIALIZED';
    throw error;
  }

  const username = validateUsername(usernameValue || 'admin');
  const passwordHash = await hashPassword(passwordValue);
  const result = getDb().prepare(
    'INSERT INTO auth_users (username, password_hash, is_active) VALUES (?, ?, 1)'
  ).run(username, passwordHash);
  saveDatabase();

  return {
    id: Number(result.lastInsertRowid),
    username,
  };
}

async function bootstrapInitialUser() {
  ensureAuthSchema();
  cleanupExpiredSessions();

  if (authUserCount() > 0) return null;

  const username = process.env.AUTH_ADMIN_USERNAME || 'admin';
  const password = process.env.AUTH_ADMIN_PASSWORD;
  if (!password) {
    throw new Error(
      `Authentication setup required. Set AUTH_ADMIN_PASSWORD (at least ${PASSWORD_MIN_LENGTH} characters) in backend/.env before the first authenticated startup.`
    );
  }

  const user = await createInitialUser(username, password);
  console.log(`Authentication initialized for user "${user.username}".`);
  return user;
}

function getLoginAttempt(clientKey) {
  return getDb().prepare(
    'SELECT client_key, failures, started_at, blocked_until FROM auth_login_attempts WHERE client_key = ?'
  ).get(String(clientKey || 'unknown')) || null;
}

function saveLoginAttempt(clientKey, { failures, startedAt, blockedUntil }) {
  getDb().prepare(`
    INSERT INTO auth_login_attempts (client_key, failures, started_at, blocked_until, updated_at)
    VALUES (?, ?, ?, ?, datetime('now'))
    ON CONFLICT(client_key) DO UPDATE SET
      failures = excluded.failures,
      started_at = excluded.started_at,
      blocked_until = excluded.blocked_until,
      updated_at = datetime('now')
  `).run(
    String(clientKey || 'unknown'),
    Number(failures || 0),
    Number(startedAt || Date.now()),
    Number(blockedUntil || 0)
  );
}

function clearLoginAttempt(clientKey) {
  return getDb().prepare(
    'DELETE FROM auth_login_attempts WHERE client_key = ?'
  ).run(String(clientKey || 'unknown')).changes;
}

function cleanupLoginAttempts(beforeMs) {
  return getDb().prepare(
    'DELETE FROM auth_login_attempts WHERE blocked_until <= ? AND started_at <= ?'
  ).run(Date.now(), Number(beforeMs)).changes;
}

function parseCookieHeader(header) {
  const cookies = {};
  const source = String(header || '');
  if (!source) return cookies;

  for (const part of source.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    const rawValue = part.slice(index + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(rawValue);
    } catch {
      cookies[key] = rawValue;
    }
  }
  return cookies;
}

function getSessionTokenFromCookieHeader(header) {
  return parseCookieHeader(header)[SESSION_COOKIE_NAME] || null;
}

function buildSessionCookie(token) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `SameSite=${sessionCookieSameSite()}`,
    `Max-Age=${sessionTtlSeconds()}`,
  ];
  if (secureCookieEnabled()) parts.push('Secure');
  return parts.join('; ');
}

function buildClearSessionCookie() {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    `SameSite=${sessionCookieSameSite()}`,
    'Max-Age=0',
  ];
  if (secureCookieEnabled()) parts.push('Secure');
  return parts.join('; ');
}

module.exports = {
  PASSWORD_MIN_LENGTH,
  PASSWORD_MAX_LENGTH,
  SESSION_COOKIE_NAME,
  normalizeUsername,
  validateUsername,
  validateNewPassword,
  hashPassword,
  verifyPassword,
  ensureAuthSchema,
  publicUser,
  findUserByUsername,
  createSession,
  getSessionByToken,
  destroySession,
  destroyUserSessions,
  markLogin,
  resetUserPassword,
  authUserCount,
  createInitialUser,
  bootstrapInitialUser,
  cleanupExpiredSessions,
  hashSessionToken,
  parseCookieHeader,
  getSessionTokenFromCookieHeader,
  buildSessionCookie,
  buildClearSessionCookie,
  sessionTtlSeconds,
  getLoginAttempt,
  saveLoginAttempt,
  clearLoginAttempt,
  cleanupLoginAttempts,
};
