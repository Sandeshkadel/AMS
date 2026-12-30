const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

test('device-package preview uses destination identity and rejects stale approval before writes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-device-identity-review-'));
  const script = `
    const assert = require('node:assert/strict');
    const { initDatabase, getDb } = require('./src/config/database');
    const { runMigrations } = require('./src/services/migrations');
    const { buildDeviceDataPackage, previewDeviceDataPackage, importDeviceDataPackage } =
      require('./src/services/device/deviceDataTransferService');
    (async () => {
      await initDatabase();
      runMigrations();
      const db = getDb();
      db.prepare("INSERT INTO employees (employee_id, first_name, last_name) VALUES (?, ?, ?)")
        .run('EMP017', 'Real', 'Destination');
      const pkg = buildDeviceDataPackage({
        source: { transfer_key: 'review-office-k40', name: 'Office reader', ip_address: '192.168.1.201' },
        users: [{
          device_user_id: '17', name: 'Misleading Source Name',
          mapping: { employee_code: 'EMP017', employee_name: 'Fake Source Hint' },
        }],
        attendance: [{
          enrollId: '17', deviceRecordId: 144, inOutMode: 0,
          checkTime: '2026-10-10T03:15:00.000Z',
        }],
      });
      const first = previewDeviceDataPackage(pkg);
      assert.equal(first.users.items[0].employee_name, 'Real Destination');
      assert.equal(first.users.items[0].import_status, 'link_existing');
      const opts = {
        selectedDeviceUserIds: ['17'],
        createUnmappedEmployees: false,
        previewToken: first.preview_token,
        confirmationText: 'IMPORT DEVICE DATA',
        acknowledgeUnverifiedSource: true,
        approvedExistingLinks: [{ device_user_id: '17', employee_code: 'EMP017' }],
      };
      db.prepare("UPDATE employees SET first_name = 'Updated' WHERE employee_id = 'EMP017'").run();
      await assert.rejects(() => importDeviceDataPackage(pkg, opts), /preview/i);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM device_configs').get().n, 0);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM attendance_records').get().n, 0);
      const updated = previewDeviceDataPackage(pkg);
      assert.equal(updated.users.items[0].employee_name, 'Updated Destination');
      const done = await importDeviceDataPackage(pkg, { ...opts, previewToken: updated.preview_token });
      assert.equal(done.users.created, 0);
      assert.equal(done.users.linked_existing, 1);
      assert.equal(done.attendance.imported, 1);
      assert.equal(done.backup_verified, true);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM employees').get().n, 1);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM device_user_mapping').get().n, 1);
    })().catch((error) => { console.error(error); process.exitCode = 1; });
  `;
  try {
    const result = spawnSync(process.execPath, ['-e', script], {
      cwd: path.join(__dirname, '..'), encoding: 'utf8', timeout: 30000,
      env: { ...process.env, AMS_DB_PATH: path.join(dir, 'attendance.db'), NODE_ENV: 'test' },
    });
    assert.equal(result.status, 0, result.stderr || result.error?.message);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
