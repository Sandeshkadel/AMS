const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-records-visibility-'));
process.env.AMS_DB_PATH = path.join(dir, 'records-test.db');

const { initDatabase, getDb } = require('../src/config/database');
const { runMigrations } = require('../src/services/migrations');
const attendance = require('../src/repositories/attendanceRepository');

test('Records distinguishes imported employees from saved punches and finds historical punches across all dates', async () => {
  await initDatabase();
  runMigrations();
  const db = getDb();
  const employee = db.prepare(
    "INSERT INTO employees (employee_id, first_name, last_name, hire_date) VALUES ('IMP-001', 'Imported', 'Employee', '2025-01-01')"
  ).run().lastInsertRowid;

  // Creating or importing a staff profile must not invent attendance evidence.
  assert.equal(attendance.listPage({}, { limit: 250, offset: 0 }).total, 0);
  assert.equal(attendance.countByType({}).total, 0);

  const punch = db.prepare(
    "INSERT INTO attendance_records (employee_id, check_time, check_type, source) VALUES (?, ?, 'check_in', 'device')"
  ).run(employee, '2025-08-12 09:00:00').lastInsertRowid;

  // Today's view can be empty even when a historical punch exists.
  const today = attendance.listPage({ date: '2026-10-11' }, { limit: 250, offset: 0 });
  assert.equal(today.total, 0);

  const allDates = attendance.listPage({}, { limit: 250, offset: 0 });
  assert.equal(allDates.total, 1);
  assert.equal(allDates.records[0].id, punch);
  assert.equal(allDates.records[0].emp_code, 'IMP-001');
  assert.equal(allDates.records[0].check_time, '2025-08-12 09:00:00');
  assert.equal(attendance.countByType({}).employees, 1);
});

test('all-date punch discovery remains bounded and paginated', () => {
  const db = getDb();
  const employee = db.prepare("SELECT id FROM employees WHERE employee_id = 'IMP-001'").get().id;
  db.prepare(
    "INSERT INTO attendance_records (employee_id, check_time, check_type, source) VALUES (?, ?, 'check_out', 'device')"
  ).run(employee, '2025-08-12 17:00:00');
  const first = attendance.listPage({}, { limit: 1, offset: 0 });
  const second = attendance.listPage({}, { limit: 1, offset: 1 });
  assert.equal(first.total, 2);
  assert.equal(first.records.length, 1);
  assert.equal(second.records.length, 1);
  assert.notEqual(first.records[0].id, second.records[0].id);
});

test('read-only records diagnosis distinguishes empty punches and cannot rewrite the DB', () => {
  const dbPath = process.env.AMS_DB_PATH;
  const before = createHash('sha256').update(fs.readFileSync(dbPath)).digest('hex');
  const run = spawnSync(process.execPath, ['scripts/diagnose-records.js', dbPath], {
    cwd: path.join(__dirname, '..'), encoding: 'utf8', timeout: 15000,
  });
  assert.equal(run.status, 0, run.stderr);
  const output = JSON.parse(run.stdout);
  assert.equal(output.employee_total, 1);
  assert.equal(output.saved_punches, 2);
  assert.equal(output.employee_without_punches, 0);
  assert.equal(output.earliest_punch, '2025-08-12 09:00:00');
  const after = createHash('sha256').update(fs.readFileSync(dbPath)).digest('hex');
  assert.equal(after, before);
});
