const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const {
  normalizeAttendanceCreatePayload,
  normalizeAttendanceUpdatePayload,
  normalizeDayStatusPayload,
} = require('../src/services/attendanceContracts');
const {
  effectiveJoinDate,
  isEmployeeEligibleOn,
} = require('../src/services/employeeEligibility');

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

test('manual attendance mutations use strict normalized contracts', () => {
  const valid = normalizeAttendanceCreatePayload({
    employee_id: '7',
    check_time: '2026-10-08T09:05',
    check_type: 'check_in',
    notes: 'Manual correction',
    is_overtime: false,
  });
  assert.equal(valid.valid, true);
  assert.equal(valid.value.employee_id, 7);
  assert.equal(valid.value.check_time, '2026-10-08 09:05:00');

  assert.equal(normalizeAttendanceCreatePayload({
    employee_id: 7,
    check_time: '2026-02-30T09:05',
    check_type: 'check_in',
  }).valid, false);

  assert.equal(normalizeAttendanceCreatePayload({
    employee_id: 7,
    check_time: '2026-10-08T09:05',
    check_type: 'whatever',
  }).valid, false);

  const clearNotes = normalizeAttendanceUpdatePayload({ notes: '' });
  assert.equal(clearNotes.valid, true);
  assert.equal(clearNotes.value.notes, null);

  assert.equal(normalizeAttendanceUpdatePayload({ check_time: 'not-a-date' }).valid, false);
});

test('day-status corrections reject unknown values', () => {
  assert.equal(normalizeDayStatusPayload({
    employee_id: 4,
    date: '2026-10-08',
    status: 'official_duty',
  }).valid, true);

  assert.equal(normalizeDayStatusPayload({
    employee_id: 4,
    date: '2026-10-08',
    status: 'invented-status',
  }).valid, false);
});

test('effective join date prefers hire date over earlier row creation date', () => {
  const employee = {
    hire_date: '2026-11-01',
    created_at: '2026-10-01 10:00:00',
  };
  assert.equal(effectiveJoinDate(employee), '2026-11-01');
  assert.equal(isEmployeeEligibleOn(employee, '2026-10-31'), false);
  assert.equal(isEmployeeEligibleOn(employee, '2026-11-01'), true);
});

