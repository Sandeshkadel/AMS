const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function runIsolated(script, dbPath) {
  return spawnSync(process.execPath, ['-e', script], {
    cwd: path.join(__dirname, '..'),
    encoding: 'utf8',
    timeout: 15000,
    env: {
      ...process.env,
      AMS_DB_PATH: dbPath,
      NODE_ENV: 'test',
    },
  });
}

test('device transfer packages reject checksum tampering and never export terminal secrets', () => {
  const {
    buildDeviceDataPackage,
    validateDeviceDataPackage,
  } = require('../src/services/device/deviceDataTransferService');

  const packageData = buildDeviceDataPackage({
    source: {
      transfer_key: '6c30fcfe-58ee-4cf8-b2b1-5c2738d6050e',
      name: 'Front Door',
      ip_address: '192.168.1.201',
      port: 4370,
      model: 'ZKTeco K40 Pro',
    },
    users: [{
      uid: 1,
      device_user_id: '17',
      name: 'Example User',
      privilege: 0,
      card_no: '55',
      password: 'must-not-leave-device',
      mapping: { employee_code: 'EMP017', employee_name: 'Example User' },
    }],
    attendance: [{
      enrollId: '17',
      deviceRecordId: 91,
      verifyMode: 1,
      inOutMode: 0,
      checkTime: '2026-10-10T03:15:00.000Z',
      checkType: 'check_in',
      isOvertime: false,
    }],
    timezone: 'Asia/Kathmandu',
  });

  assert.equal(packageData.format, 'mih-ams-device-data');
  assert.equal(packageData.version, 1);
  assert.equal(packageData.data.users[0].password, undefined);
  assert.equal(packageData.data.users[0].employee.employee_code, 'EMP017');
  assert.doesNotThrow(() => validateDeviceDataPackage(packageData));

  packageData.data.attendance[0].enroll_id = '999';
  assert.throws(
    () => validateDeviceDataPackage(packageData),
    /checksum/i
  );
});

