const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { generateKeyPairSync } = require('node:crypto');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-cross-install-'));
const sourcePath = path.join(root, 'source', 'ams.db');
const destinationPath = path.join(root, 'destination', 'ams.db');
const packagePath = path.join(root, 'records-package.json');
fs.mkdirSync(path.dirname(sourcePath), { recursive: true });
fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
process.env.AMS_DB_PATH = destinationPath;
process.env.NODE_ENV = 'test';

const { initDatabase, getDb, getDatabasePath } = require('../src/config/database');
const { runMigrations } = require('../src/services/migrations');
const { previewRecordsImport } = require('../src/services/recordsTransferPreviewService');
const { importVerifiedRecords } = require('../src/services/recordsTransferImportService');
const { buildEnvelope } = require('../src/services/recordsTransferEnvelope');
const { backupRoot, inspectSnapshotReadable } = require('../src/services/recordsTransferBackup');

const actor = { userId: 42, username: 'destination-operator', sessionId: 7 };
let original;
let options;
let sourcePem;

function signerPackage(records, additional = {}) {
  const payload = JSON.parse(JSON.stringify(original.data));
  payload.records = records;
  return buildEnvelope({
    privateKey: sourcePem,
    source: { installation_id: original.source.installation_id, name: original.source.name, timezone: original.source.timezone },
    scope: original.scope,
    data: { ...payload, ...additional },
  });
}
function confirmation(pkg) {
  const view = previewRecordsImport(pkg);
  return { actor, reason: 'Approved office attendance transfer', previewToken: view.preview_token,
    confirmedFingerprint: pkg.source.fingerprint,
    approvedNewEmployeeCodes: view.employees.filter((row) => row.status === 'create_if_approved')
      .map((row) => row.employee_code),
    acceptWarnings: true };
}
function backupFiles() {
  const dir = backupRoot();
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => name.endsWith('.db')) : [];
}
function counts() {
  const db = getDb();
  return {
    punches: db.prepare('SELECT COUNT(*) AS n FROM attendance_records').get().n,
    people: db.prepare('SELECT COUNT(*) AS n FROM employees').get().n,
    day_status: db.prepare('SELECT COUNT(*) AS n FROM attendance_day_status').get().n,
    slots: db.prepare('SELECT COUNT(*) AS n FROM attendance_slot_selections').get().n,
    events: db.prepare('SELECT COUNT(*) AS n FROM attendance_change_events').get().n,
    packages: db.prepare('SELECT COUNT(*) AS n FROM records_transfer_packages').get().n,
    items: db.prepare('SELECT COUNT(*) AS n FROM records_transfer_items').get().n,
  };
}

