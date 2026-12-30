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

test('legacy employee DELETE is refused while employee, mapping, and attendance evidence survive', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-archive-'));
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
          department_id INTEGER,
          is_active INTEGER NOT NULL DEFAULT 1,
          archived_at TEXT,
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now'))
        );
        CREATE TABLE device_user_mapping (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          employee_id INTEGER,
          device_user_name TEXT
        );
        CREATE TABLE attendance_records (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          employee_id INTEGER NOT NULL,
          check_time TEXT NOT NULL,
          check_type TEXT NOT NULL,
          FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
        );
      \`);

      db.prepare(
        "INSERT INTO employees (employee_id, first_name, last_name) VALUES (?, ?, ?)"
      ).run('EMP-001', 'Test', 'Employee');
      db.prepare(
        "INSERT INTO attendance_records (employee_id, check_time, check_type) VALUES (?, ?, ?)"
      ).run(1, '2026-10-08 09:00:00', 'check_in');
      db.prepare("INSERT INTO device_user_mapping (employee_id, device_user_name) VALUES (?, ?)")
        .run(1, 'Test Employee');

      // The old Archive/Delete workflow is intentionally gone. Invoke the
      // actual registered DELETE handler without launching a web server or
      // touching a physical device.
      const employeeRepository = require('./src/repositories/employeeRepository');
      const employeesRouter = require('./src/routes/employees');
      const route = employeesRouter.stack.find((layer) =>
        layer.route?.path === '/employees/:id' && layer.route.methods.delete
      );
      assert.ok(route, 'Older clients must receive an explicit safe refusal');
      const handler = route.route.stack.find((layer) => layer.method === 'delete')?.handle;
      assert.equal(typeof handler, 'function');

      const response = {
        statusCode: 200,
        body: null,
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; },
      };
      handler({ params: { id: '1' } }, response);
      assert.equal(response.statusCode, 405);
      assert.equal(response.body.code, 'EMPLOYEE_DELETE_REMOVED');
      assert.equal(typeof employeeRepository.remove, 'undefined');

      const employee = db.prepare(
        'SELECT id, is_active, archived_at FROM employees WHERE id = ?'
      ).get(1);
      const attendance = db.prepare(
        'SELECT COUNT(*) AS count FROM attendance_records WHERE employee_id = ?'
      ).get(1);
      const visible = employeeRepository.list();
      const mapping = db.prepare('SELECT COUNT(*) AS count FROM device_user_mapping WHERE employee_id = ?').get(1);

      assert.equal(employee.id, 1);
      assert.equal(mapping.count, 1);
      assert.equal(employee.is_active, 1);
      assert.equal(employee.archived_at, null);
      assert.equal(attendance.count, 1);
      assert.equal(visible.length, 1);
    })().catch((error) => {
      console.error(error);
      process.exit(1);
    });
  `, dbPath);

  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('raw device-event staging is stable across repeated full-history pulls', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-device-events-'));
  const dbPath = path.join(dir, 'ams.db');

  const result = runIsolated(`
    const assert = require('node:assert/strict');
    const { initDatabase } = require('./src/config/database');
    (async () => {
      const db = await initDatabase();
      db.exec(\`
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
      \`);

      const events = require('./src/repositories/deviceEventRepository');
      const record = {
        enrollId: '17',
        deviceRecordId: 404,
        inOutMode: 0,
        verifyMode: 1,
        checkTime: '2026-10-08T09:01:02.000Z',
        checkType: 'check_in',
        isOvertime: 0,
      };
      const device = { id: 3, name: 'K40', ip_address: '192.168.1.20' };
      const normalized = '2026-10-08 14:46:02';

      const first = events.stage(record, device, normalized);
      events.markStatus(first.ingest_key, 'unmatched', {
        errorMessage: 'No mapping yet',
      });
      const second = events.stage(record, device, normalized);

      const rows = db.prepare('SELECT * FROM raw_device_events').all();
      assert.equal(first.ingest_key, second.ingest_key);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].seen_count, 2);
      assert.equal(rows[0].ingest_status, 'unmatched');
      assert.equal(second.is_new, false);
    })().catch((error) => {
      console.error(error);
      process.exit(1);
    });
  `, dbPath);

  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('device ingest keys do not treat a reused terminal UID at a different time as the same event', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-ingest-key-'));
  const dbPath = path.join(dir, 'ams.db');

  const result = runIsolated(`
    const assert = require('node:assert/strict');
    const events = require('./src/repositories/deviceEventRepository');
    const device = { id: 3 };
    const base = {
      enrollId: '17',
      deviceRecordId: 404,
      inOutMode: 0,
      verifyMode: 1,
      checkType: 'check_in',
      isOvertime: 0,
    };

    const first = events.createIngestKey(
      { ...base, checkTime: '2026-10-08T09:01:02.000Z' },
      device,
      '2026-10-08 14:46:02'
    );
    const replay = events.createIngestKey(
      { ...base, checkTime: '2026-10-08T09:01:02.000Z' },
      device,
      '2026-10-08 14:46:02'
    );
    const reusedUid = events.createIngestKey(
      { ...base, checkTime: '2026-10-09T09:01:02.000Z' },
      device,
      '2026-10-09 14:46:02'
    );

    assert.equal(first, replay);
    assert.notEqual(first, reusedUid);
  `, dbPath);

  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('sql.js persistence keeps a recoverable previous database image', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-persistence-'));
  const dbPath = path.join(dir, 'ams.db');

  const first = runIsolated(`
    const { initDatabase, saveDatabase } = require('./src/config/database');
    (async () => {
      const db = await initDatabase();
      db.exec('CREATE TABLE durable_test (id INTEGER PRIMARY KEY, value TEXT)');
      db.prepare('INSERT INTO durable_test (id, value) VALUES (?, ?)').run(1, 'first');
      saveDatabase();
      db.prepare('INSERT INTO durable_test (id, value) VALUES (?, ?)').run(2, 'second');
      saveDatabase();
    })().catch((error) => {
      console.error(error);
      process.exit(1);
    });
  `, dbPath);

  assert.equal(first.error, undefined);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(fs.existsSync(dbPath), true);
  assert.equal(fs.existsSync(dbPath + '.bak'), true);

  fs.rmSync(dbPath, { force: true });

  const recovered = runIsolated(`
    const assert = require('node:assert/strict');
    const { initDatabase } = require('./src/config/database');
    (async () => {
      const db = await initDatabase();
      const rows = db.prepare('SELECT * FROM durable_test ORDER BY id').all();
      assert.deepEqual(rows, [{ id: 1, value: 'first' }]);
    })().catch((error) => {
      console.error(error);
      process.exit(1);
    });
  `, dbPath);

  assert.equal(recovered.error, undefined);
  assert.equal(recovered.status, 0, recovered.stderr);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('interrupted temporary image blocks startup and preserves all recovery evidence', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-interrupted-save-'));
  const dbPath = path.join(dir, 'ams.db');
  try {
    const seeded = runIsolated(`
      const { initDatabase } = require('./src/config/database');
      (async () => {
        const db = await initDatabase();
        db.exec('CREATE TABLE example (value INTEGER)');
        db.prepare('INSERT INTO example VALUES (?)').run(1);
      })().catch(error => { console.error(error); process.exitCode = 1; });
    `, dbPath);
    assert.equal(seeded.status, 0, seeded.stderr);
    const before = fs.readFileSync(dbPath);
    const backup = fs.readFileSync(dbPath + '.bak');
    const temp = Buffer.from('injected incomplete write');
    fs.writeFileSync(dbPath + '.tmp', temp, { flag: 'wx' });
    const start = () => runIsolated(`
      require('./src/config/database').initDatabase().catch(error => {
        console.error(error.message); process.exitCode = 1;
      });
    `, dbPath);
    const blocked = start();
    assert.equal(blocked.status, 1, blocked.stderr);
    assert.match(blocked.stderr, /interrupted temporary database exists/);
    assert.deepEqual(fs.readFileSync(dbPath), before);
    assert.deepEqual(fs.readFileSync(dbPath + '.bak'), backup);
    assert.deepEqual(fs.readFileSync(dbPath + '.tmp'), temp);
    fs.renameSync(dbPath, dbPath + '.primary-test');
    const blockedWithoutPrimary = start();
    assert.equal(blockedWithoutPrimary.status, 1, blockedWithoutPrimary.stderr);
    assert.equal(fs.existsSync(dbPath), false);
    assert.deepEqual(fs.readFileSync(dbPath + '.bak'), backup);
    assert.deepEqual(fs.readFileSync(dbPath + '.tmp'), temp);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
