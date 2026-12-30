const crypto = require('node:crypto');
const { findNearDuplicate } = require('./attendanceDuplicatePolicy');
const { assertMatchingTimezone } = require('./attendanceTimezone');

const MAX_RECORDS = 10000;
const MAX_TOTAL_BYTES = 8 * 1024 * 1024;
const MAX_PAGES = 10000;
const ALLOWED_TYPES = new Set(['check_in', 'check_out']);

function fail(code, message) {
  return Object.assign(new Error(message), { code });
}

function digest(value) {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function validateRecord(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    throw fail('TRANSFER_INVALID_RECORD', 'The office returned an invalid attendance record.');
  }
  if (!/^[a-f0-9]{64}$/i.test(String(record.source_event_key || ''))
    || !String(record.employee_code || '').trim()
    || String(record.employee_code).length > 100
    || !/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/.test(String(record.check_time || ''))
    || !ALLOWED_TYPES.has(record.check_type)
    || ![0, 1].includes(record.is_overtime)) {
    throw fail('TRANSFER_INVALID_RECORD', 'The office returned an invalid attendance record.');
  }
  return {
    source_event_key: record.source_event_key.toLowerCase(),
    employee_code: String(record.employee_code),
    check_time: String(record.check_time).replace('T', ' '),
    check_type: record.check_type,
    is_overtime: record.is_overtime,
  };
}

function verifyPage(page, meta, index) {
  if (!page || page.snapshot_id !== meta.snapshot_id
    || page.snapshot_hash !== meta.snapshot_hash
    || page.source_timezone !== meta.source_timezone
    || page.page_index !== index || page.total_pages !== meta.total_pages
    || !Array.isArray(page.records) || page.records.length > 25) {
    throw fail('TRANSFER_PAGE_INVALID', 'Attendance export page does not match the approved snapshot.');
  }
  const actualHash = digest({
    snapshot_id: page.snapshot_id,
    source_timezone: page.source_timezone,
    page_index: page.page_index,
    records: page.records,
  });
  if (page.page_hash !== actualHash) {
    throw fail('TRANSFER_PAGE_CORRUPT', 'Attendance export page integrity check failed.');
  }
  return page.records.map(validateRecord);
}

class AttendanceTransfer {
  constructor({ db, command, isAuthorizedGateway, duplicateGapMs = () => 0, localTimezone = () => 'Asia/Kathmandu' } = {}) {
    if (!db?.exec || !db?.prepare || typeof command !== 'function'
      || typeof isAuthorizedGateway !== 'function') {
      throw new Error('Local SQLite, remote command client, and gateway authorization check are required.');
    }
    this.db = db;
    this.command = command;
    this.isAuthorizedGateway = isAuthorizedGateway;
    if (typeof duplicateGapMs !== 'function') throw new Error('Local duplicate interval provider is required.');
    this.duplicateGapMs = duplicateGapMs;
    if (typeof localTimezone !== 'function') throw new Error('Local timezone provider is required.');
    this.localTimezone = localTimezone;
    this.schemaReady = false;
  }

  _requireAuthorized(gatewayId) {
    if (this.isAuthorizedGateway(gatewayId) !== true) {
      throw fail('GATEWAY_ACCESS_REVOKED', 'Office authorization is required to receive or import staged attendance.');
    }
  }

