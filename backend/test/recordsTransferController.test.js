const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { generateKeyPairSync } = require('node:crypto');
process.env.NODE_ENV = 'test';
process.env.AMS_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ams-records-http-')), 'app.db');

const { initDatabase, getDb } = require('../src/config/database');
const { runMigrations } = require('../src/services/migrations');
const { createInitialUser } = require('../src/services/authService');
const { buildEnvelope } = require('../src/services/recordsTransferEnvelope');
const { invokeController, DesktopApi } = require('../src/services/desktopApi');
const ctrl = require('../src/controllers/recordsTransferController');

const password = 'LocalTestPassword9912';
const actor = { id: 1, username: 'admin' };
const context = (body, extra = {}) => ({
  user: actor, auth: { sessionId: 1 }, body, ...extra,
});

test('Records transfer requires a logged-in operator, password, fingerprint and exact confirmation text', async () => {
  await initDatabase();
  runMigrations();
  await createInitialUser('admin', password);
  const { privateKey } = generateKeyPairSync('ed25519');
  const pkg = buildEnvelope({
    privateKey,
    source: { installation_id: 'remote-source-456', name: 'Office Source', timezone: 'Asia/Kathmandu' },
    scope: { from: '2026-09-01', to: '2026-09-04', employee_codes: ['NEW-01'] },
    data: {
      departments: [],
      employees: [{ code: 'NEW-01', first_name: 'New', last_name: 'Person',
        department_code: null, hire_date: null, shift_start: null, shift_end: null, is_active: 1 }],
      records: [{ uid: 'remote-punch-00000001', employee_code: 'NEW-01',
        check_time: '2026-09-02 09:00:00', check_type: 'check_in', is_overtime: 0,
        source: 'device', notes: null, created_at: null }],
      day_status: [], slot_selections: [], events: [], tombstones: [],
    },
  });

  const noSession = await invokeController(ctrl.trustSource, { body: {
    package: pkg, confirmedFingerprint: pkg.source.fingerprint,
    confirmationText: 'TRUST SOURCE', password,
  } });
  assert.equal(noSession.status, 401);

  const previewBefore = await invokeController(ctrl.preview, context(pkg));
  assert.equal(previewBefore.status, 200);
  assert.equal(previewBefore.data.preview.source_status, 'new_untrusted_source');

  const wrong = await invokeController(ctrl.trustSource, context({
    package: pkg, confirmedFingerprint: pkg.source.fingerprint,
    confirmationText: 'TRUST SOURCE', password: 'incorrect-password',
  }));
  assert.equal(wrong.status, 403);
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM records_transfer_trusted_sources').get().n, 0);

  const mismatch = await invokeController(ctrl.trustSource, context({
    package: pkg, confirmedFingerprint: 'wrong-fingerprint',
    confirmationText: 'TRUST SOURCE', password,
  }));
  assert.equal(mismatch.status, 409);

  const approved = await invokeController(ctrl.trustSource, context({
    package: pkg, confirmedFingerprint: pkg.source.fingerprint,
    confirmationText: 'TRUST SOURCE', password,
  }));
  assert.equal(approved.status, 200);
  assert.equal(approved.data.trusted, true);

  const checked = await invokeController(ctrl.preview, context(pkg));
  assert.equal(checked.data.preview.source_status, 'trusted');

  const baseOptions = {
    reason: 'Verified employee attendance transfer', previewToken: checked.data.preview.preview_token,
    confirmedFingerprint: pkg.source.fingerprint, approvedNewEmployeeCodes: ['NEW-01'],
    acceptWarnings: true, confirmationText: 'IMPORT RECORDS',
    password,
    actor: { userId: 999, username: 'forged-client' }, // ignored by transport
  };

  const withoutPassword = await invokeController(ctrl.importRecords, context({
    package: pkg, options: { ...baseOptions, password: '' },
  }));
  assert.equal(withoutPassword.status, 403);
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM attendance_records').get().n, 0);

  const result = await invokeController(ctrl.importRecords, context({
    package: pkg, options: baseOptions,
  }));
  assert.equal(result.status, 200);
  assert.equal(result.data.result.inserted, 1);
  assert.equal(result.data.result.backup_verified, true);
  const person = getDb().prepare("SELECT id FROM employees WHERE employee_id = 'NEW-01'").get();
  assert.ok(person);
  const event = getDb().prepare("SELECT actor_username, actor_user_id FROM attendance_change_events WHERE action = 'import'").get();
  assert.equal(event.actor_username, 'admin');
  assert.equal(event.actor_user_id, 1);

  const replay = await invokeController(ctrl.importRecords, context({
    package: pkg, options: baseOptions,
  }));
  assert.equal(replay.status, 200);
  assert.equal(replay.data.result.already_imported, true);
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM attendance_records').get().n, 1);

  const history = await invokeController(ctrl.listImports, context());
  assert.equal(history.status, 200);
  assert.equal(history.data.imports.length, 1);

  // Portless Desktop uses the same route adapter and rejects absent sessions.
  const desktop = new DesktopApi();
  assert.equal((await desktop.request({ method: 'GET', url: '/records-transfer/imports' })).status, 401);
  assert.equal((await desktop.request({ method: 'POST', url: '/records-transfer/preview', data: pkg })).status, 401);
});