test('two installations use different local IDs, source export is signed, and preview does not mutate destination', async () => {
  const script = `
    const fs = require('node:fs');
    const { initDatabase, getDb } = require('./src/config/database');
    const { runMigrations } = require('./src/services/migrations');
    const { appendEvent } = require('./src/repositories/attendanceChangeRepository');
    const { createRecordsExport } = require('./src/services/recordsDataExportService');
    (async () => {
      await initDatabase();
      runMigrations();
      const db = getDb();
      const department = db.prepare("INSERT INTO departments (code, name) VALUES ('OPS', 'Operations')").run().lastInsertRowid;
      const a = db.prepare("INSERT INTO employees (employee_id, first_name, last_name, department_id) VALUES ('X-01', 'Existing', 'Person', ?)").run(department).lastInsertRowid;
      const b = db.prepare("INSERT INTO employees (employee_id, first_name, last_name, department_id) VALUES ('X-02', 'New', 'Person', ?)").run(department).lastInsertRowid;
      db.prepare("INSERT INTO attendance_records (employee_id, check_time, check_type, source) VALUES (?, '2026-09-02 09:00:00', 'check_in', 'device')").run(a);
      const r1 = db.prepare("INSERT INTO attendance_records (employee_id, check_time, check_type, source) VALUES (?, '2026-09-02 09:04:00', 'check_in', 'manual')").run(b).lastInsertRowid;
      const r2 = db.prepare("INSERT INTO attendance_records (employee_id, check_time, check_type, source) VALUES (?, '2026-09-02 17:00:00', 'check_out', 'device')").run(b).lastInsertRowid;
      db.prepare("INSERT INTO attendance_day_status (employee_id, date, status, note) VALUES (?, '2026-09-02', 'official_duty', 'Authorized duty')").run(b);
      db.prepare("INSERT INTO attendance_slot_selections (employee_id, date, check_in_record_id, out1_record_id) VALUES (?, '2026-09-02', ?, ?)").run(b, r1, r2);
      appendEvent({ entityType:'attendance_record', entityKey:'record:' + r1, recordId:r1, employeeId:b,
        action:'create', reason:'Manual creation by source employee', after:{ check_time:'2026-09-02 09:04:00', check_type:'check_in'},
        actor: { userId: 11, username: 'source-person', sessionId: 33 } });
      const pkg = createRecordsExport({ from: '2026-09-01', to: '2026-09-30' });
      fs.writeFileSync(process.env.TEST_EXPORT_FILE, JSON.stringify(pkg));
    })().catch((error) => { console.error(error); process.exitCode = 1; });
  `;
  const child = spawnSync(process.execPath, ['-e', script], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, AMS_DB_PATH: sourcePath, TEST_EXPORT_FILE: packagePath },
    encoding: 'utf8', timeout: 20000,
  });
  assert.equal(child.status, 0, child.stderr || child.stdout);
  original = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
  sourcePem = fs.readFileSync(path.join(path.dirname(sourcePath), '.ams-records-signing-key.pem'), 'utf8');
  assert.equal(original.data.records.length, 3);

  await initDatabase();
  runMigrations();
  const db = getDb();
  // Padding row makes source and destination SQLite IDs intentionally differ.
  db.prepare("INSERT INTO employees (employee_id, first_name, last_name) VALUES ('DUMMY', 'Only', 'Local')").run();
  const department = db.prepare("INSERT INTO departments (code, name) VALUES ('OPS', 'Operations')").run().lastInsertRowid;
  const employee = db.prepare("INSERT INTO employees (employee_id, first_name, last_name, department_id) VALUES ('X-01', 'Existing', 'Person', ?)").run(department).lastInsertRowid;
  db.prepare("INSERT INTO attendance_records (employee_id, check_time, check_type, source) VALUES (?, '2026-09-02 09:00:00', 'check_in', 'device')").run(employee);
  db.prepare("INSERT INTO attendance_day_status (employee_id, date, status, note) VALUES (?, '2026-09-02', 'leave', 'Preserve local choice')").run(employee);

  const before = fs.readFileSync(getDatabasePath());
  const preview = previewRecordsImport(original);
  assert.equal(preview.source_status, 'new_untrusted_source');
  assert.equal(preview.records.filter((r) => r.disposition === 'semantic_duplicate').length, 1);
  assert.equal(preview.records.filter((r) => r.disposition === 'add_if_approved').length, 2);
  assert.deepEqual(fs.readFileSync(getDatabasePath()), before);
  db.prepare(`
    INSERT INTO records_transfer_trusted_sources
      (source_installation_id, signing_public_key, signing_fingerprint, trust_status)
    VALUES (?, ?, ?, 'trusted')
  `).run(original.source.installation_id, original.source.public_key, original.source.fingerprint);
  options = confirmation(original);
});

test('explicitly approved import creates only missing data, remaps slots, retains corrections, and keeps a verified pre-import backup', async () => {
  const db = getDb();
  const sourceByteImage = fs.readFileSync(sourcePath);
  const previous = counts();
  const beforeImage = fs.readFileSync(getDatabasePath());
  const result = importVerifiedRecords(original, options);
  assert.equal(result.committed, true);
  assert.equal(result.inserted, 2);
  assert.equal(result.semantic_duplicates, 1);
  assert.equal(result.employees_created, 1);
  assert.equal(result.day_status_created, 1);
  assert.equal(result.slot_selections_created, 1);
  assert.equal(result.source_events_copied, 1);
  assert.equal(result.backup_verified, true);
  assert.equal(counts().punches, previous.punches + 2);
  assert.equal(counts().people, previous.people + 1);
  assert.equal(counts().day_status, previous.day_status + 1);
  assert.equal(counts().packages, 1);
  assert.equal(counts().items, 3);

  const newEmployee = db.prepare("SELECT id FROM employees WHERE employee_id = 'X-02'").get().id;
  assert.notEqual(newEmployee, 2); // The source employee used local ID 2.
  const slots = db.prepare('SELECT * FROM attendance_slot_selections WHERE employee_id = ?').get(newEmployee);
  const firstPunch = db.prepare('SELECT record_uid FROM attendance_records WHERE id = ?').get(slots.check_in_record_id);
  const outPunch = db.prepare('SELECT record_uid FROM attendance_records WHERE id = ?').get(slots.out1_record_id);
  assert.equal(original.data.records.some((r) => r.uid === firstPunch.record_uid), true);
  assert.equal(original.data.records.some((r) => r.uid === outPunch.record_uid), true);

  const originalLocal = db.prepare("SELECT status, note FROM attendance_day_status WHERE employee_id = (SELECT id FROM employees WHERE employee_id = 'X-01')").get();
  assert.equal(originalLocal.status, 'leave');
  assert.equal(originalLocal.note, 'Preserve local choice');

  const importedHistory = db.prepare("SELECT * FROM attendance_change_events WHERE action = 'source_change'").all();
  assert.equal(importedHistory.length, 1);
  assert.equal(importedHistory[0].actor_username, actor.username);
  assert.equal(importedHistory[0].source_instance_id, original.source.installation_id);
  assert.equal(JSON.parse(importedHistory[0].metadata_json).sourceActor, 'source-person');
  assert.deepEqual(fs.readFileSync(sourcePath), sourceByteImage);

  const snapshots = backupFiles();
  assert.equal(snapshots.length, 1);
  const backupBytes = fs.readFileSync(path.join(backupRoot(), snapshots[0]));
  assert.deepEqual(backupBytes, beforeImage);
  const { createHash } = require('node:crypto');
  const snapshot = {
    path: path.join(backupRoot(), snapshots[0]),
    bytes: backupBytes.length,
    sha256: createHash('sha256').update(backupBytes).digest('hex'),
  };
  assert.equal((await inspectSnapshotReadable(snapshot)).valid, true);
});

