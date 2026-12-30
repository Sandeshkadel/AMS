const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-changes-'));
process.env.AMS_DB_PATH = path.join(directory, 'history-test.db');

const { initDatabase, getDb } = require('../src/config/database');
const { runMigrations } = require('../src/services/migrations');
const change = require('../src/repositories/attendanceChangeRepository');

test('Phase 12 ledger migrates legacy audit without rewriting evidence or duplicating events', async () => {
  await initDatabase();
  runMigrations();
  const db = getDb();
  db.prepare("INSERT INTO departments (name, code) VALUES ('History Testing', 'HST')").run();
  const employee = db.prepare("INSERT INTO employees (employee_id, first_name, last_name) VALUES ('HT-001', 'Test', 'Employee')").run().lastInsertRowid;
  const record = db.prepare("INSERT INTO attendance_records (employee_id, check_time, check_type, source) VALUES (?, ?, 'check_in', 'manual')").run(employee, '2026-10-09 09:00:00').lastInsertRowid;
  const oldAudit = db.prepare(`
    INSERT INTO attendance_audit_log (attendance_record_id, employee_id, action, reason, before_json, after_json,
      actor_user_id, actor_username, actor_session_id, created_at)
    VALUES (?, ?, 'update', 'Legacy correction',
      ?, ?, 4, 'legacy_operator', 7, '2026-10-09 10:00:00')
  `).run(record, employee,
    JSON.stringify({ check_time: '2026-10-09 09:00:00' }),
    JSON.stringify({ check_time: '2026-10-10 09:00:00' })).lastInsertRowid;

  assert.equal(change.backfillLegacyAudit(), 1);
  assert.equal(change.backfillLegacyAudit(), 0);
  runMigrations();
  const result = change.listByRecord(record);
  assert.equal(result.pagination.total, 1);
  assert.equal(result.events[0].event_uid, `legacy-audit:${oldAudit}`);
  assert.equal(result.events[0].actor.username, 'legacy_operator');
  assert.equal(change.listByEmployeeDate(employee, '2026-10-09').pagination.total, 1);
  assert.equal(change.listByEmployeeDate(employee, '2026-10-10').pagination.total, 1);

  assert.throws(() => db.prepare('DELETE FROM attendance_audit_log WHERE id = ?').run(oldAudit), /immutable/);
  assert.throws(() => db.prepare('UPDATE attendance_change_events SET action = ? WHERE id = ?').run('forged', result.events[0].id), /immutable/);
  assert.throws(() => db.prepare('DELETE FROM attendance_change_events WHERE id = ?').run(result.events[0].id), /immutable/);
});