test('employee nullable fields can be intentionally cleared', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-nullable-employee-'));
  const dbPath = path.join(dir, 'ams.db');

  const result = runIsolated(`
    const assert = require('node:assert/strict');
    const { initDatabase } = require('./src/config/database');

    (async () => {
      const db = await initDatabase();
      db.exec(\`
        CREATE TABLE departments (
          id INTEGER PRIMARY KEY,
          name TEXT,
          code TEXT
        );
        CREATE TABLE employees (
          id INTEGER PRIMARY KEY,
          employee_id TEXT NOT NULL UNIQUE,
          first_name TEXT NOT NULL,
          last_name TEXT NOT NULL,
          email TEXT,
          phone TEXT,
          department_id INTEGER,
          designation TEXT,
          device_id TEXT,
          device_enroll_id TEXT,
          hire_date TEXT,
          is_active INTEGER NOT NULL DEFAULT 1,
          archived_at TEXT,
          shift_start TEXT,
          shift_end TEXT,
          grace_period_minutes INTEGER,
          late_threshold_minutes INTEGER,
          working_hours_full_day REAL,
          working_hours_half_day REAL,
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now'))
        );
        CREATE TABLE device_user_mapping (
          id INTEGER PRIMARY KEY,
          employee_id INTEGER,
          device_user_name TEXT
        );
      \`);

      db.prepare(\`
        INSERT INTO employees (
          id, employee_id, first_name, last_name, email, phone, department_id,
          designation, device_id, device_enroll_id, hire_date, is_active,
          shift_start, shift_end, grace_period_minutes, late_threshold_minutes,
          working_hours_full_day, working_hours_half_day
        ) VALUES (1, 'EMP-1', 'A', 'B', 'a@example.com', '123', 4,
          'Dev', '9', '17', '2026-01-01', 1,
          '09:00', '17:00', 10, 15, 8, 4)
      \`).run();

      const repo = require('./src/repositories/employeeRepository');
      const updated = repo.update(1, {
        first_name: 'A',
        last_name: 'B',
        email: null,
        phone: null,
        department_id: null,
        designation: null,
        device_id: null,
        device_enroll_id: null,
        hire_date: null,
        is_active: 1,
        shift_start: null,
        shift_end: null,
        grace_period_minutes: null,
        late_threshold_minutes: null,
        working_hours_full_day: null,
        working_hours_half_day: null,
      });

      assert.equal(updated.email, null);
      assert.equal(updated.department_id, null);
      assert.equal(updated.device_enroll_id, null);
      assert.equal(updated.hire_date, null);
      assert.equal(updated.shift_start, null);
      assert.equal(updated.grace_period_minutes, null);
    })().catch((error) => {
      console.error(error);
      process.exit(1);
    });
  `, dbPath);

  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('future hire date excludes employee even when row was created earlier', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-future-hire-'));
  const dbPath = path.join(dir, 'ams.db');

  const result = runIsolated(`
    const assert = require('node:assert/strict');
    const { initDatabase } = require('./src/config/database');

    (async () => {
      const db = await initDatabase();
      db.exec(\`
        CREATE TABLE departments (
          id INTEGER PRIMARY KEY,
          name TEXT
        );
        CREATE TABLE employees (
          id INTEGER PRIMARY KEY,
          employee_id TEXT NOT NULL,
          first_name TEXT NOT NULL,
          last_name TEXT NOT NULL,
          designation TEXT,
          department_id INTEGER,
          shift_start TEXT,
          shift_end TEXT,
          grace_period_minutes INTEGER,
          late_threshold_minutes INTEGER,
          working_hours_full_day REAL,
          working_hours_half_day REAL,
          hire_date TEXT,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT
        );
        CREATE TABLE attendance_records (
          id INTEGER PRIMARY KEY,
          employee_id INTEGER NOT NULL,
          check_time TEXT NOT NULL,
          check_type TEXT NOT NULL,
          is_overtime INTEGER NOT NULL DEFAULT 0
        );
      \`);

      db.prepare(
        'INSERT INTO employees (id, employee_id, first_name, last_name, hire_date, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(1, 'EMP-1', 'Future', 'Hire', '2026-11-01', '2026-10-01 10:00:00');

      const repo = require('./src/repositories/attendanceRepository');
      assert.equal(repo.dailySummary({ date: '2026-10-15' }).length, 0);
      assert.equal(repo.dailySummary({ date: '2026-11-01' }).length, 1);
    })().catch((error) => {
      console.error(error);
      process.exit(1);
    });
  `, dbPath);

  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('attendance audit stores authenticated actor fields', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-audit-actor-'));
  const dbPath = path.join(dir, 'ams.db');

  const result = runIsolated(`
    const assert = require('node:assert/strict');
    const { initDatabase } = require('./src/config/database');

    (async () => {
      const db = await initDatabase();
      db.exec(\`
        CREATE TABLE attendance_audit_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          attendance_record_id INTEGER NOT NULL,
          employee_id INTEGER NOT NULL,
          action TEXT NOT NULL,
          reason TEXT NOT NULL,
          before_json TEXT NOT NULL,
          after_json TEXT,
          metadata_json TEXT,
          actor_user_id INTEGER,
          actor_username TEXT,
          actor_session_id INTEGER,
          created_at TEXT DEFAULT (datetime('now'))
        );

        CREATE TABLE attendance_change_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          event_uid TEXT NOT NULL UNIQUE,
          entity_type TEXT NOT NULL,
          entity_key TEXT NOT NULL,
          employee_id INTEGER,
          attendance_record_id INTEGER,
          action TEXT NOT NULL,
          reason TEXT NOT NULL,
          before_json TEXT,
          after_json TEXT,
          metadata_json TEXT,
          date_before TEXT,
          date_after TEXT,
          actor_user_id INTEGER,
          actor_username TEXT,
          actor_session_id INTEGER,
          source_instance_id TEXT,
          source_event_uid TEXT,
          created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now'))
        );
      \`);

      const repo = require('./src/repositories/attendanceAuditRepository');
      repo.recordMutation({
        attendance_record_id: 9,
        employee_id: 3,
        action: 'delete',
        reason: 'Duplicate',
        before: { id: 9, employee_id: 3, check_time: '2026-10-08 09:00:00', check_type: 'check_in' },
        after: null,
        metadata: { source: 'test' },
        actor: { userId: 2, username: 'admin', sessionId: 12 },
      });

      const row = db.prepare(
        'SELECT actor_user_id, actor_username, actor_session_id FROM attendance_audit_log'
      ).get();
      assert.deepEqual(row, {
        actor_user_id: 2,
        actor_username: 'admin',
        actor_session_id: 12,
      });
      const history = db.prepare(
        'SELECT event_uid, actor_user_id, actor_username, actor_session_id FROM attendance_change_events'
      ).get();
      assert.deepEqual(history, {
        event_uid: 'legacy-audit:1',
        actor_user_id: 2,
        actor_username: 'admin',
        actor_session_id: 12,
      });
    })().catch((error) => {
      console.error(error);
      process.exit(1);
    });
  `, dbPath);

  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  fs.rmSync(dir, { recursive: true, force: true });
});