test('offline device-data import is idempotent and preserves unmapped punches for review', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-device-transfer-'));
  const dbPath = path.join(dir, 'ams.db');
  const result = runIsolated(`
    const assert = require('node:assert/strict');
    const { initDatabase, getDb } = require('./src/config/database');
    const { runMigrations } = require('./src/services/migrations');
    const {
      buildDeviceDataPackage,
      previewDeviceDataPackage,
      importDeviceDataPackage,
    } = require('./src/services/device/deviceDataTransferService');

    (async () => {
      await initDatabase();
      runMigrations();
      const reviewedImport = (pkg, opts = {}) => {
        const preview = require('./src/services/device/deviceDataTransferService').previewDeviceDataPackage(pkg);
        const ids = opts.selectedDeviceUserIds || preview.users.items
          .filter((row) => row.importable).map((row) => row.device_user_id);
        return importDeviceDataPackage(pkg, {
          ...opts,
          selectedDeviceUserIds: ids,
          previewToken: preview.preview_token,
          confirmationText: 'IMPORT DEVICE DATA',
          acknowledgeUnverifiedSource: true,
          approvedExistingLinks: preview.users.items
            .filter((row) => ids.includes(row.device_user_id) && row.import_status === 'link_existing')
            .map((row) => ({ device_user_id: row.device_user_id, employee_code: row.employee_code })),
        });
      };
      const db = getDb();
      const packageData = buildDeviceDataPackage({
        source: {
          transfer_key: '42df27a8-9145-4e52-b751-588c3c1c92d8',
          name: 'Office K40',
          ip_address: '192.168.1.201',
          port: 4370,
          model: 'ZKTeco K40 Pro',
          location: 'Office',
        },
        users: [
          {
            uid: 1,
            device_user_id: '17',
            name: 'Mapped Person',
            privilege: 0,
            mapping: { employee_code: 'EMP017', employee_name: 'Mapped Person' },
          },
          {
            uid: 2,
            device_user_id: '18',
            name: 'Needs Review',
            privilege: 0,
          },
        ],
        attendance: [
          {
            enrollId: '17',
            deviceRecordId: 91,
            verifyMode: 1,
            inOutMode: 0,
            checkTime: '2026-10-10T03:15:00.000Z',
            checkType: 'check_in',
            isOvertime: false,
          },
          {
            enrollId: '18',
            deviceRecordId: 92,
            verifyMode: 1,
            inOutMode: 1,
            checkTime: '2026-10-10T11:15:00.000Z',
            checkType: 'check_out',
            isOvertime: false,
          },
        ],
        timezone: 'Asia/Kathmandu',
      });

      const preview = previewDeviceDataPackage(packageData);
      assert.deepEqual(preview.date_range, { from: '2026-10-10', to: '2026-10-10' });
      assert.equal(preview.users.items.length, 2);
      assert.equal(preview.users.items[0].attendance_count, 1);
      assert.equal(preview.users.items[0].import_status, 'create_from_hint');
      assert.equal(preview.users.items[1].attendance_count, 1);
      assert.equal(preview.users.items[1].import_status, 'needs_review');

      const first = await reviewedImport(packageData, { createUnmappedEmployees: false });
      assert.equal(first.users.created, 1);
      assert.equal(first.users.needs_review, 1);
      assert.equal(first.attendance.imported, 1);
      assert.equal(first.attendance.unmatched, 1);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM device_configs WHERE connection_mode = ?').get('offline').n, 1);
      assert.equal(require('./src/repositories/deviceRepository').list().length, 0);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM employees').get().n, 1);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM attendance_records').get().n, 1);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM raw_device_events WHERE ingest_status = 'unmatched'").get().n, 1);

      const second = await reviewedImport(packageData, { createUnmappedEmployees: false });
      assert.equal(second.users.created, 0);
      assert.equal(second.users.linked_existing, 1);
      assert.equal(second.attendance.imported, 0);
      assert.equal(second.attendance.duplicate, 1);
      assert.equal(second.attendance.unmatched, 1);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM employees').get().n, 1);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM attendance_records').get().n, 1);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM device_transfer_imports').get().n, 2);
      const third = await reviewedImport(packageData, { createUnmappedEmployees: false });
      assert.equal(third.attendance.imported, 0);
      assert.equal(third.attendance.duplicate, 1);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM device_transfer_imports').get().n, 2,
        'Identical retry outcomes must not add another history row');
      const backupFolder = require('./src/services/recordsTransferBackup').backupRoot();
      assert.ok(require('node:fs').readdirSync(backupFolder).some((name) => name.endsWith('.db')),
        'Device-data import always requires a pre-import recovery snapshot');
    })().catch((error) => {
      console.error(error);
      process.exit(1);
    });
  `, dbPath);

  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('offline device-data import limits employees and attendance to selected users', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-device-transfer-selected-'));
  const dbPath = path.join(dir, 'ams.db');
  const result = runIsolated(`
    const assert = require('node:assert/strict');
    const { initDatabase, getDb } = require('./src/config/database');
    const { runMigrations } = require('./src/services/migrations');
    const {
      buildDeviceDataPackage,
      importDeviceDataPackage,
    } = require('./src/services/device/deviceDataTransferService');

    (async () => {
      await initDatabase();
      runMigrations();
      const reviewedImport = (pkg, opts = {}) => {
        const preview = require('./src/services/device/deviceDataTransferService').previewDeviceDataPackage(pkg);
        const ids = opts.selectedDeviceUserIds || preview.users.items
          .filter((row) => row.importable).map((row) => row.device_user_id);
        return importDeviceDataPackage(pkg, {
          ...opts,
          selectedDeviceUserIds: ids,
          previewToken: preview.preview_token,
          confirmationText: 'IMPORT DEVICE DATA',
          acknowledgeUnverifiedSource: true,
          approvedExistingLinks: preview.users.items
            .filter((row) => ids.includes(row.device_user_id) && row.import_status === 'link_existing')
            .map((row) => ({ device_user_id: row.device_user_id, employee_code: row.employee_code })),
        });
      };
      const db = getDb();
      const packageData = buildDeviceDataPackage({
        source: {
          transfer_key: '66b89f6d-f63c-4260-ae97-4ef12ecf9586',
          name: 'Office K40',
          ip_address: '192.168.1.201',
          port: 4370,
        },
        users: [
          { uid: 1, device_user_id: '17', name: 'Do Not Import', privilege: 0 },
          { uid: 2, device_user_id: '18', name: 'Selected Person', privilege: 0 },
        ],
        attendance: [
          { enrollId: '17', deviceRecordId: 101, inOutMode: 0, checkTime: '2026-10-08T03:15:00.000Z' },
          { enrollId: '18', deviceRecordId: 102, inOutMode: 0, checkTime: '2026-10-09T03:15:00.000Z' },
          { enrollId: '18', deviceRecordId: 103, inOutMode: 1, checkTime: '2026-10-09T11:15:00.000Z' },
        ],
      });

      await assert.rejects(
        () => reviewedImport(packageData, {
          createUnmappedEmployees: true,
          selectedDeviceUserIds: ['999'],
        }),
        /not present|no longer eligible/i
      );

      let statusCode = 200;
      let responseBody = null;
      const response = {
        status(code) { statusCode = code; return this; },
        json(payload) { responseBody = payload; return this; },
      };
      await require('./src/controllers/deviceController').importDeviceData({
        body: Buffer.from(JSON.stringify({
          package: packageData,
          options: {
            create_unmapped_employees: true,
            selected_device_user_ids: ['18'],
            preview_token: require('./src/services/device/deviceDataTransferService')
              .previewDeviceDataPackage(packageData).preview_token,
            confirmation_text: 'IMPORT DEVICE DATA',
            acknowledge_unverified_source: true,
            approved_existing_links: [],
          },
        })),
        query: {},
      }, response);

      assert.equal(statusCode, 200);
      const imported = responseBody.result;

      assert.equal(imported.users.total, 1);
      assert.equal(imported.users.created, 1);
      assert.equal(imported.attendance.fetched, 2);
      assert.equal(imported.attendance.imported, 2);
      assert.deepEqual(imported.date_range, { from: '2026-10-09', to: '2026-10-09' });
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM employees').get().n, 1);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM attendance_records').get().n, 2);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM raw_device_events').get().n, 2);
      assert.equal(db.prepare('SELECT users_total FROM device_transfer_imports ORDER BY id DESC LIMIT 1').get().users_total, 1);
      assert.equal(db.prepare('SELECT attendance_total FROM device_transfer_imports ORDER BY id DESC LIMIT 1').get().attendance_total, 2);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM employees WHERE first_name = 'Do'").get().n, 0);
    })().catch((error) => {
      console.error(error);
      process.exit(1);
    });
  `, dbPath);

  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('unwritable recovery location blocks device data import before creating employees or punches', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-device-transfer-backup-fail-'));
  const dbPath = path.join(dir, 'app.db');
  const blocker = path.join(dir, 'occupied-file.txt');
  fs.writeFileSync(blocker, 'cannot create directory here');
  const result = spawnSync(process.execPath, ['-e', `
    const assert = require('node:assert/strict');
    const { initDatabase, getDb } = require('./src/config/database');
    const { runMigrations } = require('./src/services/migrations');
    const { buildDeviceDataPackage, importDeviceDataPackage } =
      require('./src/services/device/deviceDataTransferService');
    (async () => {
      await initDatabase();
      runMigrations();
      const reviewedImport = (pkg, opts = {}) => {
        const preview = require('./src/services/device/deviceDataTransferService').previewDeviceDataPackage(pkg);
        const ids = opts.selectedDeviceUserIds || preview.users.items
          .filter((row) => row.importable).map((row) => row.device_user_id);
        return importDeviceDataPackage(pkg, {
          ...opts,
          selectedDeviceUserIds: ids,
          previewToken: preview.preview_token,
          confirmationText: 'IMPORT DEVICE DATA',
          acknowledgeUnverifiedSource: true,
          approvedExistingLinks: preview.users.items
            .filter((row) => ids.includes(row.device_user_id) && row.import_status === 'link_existing')
            .map((row) => ({ device_user_id: row.device_user_id, employee_code: row.employee_code })),
        });
      };
      const data = buildDeviceDataPackage({
        source: { transfer_key:'d2a22119-40da-4d91-a043-aa39097c14ee', name:'Test K40',
          ip_address:'192.168.1.130', port:4370 },
        users: [{ uid:1, device_user_id:'17', name:'Backup Example',
          mapping: { employee_code:'B-01', employee_name:'Backup Example' } }],
        attendance: [{ enrollId:'17', deviceRecordId:31, inOutMode:0,
          checkTime:'2026-10-10T03:15:00.000Z' }]
      });
      await assert.rejects(() => reviewedImport(data,
        { createUnmappedEmployees: true }), /ENOTDIR|EEXIST|backup|directory/i);
      const db = getDb();
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM employees').get().n, 0);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM attendance_records').get().n, 0);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM device_configs').get().n, 0);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM device_transfer_imports').get().n, 0);
    })().catch((error) => { console.error(error); process.exitCode = 1; });
  `], {
    cwd: path.join(__dirname, '..'),
    encoding: 'utf8', timeout: 15000,
    env: { ...process.env, AMS_DB_PATH: dbPath,
      AMS_RECORDS_BACKUP_DIR: blocker, NODE_ENV: 'test' },
  });
  assert.equal(result.status, 0, result.stderr);
  fs.rmSync(dir, { recursive: true, force: true });
});