test('repeat package and repeat-record origins are idempotent', () => {
  const before = counts();
  const snapshots = backupFiles().length;
  const replay = importVerifiedRecords(original, options);
  assert.equal(replay.committed, false);
  assert.equal(replay.already_imported, true);
  assert.deepEqual(counts(), before);
  assert.equal(backupFiles().length, snapshots);

  const next = signerPackage(original.data.records);
  const updatedPreview = previewRecordsImport(next);
  assert.equal(updatedPreview.summary.already_imported, 3);
  const result = importVerifiedRecords(next, confirmation(next));
  assert.equal(result.inserted, 0);
  assert.equal(result.already_known, 3);
  assert.equal(result.source_events_copied, 0);
  assert.equal(counts().punches, before.punches);
  assert.equal(counts().packages, before.packages + 1);
});

test('source-origin change and changed signer block before any backup/mutation', () => {
  const alteredRecords = JSON.parse(JSON.stringify(original.data.records));
  alteredRecords[1].check_time = '2026-09-02 12:00:00';
  const changedPayload = signerPackage(alteredRecords);
  const before = counts();
  const snapshots = backupFiles().length;
  const preview = previewRecordsImport(changedPayload);
  assert.equal(preview.summary.origin_payload_conflict, 1);
  assert.throws(() => importVerifiedRecords(changedPayload, confirmation(changedPayload)), /conflicts require separate review/);
  const { privateKey } = generateKeyPairSync('ed25519');
  const forged = buildEnvelope({
    privateKey,
    source: { installation_id: original.source.installation_id, name: original.source.name, timezone: original.source.timezone },
    scope: original.scope, data: original.data,
  });
  assert.equal(previewRecordsImport(forged).source_status, 'source_key_changed');
  assert.throws(() => importVerifiedRecords(forged, confirmation(forged)), /explicitly trusted source/);
  assert.deepEqual(counts(), before);
  assert.equal(backupFiles().length, snapshots);
});

test('unwritable backup destination refuses import without modifying attendance', () => {
  const next = signerPackage([...original.data.records, {
    uid: 'new-origin-with-backup-check', employee_code: 'X-02',
    check_time: '2026-09-04 10:00:00', check_type: 'check_in', is_overtime: 0, source: 'manual',
    notes: null, created_at: null,
  }]);
  const blocker = path.join(root, 'not-a-directory.txt');
  fs.writeFileSync(blocker, 'occupied');
  process.env.AMS_RECORDS_BACKUP_DIR = blocker;
  const before = counts();
  try {
    assert.throws(() => importVerifiedRecords(next, confirmation(next)));
    assert.deepEqual(counts(), before);
  } finally {
    delete process.env.AMS_RECORDS_BACKUP_DIR;
  }
});

test('a mid-import failure rolls back punches, origin mappings, audit events, and package ledger', () => {
  const rec = {
    uid: 'new-origin-rollback-check', employee_code: 'X-02',
    check_time: '2026-09-05 08:30:00', check_type: 'check_in', is_overtime: 0, source: 'manual',
    notes: null, created_at: null,
  };
  const next = signerPackage([...original.data.records, rec]);
  const before = counts();
  const snapshots = backupFiles().length;
  assert.throws(() => importVerifiedRecords(next, { ...confirmation(next), injectFailureAfter: 1 }),
    /Injected mid-import failure/);
  assert.deepEqual(counts(), before);
  assert.equal(backupFiles().length, snapshots + 1);
  assert.ok(!getDb().prepare('SELECT id FROM attendance_records WHERE record_uid = ?').get(rec.uid));
});
