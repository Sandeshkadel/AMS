import { scrypt as nodeScrypt, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(nodeScrypt);
const SESSION_COOKIE = 'ams_session';
const SESSION_TTL_SECONDS = 12 * 60 * 60;
const DUMMY_SALT = 'ams-auth-dummy-salt-v1';

function sendJson(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.end(JSON.stringify(body));
}

function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') {
    try { return JSON.parse(req.body); } catch { return {}; }
  }
  return {};
}

function getCookie(req, name) {
  const header = String(req.headers.cookie || '');
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    if (key !== name) continue;
    const value = part.slice(index + 1).trim();
    try { return decodeURIComponent(value); } catch { return value; }
  }
  return '';
}

function setSessionCookie(res, token) {
  res.setHeader('Set-Cookie', [
    SESSION_COOKIE + '=' + encodeURIComponent(token),
    'Path=/',
    'HttpOnly',
    'Secure',
    'SameSite=Lax',
    'Max-Age=' + SESSION_TTL_SECONDS,
  ].join('; '));
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', [
    SESSION_COOKIE + '=',
    'Path=/',
    'HttpOnly',
    'Secure',
    'SameSite=Lax',
    'Max-Age=0',
  ].join('; '));
}

function clientAddress(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const value = String(req.headers['x-real-ip'] || forwarded || 'unknown');
  return value.slice(0, 128);
}

function configuration() {
  const url = String(process.env.AMS_SUPABASE_URL || '').replace(/\/+$/, '');
  const key = String(process.env.AMS_SUPABASE_ANON_KEY || '');
  const gate = String(process.env.AMS_AUTH_GATE_SECRET || '');
  if (!url || !key || gate.length < 32) {
    throw new Error('Authentication service is not configured.');
  }
  return { url, key, gate };
}

