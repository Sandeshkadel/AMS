const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function runIsolatedDatabase(setupSql = '') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-default-device-test-'));
  try {
    const script = `
      const { initDatabase, getDb } = require('./src/config/database');
      const { runMigrations } = require('./src/services/migrations');
      const { ensureDefaultOfficeDevice } = require('./src/services/defaultOfficeDevice');
      (async () => {
        await initDatabase();
        runMigrations();
        ${setupSql}
        const result = ensureDefaultOfficeDevice();
        const devices = getDb().prepare('SELECT id, name, ip_address, port, model, is_active, auto_sync_enabled FROM device_configs ORDER BY id').all();
        process.stdout.write(JSON.stringify({ result, devices }));
      })().catch((error) => { console.error(error); process.exitCode = 1; });
    `;
    const output = execFileSync(process.execPath, ['-e', script], {
      cwd: path.resolve(__dirname, '..'),
      encoding: 'utf8',
      env: {
        ...process.env,
        AMS_DB_PATH: path.join(root, 'ams.db'),
        AMS_DEFAULT_DEVICE_IP: '192.168.1.201',
        AMS_DEFAULT_DEVICE_PORT: '4370',
        NODE_ENV: 'test',
      },
    });
    return JSON.parse(output.trim().split('\n').at(-1));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('creates configured office terminal only when database has no devices', () => {
  const { result, devices } = runIsolatedDatabase();
  assert.equal(result.created, true);
  assert.equal(devices.length, 1);
  assert.equal(devices[0].ip_address, '192.168.1.201');
  assert.equal(devices[0].port, 4370);
  assert.equal(devices[0].auto_sync_enabled, 0);
});

test('updates only the old placeholder address and preserves other configured devices', () => {
  const setupSql = `
    const database = getDb();
    database.prepare("INSERT INTO device_configs (name, ip_address, port, model) VALUES (?, ?, ?, ?)").run('Old default', '192.168.1.72', 4370, 'ZKTeco K40 Pro');
    database.prepare("INSERT INTO device_configs (name, ip_address, port, model) VALUES (?, ?, ?, ?)").run('Other terminal', '192.168.1.88', 4370, 'Other');
  `;
  const { result, devices } = runIsolatedDatabase(setupSql);
  assert.equal(result.updated, 1);
  assert.equal(result.created, false);
  assert.equal(devices.length, 2);
  assert.equal(devices[0].ip_address, '192.168.1.201');
  assert.equal(devices[1].ip_address, '192.168.1.88');
});
