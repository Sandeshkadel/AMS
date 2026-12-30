const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { resolveExportRange } = require('../src/controllers/reportController');
const { toDateKey } = require('../src/services/sandwichPolicy');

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

test('single-date export range is half-open at next-day midnight', () => {
  assert.deepEqual(resolveExportRange({ date: '2026-10-08' }), {
    start: '2026-10-08 00:00:00',
    endExclusive: '2026-10-09 00:00:00',
    startDateKey: '2026-10-08',
    endDateKey: '2026-10-08',
  });
});

test('sandwich date normalization treats missing dates as missing', () => {
  assert.equal(toDateKey(null), null);
  assert.equal(toDateKey(undefined), null);
});

test('recurring holidays resolve in later years and same-day holiday names count once', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-holiday-calendar-'));
  const dbPath = path.join(dir, 'ams.db');

  const result = runIsolated(`
    const assert = require('node:assert/strict');
    const { initDatabase } = require('./src/config/database');

    (async () => {
      const db = await initDatabase();
      db.exec(\`
        CREATE TABLE holidays (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          date TEXT NOT NULL,
          description TEXT,
          is_recurring INTEGER NOT NULL DEFAULT 0
        );
      \`);

      db.prepare(
        'INSERT INTO holidays (name, date, is_recurring) VALUES (?, ?, ?)'
      ).run('Founding Day', '2025-10-09', 1);
      db.prepare(
        'INSERT INTO holidays (name, date, is_recurring) VALUES (?, ?, ?)'
      ).run('Festival A', '2026-10-10', 0);
      db.prepare(
        'INSERT INTO holidays (name, date, is_recurring) VALUES (?, ?, ?)'
      ).run('Festival B', '2026-10-10', 0);

      const calendar = require('./src/services/holidayCalendar');
      assert.equal(calendar.isHolidayDate('2026-10-09'), true);
      assert.equal(calendar.holidayRowsForDate('2026-10-09')[0].name, 'Founding Day');

      const dates = calendar.holidayDatesInRange('2026-10-09', '2026-10-10');
      assert.deepEqual(Array.from(dates).sort(), ['2026-10-09', '2026-10-10']);
      assert.equal(dates.size, 2);
    })().catch((error) => {
      console.error(error);
      process.exit(1);
    });
  `, dbPath);

  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('derived leave replacement rolls back as one transaction on insert failure', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-leave-atomic-'));
  const dbPath = path.join(dir, 'ams.db');

  const result = runIsolated(`
    const assert = require('node:assert/strict');
    const { initDatabase } = require('./src/config/database');

    (async () => {
      const db = await initDatabase();
      db.exec(\`
        CREATE TABLE leave_requests (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          employee_id INTEGER NOT NULL,
          leave_type TEXT NOT NULL,
          start_date TEXT NOT NULL,
          end_date TEXT NOT NULL,
          reason TEXT,
          status TEXT NOT NULL DEFAULT 'pending',
          is_sandwich INTEGER NOT NULL DEFAULT 0,
          sandwich_block_start TEXT,
          sandwich_block_end TEXT,
          auto_generated INTEGER NOT NULL DEFAULT 0
        );

        INSERT INTO leave_requests (
          employee_id, leave_type, start_date, end_date, status, auto_generated
        ) VALUES (1, 'unpaid', '2026-10-06', '2026-10-06', 'approved', 1);

        CREATE TRIGGER reject_specific_auto_leave
        BEFORE INSERT ON leave_requests
        WHEN NEW.start_date = '2026-10-07'
        BEGIN
          SELECT RAISE(ABORT, 'test insert failure');
        END;
      \`);

      const repo = require('./src/repositories/leaveRepository');
      let failed = false;
      try {
        repo.replaceAutoLeaveRows(1, '2026-10-01', '2026-10-10', [
          { leave_date: '2026-10-06', is_sandwich: false },
          { leave_date: '2026-10-07', is_sandwich: false },
        ]);
      } catch (_) {
        failed = true;
      }
      assert.equal(failed, true);

      const rows = db.prepare(
        'SELECT start_date FROM leave_requests WHERE employee_id = 1 ORDER BY start_date'
      ).all();
      assert.deepEqual(rows, [{ start_date: '2026-10-06' }]);
    })().catch((error) => {
      console.error(error);
      process.exit(1);
    });
  `, dbPath);

  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('missing hire date falls back to created date for automatic absence generation', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-missing-hire-'));
  const dbPath = path.join(dir, 'ams.db');

  const result = runIsolated(`
    const assert = require('node:assert/strict');
    const { initDatabase } = require('./src/config/database');

    (async () => {
      const db = await initDatabase();
      db.exec(\`
        CREATE TABLE employees (
          id INTEGER PRIMARY KEY,
          hire_date TEXT,
          created_at TEXT
        );
        CREATE TABLE leave_requests (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          employee_id INTEGER,
          start_date TEXT,
          end_date TEXT,
          status TEXT DEFAULT 'pending',
          auto_generated INTEGER DEFAULT 0,
          is_sandwich INTEGER DEFAULT 0
        );
        CREATE TABLE holidays (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT,
          date TEXT,
          is_recurring INTEGER DEFAULT 0
        );
        CREATE TABLE attendance_records (
          id INTEGER PRIMARY KEY,
          employee_id INTEGER,
          check_time TEXT,
          is_overtime INTEGER DEFAULT 0
        );
        CREATE TABLE attendance_day_status (
          id INTEGER PRIMARY KEY,
          employee_id INTEGER,
          date TEXT,
          status TEXT
        );
      \`);

      db.prepare(
        'INSERT INTO employees (id, hire_date, created_at) VALUES (?, ?, ?)'
      ).run(1, null, '2026-10-05 10:00:00');

      const { computeEmployeeSandwich } = require('./src/services/sandwichSync');
      const result = await computeEmployeeSandwich(1, {
        anchorStart: '2026-10-05',
        anchorEnd: '2026-10-07',
        today: '2026-10-08',
      });

      const absenceDates = result.absenceRows.map((row) => row.leave_date);
      assert.equal(absenceDates.includes('2026-10-05'), true);
      assert.equal(absenceDates.includes('2026-10-06'), true);
      assert.equal(absenceDates.includes('2026-10-07'), true);
      assert.equal(absenceDates.some((date) => date < '2026-10-05'), false);
    })().catch((error) => {
      console.error(error);
      process.exit(1);
    });
  `, dbPath);

  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  fs.rmSync(dir, { recursive: true, force: true });
});
