const test = require('node:test');
const assert = require('node:assert/strict');
const initSqlJs = require('sql.js');
const { AttendanceExportService } = require('../../backend/src/services/device/attendanceExportService');
const { AttendanceTransfer } = require('../src/gateway/attendanceTransfer');

const gatewayId = 'inst_' + 'g'.repeat(24);
const clientId = 'inst_' + 'c'.repeat(24);
const counts = ({ affectedRecords, ...summary }) => summary;

function wrap(sqlDb) {
  return {
    exec(sql) { sqlDb.run(sql); },
    prepare(sql) {
      function all(...params) {
        const stmt = sqlDb.prepare(sql);
        if (params.length) stmt.bind(params);
        const rows = [];
        while (stmt.step()) rows.push(stmt.getAsObject());
        stmt.free();
        return rows;
      }
      return {
        all,
        get(...params) { return all(...params)[0]; },
        run(...params) {
          sqlDb.run(sql, params);
          return { lastInsertRowid: sqlDb.exec('SELECT last_insert_rowid() AS id')[0]?.values?.[0]?.[0] || 0 };
        },
      };
    },
  };
}

function events(n) {
  return Array.from({ length: n }, (_, index) => ({
    source_event_key: (index + 1).toString(16).padStart(64, '0'),
    employee_code: index === 0 ? 'KNOWN' : 'UNMATCHED-' + index,
    check_time: '2026-10-12 09:00:00',
    check_type: 'check_in',
    is_overtime: 0,
  }));
}

async function fixture(count = 51) {
  const SQL = await initSqlJs();
  const office = wrap(new SQL.Database());
  const remote = wrap(new SQL.Database());
  office.exec('CREATE TABLE office_events (source_event_key TEXT, employee_code TEXT, check_time TEXT, check_type TEXT, is_overtime INTEGER)');
  remote.exec('CREATE TABLE employees (id INTEGER PRIMARY KEY, employee_id TEXT NOT NULL, first_name TEXT, last_name TEXT, is_active INTEGER DEFAULT 1, archived_at TEXT)');
  remote.exec(`CREATE TABLE attendance_records (id INTEGER PRIMARY KEY, employee_id INTEGER NOT NULL,
    check_time TEXT NOT NULL, check_type TEXT NOT NULL, is_overtime INTEGER NOT NULL,
    ingest_key TEXT UNIQUE, source TEXT NOT NULL CHECK(source IN ('device', 'manual', 'import', 'override')))`);
  remote.prepare('INSERT INTO employees (id, employee_id) VALUES (?, ?)').run(99, 'KNOWN');
  const insert = office.prepare(`INSERT INTO office_events
    (source_event_key, employee_code, check_time, check_type, is_overtime)
    VALUES (?, ?, ?, ?, ?)`);
  for (const record of events(count)) {
    insert.run(record.source_event_key, record.employee_code, record.check_time, record.check_type, record.is_overtime);
  }
  const exporter = new AttendanceExportService({
    readEvents: () => office.prepare('SELECT * FROM office_events ORDER BY rowid ASC').all(),
    readTimezone: () => 'Asia/Kathmandu',
  });
  const command = async (_gatewayId, action, deviceId, payload = {}) =>
    exporter.execute({ action, deviceId, clientId, payload });
  return { office, remote, exporter, command };
}

