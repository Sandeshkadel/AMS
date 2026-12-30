import test from 'node:test';
import assert from 'node:assert/strict';
import handler, { normalizeBackendOrigin, buildBackendTargetUrl } from '../api/[...path].js';

function mockResponse() {
  return {
    headers: {},
    statusCode: 200,
    body: null,
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    end(value) { this.body = value == null ? Buffer.alloc(0) : Buffer.from(value); this.writableEnded = true; },
  };
}

test('requires a valid HTTPS backend origin', () => {
  assert.equal(normalizeBackendOrigin('https://ams-office.example.com/'), 'https://ams-office.example.com');
  assert.throws(() => normalizeBackendOrigin('http://ams-office.example.com'), /HTTPS origin/);
  assert.throws(() => normalizeBackendOrigin('https://user:pass@ams-office.example.com'), /HTTPS origin/);
  assert.throws(() => normalizeBackendOrigin('https://ams-office.example.com/api'), /HTTPS origin/);
});

test('forwards business paths and query strings without changing route contracts', () => {
  assert.equal(
    buildBackendTargetUrl('https://ams-office.example.com', '/api/attendance?date=2026-12-30&page=2'),
    'https://ams-office.example.com/api/attendance?date=2026-12-30&page=2',
  );
});

test('rewrites same-origin Socket.IO polling to the backend Socket.IO endpoint', () => {
  assert.equal(
    buildBackendTargetUrl('https://ams-office.example.com', '/api/socket.io/?EIO=4&transport=polling'),
    'https://ams-office.example.com/socket.io/?EIO=4&transport=polling',
  );
});

test('reports missing backend configuration without faking success', async () => {
  const previous = process.env.AMS_BACKEND_URL;
  delete process.env.AMS_BACKEND_URL;
  try {
    const req = { method: 'GET', url: '/api/attendance', headers: {}, on() {}, off() {} };
    const res = mockResponse();
    await handler(req, res);
    assert.equal(res.statusCode, 503);
    assert.equal(JSON.parse(res.body.toString()).code, 'AMS_BACKEND_NOT_CONFIGURED');
  } finally {
    if (previous === undefined) delete process.env.AMS_BACKEND_URL;
    else process.env.AMS_BACKEND_URL = previous;
  }
});

test('proxies the session cookie and returns backend API data', async () => {
  const previousOrigin = process.env.AMS_BACKEND_URL;
  const originalFetch = globalThis.fetch;
  process.env.AMS_BACKEND_URL = 'https://ams-office.example.com';
  let calledUrl = '';
  let calledHeaders;
  globalThis.fetch = async (url, options) => {
    calledUrl = String(url);
    calledHeaders = options.headers;
    return new Response(JSON.stringify({ records: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  };
  try {
    const req = {
      method: 'GET',
      url: '/api/attendance?month=2026-12',
      headers: {
        host: 'mih-ams-attendance.vercel.app',
        cookie: 'ams_session=example-session',
        origin: 'https://mih-ams-attendance.vercel.app',
        accept: 'application/json',
      },
      on() {},
      off() {},
    };
    const res = mockResponse();
    await handler(req, res);
    assert.equal(calledUrl, 'https://ams-office.example.com/api/attendance?month=2026-12');
    assert.equal(calledHeaders.get('cookie'), 'ams_session=example-session');
    assert.equal(calledHeaders.get('origin'), 'https://mih-ams-attendance.vercel.app');
    assert.deepEqual(JSON.parse(res.body.toString()), { records: [] });
    assert.equal(res.statusCode, 200);
  } finally {
    globalThis.fetch = originalFetch;
    if (previousOrigin === undefined) delete process.env.AMS_BACKEND_URL;
    else process.env.AMS_BACKEND_URL = previousOrigin;
  }
});
