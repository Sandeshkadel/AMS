const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// A synthetic two-installation gate. Neither child can load live production DBs.
function isolated(script, dbPath, packagePath) {
  const run = spawnSync(process.execPath, ['-e', script], {
    cwd: path.join(__dirname, '..'),
    encoding: 'utf8',
    timeout: 30000,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      DEVICE_TRANSPORT: 'direct',
      AMS_DB_PATH: dbPath,
      AMS_PHASE3_PACKAGE_PATH: packagePath,
    },
  });
  assert.equal(run.error, undefined, run.error?.message);
  assert.equal(run.status, 0, run.stderr || run.stdout);
}

test('two isolated AMS installations export, preview, import and retry a device package without duplicate punches', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-iot-phase3-'));
  const sourceDb = path.join(root, 'office-source.db');
  const destinationDb = path.join(root, 'other-pc.db');
  const packagePath = path.join(root, 'office.ams-device-data.json');
  try {
    isolated(String.raw`
      const assert = require('node:assert/strict');
      const fs = require('node:fs');
      const { buildDeviceDataPackage, serializeDeviceDataPackage, validateDeviceDataPackage } =
        require('./src/services/device/deviceDataTransferService');

      const source = buildDeviceDataPackage({
        source: { transfer_key: 'synthetic-office-k40-phase3', name: 'Fixture K40',
          ip_address: '192.168.1.201', port: 4370, model: 'ZKTeco K40 Pro' },
        users: [
          { uid: 1, device_user_id: '17', name: 'Sample Person',
            mapping: { employee_code: 'EMP017', employee_name: 'Sample Person' },
            password: 'must-never-be-exported' },
          { uid: 2, device_user_id: '18', name: 'Unmatched Person' },
        ],
        attendance: [
          { enrollId: '17', deviceRecordId: 101, inOutMode: 0,
            checkTime: '2026-10-10T03:15:00.000Z', verifyMode: 1 },
          { enrollId: '17', deviceRecordId: 102, inOutMode: 1,
            checkTime: '2026-10-10T11:15:00.000Z', verifyMode: 1 },
          { enrollId: '17', deviceRecordId: 103, inOutMode: 99,
            checkTime: '2026-10-10T12:15:00.000Z', verifyMode: 1 },
          { enrollId: '18', deviceRecordId: 104, inOutMode: 0,
            checkTime: '2026-10-10T04:15:00.000Z', verifyMode: 1 },
        ],
        timezone: 'Asia/Kathmandu',
      });
      const bytes = serializeDeviceDataPackage(source);
      fs.writeFileSync(process.env.AMS_PHASE3_PACKAGE_PATH, bytes);
      const parsed = JSON.parse(fs.readFileSync(process.env.AMS_PHASE3_PACKAGE_PATH, 'utf8'));
      assert.doesNotThrow(() => validateDeviceDataPackage(parsed));
      assert.equal(parsed.counts.users, 2);
      assert.equal(parsed.counts.attendance, 4);
      assert.equal(parsed.data.users[0].password, undefined);
      assert.equal(parsed.data.timezone, 'Asia/Kathmandu');
    `, sourceDb, packagePath);

    isolated(String.raw`
      const assert = require('node:assert/strict');
      const fs = require('node:fs');
      const path = require('node:path');
      const { initDatabase, getDb } = require('./src/config/database');
      const { runMigrations } = require('./src/services/migrations');
      const { backupRoot } = require('./src/services/recordsTransferBackup');
      const { previewDeviceDataPackage, importDeviceDataPackage, validateDeviceDataPackage } =
        require('./src/services/device/deviceDataTransferService');

      (async () => {
        await initDatabase();
        runMigrations();
        const db = getDb();
        const pkg = JSON.parse(fs.readFileSync(process.env.AMS_PHASE3_PACKAGE_PATH, 'utf8'));
        const count = (table) => db.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n;
        assert.equal(count('employees'), 0);
        assert.equal(count('attendance_records'), 0);
        const preview = previewDeviceDataPackage(pkg);
        assert.equal(preview.users.items[0].import_status, 'create_from_hint');
        assert.equal(preview.users.items[1].import_status, 'needs_review');
        assert.deepEqual(preview.date_range, { from: '2026-10-10', to: '2026-10-10' });

        const options = {
          selectedDeviceUserIds: ['17', '18'],
          createUnmappedEmployees: false,
          previewToken: preview.preview_token,
          confirmationText: 'IMPORT DEVICE DATA',
          acknowledgeUnverifiedSource: true,
          approvedExistingLinks: [],
        };
        const first = await importDeviceDataPackage(pkg, options);
        assert.equal(first.backup_verified, true);
        assert.equal(first.users.created, 1);
        assert.equal(first.users.needs_review, 1);
        assert.equal(first.attendance.imported, 2);
        assert.equal(first.attendance.unmatched, 1);
        assert.equal(first.attendance.unknown_state, 1);
        assert.equal(count('employees'), 1);
        assert.equal(count('attendance_records'), 2);
        assert.equal(count('raw_device_events'), 4);
        assert.equal(count('device_user_mapping'), 1);
        assert.equal(count('device_configs'), 1);
        const sourceConfig = db.prepare('SELECT connection_mode, is_active, auto_sync_enabled FROM device_configs LIMIT 1').get();
        assert.equal(sourceConfig.connection_mode, 'offline');
        assert.equal(sourceConfig.is_active, 0);

        const secondPreview = previewDeviceDataPackage(pkg);
        const second = await importDeviceDataPackage(pkg, {
          ...options, previewToken: secondPreview.preview_token,
        });
        assert.equal(second.attendance.imported, 0);
        assert.equal(second.attendance.duplicate, 2);
        assert.equal(second.attendance.unmatched, 1);
        assert.equal(second.attendance.unknown_state, 1);
        assert.equal(count('attendance_records'), 2);
        assert.equal(count('raw_device_events'), 4);

        const backupNames = fs.readdirSync(backupRoot()).filter((name) => name.endsWith('.db'));
        assert.ok(backupNames.length >= 2, 'each import needs its own recovery snapshot');
        const SQL = await require('sql.js')();
        const backup = new SQL.Database(fs.readFileSync(path.join(backupRoot(), backupNames.at(-1))));
        try {
          assert.equal(backup.exec('PRAGMA integrity_check')[0].values[0][0], 'ok');
        } finally { backup.close(); }

        const corrupt = JSON.parse(fs.readFileSync(process.env.AMS_PHASE3_PACKAGE_PATH, 'utf8'));
        corrupt.data.users[0].employee.employee_code = 'IMPERSONATED';
        assert.throws(() => validateDeviceDataPackage(corrupt), /checksum/i);
        assert.equal(count('attendance_records'), 2);
      })().catch((error) => { console.error(error); process.exitCode = 1; });
    `, destinationDb, packagePath);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
