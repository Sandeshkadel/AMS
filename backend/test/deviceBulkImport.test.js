const test = require('node:test');
const assert = require('node:assert/strict');
const { buildBulkPreview, selectBulkRows, applyBulkRows, reconcileBulkImportedAttendance } = require('../src/services/device/deviceBulkImport');
const initSqlJs = require('sql.js');
const { validateDeviceUserPayload, sanitizeDeviceUser } = require('../src/services/device/deviceUserContract');

const users = [
  { device_user_id: '20', name: 'Asha Rai', mapping_status: 'device_only' },
  { device_user_id: '5', name: 'Bikash Lama', mapping_status: 'device_only' },
  { device_user_id: '6', name: 'Already Linked', mapping_status: 'mapped' },
  { device_user_id: '10', name: 'Conflict Person', mapping_status: 'device_only' },
];

test('bulk import previews local employee creation without modifying attendance or a physical K40 user', () => {
  const employees = [
    { employee_id: 'EMP001', device_enroll_id: '10' },
    { employee_id: 'EMP005', device_enroll_id: '70' },
  ];
  const preview = buildBulkPreview(7, users, employees);
  assert.equal(preview.total, 4);
  assert.equal(preview.eligible, 2);
  assert.equal(preview.skipped, 2);
  assert.deepEqual(preview.rows.filter((x) => x.status === 'eligible')
    .map((x) => [x.device_user_id, x.employee_id]),
    [['5', 'EMP006'], ['20', 'EMP007']]);
  assert.equal(preview.rows.find((x) => x.device_user_id === '10')
    .reasons.includes('enrollment_id_conflict'), true);
  assert.equal(preview.rows.find((x) => x.device_user_id === '6')
    .reasons.includes('already_mapped'), true);
  const selected = selectBulkRows(preview, preview.preview_token, ['5', '20']);
  assert.deepEqual(selected.map((x) => x.device_user_id), ['5', '20']);
});

test('bulk preview is stable regardless of device response order and fails on source changes', () => {
  const first = buildBulkPreview(4, users, []);
  const reversed = buildBulkPreview(4, [...users].reverse(), []);
  assert.equal(first.preview_token, reversed.preview_token);
  assert.throws(() => selectBulkRows(first, '0'.repeat(64), ['5']),
    (error) => error.code === 'BULK_PREVIEW_CHANGED');
  const changed = buildBulkPreview(4,
    users.map((u) => u.device_user_id === '5' ? { ...u, name: 'Different person' } : u), []);
  assert.notEqual(first.preview_token, changed.preview_token);
  assert.throws(() => selectBulkRows(changed, first.preview_token, ['5']),
    (error) => error.code === 'BULK_PREVIEW_CHANGED');
});

test('bulk selection prevents importing mapped users, duplicates and invented device identities', () => {
  const preview = buildBulkPreview(7, users, []);
  assert.throws(() => selectBulkRows(preview, preview.preview_token, ['6']),
    (error) => error.code === 'BULK_IMPORT_CONFLICT');
  assert.throws(() => selectBulkRows(preview, preview.preview_token, ['5', '5']),
    (error) => error.code === 'INVALID_BULK_SELECTION');
  assert.throws(() => selectBulkRows(preview, preview.preview_token, ['999']),
    (error) => error.code === 'BULK_IMPORT_CONFLICT');
  assert.throws(() => selectBulkRows(preview, preview.preview_token, []),
    (error) => error.code === 'INVALID_BULK_SELECTION');
});

test('bulk K40 import limits physical user count and skips conflicting enrollment IDs', () => {
  assert.throws(() => buildBulkPreview(7, Array.from({ length: 501 }, (_, i) => ({
    device_user_id: String(i + 1), name: 'Person', mapping_status: 'device_only',
  })), []), (error) => error.code === 'BULK_IMPORT_LIMIT');
  const preview = buildBulkPreview(7, [
    { device_user_id: '1', name: 'One', mapping_status: 'device_only' },
    { device_user_id: '1', name: 'Copy', mapping_status: 'device_only' },
    { device_user_id: '0', name: 'Invalid', mapping_status: 'device_only' },
  ], []);
  assert.equal(preview.eligible, 0);
  assert.equal(preview.skipped, 3);
});

test('write-only device PIN validation accepts numeric updates but never sends password in a device user DTO', () => {
  const valid = validateDeviceUserPayload({ new_password: '001234' }, { partial: true });
  assert.equal(valid.valid, true);
  assert.equal(valid.value.new_password, '001234');
  assert.equal(validateDeviceUserPayload({ new_password: 'abc123' }, { partial: true }).valid, false);
  assert.equal(validateDeviceUserPayload({ new_password: '123456789' }, { partial: true }).valid, false);
  const untouched = validateDeviceUserPayload({ new_password: '' }, { partial: true });
  assert.equal(untouched.valid, true);
  assert.equal('new_password' in untouched.value, false);
  const dto = sanitizeDeviceUser({
    userId: 1, uid: 1, name: 'User', role: 0, cardno: 0, password: 'secret',
  });
  assert.equal('password' in dto, false);
  assert.equal('new_password' in dto, false);
});

