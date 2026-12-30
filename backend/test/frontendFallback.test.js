const test = require('node:test');
const assert = require('node:assert/strict');
const { frontendFallback } = require('../src/utils/frontendFallback');

function responseRecorder() {
  const response = {
    code: 200,
    mime: null,
    headers: {},
    sent: null,
    file: null,
    status(value) { this.code = value; return this; },
    type(value) { this.mime = value; return this; },
    send(value) { this.sent = value; return this; },
    sendFile(value) { this.file = value; return this; },
    set(key, value) { this.headers[key] = value; return this; },
  };
  return response;
}

test('missing hashed CSS/JS and other static files return 404, not SPA HTML', () => {
  const handler = frontendFallback('/build/index.html');
  for (const requestedPath of [
    '/assets/index-hash.css', '/assets/index-hash.js',
    '/attendance-logo.svg', '/downloads/AMS-Bridge-Setup.exe',
    '/assets', '/downloads',
  ]) {
    const res = responseRecorder();
    handler({ path: requestedPath }, res, () => assert.fail('should return 404'));
    assert.equal(res.code, 404, requestedPath);
    assert.equal(res.mime, 'text/plain', requestedPath);
    assert.equal(res.file, null, requestedPath);
  }
});

test('normal browser routes render the app shell without stale caching', () => {
  const handler = frontendFallback('/build/index.html');
  for (const requestedPath of ['/', '/attendance', '/devices/123', '/monthly-summary']) {
    const res = responseRecorder();
    handler({ path: requestedPath }, res, () => assert.fail('should render SPA'));
    assert.equal(res.file, '/build/index.html', requestedPath);
    assert.equal(res.headers['Cache-Control'], 'no-cache', requestedPath);
  }
});

test('API, Socket.IO and bridge endpoints are not swallowed by SPA fallback', () => {
  const handler = frontendFallback('/build/index.html', '/office-bridge');
  for (const requestedPath of ['/api/health', '/socket.io/', '/office-bridge']) {
    const res = responseRecorder();
    let nextCalled = false;
    handler({ path: requestedPath }, res, () => { nextCalled = true; });
    assert.equal(nextCalled, true, requestedPath);
    assert.equal(res.file, null, requestedPath);
    assert.equal(res.sent, null, requestedPath);
  }
});
