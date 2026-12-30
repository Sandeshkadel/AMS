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
    timeout: 10000,
    env: {
      ...process.env,
      AMS_DB_PATH: dbPath,
      NODE_ENV: 'test',
    },
  });
}

test('duplicate punch interval zero disables near-duplicate suppression', () => {
  const { getDuplicatePunchGapMs } = require('../src/services/settings');
  assert.equal(getDuplicatePunchGapMs({ duplicate_punch_interval_minutes: '0' }), 0);
  assert.equal(getDuplicatePunchGapMs({ duplicate_punch_interval_minutes: '2' }), 120000);
});

test('manual and device attendance events share one canonical DTO shape', () => {
  const { buildAttendanceEventDto } = require('../src/services/attendanceEventDto');
  const dto = buildAttendanceEventDto({
    id: 44,
    employee_id: 7,
    emp_code: 'EMP-007',
    emp_name: 'Test Person',
    check_time: '2026-10-08 09:00:00',
    check_type: 'check_in',
    is_overtime: 0,
    source: 'device',
    device_id: 3,
    device_ip: '192.168.1.20',
    device_model: 'K40 Pro',
  }, { id: 3, name: 'Front Door' });

  assert.deepEqual(dto, {
    id: 44,
    employee_id: 7,
    emp_code: 'EMP-007',
    emp_name: 'Test Person',
    check_time: '2026-10-08 09:00:00',
    check_type: 'check_in',
    is_overtime: 0,
    source: 'device',
    notes: null,
    device_id: 3,
    device_ip: '192.168.1.20',
    device_model: 'K40 Pro',
    device_serial: null,
    device_name: 'Front Door',
  });
});

test('device ingestion requires device-scoped mapping, reconciles staged unmatched event, and stays idempotent', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-phase-b-'));
  const dbPath = path.join(dir, 'ams.db');

  const result = runIsolated(`
    const assert = require('node:assert/strict');
    const { initDatabase } = require('./src/config/database');

    (async () => {
      const db = await initDatabase();
      db.exec(\`
        CREATE TABLE departments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT,
          code TEXT
        );
        CREATE TABLE employees (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          employee_id TEXT NOT NULL UNIQUE,
          first_name TEXT NOT NULL,
          last_name TEXT NOT NULL,
          device_enroll_id TEXT,
          device_display_name TEXT,
          is_active INTEGER NOT NULL DEFAULT 1,
          archived_at TEXT,
          department_id INTEGER,
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now'))
        );
        CREATE TABLE device_user_mapping (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          device_id INTEGER NOT NULL,
          employee_id INTEGER NOT NULL,
          device_user_id INTEGER NOT NULL,
          device_user_name TEXT,
          direction INTEGER NOT NULL DEFAULT 0,
          sync_status TEXT,
          updated_at TEXT DEFAULT (datetime('now'))
        );
        CREATE TABLE device_configs (
          id INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          ip_address TEXT NOT NULL,
          port INTEGER NOT NULL DEFAULT 4370,
          model TEXT,
          is_active INTEGER NOT NULL DEFAULT 1
        );
        CREATE TABLE raw_device_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ingest_key TEXT NOT NULL UNIQUE,
          device_id INTEGER,
          device_name TEXT,
          device_ip TEXT,
          enroll_id TEXT,
          device_record_id TEXT,
          raw_state TEXT,
          verify_mode TEXT,
          raw_check_time TEXT,
          normalized_check_time TEXT,
          check_type TEXT,
          is_overtime INTEGER,
          ingest_status TEXT NOT NULL DEFAULT 'pending',
          employee_id INTEGER,
          attendance_record_id INTEGER,
          error_message TEXT,
          raw_payload TEXT,
          seen_count INTEGER NOT NULL DEFAULT 1,
          first_seen_at TEXT DEFAULT (datetime('now')),
          last_seen_at TEXT DEFAULT (datetime('now'))
        );
        CREATE TABLE attendance_records (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          employee_id INTEGER NOT NULL,
          check_time TEXT NOT NULL,
          check_type TEXT NOT NULL,
          is_overtime INTEGER NOT NULL DEFAULT 0,
          device_id INTEGER,
          device_ip TEXT,
          device_model TEXT,
          device_serial TEXT,
          device_sn TEXT,
          ingest_key TEXT UNIQUE,
          source TEXT,
          notes TEXT
        );
      \`);

      db.prepare(
        'INSERT INTO device_configs (id, name, ip_address, model) VALUES (?, ?, ?, ?)'
      ).run(9, 'Front Door', '192.168.1.20', 'ZKTeco K40 Pro');

      const {
        subscribeEvents,
        syncSingleRecord,
      } = require('./src/services/device/syncService');
      const connectionManager = require('./src/services/device/connectionManager');
      const { importDeviceUserAsEmployee } = require('./src/services/device/deviceUserService');
      const record = {
        enrollId: '17',
        deviceRecordId: 123,
        inOutMode: 0,
        verifyMode: 1,
        checkTime: '2026-10-08T09:00:00.000Z',
        checkType: 'check_in',
        isOvertime: 0,
      };
      const device = {
        id: 9,
        name: 'Front Door',
        ip_address: '192.168.1.20',
        model: 'ZKTeco K40 Pro',
      };
      const settings = { duplicate_punch_interval_minutes: '0', timezone: 'Asia/Kathmandu' };

      const first = await syncSingleRecord(record, device, settings.timezone, settings);
      assert.equal(first.status, 'unmatched');
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM attendance_records').get().n, 0);
      assert.equal(db.prepare('SELECT ingest_status FROM raw_device_events').get().ingest_status, 'unmatched');

      const events = [];
      const unsubscribe = subscribeEvents((event, data) => events.push({ event, data }));
      connectionManager.ensureConnected = async () => ({
        getDeviceUsers: async () => ({ data: [{ uid: 17, userId: '17', name: 'Mapped Later' }] }),
      });
      const employee = await importDeviceUserAsEmployee(9, 17, {
        employee_id: 'EMP-001',
        first_name: 'Mapped',
        last_name: 'Later',
      });
      unsubscribe();

      assert.equal(employee.employee_id, 'EMP-001');
      assert.equal(employee.attendance_reconciliation.imported, 1);
      assert.equal(employee.attendance_reconciliation.unmatched, 0);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM attendance_records').get().n, 1);
      assert.equal(db.prepare('SELECT ingest_status FROM raw_device_events').get().ingest_status, 'imported');
      assert.equal(events.filter((event) => event.event === 'attendance:new').length, 1);
      assert.equal(events[0].data.record.emp_code, 'EMP-001');

      const replay = await syncSingleRecord(record, device, settings.timezone, settings);
      assert.equal(replay.status, 'duplicate');
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM attendance_records').get().n, 1);
      assert.equal(db.prepare('SELECT seen_count FROM raw_device_events').get().seen_count, 3);
    })().catch((error) => {
      console.error(error);
      process.exit(1);
    });
  `, dbPath);

  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  fs.rmSync(dir, { recursive: true, force: true });
});