test('bulk user import commits employee rows and mappings atomically without changing attendance', async () => {
  const SQL = await initSqlJs();
  const raw = new SQL.Database();
  const db = {
    exec(sql) { raw.run(sql); },
    prepare(sql) {
      return {
        run(...params) {
          raw.run(sql, params);
          return { lastInsertRowid: raw.exec('SELECT last_insert_rowid()')[0].values[0][0] };
        },
      };
    },
  };
  raw.run('CREATE TABLE employees (id INTEGER PRIMARY KEY, employee_id TEXT UNIQUE, first_name TEXT, last_name TEXT, device_enroll_id TEXT, device_display_name TEXT, is_active INTEGER)');
  raw.run('CREATE TABLE device_user_mapping (device_id INTEGER, employee_id INTEGER, device_user_id TEXT, device_user_name TEXT, direction INTEGER, sync_status TEXT, UNIQUE(device_id, device_user_id))');
  raw.run('CREATE TABLE attendance_records (id INTEGER PRIMARY KEY, check_time TEXT)');
  raw.run("INSERT INTO attendance_records (id, check_time) VALUES (12, '2026-10-12 09:00:00')");
  const preview = buildBulkPreview(7, users, []);
  const selection = selectBulkRows(preview, preview.preview_token, ['5', '20']);
  assert.equal(applyBulkRows(db, 7, selection).length, 2);
  assert.equal(raw.exec('SELECT COUNT(*) FROM employees')[0].values[0][0], 2);
  assert.equal(raw.exec('SELECT COUNT(*) FROM device_user_mapping')[0].values[0][0], 2);
  assert.equal(raw.exec('SELECT COUNT(*) FROM attendance_records')[0].values[0][0], 1);

  // Duplicate employee code is rejected by SQLite and rolls back the whole next batch.
  const other = [{ ...selection[0], device_user_id: '33', employee_id: 'EMP001' },
    { ...selection[1], device_user_id: '34', employee_id: 'EMP099' }];
  assert.throws(() => applyBulkRows(db, 7, other));
  assert.equal(raw.exec('SELECT COUNT(*) FROM employees')[0].values[0][0], 2);
  assert.equal(raw.exec('SELECT COUNT(*) FROM device_user_mapping')[0].values[0][0], 2);
  assert.equal(raw.exec('SELECT COUNT(*) FROM attendance_records')[0].values[0][0], 1);
});

test('bulk import reconciles staged unmatched attendance for every new mapping and returns employee diagnostics', async () => {
  const rows = [
    { device_user_id: '5', employee_id: 'EMP006', employee_name: 'Bikash Lama' },
    { device_user_id: '20', employee_id: 'EMP007', employee_name: 'Asha Rai' },
  ];
  const processed = [];
  const totals = await reconcileBulkImportedAttendance(rows, async (id) => {
    processed.push(id);
    if (id === '5') return { retried: 2, imported: 2, duplicate: 0, unmatched: 0, errors: 0 };
    return { retried: 3, imported: 1, duplicate: 1, unmatched: 1, errors: 0 };
  });
  assert.deepEqual(processed, ['5', '20']);
  assert.deepEqual(totals, { retried: 5, imported: 3, duplicate: 1, unmatched: 1, errors: 0 });
  assert.equal(rows[0].attendance_reconciliation.imported, 2);
  assert.equal(rows[1].attendance_reconciliation.imported, 1);
});

test('a failed reconciliation is returned as a warning without reversing successfully imported identities', async () => {
  const rows = [{ device_user_id: '5', employee_id: 'EMP006' },
    { device_user_id: '20', employee_id: 'EMP007' }];
  const totals = await reconcileBulkImportedAttendance(rows, async (id) => {
    if (id === '5') throw new Error('Unparseable staged record');
    return { retried: 4, imported: 3, errors: 1 };
  });
  assert.deepEqual(totals, { retried: 4, imported: 3, duplicate: 0, unmatched: 0, errors: 2 });
  assert.equal(rows[0].attendance_reconciliation.warning, 'Unparseable staged record');
  assert.equal(rows[1].attendance_reconciliation.imported, 3);
});

test('backend bulk workflow calls local staged evidence recovery, not device history download', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const source = fs.readFileSync(path.join(__dirname, '../src/services/device/deviceUserService.js'), 'utf8');
  assert.match(source, /reconcileBulkImportedAttendance\(/);
  assert.match(source, /reconcileMappedAttendance\(deviceId, userId\)/);
  const start = source.indexOf('async function bulkImportUsers(');
  const end = source.indexOf('module.exports =', start);
  const workflow = source.slice(start, end);
  assert.doesNotMatch(workflow, /pullAttendanceLogsFresh|pullLogsFromDevice|deleteDeviceUser/);
});
