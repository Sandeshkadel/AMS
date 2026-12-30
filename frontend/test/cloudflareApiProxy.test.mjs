import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequest } from '../functions/api/[[path]].js';

test('rejects non-HTTPS office API origins', async () => {
  const response = await onRequest({
    request: new Request('https://mih-ams-attendance.pages.dev/api/health'),
    env: { AMS_BACKEND_URL: 'http://ams-office.example.com' },
  });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, 'AMS_BACKEND_MISCONFIGURED');
});

test('reports a missing office API without returning fake success', async () => {
  const response = await onRequest({
    request: new Request('https://mih-ams-attendance.pages.dev/api/attendance'),
    env: {},
  });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, 'AMS_BACKEND_NOT_CONFIGURED');
});

test('forwards the API path, query string, cookies and browser origin', async () => {
  const originalFetch = globalThis.fetch;
  let forwardedRequest;
  globalThis.fetch = async (request) => {
    forwardedRequest = request;
    return new Response(JSON.stringify({ status: 'ok' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  try {
    const response = await onRequest({
      request: new Request('https://mih-ams-attendance.pages.dev/api/attendance?date=2026-12-30', {
        headers: {
          cookie: 'ams_session=opaque-token',
          origin: 'https://mih-ams-attendance.pages.dev',
        },
      }),
      env: { AMS_BACKEND_URL: 'https://office-ams.trycloudflare.com' },
    });
    assert.equal(response.status, 200);
    assert.equal(forwardedRequest.url, 'https://office-ams.trycloudflare.com/api/attendance?date=2026-12-30');
    assert.equal(forwardedRequest.headers.get('cookie'), 'ams_session=opaque-token');
    assert.equal(forwardedRequest.headers.get('origin'), 'https://mih-ams-attendance.pages.dev');
    assert.equal(forwardedRequest.headers.get('x-forwarded-host'), 'mih-ams-attendance.pages.dev');
    assert.deepEqual(await response.json(), { status: 'ok' });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('maps same-origin Socket.IO polling to the office Socket.IO endpoint', async () => {
  const originalFetch = globalThis.fetch;
  let target;
  globalThis.fetch = async (request) => {
    target = request.url;
    return new Response('ok');
  };
  try {
    const response = await onRequest({
      request: new Request('https://mih-ams-attendance.pages.dev/api/socket.io/?EIO=4&transport=polling'),
      env: { AMS_BACKEND_URL: 'https://office-ams.trycloudflare.com' },
    });
    assert.equal(target, 'https://office-ams.trycloudflare.com/socket.io/?EIO=4&transport=polling');
    assert.equal(response.status, 200);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('forwards POST bodies for login and change-password routes', async () => {
  const originalFetch = globalThis.fetch;
  let receivedBody;
  globalThis.fetch = async (request) => {
    receivedBody = await request.text();
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  try {
    const response = await onRequest({
      request: new Request('https://mih-ams-attendance.pages.dev/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: 'test-password' }),
      }),
      env: { AMS_BACKEND_URL: 'https://office-ams.trycloudflare.com' },
    });
    assert.equal(response.status, 200);
    assert.deepEqual(JSON.parse(receivedBody), { username: 'admin', password: 'test-password' });
  } finally {
    globalThis.fetch = originalFetch;
  }
});
