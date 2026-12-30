const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
process.env.AMS_DB_PATH = path.join(
  fs.mkdtempSync(path.join(os.tmpdir(), 'ams-device-atomic-')), 'attendance.db'
);

const { initDatabase, getDb } = require('../src/config/database');
const { runMigrations } = require('../src/services/migrations');
const { processDeviceLogs, subscribeEvents } = require('../src/services/device/syncService');

test('offline chunk rollback never publishes uncommitted punches, and a retry imports safely', async () => {
  await initDatabase();
  runMigrations();
  const db = getDb();
  const deviceId = db.prepare(`
    INSERT INTO device_configs (name, ip_address, port, transfer_key, connection_mode)
    VALUES ('Offline Trial', '0.0.0.0', 4370, 'atomic-fixture-001', 'offline')
  `).run().lastInsertRowid;
  const employeeId = db.prepare(`
    INSERT INTO employees (employee_id, first_name, last_name)
    VALUES ('AT-001', 'Atomic', 'Example')
  `).run().lastInsertRowid;
  db.prepare(`
    INSERT INTO device_user_mapping (device_id, employee_id, device_user_id)
    VALUES (?, ?, 17)
  `).run(deviceId, employeeId);
  const device = db.prepare('SELECT * FROM device_configs WHERE id = ?').get(deviceId);
  const settings = { timezone: 'Asia/Kathmandu', duplicate_punch_interval_seconds: '0' };
  const logs = Array.from({ length: 5 }, (_, i) => ({
    enrollId: '17', deviceRecordId: 600 + i,
    checkTime: `2026-10-08T${String(3 + i).padStart(2, '0')}:15:00.000Z`,
    inOutMode: i % 2, checkType: i % 2 ? 'check_out' : 'check_in',
    verifyMode: 1, isOvertime: false,
  }));
  const count = (name) => db.prepare(`SELECT COUNT(*) AS n FROM ${name}`).get().n;
  let emitted = 0;
  const unsubscribe = subscribeEvents((event) => { if (event === 'attendance:new') emitted++; });
  try {
    await assert.rejects(
      () => processDeviceLogs(logs, device, settings, {
        atomicChunkSize: 2, testFailAtIndex: 1,
      }),
      (error) => error.message.includes('Injected device-data batch failure') &&
        error.committedDeviceImportBatches === 0
    );
    assert.equal(count('attendance_records'), 0);
    assert.equal(count('raw_device_events'), 0);
    assert.equal(emitted, 0);

    await assert.rejects(
      () => processDeviceLogs(logs, device, settings, {
        atomicChunkSize: 2, testFailAtIndex: 2,
      }),
      (error) => error.message.includes('Injected device-data batch failure') &&
        error.committedDeviceImportBatches === 1
    );
    assert.equal(count('attendance_records'), 2, 'The first committed chunk is preserved');
    assert.equal(count('raw_device_events'), 2, 'Failed chunk staging is rolled back');
    assert.equal(emitted, 2, 'No event was emitted for the failed chunk');

    const retry = await processDeviceLogs(logs, device, settings, { atomicChunkSize: 2 });
    assert.equal(retry.sync.duplicate, 2);
    assert.equal(retry.sync.imported, 3);
    assert.equal(count('attendance_records'), 5);
    assert.equal(count('raw_device_events'), 5);
    assert.equal(emitted, 5);
    assert.equal(db.prepare(`
      SELECT COUNT(*) AS n FROM raw_device_events
      WHERE ingest_status = 'imported'
    `).get().n, 5);
  } finally {
    unsubscribe();
  }
});

test('atomic device ingestion requires a strictly bounded transaction batch size', async () => {
  await assert.rejects(
    () => processDeviceLogs([], { id: 1 }, { timezone: 'Asia/Kathmandu' }, { atomicChunkSize: 101 }),
    /chunk size/
  );
  await assert.rejects(
    () => processDeviceLogs([], { id: 1 }, { timezone: 'Asia/Kathmandu' }, { atomicChunkSize: -1 }),
    /chunk size/
  );
});
