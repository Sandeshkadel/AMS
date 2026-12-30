const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { assertAcceptanceIsolation, isAcceptanceMode } = require('../src/config/acceptanceIsolation');

function withEnvironment(values, fn) {
  const keys = Object.keys(values);
  const old = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  for (const [key, value] of Object.entries(values)) {
    if (value === null) delete process.env[key];
    else process.env[key] = value;
  }
  try { return fn(); }
  finally {
    for (const key of keys) {
      if (old[key] === undefined) delete process.env[key];
      else process.env[key] = old[key];
    }
  }
}

function acceptanceVariables(root) {
  return {
    AMS_ACCEPTANCE_ISOLATED: 'true',
    AMS_ACCEPTANCE_ROOT: root,
    AMS_DB_PATH: path.join(root, 'ams.db'),
    NODE_ENV: 'test',
    DEVICE_TRANSPORT: 'mock',
    SERVE_FRONTEND: 'true',
    TRUST_PROXY: '',
    FRONTEND_URL: 'http://127.0.0.1:15991',
    PORT: '15991',
    AUTH_ADMIN_PASSWORD: 'OnlyForAcceptance12345!',
  };
}

test('acceptance mode requires a unique temporary SQLite folder and localhost origin', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-acceptance-isolated-'));
  try {
    const variables = acceptanceVariables(root);
    withEnvironment(variables, () => {
      assert.equal(isAcceptanceMode(), true);
      assert.equal(assertAcceptanceIsolation(), true);
      const { acquireDatabaseWriter } = require('../src/config/databaseWriter');
      const writer = acquireDatabaseWriter(variables.AMS_DB_PATH);
      try {
        assert.equal(assertAcceptanceIsolation(), true);
        const { createConnector } = require('../src/services/device/connectors/registry');
        assert.equal(createConnector({ model: 'ZKTeco K40', ip_address: '192.0.2.123', port: 4370 }).constructor.name, 'MockZktecoAdapter');
        fs.writeFileSync(path.join(root, 'unexpected.txt'), 'test');
        assert.throws(() => assertAcceptanceIsolation(), /unexpected files/);
        fs.unlinkSync(path.join(root, 'unexpected.txt'));
      } finally { writer.release(); }
      fs.mkdirSync(path.join(root, 'ams.db.writer.lock'));
      assert.throws(() => assertAcceptanceIsolation(), /regular single-link files/);
      fs.rmdirSync(path.join(root, 'ams.db.writer.lock'));
    });
    withEnvironment({ ...variables, AMS_DB_PATH: path.join(root, '..', 'ams.db') }, () => {
      assert.throws(() => assertAcceptanceIsolation(), /Unsafe AMS acceptance paths/);
    });
    withEnvironment({ ...variables, DEVICE_TRANSPORT: 'direct' }, () => {
      assert.throws(() => assertAcceptanceIsolation(), /Unsafe AMS acceptance launch/);
    });
    withEnvironment({ ...variables, FRONTEND_URL: 'http://0.0.0.0:15991' }, () => {
      assert.throws(() => assertAcceptanceIsolation(), /Unsafe AMS acceptance paths/);
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('mock transport outside verified acceptance mode is refused, never sent to hardware', () => {
  withEnvironment({
    AMS_ACCEPTANCE_ISOLATED: null, DEVICE_TRANSPORT: 'mock',
  }, () => {
    assert.throws(() => assertAcceptanceIsolation(), /requires verified AMS acceptance isolation/);
    const { createConnector } = require('../src/services/device/connectors/registry');
    assert.throws(() => createConnector({ model: 'ZKTeco K40', ip_address: '192.168.1.201', port: 4370 }),
      /requires verified AMS acceptance isolation/);
    withEnvironment({ DEVICE_TRANSPORT: 'MOCK' }, () => {
      assert.throws(() => assertAcceptanceIsolation(), /requires verified AMS acceptance isolation/);
    });
  });
});

test('mock K40 never imports the SDK or dials LAN while it receives device Add/Edit', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-acceptance-isolated-'));
  const vars = acceptanceVariables(root);
  const before = Object.fromEntries(Object.keys(vars).map(key => [key, process.env[key]]));
  try {
    for (const [key, value] of Object.entries(vars)) process.env[key] = value;
    const registry = require('../src/services/device/connectors/registry');
    const connector = registry.createConnector({
      id: 9999001, ip_address: '192.168.1.201',
      port: 4370, model: 'ZKTeco K40',
    });
    assert.equal(connector.constructor.name, 'MockZktecoAdapter');
    await connector.connect();
    assert.equal((await connector.getDeviceUsers()).data.length, 1);
    await assert.rejects(connector.setDeviceUser({
      mode: 'create', device_user_id: '23', name: 'Only a Mock',
    }), /confirmation/);
    const result = await connector.setDeviceUser({
      mode: 'create', device_user_id: '23', name: 'Only a Mock',
      confirm_device_write: true,
    });
    assert.equal(result.action, 'created');
    assert.equal(result.verified, true);
    assert.equal((await connector.getDeviceUsers()).data.length, 2);
    await connector.disconnect();
  } finally {
    for (const key of Object.keys(vars)) {
      if (before[key] === undefined) delete process.env[key];
      else process.env[key] = before[key];
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('HTTP acceptance uses the real server in-process with no Windows child spawn', () => {
  const server = fs.readFileSync(path.join(__dirname, '../src/server.js'), 'utf8');
  const runner = fs.readFileSync(path.join(__dirname, '../../scripts/run-isolated-ams-api-tests.mjs'), 'utf8');
  assert.match(server, /AMS_ACCEPTANCE_EMBEDDED === 'true'/);
  assert.match(server, /if \(!isAcceptanceMode\(\)\)/);
  assert.match(server, /module\.exports = \{ startServer, server, io \}/);
  assert.match(runner, /runtime\.startServer\(\)/);
  assert.match(runner, /127\.0\.0\.1:/);
  assert.doesNotMatch(runner, /\bspawn\s*\(/);
  assert.doesNotMatch(runner, /\.listen\s*\(.*0\.0\.0\.0/);
});

test('isolated server and diagnostic paths cannot fall through to physical K40', () => {
  const server = fs.readFileSync(path.join(__dirname, '../src/server.js'), 'utf8');
  const registry = fs.readFileSync(path.join(__dirname, '../src/services/device/connectors/registry.js'), 'utf8');
  const diagnostics = fs.readFileSync(path.join(__dirname, '../src/services/device/deviceDiagnostics.js'), 'utf8');
  const mock = fs.readFileSync(path.join(__dirname, '../src/services/device/connectors/mockZktecoAdapter.js'), 'utf8');
  assert.match(server, /assertAcceptanceIsolation\(\)/);
  assert.match(server, /server\.listen\(PORT, '127\.0\.0\.1'\)/);
  assert.match(registry, /return new MockZktecoAdapter\(deviceConfig\)/);
  assert.match(diagnostics, /simulated: true/);
  assert.doesNotMatch(mock, /require\(['"].*zkteco-js/);
  assert.doesNotMatch(mock, /net\.connect|createSocket|\.deleteUser\(/);
});
