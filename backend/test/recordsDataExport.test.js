const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-records-export-'));
process.env.AMS_DB_PATH = path.join(dataDir, 'records.db');

const { initDatabase, getDb } = require('../src/config/database');
const { runMigrations } = require('../src/services/migrations');
const { createRecordsExport, normalizeScope } = require('../src/services/recordsDataExportService');
const { verifyEnvelope } = require('../src/services/recordsTransferEnvelope');
const { keyLocation } = require('../src/services/recordsSigningIdentity');

test('signed package excludes local identifiers/secrets but preserves portable punch and slot references', async () => {
  await initDatabase();
  runMigrations();
  const db = getDb();
  const dept = db.prepare("INSERT INTO departments (code, name) VALUES ('LAB', 'Laboratory')").run().lastInsertRowid;
  const emp = db.prepare(
    "INSERT INTO employees (employee_id, first_name, last_name, department_id, email, phone, device_enroll_id) VALUES ('X-01', 'Lab', 'Person', ?, 'private@example.com', 'secret-phone', '733')"
  ).run(dept).lastInsertRowid;
  const r1 = db.prepare("INSERT INTO attendance_records (employee_id, check_time, check_type, source, device_ip) VALUES (?, ?, 'check_in', 'device', '192.168.1.42')").run(emp, '2026-09-03 09:00:00').lastInsertRowid;
  const r2 = db.prepare("INSERT INTO attendance_records (employee_id, check_time, check_type, source) VALUES (?, ?, 'check_out', 'manual')").run(emp, '2026-09-03 17:00:00').lastInsertRowid;
  db.prepare("INSERT INTO attendance_slot_selections (employee_id, date, check_in_record_id, out1_record_id) VALUES (?, '2026-09-03', ?, ?)").run(emp, r1, r2);
  db.prepare("INSERT INTO attendance_day_status (employee_id, date, status, note) VALUES (?, '2026-09-03', 'official_duty', 'Office trip')").run(emp);

  const pkg = createRecordsExport({ from: '2026-09-01', to: '2026-09-30' });
  assert.equal(verifyEnvelope(pkg).valid, true);
  assert.equal(pkg.data.records.length, 2);
  assert.equal(pkg.data.employees.length, 1);
  assert.equal(pkg.data.day_status.length, 1);
  const byUid = new Map(pkg.data.records.map((r) => [r.uid, r]));
  assert.equal(byUid.get(pkg.data.slot_selections[0].check_in).check_type, 'check_in');
  assert.equal(byUid.get(pkg.data.slot_selections[0].out1).check_type, 'check_out');
  assert.equal(fs.existsSync(keyLocation()), true);
  const serialized = JSON.stringify(pkg);
  for (const secret of ['private@example.com', 'secret-phone', '192.168.1.42', 'PRIVATE KEY', 'device_enroll_id', 'password_hash', 'session_id']) {
    assert.equal(serialized.includes(secret), false, 'Sensitive or local-only data escaped: ' + secret);
  }
  const second = createRecordsExport({ from: '2026-09-01', to: '2026-09-30' });
  assert.equal(second.source.installation_id, pkg.source.installation_id);
  assert.equal(second.source.public_key, pkg.source.public_key);
  assert.notEqual(second.package_id, pkg.package_id);
});

test('signing identity does not regenerate a missing key or authorize impersonation', () => {
  const before = getDb().prepare('SELECT * FROM records_transfer_installation').get();
  const pem = fs.readFileSync(keyLocation(), 'utf8');
  fs.unlinkSync(keyLocation());
  assert.throws(() => createRecordsExport({ from: '2026-09-01', to: '2026-09-30' }), /signing key is missing/);
  assert.equal(getDb().prepare('SELECT * FROM records_transfer_installation').get().signing_public_key, before.signing_public_key);
  fs.writeFileSync(keyLocation(), pem, { flag: 'wx', mode: 0o600 });
  assert.equal(verifyEnvelope(createRecordsExport({ from: '2026-09-01', to: '2026-09-30' })).valid, true);
});

test('export date bounds reject impossible or broad ranges', () => {
  assert.throws(() => normalizeScope({ from: '2026-02-30', to: '2026-03-01' }), /Invalid calendar/);
  assert.throws(() => normalizeScope({ from: '2026-03-01', to: '2026-02-01' }), /1-93 days/);
  assert.throws(() => normalizeScope({ from: '2026-01-01', to: '2026-10-01' }), /1-93 days/);
});