test('two independent SQLite databases transfer pages, require confirmation, map employee codes and deduplicate on retry', async () => {
  const { remote, command } = await fixture();
  const transfer = new AttendanceTransfer({ db: remote, command, isAuthorizedGateway: () => true });
  const received = await transfer.receive(gatewayId, 7);
  assert.equal(received.records_ready, 51);
  assert.equal(received.employee_code_matches, 1);
  assert.equal(received.employee_code_unmatched, 50);
  assert.equal(remote.prepare('SELECT COUNT(*) AS n FROM attendance_records').get().n, 0);
  assert.equal(transfer.previewImport(received.transfer_id).reviewed_employees, 0);
  assert.deepEqual(counts(transfer.importConfirmed(received.transfer_id)),
    { imported: 0, duplicate: 0, unmatched: 51 });
  transfer.approveMatchingEmployee(received.transfer_id, 'KNOWN', 1);
  assert.equal(transfer.previewImport(received.transfer_id).reviewed_employees, 1);
  const imported = transfer.importConfirmed(received.transfer_id);
  assert.deepEqual(counts(imported), { imported: 1, duplicate: 0, unmatched: 50 });
  assert.deepEqual(imported.affectedRecords, [{ employee_id: 99, check_time: '2026-10-12 09:00:00' }]);
  const local = remote.prepare('SELECT * FROM attendance_records').all();
  assert.equal(local.length, 1);
  assert.equal(local[0].employee_id, 99);
  assert.equal(local[0].source, 'import');
  const retried = transfer.importConfirmed(received.transfer_id);
  assert.deepEqual(counts(retried), { imported: 0, duplicate: 1, unmatched: 50 });
  const again = await transfer.receive(gatewayId, 7);
  const repeat = transfer.importConfirmed(again.transfer_id);
  assert.deepEqual(counts(repeat), { imported: 0, duplicate: 1, unmatched: 50 });
  assert.equal(remote.prepare('SELECT COUNT(*) AS n FROM attendance_records').get().n, 1);
  remote.prepare('INSERT INTO employees (id, employee_id) VALUES (?, ?)').run(100, 'UNMATCHED-1');
  transfer.approveMatchingEmployee(received.transfer_id, 'UNMATCHED-1', 1);
  const recovered = transfer.importConfirmed(received.transfer_id);
  assert.deepEqual(counts(recovered), { imported: 1, duplicate: 1, unmatched: 49 });
  assert.equal(remote.prepare('SELECT COUNT(*) AS n FROM attendance_records').get().n, 2);
});

test('unreviewed office codes cannot import into an identically coded but unapproved local employee', async () => {
  const { remote, command } = await fixture(2);
  const transfer = new AttendanceTransfer({ db: remote, command, isAuthorizedGateway: () => true });
  const received = await transfer.receive(gatewayId, 7);
  assert.equal(transfer.previewImport(received.transfer_id).mappings[0].reviewed, false);
  const skipped = transfer.importConfirmed(received.transfer_id);
  assert.equal(skipped.imported, 0);
  assert.equal(skipped.unmatched, 2);
  assert.equal(remote.prepare('SELECT COUNT(*) AS n FROM attendance_records').get().n, 0);
  assert.throws(() => transfer.approveMatchingEmployee(received.transfer_id, 'UNMATCHED-1', 1),
    (error) => error.code === 'EMPLOYEE_IDENTITY_UNMATCHED');
  assert.throws(() => transfer.approveMatchingEmployee(received.transfer_id, 'KNOWN', 0),
    (error) => error.code === 'AUTH_REQUIRED');
  transfer.approveMatchingEmployee(received.transfer_id, 'KNOWN', 1);
  const applied = transfer.importConfirmed(received.transfer_id);
  assert.equal(applied.imported, 1);
  remote.prepare('UPDATE employees SET is_active = 0 WHERE employee_id = ?').run('KNOWN');
  assert.equal(transfer.previewImport(received.transfer_id).reviewed_employees, 0);
  const repeated = transfer.importConfirmed(received.transfer_id);
  assert.equal(repeated.imported, 0);
});

test('tampered pages and interrupted transport leave remote attendance unchanged', async () => {
  const { remote, command } = await fixture(30);
  const tampering = new AttendanceTransfer({
    db: remote,
    isAuthorizedGateway: () => true,
    command: async (gateway, action, device, payload = {}) => {
      const result = await command(gateway, action, device, payload);
      if (action === 'attendance.export.page') result.records[0].employee_code = 'ATTACKER';
      return result;
    },
  });
  await assert.rejects(() => tampering.receive(gatewayId, 7), (error) => error.code === 'TRANSFER_PAGE_CORRUPT');
  assert.equal(remote.prepare('SELECT COUNT(*) AS n FROM attendance_records').get().n, 0);

  let pageCount = 0;
  const interrupted = new AttendanceTransfer({
    db: remote,
    isAuthorizedGateway: () => true,
    command: async (gateway, action, device, payload = {}) => {
      if (action === 'attendance.export.page' && ++pageCount === 2) throw new Error('Connection lost');
      return command(gateway, action, device, payload);
    },
  });
  await assert.rejects(() => interrupted.receive(gatewayId, 7), /Connection lost/);
  assert.equal(remote.prepare('SELECT COUNT(*) AS n FROM attendance_records').get().n, 0);
});

test('locally tampered staged data is rejected before attendance import', async () => {
  const { remote, command } = await fixture(2);
  const transfer = new AttendanceTransfer({ db: remote, command, isAuthorizedGateway: () => true });
  const received = await transfer.receive(gatewayId, 7);
  remote.prepare('UPDATE remote_attendance_staging SET employee_code = ? WHERE transfer_id = ? AND record_index = ?')
    .run('ATTACKER', received.transfer_id, 0);
  assert.throws(() => transfer.importConfirmed(received.transfer_id), (error) => error.code === 'TRANSFER_SNAPSHOT_MISMATCH');
  assert.equal(remote.prepare('SELECT COUNT(*) AS n FROM attendance_records').get().n, 0);
});

