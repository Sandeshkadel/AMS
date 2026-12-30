const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.AMS_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ams-portable-uid-')), 'fresh.db');
const { initDatabase, getDb } = require('../src/config/database');
const { runMigrations } = require('../src/services/migrations');

test('Phase 13 migration creates stable installation ID and unique immutable punch UIDs', async () => {
  await initDatabase();
  runMigrations();
  const db = getDb();
  const beforeInstall = db.prepare('SELECT installation_id FROM records_transfer_installation').get().installation_id;
  assert.match(beforeInstall, /^[0-9a-f-]{36}$/);
  db.prepare("INSERT INTO employees (employee_id, first_name, last_name) VALUES ('PORT-01', 'Portable', 'Test')").run();
  const id = db.prepare("SELECT id FROM employees WHERE employee_id = 'PORT-01'").get().id;

  const first = db.prepare("INSERT INTO attendance_records (employee_id, check_time, check_type, source) VALUES (?, ?, 'check_in', 'device')").run(id, '2026-09-04 09:00:00').lastInsertRowid;
  const second = db.prepare("INSERT INTO attendance_records (employee_id, check_time, check_type, source) VALUES (?, ?, 'check_out', 'manual')").run(id, '2026-09-04 17:00:00').lastInsertRowid;
  const a = db.prepare('SELECT * FROM attendance_records WHERE id = ?').get(first);
  const b = db.prepare('SELECT * FROM attendance_records WHERE id = ?').get(second);
  assert.ok(a.record_uid && b.record_uid);
  assert.notEqual(a.record_uid, b.record_uid);

  runMigrations();
  assert.equal(db.prepare('SELECT installation_id FROM records_transfer_installation').get().installation_id, beforeInstall);
  assert.equal(db.prepare('SELECT record_uid FROM attendance_records WHERE id = ?').get(first).record_uid, a.record_uid);
  assert.equal(db.prepare('SELECT record_uid FROM attendance_records WHERE id = ?').get(second).record_uid, b.record_uid);
  assert.throws(() => db.prepare("UPDATE attendance_records SET record_uid = ? WHERE id = ?").run('replaced', first), /immutable/);
  assert.throws(() => db.prepare("INSERT INTO attendance_records (employee_id, check_time, check_type, source, record_uid) VALUES (?, ?, 'check_in', 'manual', ?)").run(id, '2026-09-05 09:00:00', b.record_uid), /UNIQUE/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM attendance_records').get().n, 2);
});

test('source/package/item ledgers guard replay by installation, package and record UID', () => {
  const db = getDb();
  const source = 'source-test';
  db.prepare("INSERT INTO records_transfer_packages (package_id, source_installation_id, package_digest, import_reason) VALUES (?, ?, ?, ?)").run('package-1', source, 'sha256-1', 'Authorized test');
  assert.throws(() => db.prepare("INSERT INTO records_transfer_packages (package_id, source_installation_id, package_digest, import_reason) VALUES (?, ?, ?, ?)").run('package-1', source, 'sha256-1', 'Replay'), /UNIQUE/);
  db.prepare("INSERT INTO records_transfer_items (source_installation_id, source_record_uid, source_payload_digest, import_package_id, disposition) VALUES (?, ?, ?, ?, 'semantic_duplicate')").run(source, 'origin-1', 'digest-1', 'package-1');
  assert.throws(() => db.prepare("INSERT INTO records_transfer_items (source_installation_id, source_record_uid, source_payload_digest, import_package_id, disposition) VALUES (?, ?, ?, ?, 'semantic_duplicate')").run(source, 'origin-1', 'digest-2', 'package-1'), /UNIQUE/);
});