async function rpc(name, args) {
  const { url, key } = configuration();
  const response = await fetch(url + '/rest/v1/rpc/' + name, {
    method: 'POST',
    headers: {
      apikey: key,
      Authorization: 'Bearer ' + key,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(args),
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!response.ok) {
    console.error('[AMS auth] Supabase RPC failed:', name, response.status);
    throw new Error('Authentication database request failed.');
  }
  return data;
}

async function derivePassword(password, salt, n = 16384, r = 8, p = 1) {
  return scrypt(password, salt, 64, {
    N: n,
    r,
    p,
    maxmem: 64 * 1024 * 1024,
  });
}

async function verifyPassword(password, storedHash) {
  const parts = String(storedHash || '').split('$');
  if (
    parts.length !== 6 ||
    parts[0] !== 'scrypt' ||
    Number(parts[1]) !== 16384 ||
    Number(parts[2]) !== 8 ||
    Number(parts[3]) !== 1 ||
    !parts[4]
  ) {
    await derivePassword(String(password || '').slice(0, 256), DUMMY_SALT);
    return false;
  }
  let expected;
  try { expected = Buffer.from(parts[5], 'base64url'); } catch { expected = Buffer.alloc(0); }
  if (expected.length !== 64 || String(password || '').length > 256) {
    await derivePassword(String(password || '').slice(0, 256), DUMMY_SALT);
    return false;
  }
  const actual = await derivePassword(String(password || ''), parts[4]);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

async function makePasswordHash(password) {
  const salt = randomBytes(16).toString('base64url');
  const derived = await derivePassword(password, salt);
  return 'scrypt$16384$8$1$' + salt + '$' + Buffer.from(derived).toString('base64url');
}

async function login(req, res) {
  const body = readBody(req);
  const username = String(body.username || '').trim().toLowerCase();
  const password = typeof body.password === 'string' ? body.password : '';
  if (!username || username.length > 100 || !password || password.length > 256) {
    return sendJson(res, 400, { error: 'Username and password are required.' });
  }

  const ip = clientAddress(req);
  const { gate } = configuration();
  const attempt = await rpc('ams_auth_check_attempt', {
    p_client_key: ip,
    p_gate_secret: gate,
  });
  if (attempt?.blocked) {
    res.setHeader('Retry-After', String(attempt.retry_after_seconds || 900));
    return sendJson(res, 429, {
      error: 'Too many failed sign-in attempts. Try again later.',
      code: 'AUTH_RATE_LIMITED',
      retry_after_seconds: attempt.retry_after_seconds || 900,
    });
  }

  const found = await rpc('ams_auth_get_user', {
    p_username: username,
    p_gate_secret: gate,
  });
  const valid = found?.ok === true &&
    found.is_active === true &&
    await verifyPassword(password, found.password_hash);

  if (!valid) {
    const failed = await rpc('ams_auth_record_failure', {
      p_client_key: ip,
      p_gate_secret: gate,
    });
    if (failed?.blocked) {
      res.setHeader('Retry-After', '900');
      return sendJson(res, 429, {
        error: 'Too many failed sign-in attempts. Try again later.',
        code: 'AUTH_RATE_LIMITED',
        retry_after_seconds: 900,
      });
    }
    return sendJson(res, 401, {
      error: 'Invalid username or password.',
      code: 'INVALID_CREDENTIALS',
    });
  }

  await rpc('ams_auth_clear_attempt', {
    p_client_key: ip,
    p_gate_secret: gate,
  });

  const session = await rpc('ams_auth_create_session', {
    p_user_id: found.id,
    p_gate_secret: gate,
    p_ip: ip,
    p_user_agent: String(req.headers['user-agent'] || '').slice(0, 500),
  });
  if (!session?.ok || !session.token || !session.user) {
    throw new Error('Unable to create an authenticated session.');
  }

  setSessionCookie(res, session.token);
  return sendJson(res, 200, {
    user: session.user,
    session: { expires_at: session.expires_at },
  });
}

async function me(req, res) {
  const token = getCookie(req, SESSION_COOKIE);
  if (!token) {
    clearSessionCookie(res);
    return sendJson(res, 401, { error: 'Authentication required.', code: 'AUTH_REQUIRED' });
  }
  const session = await rpc('ams_auth_get_session', { p_token: token });
  if (!session?.ok || !session.user) {
    clearSessionCookie(res);
    return sendJson(res, 401, { error: 'Authentication required.', code: 'AUTH_REQUIRED' });
  }
  return sendJson(res, 200, session);
}

async function logout(req, res) {
  const token = getCookie(req, SESSION_COOKIE);
  if (token) await rpc('ams_auth_logout', { p_token: token });
  clearSessionCookie(res);
  res.statusCode = 204;
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  return res.end();
}

async function changePassword(req, res) {
  const token = getCookie(req, SESSION_COOKIE);
  const body = readBody(req);
  const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
  const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
  if (!currentPassword || newPassword.length < 8 || newPassword.length > 256) {
    return sendJson(res, 400, { error: 'Current password and a new password of at least 8 characters are required.' });
  }
  if (currentPassword === newPassword) {
    return sendJson(res, 400, { error: 'New password must be different from your current password.' });
  }
  const session = await rpc('ams_auth_get_session', { p_token: token });
  if (!session?.ok || !session.user) {
    clearSessionCookie(res);
    return sendJson(res, 401, { error: 'Authentication required.', code: 'AUTH_REQUIRED' });
  }
  const { gate } = configuration();
  const found = await rpc('ams_auth_get_user', {
    p_username: session.user.username,
    p_gate_secret: gate,
  });
  if (!found?.ok || !await verifyPassword(currentPassword, found.password_hash)) {
    return sendJson(res, 403, {
      error: 'Current password is incorrect.',
      code: 'INVALID_CURRENT_PASSWORD',
    });
  }
  const newHash = await makePasswordHash(newPassword);
  const updated = await rpc('ams_auth_update_password', {
    p_token: token,
    p_new_hash: newHash,
    p_gate_secret: gate,
  });
  if (!updated?.ok) return sendJson(res, 400, { error: updated?.error || 'Password update failed.' });
  return sendJson(res, 200, { message: 'Password updated successfully.' });
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    return res.end();
  }

  const url = new URL(req.url || '/', 'https://vercel.invalid');
  const action = String(req.query?.action || url.pathname.split('/').filter(Boolean).pop() || '').toLowerCase();

  try {
    if (action === 'login' && req.method === 'POST') return await login(req, res);
    if (action === 'me' && req.method === 'GET') return await me(req, res);
    if (action === 'logout' && req.method === 'POST') return await logout(req, res);
    if (action === 'change-password' && req.method === 'POST') return await changePassword(req, res);
    res.setHeader('Allow', 'GET, POST, OPTIONS');
    return sendJson(res, 404, { error: 'Authentication endpoint not found.' });
  } catch (error) {
    console.error('[AMS auth] Request failed:', error?.message || 'unknown error');
    return sendJson(res, 503, {
      error: 'Authentication service is temporarily unavailable.',
      code: 'AUTH_SERVICE_UNAVAILABLE',
    });
  }
}
