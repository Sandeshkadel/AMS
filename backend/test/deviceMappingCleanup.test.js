const test = require('node:test');
const assert = require('node:assert/strict');
const initSqlJs = require('sql.js');
const { unlinkMappingRecord } = require('../src/services/device/deviceMappingCleanup');
const { buildBulkPreview } = require('../src/services/device/deviceBulkImport');

async function setup() {
  const SQL = await initSqlJs();
  const raw = new SQL.Database();
  raw.exec(`CREATE TABLE employees (
    id INTEGER PRIMARY KEY, employee_id TEXT, device_enroll_id TEXT,
    first_name TEXT, last_name TEXT, updated_at TEXT);
  CREATE TABLE device_user_mapping (
    id INTEGER PRIMARY KEY, device_id INTEGER, employee_id INTEGER,
    device_user_id TEXT, device_user_name TEXT);
  CREATE TABLE attendance_records (
    id INTEGER PRIMARY KEY, employee_id INTEGER, check_time TEXT);
  INSERT INTO employees(id, employee_id, device_enroll_id, first_name, last_name)
    VALUES (1, 'EMP001', '25', 'Asha', 'Rai'), (2, 'EMP002', '99', 'Other', 'User');
  INSERT INTO device_user_mapping(id, device_id, employee_id, device_user_id)
    VALUES (10, 7, 1, '25'), (11, 8, 2, '99');
  INSERT INTO attendance_records(id, employee_id, check_time)
    VALUES (77, 1, '2026-10-13 09:00:00');`);
  const db = {
    exec(sql) { raw.run(sql); },
    prepare(sql) {
      return {
        get(...params) {
          const stmt = raw.prepare(sql);
          try {
            stmt.bind(params);
            return stmt.step() ? stmt.getAsObject() : undefined;
          } finally { stmt.free(); }
        },
        run(...params) {
          raw.run(sql, params);
          return { changes: raw.getRowsModified() };
        },
      };
    },
  };
  return { db, raw };
}

test('unmapping releases stale enroll ID and leaves original employee and attendance history intact', async () => {
  const { db, raw } = await setup();
  const mapping = db.prepare('SELECT * FROM device_user_mapping WHERE id = 10').get();
  assert.deepEqual(unlinkMappingRecord(db, mapping), {
    removed: true, enrollment_cleared: true,
  });
  assert.equal(db.prepare('SELECT id FROM device_user_mapping WHERE id = 10').get(), undefined);
  assert.equal(db.prepare('SELECT device_enroll_id FROM employees WHERE id = 1').get().device_enroll_id, null);
  assert.equal(db.prepare('SELECT employee_id FROM employees WHERE id = 1').get().employee_id, 'EMP001');
  assert.equal(db.prepare('SELECT employee_id FROM attendance_records WHERE id = 77').get().employee_id, 1);
  const candidate = buildBulkPreview(7, [
    { device_user_id: '25', name: 'Asha Rai', mapping_status: 'device_only' },
  ], [{ employee_id: 'EMP001', device_enroll_id: null }]);
  assert.equal(candidate.eligible, 1, 'No stale legacy enroll ID blocks safe import');
  raw.close();
});

test('another active mapping with same employee and enroll ID preserves legacy reference', async () => {
  const { db, raw } = await setup();
  raw.run("INSERT INTO device_user_mapping(id, device_id, employee_id, device_user_id) VALUES (12, 9, 1, '25')");
  const mapping = db.prepare('SELECT * FROM device_user_mapping WHERE id = 10').get();
  assert.deepEqual(unlinkMappingRecord(db, mapping), { removed: true, enrollment_cleared: false });
  assert.equal(db.prepare('SELECT device_enroll_id FROM employees WHERE id = 1').get().device_enroll_id, '25');
  assert.equal(db.prepare('SELECT id FROM device_user_mapping WHERE id = 12').get().id, 12);
  raw.close();
});

test('unmapping must not erase unrelated manually set enrollment IDs', async () => {
  const { db, raw } = await setup();
  raw.run("UPDATE employees SET device_enroll_id = '50' WHERE id = 1");
  const mapping = db.prepare('SELECT * FROM device_user_mapping WHERE id = 10').get();
  assert.equal(unlinkMappingRecord(db, mapping).enrollment_cleared, false);
  assert.equal(db.prepare('SELECT device_enroll_id FROM employees WHERE id = 1').get().device_enroll_id, '50');
  raw.close();
});

test('unmapping rollback preserves mapping when employee cleanup query fails', async () => {
  const { db, raw } = await setup();
  const mapping = db.prepare('SELECT * FROM device_user_mapping WHERE id = 10').get();
  const wrapped = {
    exec: db.exec,
    prepare(sql) {
      if (sql.startsWith('SELECT device_enroll_id')) throw new Error('Injected read failure');
      return db.prepare(sql);
    },
  };
  assert.throws(() => unlinkMappingRecord(wrapped, mapping), /Injected read failure/);
  assert.equal(db.prepare('SELECT id FROM device_user_mapping WHERE id = 10').get().id, 10);
  raw.close();
});
