const { findUserByUsername, verifyPassword } = require('./authService');

const attempts = new Map();
const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 5;

function denied(message = 'Re-enter your current AMS password to authorize this operation.', statusCode = 403) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

async function requireOperatorPassword(req, password) {
  const id = Number(req.user?.id);
  const username = req.user?.username;
  if (!Number.isSafeInteger(id) || id < 1 || !username || !req.auth?.sessionId) {
    throw denied('An authenticated AMS session is required.', 401);
  }
  const key = String(id);
  const now = Date.now();
  const entry = attempts.get(key);
  if (entry && entry.until > now) throw denied('Too many incorrect confirmations. Try again later.', 429);
  if (typeof password !== 'string' || !password || password.length > 256) throw denied();
  const row = findUserByUsername(username);
  const valid = row && Number(row.id) === id && Number(row.is_active) === 1 &&
    await verifyPassword(password, row.password_hash);
  if (!valid) {
    const failures = (entry && now - entry.start < WINDOW_MS ? entry.failures : 0) + 1;
    attempts.set(key, { start: entry && now - entry.start < WINDOW_MS ? entry.start : now,
      failures, until: failures >= MAX_FAILURES ? now + WINDOW_MS : 0 });
    throw denied(failures >= MAX_FAILURES ? 'Too many incorrect confirmations. Try again later.' :
      'Incorrect AMS password; nothing has been changed.', failures >= MAX_FAILURES ? 429 : 403);
  }
  attempts.delete(key);
  return { userId: id, username: row.username, sessionId: req.auth.sessionId };
}

module.exports = { requireOperatorPassword };
