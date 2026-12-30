const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveSession } = require('../src/middlewares/auth');

test('validates hosted API sessions against the existing Vercel auth endpoint', async () => {
  const previousUrl = process.env.AMS_AUTH_VERIFY_URL;
  const originalFetch = global.fetch;
  process.env.AMS_AUTH_VERIFY_URL = 'https://mih-ams-attendance.vercel.app/api/auth/me';
  let requestedUrl;
  let requestedCookie;
  global.fetch = async (url, options) => {
    requestedUrl = String(url);
    requestedCookie = options.headers.Cookie;
    return new Response(JSON.stringify({
      ok: true,
      user: { id: 1, username: 'admin' },
      session_id: 'session-1',
      expires_at: '2026-12-30T23:00:00.000Z',
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const session = await resolveSession('session-token');
    assert.equal(requestedUrl, 'https://mih-ams-attendance.vercel.app/api/auth/me');
    assert.equal(requestedCookie, 'ams_session=session-token');
    assert.deepEqual(session.user, { id: 1, username: 'admin' });
    assert.equal(session.sessionId, 'session-1');
  } finally {
    global.fetch = originalFetch;
    if (previousUrl === undefined) delete process.env.AMS_AUTH_VERIFY_URL;
    else process.env.AMS_AUTH_VERIFY_URL = previousUrl;
  }
});

test('treats expired or revoked Vercel sessions as unauthenticated', async () => {
  const previousUrl = process.env.AMS_AUTH_VERIFY_URL;
  const originalFetch = global.fetch;
  process.env.AMS_AUTH_VERIFY_URL = 'https://mih-ams-attendance.vercel.app/api/auth/me';
  global.fetch = async () => new Response(JSON.stringify({ ok: false }), { status: 401 });
  try {
    assert.equal(await resolveSession('revoked-token'), null);
  } finally {
    global.fetch = originalFetch;
    if (previousUrl === undefined) delete process.env.AMS_AUTH_VERIFY_URL;
    else process.env.AMS_AUTH_VERIFY_URL = previousUrl;
  }
});

test('surfaces an auth-provider outage instead of silently accepting the session', async () => {
  const previousUrl = process.env.AMS_AUTH_VERIFY_URL;
  const originalFetch = global.fetch;
  process.env.AMS_AUTH_VERIFY_URL = 'https://mih-ams-attendance.vercel.app/api/auth/me';
  global.fetch = async () => new Response('unavailable', { status: 503 });
  try {
    await assert.rejects(
      resolveSession('unverified-token'),
      (error) => error.code === 'AUTH_PROVIDER_UNAVAILABLE' && error.statusCode === 503,
    );
  } finally {
    global.fetch = originalFetch;
    if (previousUrl === undefined) delete process.env.AMS_AUTH_VERIFY_URL;
    else process.env.AMS_AUTH_VERIFY_URL = previousUrl;
  }
});