  listReadyTransfers(gatewayId) {
    const gateway = String(gatewayId || '');
    this._requireAuthorized(gateway);
    this._schema();
    const transfers = this.db.prepare(
      "SELECT id, device_id, total_records FROM remote_attendance_transfers WHERE gateway_id = ? AND status = 'ready' AND office_proof_verified = 1 AND source_timezone = ? ORDER BY created_at DESC, id DESC LIMIT 10"
    ).all(gateway, this.localTimezone());
    const validCodes = new Set(this.db.prepare(
      "SELECT employee_id FROM employees WHERE archived_at IS NULL GROUP BY employee_id HAVING COUNT(*) = 1"
    ).all().map((row) => String(row.employee_id)));
    return transfers.map((transfer) => {
      const staged = this.db.prepare(
        'SELECT employee_code FROM remote_attendance_staging WHERE transfer_id = ?'
      ).all(transfer.id);
      if (staged.length !== transfer.total_records) return null;
      const matched = staged.filter((row) => validCodes.has(String(row.employee_code))).length;
      return {
        transfer_id: transfer.id,
        gateway_id: gateway,
        device_id: transfer.device_id,
        records_ready: staged.length,
        employee_code_matches: matched,
        employee_code_unmatched: staged.length - matched,
      };
    }).filter(Boolean);
  }