test('office access revocation blocks local import and removes unconfirmed staged records', async () => {
  const { remote, command } = await fixture(2);
  let authorized = true;
  const transfer = new AttendanceTransfer({
    db: remote, command, isAuthorizedGateway: (id) => authorized && id === gatewayId,
  });
  const received = await transfer.receive(gatewayId, 7);
  assert.equal(received.records_ready, 2);
  transfer.approveMatchingEmployee(received.transfer_id, 'KNOWN', 1);
  assert.equal(transfer.previewImport(received.transfer_id).reviewed_employees, 1);
  authorized = false;
  assert.throws(() => transfer.importConfirmed(received.transfer_id),
    (error) => error.code === 'GATEWAY_ACCESS_REVOKED');
  transfer.discardUnconfirmedForGateway(gatewayId);
  assert.equal(remote.prepare('SELECT COUNT(*) AS n FROM remote_attendance_staging').get().n, 0);
  assert.equal(remote.prepare('SELECT COUNT(*) AS n FROM remote_attendance_transfers').get().n, 0);
  assert.equal(remote.prepare('SELECT COUNT(*) AS n FROM remote_attendance_employee_approvals').get().n, 0);
  assert.equal(remote.prepare('SELECT COUNT(*) AS n FROM attendance_records').get().n, 0);
  authorized = true;
  assert.throws(() => transfer.importConfirmed(received.transfer_id),
    (error) => error.code === 'TRANSFER_NOT_READY');
});

test('gateway revocation during paged reception prevents any SQLite staging', async () => {
  const { remote, command } = await fixture(55);
  let authorized = true;
  let pages = 0;
  const transfer = new AttendanceTransfer({
    db: remote, isAuthorizedGateway: () => authorized,
    command: async (gateway, action, device, payload) => {
      const result = await command(gateway, action, device, payload);
      if (action === 'attendance.export.page' && ++pages === 1) authorized = false;
      return result;
    },
  });
  await assert.rejects(() => transfer.receive(gatewayId, 7),
    (error) => error.code === 'GATEWAY_ACCESS_REVOKED');
  assert.equal(remote.prepare('SELECT COUNT(*) AS n FROM attendance_records').get().n, 0);
});

test('staged attendance survives service restart and is only discoverable while authorized', async () => {
  const { remote, command } = await fixture(3);
  let authorized = true;
  const options = { db: remote, command, isAuthorizedGateway: (id) => authorized && id === gatewayId };
  const initial = new AttendanceTransfer(options);
  const received = await initial.receive(gatewayId, 7);
  const restarted = new AttendanceTransfer(options);
  const pending = restarted.listReadyTransfers(gatewayId);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].transfer_id, received.transfer_id);
  assert.equal(pending[0].records_ready, 3);
  restarted.approveMatchingEmployee(pending[0].transfer_id, 'KNOWN', 1);
  const confirmed = restarted.importConfirmed(pending[0].transfer_id);
  assert.equal(confirmed.imported, 1);
  assert.equal(confirmed.unmatched, 2);
  authorized = false;
  assert.throws(() => restarted.listReadyTransfers(gatewayId),
    (error) => error.code === 'GATEWAY_ACCESS_REVOKED');
  restarted.discardUnconfirmedForGateway(gatewayId);
  assert.equal(remote.prepare('SELECT COUNT(*) AS n FROM attendance_records').get().n, 1);
  assert.equal(remote.prepare('SELECT COUNT(*) AS n FROM remote_attendance_import_ledger').get().n, 1);
  assert.equal(remote.prepare('SELECT COUNT(*) AS n FROM remote_attendance_staging').get().n, 0);
});

