const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const initSqlJs = require('sql.js');
const { commitDeviceUserImport } = require('../src/services/device/deviceUserImportCommit');

async function fixture() {
  const SQL = await initSqlJs();
  const raw = new SQL.Database();
  raw.run('PRAGMA foreign_keys = ON');
  raw.exec(`CREATE TABLE employees (
    id INTEGER PRIMARY KEY, employee_id TEXT NOT NULL UNIQUE,
    first_name TEXT, last_name TEXT, device_enroll_id TEXT,
    device_display_name TEXT, is_active INTEGER);
  CREATE TABLE device_user_mapping (
    id INTEGER PRIMARY KEY, device_id INTEGER, employee_id INTEGER NOT NULL,
    device_user_id TEXT, device_user_name TEXT, direction INTEGER,
    sync_status TEXT, UNIQUE(device_id, device_user_id),
    FOREIGN KEY (employee_id) REFERENCES employees(id));
  CREATE TABLE attendance_records (
    id INTEGER PRIMARY KEY, employee_id INTEGER NOT NULL, check_time TEXT,
    FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE);
  INSERT INTO employees (id, employee_id, first_name, last_name)
    VALUES (1, 'EXISTING', 'Existing', 'Employee');
  INSERT INTO attendance_records (id, employee_id, check_time)
    VALUES (77, 1, '2026-10-13 09:00:00');
  INSERT INTO device_user_mapping
    (device_id, employee_id, device_user_id) VALUES (7, 1, '9');`);

  const database = {
    exec(sql) { raw.run(sql); },
    prepare(sql) {
      return {
        run(...params) {
          raw.run(sql, params);
          return {
            changes: raw.getRowsModified(),
            lastInsertRowid: raw.exec('SELECT last_insert_rowid()')[0].values[0][0],
          };
        },
      };
    },
  };
  const count = (sql) => raw.exec(sql)[0].values[0][0];
  return { raw, database, count };
}

test('mapping conflict rolls back just the uncommitted new employee; existing identities and history remain', async () => {
  const { raw, database, count } = await fixture();
  try {
    assert.throws(() => commitDeviceUserImport(database, {
      deviceId: 7, deviceUserId: '9', employeeCode: 'NEW001',
      firstName: 'New', lastName: 'Person', deviceName: 'New Person',
    }), /UNIQUE constraint failed/);

    assert.equal(count('SELECT COUNT(*) FROM employees'), 1);
    assert.equal(count("SELECT COUNT(*) FROM employees WHERE employee_id = 'EXISTING'"), 1);
    assert.equal(count('SELECT COUNT(*) FROM attendance_records WHERE id = 77 AND employee_id = 1'), 1);
    assert.equal(count("SELECT COUNT(*) FROM device_user_mapping WHERE device_id = 7 AND device_user_id = '9'"), 1);
    assert.equal(count("SELECT COUNT(*) FROM employees WHERE employee_id = 'NEW001'"), 0);
  } finally {
    raw.close();
  }
});

test('successful import commits employee and mapping together and preserves other records', async () => {
  const { raw, database, count } = await fixture();
  try {
    const id = commitDeviceUserImport(database, {
      deviceId: 7, deviceUserId: '11', employeeCode: 'NEW002',
      firstName: 'Asha', lastName: 'Rai', deviceName: 'Asha Rai',
    });
    assert.ok(id > 1);
    assert.equal(count("SELECT COUNT(*) FROM employees WHERE employee_id = 'NEW002'"), 1);
    assert.equal(count(`SELECT COUNT(*) FROM device_user_mapping
      WHERE device_id = 7 AND device_user_id = '11' AND employee_id = ${id}`), 1);
    assert.equal(count('SELECT COUNT(*) FROM attendance_records WHERE id = 77'), 1);
  } finally {
    raw.close();
  }
});

test('single-user import never issues a compensating employee deletion', () => {
  const service = fs.readFileSync(path.join(__dirname,
    '../src/services/device/deviceUserService.js'), 'utf8');
  const commit = fs.readFileSync(path.join(__dirname,
    '../src/services/device/deviceUserImportCommit.js'), 'utf8');
  assert.match(service, /commitDeviceUserImport\(db\(\),/);
  assert.doesNotMatch(service, /DELETE\s+FROM\s+employees/i);
  assert.doesNotMatch(commit, /prepare\(\s*['"` ]*DELETE\s+FROM\s+employees/i);
});