  reconcileAuthorizations(authorizedGatewayIds) {
    // Invoke only after receiving an authoritative gateway.list.result from
    // the authenticated relay. An offline/stale client must not purge staging.
    if (!Array.isArray(authorizedGatewayIds)) {
      throw fail('INVALID_GATEWAY_GRANTS', 'The fresh office authorization list is required.');
    }
    const grants = new Set(authorizedGatewayIds);
    this._schema();
    const ready = this.db.prepare(
      "SELECT DISTINCT gateway_id FROM remote_attendance_transfers WHERE status = 'ready'"
    ).all();
    const mapped = this.db.prepare(
      'SELECT DISTINCT gateway_id FROM remote_attendance_employee_approvals'
    ).all();
    const revokedGateways = [...new Set(
      [...ready, ...mapped].map((item) => String(item.gateway_id))
    )].filter((id) => !grants.has(id));
    if (!revokedGateways.length) return { revoked_gateways: [], discarded_transfers: 0 };

    let discardedTransfers = 0;
    this.db.exec('BEGIN');
    try {
      for (const gateway of revokedGateways) {
        const pending = this.db.prepare(
          "SELECT id FROM remote_attendance_transfers WHERE gateway_id = ? AND status = 'ready'"
        ).all(gateway);
        for (const entry of pending) {
          this.db.prepare('DELETE FROM remote_attendance_staging WHERE transfer_id = ?')
            .run(entry.id);
          this.db.prepare('DELETE FROM remote_attendance_transfers WHERE id = ?')
            .run(entry.id);
          discardedTransfers++;
        }
        this.db.prepare(
          'DELETE FROM remote_attendance_employee_approvals WHERE gateway_id = ?'
        ).run(gateway);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return { revoked_gateways: revokedGateways, discarded_transfers: discardedTransfers };
  }

  discardUnconfirmedForGateway(gatewayId) {
    const gateway = String(gatewayId || '');
    this._schema();
    this.db.exec('BEGIN');
    try {
      this.db.prepare(`DELETE FROM remote_attendance_staging WHERE transfer_id IN (
        SELECT id FROM remote_attendance_transfers WHERE gateway_id = ? AND status = 'ready'
      )`).run(gateway);
      this.db.prepare("DELETE FROM remote_attendance_transfers WHERE gateway_id = ? AND status = 'ready'")
        .run(gateway);
      this.db.prepare('DELETE FROM remote_attendance_employee_approvals WHERE gateway_id = ?')
        .run(gateway);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  _schema() {
    if (this.schemaReady) return;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS remote_attendance_transfers (
        id TEXT PRIMARY KEY, gateway_id TEXT NOT NULL, device_id INTEGER NOT NULL,
        snapshot_hash TEXT NOT NULL, total_records INTEGER NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, status TEXT NOT NULL,
        office_proof_verified INTEGER NOT NULL DEFAULT 0,
        source_timezone TEXT
      );
    `);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS remote_attendance_staging (
        transfer_id TEXT NOT NULL, gateway_id TEXT NOT NULL,
        source_event_key TEXT NOT NULL, record_index INTEGER NOT NULL,
        employee_code TEXT NOT NULL, check_time TEXT NOT NULL, check_type TEXT NOT NULL,
        is_overtime INTEGER NOT NULL, import_status TEXT NOT NULL DEFAULT 'pending',
        PRIMARY KEY (transfer_id, source_event_key)
      );
    `);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS remote_attendance_import_ledger (
        gateway_id TEXT NOT NULL, source_event_key TEXT NOT NULL,
        attendance_record_id INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (gateway_id, source_event_key)
      );
    `);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS remote_attendance_employee_approvals (
        gateway_id TEXT NOT NULL, source_employee_code TEXT NOT NULL,
        local_employee_id INTEGER NOT NULL, reviewed_by INTEGER NOT NULL,
        reviewed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (gateway_id, source_employee_code)
      );
    `);
    // Previously staged snapshots relied on hashes only. They must never
    // become importable merely because this Desktop is upgraded and a key is
    // subsequently pinned. Legacy rows default to unverified and stay blocked.
    const transferColumns = this.db.prepare(
      'PRAGMA table_info(remote_attendance_transfers)'
    ).all();
    if (!transferColumns.some((column) => column.name === 'office_proof_verified')) {
      this.db.exec(
        'ALTER TABLE remote_attendance_transfers ADD COLUMN office_proof_verified INTEGER NOT NULL DEFAULT 0'
      );
    }
    if (!transferColumns.some((column) => column.name === 'source_timezone')) {
      this.db.exec('ALTER TABLE remote_attendance_transfers ADD COLUMN source_timezone TEXT');
    }
    this.schemaReady = true;
  }

  async receive(gatewayId, deviceId) {
    const gateway = String(gatewayId || '');
    const device = Number(deviceId);
    if (!/^inst_[A-Za-z0-9_-]{20,80}$/.test(gateway) || !Number.isSafeInteger(device) || device <= 0) {
      throw fail('TRANSFER_INVALID_REQUEST', 'Select a valid approved office gateway and device.');
    }
    this._requireAuthorized(gateway);
    const meta = await this.command(gateway, 'attendance.export.open', device);
    try {
      if (!meta || !/^[a-f0-9]{64}$/.test(String(meta.snapshot_hash || ''))
        || !meta.snapshot_id || meta.device_id !== device
        || !Number.isSafeInteger(meta.total_records) || meta.total_records < 0 || meta.total_records > MAX_RECORDS
        || !Number.isSafeInteger(meta.total_pages) || meta.total_pages < 0 || meta.total_pages > MAX_PAGES
        || (meta.total_records === 0) !== (meta.total_pages === 0)) {
        throw fail('TRANSFER_INVALID_SNAPSHOT', 'Office returned invalid attendance export metadata.');
      }
      assertMatchingTimezone(meta.source_timezone, this.localTimezone());
      const records = [];
      let totalBytes = 0;
      for (let pageIndex = 0; pageIndex < meta.total_pages; pageIndex++) {
        this._requireAuthorized(gateway);
        const page = await this.command(gateway, 'attendance.export.page', device, {
          snapshot_id: meta.snapshot_id, page_index: pageIndex,
        });
        const parsed = verifyPage(page, meta, pageIndex);
        totalBytes += Buffer.byteLength(JSON.stringify(parsed), 'utf8');
        if (totalBytes > MAX_TOTAL_BYTES || records.length + parsed.length > MAX_RECORDS) {
          throw fail('TRANSFER_CAPACITY', 'Remote attendance snapshot exceeded safe staging capacity.');
        }
        records.push(...parsed);
      }
      if (records.length !== meta.total_records || digest(records) !== meta.snapshot_hash
        || new Set(records.map((record) => record.source_event_key)).size !== records.length) {
        throw fail('TRANSFER_SNAPSHOT_MISMATCH', 'Attendance snapshot was incomplete or contained duplicate records.');
      }
      this._requireAuthorized(gateway);
      assertMatchingTimezone(meta.source_timezone, this.localTimezone());
      this._schema();
      const transferId = crypto.randomUUID();
      this.db.exec('BEGIN');
      try {
        this.db.prepare(`INSERT INTO remote_attendance_transfers
          (id, gateway_id, device_id, snapshot_hash, total_records, status, office_proof_verified, source_timezone)
          VALUES (?, ?, ?, ?, ?, 'ready', 1, ?)`
        ).run(transferId, gateway, device, meta.snapshot_hash, records.length, meta.source_timezone);
        const insert = this.db.prepare(`INSERT INTO remote_attendance_staging
          (transfer_id, gateway_id, source_event_key, record_index, employee_code, check_time, check_type, is_overtime)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
        records.forEach((record, index) => {
          insert.run(transferId, gateway, record.source_event_key, index, record.employee_code,
            record.check_time, record.check_type, record.is_overtime);
        });
        this.db.exec('COMMIT');
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
      const knownEmployees = new Set(
        this.db.prepare("SELECT employee_id FROM employees WHERE archived_at IS NULL GROUP BY employee_id HAVING COUNT(*) = 1").all()
          .map((employee) => String(employee.employee_id))
      );
      const matched = records.filter((record) => knownEmployees.has(record.employee_code)).length;
      return {
        transfer_id: transferId, records_ready: records.length, device_id: device,
        employee_code_matches: matched,
        employee_code_unmatched: records.length - matched,
      };
    } finally {
      if (typeof meta?.snapshot_id === 'string' && meta.snapshot_id) {
        await this.command(gateway, 'attendance.export.close', device, {
          snapshot_id: meta.snapshot_id,
        }).catch(() => {});
      }
    }
  }

  _approvedEmployee(gatewayId, employeeCode) {
    const row = this.db.prepare(
      'SELECT local_employee_id FROM remote_attendance_employee_approvals WHERE gateway_id = ? AND source_employee_code = ?'
    ).get(gatewayId, employeeCode);
    if (!row) return null;
    const people = this.db.prepare(
      'SELECT id, employee_id, first_name, last_name FROM employees WHERE employee_id = ? AND archived_at IS NULL AND is_active = 1 LIMIT 2'
    ).all(employeeCode);
    if (people.length !== 1 || people[0].id !== row.local_employee_id) return null;
    return people[0];
  }

  approveMatchingEmployee(transferId, employeeCode, reviewerId) {
    this._schema();
    const transfer = this.db.prepare(
      "SELECT * FROM remote_attendance_transfers WHERE id = ? AND status = 'ready' AND office_proof_verified = 1"
    ).get(String(transferId || ''));
    if (!transfer) throw fail('TRANSFER_NOT_READY', 'Verified pending transfer not found.');
    this._requireAuthorized(transfer.gateway_id);
    assertMatchingTimezone(transfer.source_timezone, this.localTimezone());
    const code = String(employeeCode || '');
    const reviewer = Number(reviewerId);
    if (!Number.isSafeInteger(reviewer) || reviewer <= 0) throw fail('AUTH_REQUIRED', 'Sign in first.');
    if (!this.db.prepare(
      'SELECT source_event_key FROM remote_attendance_staging WHERE transfer_id = ? AND employee_code = ? LIMIT 1'
    ).get(transfer.id, code)) throw fail('EMPLOYEE_NOT_STAGED', 'Employee code is absent from this transfer.');
    const people = this.db.prepare(
      'SELECT id FROM employees WHERE employee_id = ? AND archived_at IS NULL AND is_active = 1 LIMIT 2'
    ).all(code);
    if (people.length !== 1) throw fail('EMPLOYEE_IDENTITY_UNMATCHED', 'No unique active local employee matches this code.');
    this.db.prepare(`INSERT INTO remote_attendance_employee_approvals
      (gateway_id, source_employee_code, local_employee_id, reviewed_by)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(gateway_id, source_employee_code) DO UPDATE SET
      local_employee_id = excluded.local_employee_id,
      reviewed_by = excluded.reviewed_by, reviewed_at = CURRENT_TIMESTAMP`
    ).run(transfer.gateway_id, code, people[0].id, reviewer);
    return { approved: true, source_employee_code: code, local_employee_id: people[0].id };
  }

  previewImport(transferId, offset = 0) {
    this._schema();
    const row = this.db.prepare(
      "SELECT * FROM remote_attendance_transfers WHERE id = ? AND status IN ('ready', 'completed')"
    ).get(String(transferId || ''));
    if (!row) throw fail('TRANSFER_NOT_READY', 'Verified transfer not found.');
    if (row.office_proof_verified !== 1) throw fail('TRANSFER_ORIGIN_UNVERIFIED', 'Office signature missing.');
    this._requireAuthorized(row.gateway_id);
    assertMatchingTimezone(row.source_timezone, this.localTimezone());
    const totals = this.db.prepare(`SELECT COUNT(DISTINCT s.employee_code) AS total,
      COUNT(DISTINCT CASE WHEN a.local_employee_id = e.id THEN s.employee_code END) AS reviewed
      FROM remote_attendance_staging s
      LEFT JOIN remote_attendance_employee_approvals a
        ON a.gateway_id = ? AND a.source_employee_code = s.employee_code
      LEFT JOIN employees e ON e.id = a.local_employee_id
        AND e.employee_id = s.employee_code AND e.archived_at IS NULL AND e.is_active = 1
      WHERE s.transfer_id = ?`).get(row.gateway_id, row.id);
    const total = Number(totals?.total || 0);
    const start = Number(offset);
    if (!Number.isSafeInteger(start) || start < 0 || start > total) {
      throw fail('INVALID_MAPPING_PAGE', 'Employee mapping page is invalid.');
    }
    const mappings = this.db.prepare(`SELECT codes.employee_code AS source_employee_code,
      e.id AS local_employee_id, e.first_name, e.last_name,
      CASE WHEN a.local_employee_id = e.id THEN 1 ELSE 0 END AS reviewed
      FROM (
        SELECT DISTINCT employee_code
        FROM remote_attendance_staging WHERE transfer_id = ?
      ) codes
      LEFT JOIN employees e ON e.employee_id = codes.employee_code
        AND e.archived_at IS NULL AND e.is_active = 1
      LEFT JOIN remote_attendance_employee_approvals a
        ON a.gateway_id = ? AND a.source_employee_code = codes.employee_code
      ORDER BY codes.employee_code LIMIT 20 OFFSET ?`
    ).all(row.id, row.gateway_id, start).map((entry) => ({
      source_employee_code: String(entry.source_employee_code),
      local_employee_id: entry.local_employee_id || null,
      local_employee_name: entry.local_employee_id
        ? [entry.first_name, entry.last_name].filter(Boolean).join(' ') : null,
      reviewed: entry.reviewed === 1,
    }));
    return {
      transfer_id: row.id, gateway_id: row.gateway_id,
      device_id: row.device_id, total_records: row.total_records,
      total_employees: total, reviewed_employees: Number(totals?.reviewed || 0),
      mapping_offset: start, mappings,
    };
  }

  importConfirmed(transferId) {
    this._schema();
    const transfer = this.db.prepare(
      "SELECT * FROM remote_attendance_transfers WHERE id = ? AND status IN ('ready', 'completed')"
    ).get(String(transferId || ''));
    if (!transfer) throw fail('TRANSFER_NOT_READY', 'No complete verified attendance transfer is available.');
    if (transfer.office_proof_verified !== 1) {
      throw fail('TRANSFER_ORIGIN_UNVERIFIED',
        'This attendance staging predates office signatures. Receive a new signed snapshot.');
    }
    this._requireAuthorized(transfer.gateway_id);
    assertMatchingTimezone(transfer.source_timezone, this.localTimezone());
    const records = this.db.prepare(
      'SELECT * FROM remote_attendance_staging WHERE transfer_id = ? ORDER BY record_index'
    ).all(transfer.id);
    if (records.length !== transfer.total_records) {
      throw fail('TRANSFER_INCOMPLETE', 'Attendance staging is incomplete.');
    }
    const verificationRows = records.map((record, index) => {
      if (record.record_index !== index) throw fail('TRANSFER_INCOMPLETE', 'Attendance row sequence was modified.');
      return validateRecord(record);
    });
    if (digest(verificationRows) !== transfer.snapshot_hash) {
      throw fail('TRANSFER_SNAPSHOT_MISMATCH', 'Staged attendance records failed the integrity check.');
    }
    // Freeze the destination setting for this whole atomic import.
    const gapMs = this.duplicateGapMs();
    const result = { imported: 0, duplicate: 0, unmatched: 0, affectedRecords: [] };
    this.db.exec('BEGIN');
    try {
      for (const record of records) {
        validateRecord(record);
        const ledger = this.db.prepare(
          'SELECT attendance_record_id FROM remote_attendance_import_ledger WHERE gateway_id = ? AND source_event_key = ?'
        ).get(transfer.gateway_id, record.source_event_key);
        let outcome;
        let attendanceId = ledger?.attendance_record_id || null;
        if (ledger) {
          outcome = 'duplicate';
        } else {
          // Matching employee_code by coincidence does not prove identity.
          // Only reviewed office-to-local mappings may be imported.
          const approved = this._approvedEmployee(transfer.gateway_id, record.employee_code);
          if (!approved) {
            outcome = 'unmatched';
          } else {
            const localEmployeeId = approved.id;
            const exact = this.db.prepare(`SELECT id FROM attendance_records
              WHERE employee_id = ? AND check_time = ? AND check_type = ? AND is_overtime = ? LIMIT 1`
            ).get(localEmployeeId, record.check_time, record.check_type, record.is_overtime);
            // Use the destination AMS duplicate-punch configuration, just as
            // local device synchronization does. Never rely on the PC's OS timezone.
            const near = exact ? null : findNearDuplicate(this.db, {
              employeeId: localEmployeeId, checkTime: record.check_time,
              checkType: record.check_type, gapMs,
            });
            if (exact || near) {
              attendanceId = (exact || near).id;
              outcome = 'duplicate';
            } else {
              const remoteIngestKey = digest(['ams-remote-v1', transfer.gateway_id, record.source_event_key]);
              const inserted = this.db.prepare(`INSERT INTO attendance_records
                (employee_id, check_time, check_type, is_overtime, ingest_key, source)
                VALUES (?, ?, ?, ?, ?, 'import')`
              ).run(localEmployeeId, record.check_time, record.check_type, record.is_overtime, remoteIngestKey);
              attendanceId = inserted.lastInsertRowid;
              outcome = 'imported';
              result.affectedRecords.push({ employee_id: localEmployeeId, check_time: record.check_time });
            }
            this.db.prepare(`INSERT INTO remote_attendance_import_ledger
              (gateway_id, source_event_key, attendance_record_id) VALUES (?, ?, ?)`
            ).run(transfer.gateway_id, record.source_event_key, attendanceId);
          }
        }
        this.db.prepare(`UPDATE remote_attendance_staging SET import_status = ?
          WHERE transfer_id = ? AND source_event_key = ?`
        ).run(outcome, transfer.id, record.source_event_key);
        result[outcome]++;
      }
      this.db.prepare('UPDATE remote_attendance_transfers SET status = ? WHERE id = ?')
        .run(result.unmatched ? 'ready' : 'completed', transfer.id);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return result;
  }
}

module.exports = { AttendanceTransfer, verifyPage, validateRecord, digest };