test('offline revocation reconciliation purges only unauthorized unconfirmed staging across process restarts', async () => {
  const { remote, command } = await fixture(2);
  const otherGatewayId = 'inst_' + 'h'.repeat(24);
  let authorized = new Set([gatewayId, otherGatewayId]);
  const options = {
    db: remote, command, isAuthorizedGateway: (id) => authorized.has(id),
  };
  const initial = new AttendanceTransfer(options);
  const kept = await initial.receive(gatewayId, 7);
  initial.approveMatchingEmployee(kept.transfer_id, 'KNOWN', 1);
  const revoked = await initial.receive(otherGatewayId, 7);
  initial.approveMatchingEmployee(revoked.transfer_id, 'KNOWN', 1);
  assert.equal(remote.prepare('SELECT COUNT(*) AS n FROM remote_attendance_transfers').get().n, 2);

  // A new process has no in-memory history of the revoked gateway, but the
  // persisted unconfirmed transfers still need to be reconciled.
  const restarted = new AttendanceTransfer(options);
  authorized = new Set([gatewayId]);
  assert.throws(() => restarted.listReadyTransfers(otherGatewayId),
    (error) => error.code === 'GATEWAY_ACCESS_REVOKED');
  assert.throws(() => restarted.reconcileAuthorizations(null),
    (error) => error.code === 'INVALID_GATEWAY_GRANTS');
  const reconciled = restarted.reconcileAuthorizations([gatewayId]);
  assert.deepEqual(reconciled.revoked_gateways, [otherGatewayId]);
  assert.equal(remote.prepare(
    'SELECT COUNT(*) AS n FROM remote_attendance_employee_approvals WHERE gateway_id = ?'
  ).get(otherGatewayId).n, 0);
  assert.equal(reconciled.discarded_transfers, 1);
  const remaining = restarted.listReadyTransfers(gatewayId);
  assert.deepEqual(remaining.map((item) => item.transfer_id), [kept.transfer_id]);
  assert.equal(remote.prepare('SELECT COUNT(*) AS n FROM remote_attendance_staging WHERE transfer_id = ?').get(revoked.transfer_id).n, 0);
  assert.equal(remote.prepare('SELECT COUNT(*) AS n FROM remote_attendance_staging WHERE transfer_id = ?').get(kept.transfer_id).n, 2);

  restarted.approveMatchingEmployee(kept.transfer_id, 'KNOWN', 1);
  const imported = restarted.importConfirmed(kept.transfer_id);
  assert.equal(imported.imported, 1);
  const again = restarted.reconcileAuthorizations([]);
  assert.deepEqual(again.revoked_gateways, [gatewayId]);
  assert.equal(remote.prepare('SELECT COUNT(*) AS n FROM remote_attendance_transfers WHERE status = ?').get('ready').n, 0);
  assert.equal(remote.prepare('SELECT COUNT(*) AS n FROM attendance_records').get().n, 1);
  assert.equal(remote.prepare('SELECT COUNT(*) AS n FROM remote_attendance_import_ledger').get().n, 1);
});

test('remote import respects local near-duplicate policy without dropping different punch types', async () => {
  const { remote, office, command } = await fixture(2);
  office.prepare('UPDATE office_events SET employee_code = ?, check_type = ? WHERE employee_code = ?')
    .run('KNOWN', 'check_out', 'UNMATCHED-1');
  remote.prepare(`INSERT INTO attendance_records
    (employee_id, check_time, check_type, is_overtime, source) VALUES (?, ?, ?, ?, ?)`
  ).run(99, '2026-10-12 08:59:00', 'check_in', 0, 'device');
  const transfer = new AttendanceTransfer({
    db: remote, command, isAuthorizedGateway: () => true,
    duplicateGapMs: () => 2 * 60 * 1000,
  });
  const staged = await transfer.receive(gatewayId, 7);
  transfer.approveMatchingEmployee(staged.transfer_id, 'KNOWN', 1);
  const result = transfer.importConfirmed(staged.transfer_id);
  assert.equal(result.imported, 1);
  assert.equal(result.duplicate, 1);
  assert.equal(result.unmatched, 0);
  assert.equal(remote.prepare('SELECT COUNT(*) AS n FROM attendance_records').get().n, 2);
  assert.equal(remote.prepare('SELECT COUNT(*) AS n FROM remote_attendance_import_ledger').get().n, 2);
  const retry = transfer.importConfirmed(staged.transfer_id);
  assert.equal(retry.imported, 0);
  assert.equal(retry.duplicate, 2);
});

test('remote import does not skip a punch outside destination duplicate interval', async () => {
  const { remote, command } = await fixture(1);
  remote.prepare(`INSERT INTO attendance_records
    (employee_id, check_time, check_type, is_overtime, source) VALUES (?, ?, ?, ?, ?)`
  ).run(99, '2026-10-12 08:55:00', 'check_in', 0, 'device');
  const transfer = new AttendanceTransfer({
    db: remote, command, isAuthorizedGateway: () => true,
    duplicateGapMs: () => 2 * 60 * 1000,
  });
  const staged = await transfer.receive(gatewayId, 7);
  transfer.approveMatchingEmployee(staged.transfer_id, 'KNOWN', 1);
  const result = transfer.importConfirmed(staged.transfer_id);
  assert.equal(result.imported, 1);
  assert.equal(result.duplicate, 0);
  assert.equal(remote.prepare('SELECT COUNT(*) AS n FROM attendance_records').get().n, 2);
});

