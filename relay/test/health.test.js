const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { RelayServer } = require('../src/server');

function request(port, pathname) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: pathname }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, body }));
    });
    req.on('error', reject);
  });
}

test('relay exposes a non-sensitive HTTP health endpoint for hosting checks', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-relay-health-test-'));
  const relay = new RelayServer({
    host: '127.0.0.1',
    port: 0,
    storePath: path.join(root, 'relay-store.json'),
    logger: { warn() {} },
  });

  try {
    const address = await relay.start();
    const health = await request(address.port, '/health');
    assert.equal(health.status, 200);
    assert.deepEqual(JSON.parse(health.body), {
      status: 'ok',
      service: 'ams-device-relay',
    });

    const missing = await request(address.port, '/not-found');
    assert.equal(missing.status, 404);
  } finally {
    await relay.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('relay can retry startup after its configured port was temporarily unavailable', async () => {
  const firstRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-relay-first-test-'));
  const secondRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-relay-second-test-'));
  const first = new RelayServer({
    host: '127.0.0.1',
    port: 0,
    storePath: path.join(firstRoot, 'relay-store.json'),
    logger: { warn() {} },
  });
  let second;

  try {
    const occupied = await first.start();
    second = new RelayServer({
      host: '127.0.0.1',
      port: occupied.port,
      storePath: path.join(secondRoot, 'relay-store.json'),
      logger: { warn() {} },
    });

    await assert.rejects(() => second.start(), (error) => error.code === 'EADDRINUSE');
    await first.stop();

    const retried = await second.start();
    assert.equal(retried.port, occupied.port);
  } finally {
    await first.stop();
    await second?.stop();
    fs.rmSync(firstRoot, { recursive: true, force: true });
    fs.rmSync(secondRoot, { recursive: true, force: true });
  }
});