test('Phase 12 rows accept only bounded history queries and preserve imported provenance as metadata', () => {
  const db = getDb();
  const employee = db.prepare("SELECT id FROM employees WHERE employee_id = 'HT-001'").get().id;
  const record = db.prepare("SELECT id FROM attendance_records WHERE employee_id = ?").get(employee).id;
  db.exec('BEGIN');
  try {
    change.appendEvent({
      entityType: 'attendance_record', entityKey: `record:${record}`,
      employeeId: employee, recordId: record, action: 'create',
      reason: 'Operator added missing attendance',
      after: { date: '2026-10-11', source: 'manual' },
      metadata: { sourceActor: { userId: 999, username: 'outside' } },
      actor: { userId: 2, username: 'destination', sessionId: 42 },
    });
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  const row = change.listByEmployeeDate(employee, '2026-10-11').events[0];
  assert.equal(row.actor.user_id, 2);
  assert.equal(row.actor.username, 'destination');
  assert.equal(row.metadata.sourceActor.userId, 999);
  assert.throws(() => change.listByRecord(record, { limit: 101 }), /limit/);
  assert.throws(() => change.listByRecord(record, { page: -1 }), /limit/);
  assert.throws(() => change.listByEmployeeDate(employee, '2026-02-30'), /calendar/);
});


test('new-style audit rows and ledger events commit together with a single stable legacy UID', () => {
  const db = getDb();
  const audit = require('../src/repositories/attendanceAuditRepository');
  const employeeId = db.prepare("SELECT id FROM employees WHERE employee_id = 'HT-001'").get().id;
  const record = db.prepare('SELECT * FROM attendance_records WHERE employee_id = ?').get(employeeId);
  db.exec('BEGIN');
  let id;
  try {
    id = audit.recordMutation({
      attendance_record_id: record.id, employee_id: employeeId, action: 'update',
      reason: 'Validated time correction',
      before: record, after: { ...record, check_time: '2026-10-09 09:05:00' },
      metadata: { source: 'attendance-api' },
      actor: { userId: 7, username: 'operator', sessionId: 12 },
    }).lastInsertRowid;
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  const history = change.listByRecord(record.id);
  assert.equal(history.events.some(event => event.event_uid === `legacy-audit:${id}`), true);
  assert.equal(history.events.find(event => event.event_uid === `legacy-audit:${id}`).actor.username, 'operator');
  assert.equal(change.backfillLegacyAudit(), 0);
});

test('a failed history append rolls back a punch creation, including after a valid insert', () => {
  const db = getDb();
  const repo = require('../src/repositories/attendanceRepository');
  const employeeId = db.prepare("SELECT id FROM employees WHERE employee_id = 'HT-001'").get().id;
  const target = '2026-10-11 11:11:11';

  assert.throws(() => {
    db.exec('BEGIN');
    try {
      repo.create({ employee_id: employeeId, check_time: target, check_type: 'check_in' });
      change.appendEvent({
        entityType: 'attendance_record', entityKey: 'record:missing',
        employeeId, action: 'create', reason: '', after: { check_time: target },
      });
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }, /reason is required/i);

  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM attendance_records WHERE check_time = ?').get(target).total, 0);
});

test('bulk insert callback errors roll back every newly inserted punch', () => {
  const db = getDb();
  const repo = require('../src/repositories/attendanceRepository');
  const employeeId = db.prepare("SELECT id FROM employees WHERE employee_id = 'HT-001'").get().id;
  const rows = [
    [employeeId, '2026-10-11 08:01:00', 'check_in', 0],
    [employeeId, '2026-10-11 17:01:00', 'check_out', 0],
  ];
  let called = 0;
  assert.throws(() => repo.bulkInsertManual(rows, null, () => {
    called++;
    if (called === 2) throw new Error('simulated ledger append failure');
  }), /ledger append failure/);
  assert.equal(db.prepare("SELECT COUNT(*) AS total FROM attendance_records WHERE check_time IN ('2026-10-11 08:01:00', '2026-10-11 17:01:00')").get().total, 0);
});


test('pre-Phase-12 database fixture upgrades old audit schema without deleting history', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-old-history-'));
  const fixturePath = path.join(dir, 'legacy.db');
  const script = `
    const assert = require('node:assert/strict');
    const { initDatabase, getDb } = require('./src/config/database');
    const { runMigrations } = require('./src/services/migrations');
    const change = require('./src/repositories/attendanceChangeRepository');
    (async () => {
      const db = await initDatabase();
      db.exec("CREATE TABLE attendance_audit_log (id INTEGER PRIMARY KEY, attendance_record_id INTEGER, employee_id INTEGER, action TEXT, reason TEXT, before_json TEXT, after_json TEXT, metadata_json TEXT, created_at TEXT)");
      db.prepare("INSERT INTO attendance_audit_log (id, attendance_record_id, employee_id, action, reason, before_json, created_at) VALUES (5, 19, 3, 'delete', 'Old removal', ?, '2026-10-05 11:00:00')").run(JSON.stringify({ check_time: '2026-10-04 09:00:00' }));
      runMigrations();
      assert.equal(change.listByRecord(19).pagination.total, 1);
      assert.equal(change.listByEmployeeDate(3, '2026-10-04').events[0].event_uid, 'legacy-audit:5');
      runMigrations();
      assert.equal(change.listByRecord(19).pagination.total, 1);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM attendance_audit_log').get().n, 1);
      assert.throws(() => db.prepare('DELETE FROM attendance_audit_log').run(), /immutable/);
    })().catch(e => { console.error(e); process.exitCode = 1; });
  `;
  const run = spawnSync(process.execPath, ['-e', script], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, AMS_DB_PATH: fixturePath, NODE_ENV: 'test' },
    encoding: 'utf8',
    timeout: 20000,
  });
  assert.equal(run.status, 0, [run.stdout, run.stderr].join('\n'));
});