test('legacy hash-only staging cannot be imported after office signature policy upgrade', async () => {
  const { remote, command } = await fixture(1);
  const options = { db: remote, command, isAuthorizedGateway: () => true };
  const transfer = new AttendanceTransfer(options);
  const received = await transfer.receive(gatewayId, 7);
  remote.prepare(
    'UPDATE remote_attendance_transfers SET office_proof_verified = 0 WHERE id = ?'
  ).run(received.transfer_id);
  const restarted = new AttendanceTransfer(options);
  assert.deepEqual(restarted.listReadyTransfers(gatewayId), []);
  assert.throws(() => restarted.importConfirmed(received.transfer_id),
    (error) => error.code === 'TRANSFER_ORIGIN_UNVERIFIED');
  assert.equal(remote.prepare('SELECT COUNT(*) AS n FROM attendance_records').get().n, 0);
});

test('mismatched signed office timezone blocks receipt before staging anything locally', async () => {
  const { remote, command, exporter } = await fixture(3);
  exporter.readTimezone = () => 'UTC';
  const transfer = new AttendanceTransfer({
    db: remote, command, isAuthorizedGateway: () => true,
    localTimezone: () => 'Asia/Kathmandu',
  });
  await assert.rejects(() => transfer.receive(gatewayId, 7),
    (error) => error.code === 'ATTENDANCE_TIMEZONE_MISMATCH');
  assert.equal(remote.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'remote_attendance_transfers'").get().n, 0);
  assert.equal(remote.prepare('SELECT COUNT(*) AS n FROM attendance_records').get().n, 0);
});

test('changing destination timezone after staging blocks review and import without altering punches', async () => {
  const { remote, command } = await fixture(2);
  let local = 'Asia/Kathmandu';
  const opts = {
    db: remote, command, isAuthorizedGateway: () => true, localTimezone: () => local,
  };
  const transfer = new AttendanceTransfer(opts);
  const received = await transfer.receive(gatewayId, 7);
  assert.equal(transfer.previewImport(received.transfer_id).total_records, 2);
  transfer.approveMatchingEmployee(received.transfer_id, 'KNOWN', 1);
  local = 'UTC';
  const restarted = new AttendanceTransfer(opts);
  assert.deepEqual(restarted.listReadyTransfers(gatewayId), []);
  assert.throws(() => restarted.previewImport(received.transfer_id),
    (error) => error.code === 'ATTENDANCE_TIMEZONE_MISMATCH');
  assert.throws(() => restarted.approveMatchingEmployee(received.transfer_id, 'KNOWN', 1),
    (error) => error.code === 'ATTENDANCE_TIMEZONE_MISMATCH');
  assert.throws(() => restarted.importConfirmed(received.transfer_id),
    (error) => error.code === 'ATTENDANCE_TIMEZONE_MISMATCH');
  assert.equal(remote.prepare('SELECT COUNT(*) AS n FROM attendance_records').get().n, 0);
  local = 'Asia/Kathmandu';
  assert.equal(restarted.importConfirmed(received.transfer_id).imported, 1);
});

test('page timezone substitution and legacy missing metadata fail closed', async () => {
  const { remote, command } = await fixture(30);
  const modified = new AttendanceTransfer({
    db: remote, isAuthorizedGateway: () => true,
    command: async (gateway, action, device, payload) => {
      const response = await command(gateway, action, device, payload);
      if (action === 'attendance.export.page') response.source_timezone = 'UTC';
      return response;
    },
  });
  await assert.rejects(() => modified.receive(gatewayId, 7),
    (error) => error.code === 'TRANSFER_PAGE_INVALID');
  const transfer = new AttendanceTransfer({ db: remote, command, isAuthorizedGateway: () => true });
  const received = await transfer.receive(gatewayId, 7);
  remote.prepare('UPDATE remote_attendance_transfers SET source_timezone = NULL WHERE id = ?')
    .run(received.transfer_id);
  const restarted = new AttendanceTransfer({ db: remote, command, isAuthorizedGateway: () => true });
  assert.deepEqual(restarted.listReadyTransfers(gatewayId), []);
  assert.throws(() => restarted.importConfirmed(received.transfer_id),
    (error) => error.code === 'TRANSFER_INVALID_TIMEZONE');
});
