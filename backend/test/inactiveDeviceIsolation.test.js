const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

test('deactivated K40 never opens a connection through direct, sync, mapping or remote paths', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-inactive-device-'));
  const dbPath = path.join(tempRoot, 'safety-test.db');
  try {
    const child = spawnSync(process.execPath, ['-e', String.raw`
      const assert = require('node:assert/strict');
      const { initDatabase } = require('./src/config/database');
      (async () => {
        const db = await initDatabase();
        require('./src/services/migrations').runMigrations();
        db.prepare(
          'INSERT INTO device_configs (id, name, ip_address, is_active, auto_sync_enabled) VALUES (?, ?, ?, 0, 0)'
        ).run(1, 'Deactivated test K40', '192.0.2.10');

        const manager = require('./src/services/device/connectionManager');
        const mapping = require('./src/services/device/deviceMapping');
        const users = require('./src/services/device/deviceUserService');
        const sync = require('./src/services/device/syncService');
        const remote = require('./src/services/device/remoteCommandService');

        const isInactive = (error) => error.code === 'DEVICE_INACTIVE';
        await assert.rejects(() => manager.connect(1), isInactive);
        await assert.rejects(() => manager.ensureConnected(1), isInactive);
        await assert.rejects(() => mapping.getDeviceUsers(1), isInactive);
        await assert.rejects(() => users.getDeviceUsers(1), isInactive);
        await assert.rejects(() => sync.pullLogsFromDevice(1), isInactive);
        for (const action of ['device.connect', 'device.test', 'device.info', 'users.list', 'attendance.pull']) {
          await assert.rejects(
            () => remote.executeRemoteDeviceCommand({ action, deviceId: 1 }),
            isInactive, action
          );
        }
        const status = await remote.executeRemoteDeviceCommand({
          action: 'device.status', deviceId: 1,
        });
        assert.equal(status.device.is_active, 0);
        assert.equal(manager.getStatus(1).online, false);
        assert.equal(manager.get(1), undefined);
      })().catch((error) => { console.error(error); process.exitCode = 1; });
    `], {
      cwd: path.join(__dirname, '..'),
      encoding: 'utf8',
      timeout: 15000,
      env: { ...process.env, AMS_DB_PATH: dbPath, NODE_ENV: 'test' },
    });
    assert.equal(child.error, undefined, child.stderr);
    assert.equal(child.status, 0, child.stderr || child.stdout);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('recovery poll verifies device activation before ensureConnected and manual pull refuses deactivation', () => {
  const sync = fs.readFileSync(
    path.join(__dirname, '../src/services/device/syncService.js'), 'utf8'
  );
  assert.match(sync, /Number\(deviceConfig\.is_active\) !== 1 \|\| Number\(deviceConfig\.auto_sync_enabled\) !== 1/);
  assert.match(sync, /DEVICE_INACTIVE/);
  const manager = fs.readFileSync(
    path.join(__dirname, '../src/services/device/connectionManager.js'), 'utf8'
  );
  assert.match(manager, /_assertActiveDevice\(deviceId\)/);
  assert.match(manager, /this\._assertActiveDevice\(deviceId\)/);
});
