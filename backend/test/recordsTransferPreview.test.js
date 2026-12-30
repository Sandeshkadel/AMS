const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { generateKeyPairSync } = require('node:crypto');
process.env.AMS_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ams-transfer-preview-')), 'preview.db');

const { initDatabase, getDb } = require('../src/config/database');
const { runMigrations } = require('../src/services/migrations');
const { buildEnvelope, digest } = require('../src/services/recordsTransferEnvelope');
const { previewRecordsImport } = require('../src/services/recordsTransferPreviewService');
const { getDatabasePath } = require('../src/config/database');

const { privateKey } = generateKeyPairSync('ed25519');
const basic = {
  source: { installation_id: 'outside-installation-001', name: 'Office', timezone: 'Asia/Kathmandu' },
  scope: { from: '2026-09-01', to: '2026-09-30', employee_codes: ['X-01'] },
  data: {
    departments: [], employees: [{ code: 'X-01', first_name: 'Existing', last_name: 'Person',
      department_code: null, hire_date: null, shift_start: null, shift_end: null, is_active: 1 }],
    records: [{ uid: 'record-source-one-001', employee_code: 'X-01', check_time: '2026-09-03 09:00:00',
      check_type: 'check_in', is_overtime: 0, source: 'device', notes: null, created_at: null }],
    day_status: [], slot_selections: [], events: [], tombstones: [],
  },
  privateKey,
};
const packageFor = (overrides = {}) => buildEnvelope({ ...basic, ...overrides });

test('preview is read-only and a valid signature never marks an unknown source trusted', async () => {
  await initDatabase();
  runMigrations();
  const db = getDb();
  const employee = db.prepare("INSERT INTO employees (employee_id, first_name, last_name) VALUES ('X-01', 'Existing', 'Person')").run().lastInsertRowid;
  db.prepare("INSERT INTO attendance_records (employee_id, check_time, check_type, source) VALUES (?, '2026-09-03 09:00:00', 'check_in', 'device')").run(employee);
  const pkg = packageFor();
  const bytesBefore = fs.readFileSync(getDatabasePath());
  const preview = previewRecordsImport(pkg);
  const bytesAfter = fs.readFileSync(getDatabasePath());
  assert.equal(Buffer.compare(bytesBefore, bytesAfter), 0);
  assert.equal(preview.source_status, 'new_untrusted_source');
  assert.equal(preview.records[0].disposition, 'semantic_duplicate');
  assert.equal(preview.import_allowed, false);
  assert.equal(preview.summary.semantic_duplicate, 1);
});

test('preview blocks a same-origin UID with a changed payload', () => {
  const db = getDb();
  const pkg = packageFor();
  db.prepare("INSERT INTO records_transfer_items (source_installation_id, source_record_uid, source_payload_digest, import_package_id, disposition) VALUES (?, ?, ?, ?, 'semantic_duplicate')")
    .run(pkg.source.installation_id, pkg.data.records[0].uid, 'invalid-prior-hash', 'old-package');
  const preview = previewRecordsImport(pkg);
  assert.equal(preview.records[0].disposition, 'origin_payload_conflict');
  assert.equal(preview.summary.origin_payload_conflict, 1);
});

test('trusted source changed public key is never silently accepted', () => {
  const db = getDb();
  const first = packageFor();
  db.prepare("INSERT INTO records_transfer_trusted_sources (source_installation_id, signing_public_key, signing_fingerprint, trust_status) VALUES (?, ?, ?, 'trusted')")
    .run(first.source.installation_id, first.source.public_key, first.source.fingerprint);
  const { privateKey: otherKey } = generateKeyPairSync('ed25519');
  const changed = packageFor({ privateKey: otherKey });
  const preview = previewRecordsImport(changed);
  assert.equal(preview.source_status, 'source_key_changed');
  assert.equal(preview.import_allowed, false);
});

test('preview classifies same package identity without a database write', () => {
  const pkg = packageFor();
  const db = getDb();
  db.prepare("INSERT INTO records_transfer_packages (package_id, source_installation_id, package_digest, import_reason) VALUES (?, ?, ?, ?)").run(pkg.package_id, pkg.source.installation_id, digest(pkg), 'Old import');
  assert.equal(previewRecordsImport(pkg).package_status, 'already_imported');
});
