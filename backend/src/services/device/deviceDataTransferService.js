const crypto = require('node:crypto');
const { getDb, saveDatabase } = require('../../config/database');
const deviceRepository = require('../../repositories/deviceRepository');
const { withTransaction } = require('../../repositories/db');
const { createPreImportSnapshot, verifySnapshot, inspectSnapshotReadable } = require('../recordsTransferBackup');
const { getCachedSettings } = require('../settings');
const { resyncPunchedEmployees } = require('../sandwichSync');
const { processDeviceLogs, withDeviceLock } = require('./syncService');
const { normalizeDeviceTimestamp } = require('./deviceTimestamp');
const { getDeviceUsers } = require('./deviceUserService');
const { deviceImportPreviewToken, assertDeviceImportReview } = require('./deviceImportReview');

const FORMAT = 'mih-ams-device-data';
const VERSION = 1;
const MAX_USERS = 10000;
const MAX_ATTENDANCE = 100000;
const MAX_PACKAGE_BYTES = 25 * 1024 * 1024;

function db() {
  return getDb();
}

function text(value, maxLength = 255) {
  return String(value ?? '').trim().slice(0, maxLength);
}

function integer(value, fallback = 0) {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) ? parsed : fallback;
}

function checksumPackage(packageData) {
  const material = {
    format: packageData.format,
    version: packageData.version,
    package_id: packageData.package_id,
    exported_at: packageData.exported_at,
    counts: packageData.counts,
    data: packageData.data,
  };
  return crypto.createHash('sha256').update(JSON.stringify(material)).digest('hex');
}

function sanitizeExportUser(raw = {}) {
  const employeeCode = text(raw.mapping?.employee_code, 100);
  const employeeName = text(raw.mapping?.employee_name, 200);
  return {
    device_user_id: text(raw.device_user_id ?? raw.userId, 32),
    uid: integer(raw.uid, 0),
    name: text(raw.name, 100),
    privilege: integer(raw.privilege ?? raw.role, 0),
    card_no: raw.card_no === null || raw.card_no === undefined || raw.card_no === ''
      ? null
      : text(raw.card_no, 32),
    employee: employeeCode ? {
      employee_code: employeeCode,
      employee_name: employeeName || text(raw.name, 200),
    } : null,
  };
}

function sanitizeExportAttendance(raw = {}) {
  const checkTimeValue = raw.checkTime ?? raw.record_time ?? raw.raw_check_time;
  const checkTime = checkTimeValue instanceof Date
    ? checkTimeValue.toISOString()
    : text(checkTimeValue, 64);
  return {
    enroll_id: text(raw.enrollId ?? raw.user_id ?? raw.enroll_id, 32),
    device_record_id: raw.deviceRecordId ?? raw.uid ?? raw.device_record_id ?? null,
    verify_mode: raw.verifyMode ?? raw.type ?? raw.verify_mode ?? null,
    in_out_mode: raw.inOutMode ?? raw.state ?? raw.in_out_mode ?? null,
    check_time: checkTime,
    check_type: raw.checkType ?? raw.check_type ?? null,
    is_overtime: !!(raw.isOvertime ?? raw.is_overtime),
  };
}

function buildDeviceDataPackage({ source, users = [], attendance = [], timezone = 'Asia/Kathmandu', exportedAt = null }) {
  const transferKey = text(source?.transfer_key, 64);
  if (!transferKey) throw new Error('The device does not have a transfer identity.');
  if (!Array.isArray(users) || users.length > MAX_USERS) {
    throw new Error(`A device-data package can contain at most ${MAX_USERS.toLocaleString()} users.`);
  }
  if (!Array.isArray(attendance) || attendance.length > MAX_ATTENDANCE) {
    throw new Error(`A device-data package can contain at most ${MAX_ATTENDANCE.toLocaleString()} attendance logs.`);
  }

  const exported_at = exportedAt || new Date().toISOString();
  const payload = {
    source: {
      transfer_key: transferKey,
      name: text(source.name, 120) || 'Biometric device',
      ip_address: text(source.ip_address, 64),
      port: integer(source.port, 4370),
      model: text(source.model, 120) || 'ZKTeco device',
      location: text(source.location, 200) || null,
    },
    timezone: text(timezone, 80) || 'Asia/Kathmandu',
    users: users.map(sanitizeExportUser),
    attendance: attendance.map(sanitizeExportAttendance),
  };

  const packageData = {
    format: FORMAT,
    version: VERSION,
    package_id: crypto.randomUUID(),
    exported_at,
    counts: {
      users: payload.users.length,
      attendance: payload.attendance.length,
    },
    data: payload,
  };
  packageData.checksum = {
    algorithm: 'sha256',
    value: checksumPackage(packageData),
  };
  return packageData;
}

// Serialize the exact bytes delivered to the browser. The download and the
// importer share one 25 MiB cap so AMS never exports a file it will reject.
function serializeDeviceDataPackage(packageData, maxBytes = MAX_PACKAGE_BYTES) {
  const payload = Buffer.from(JSON.stringify(packageData), 'utf8');
  if (payload.length > maxBytes) {
    const error = new Error('Device-data export exceeds the 25 MB transfer limit. Reduce the stored history before exporting.');
    error.statusCode = 413;
    error.code = 'DEVICE_DATA_EXPORT_TOO_LARGE';
    throw error;
  }
  return payload;
}

function invalidPackage(message) {
  const error = new Error(message);
  error.statusCode = 400;
  error.code = 'INVALID_DEVICE_DATA_PACKAGE';
  return error;
}

function validateDeviceDataPackage(packageData) {
  if (!packageData || typeof packageData !== 'object' || Array.isArray(packageData)) {
    throw invalidPackage('Choose a valid AMS device-data file.');
  }
  const bytes = Buffer.byteLength(JSON.stringify(packageData));
  if (bytes > MAX_PACKAGE_BYTES) {
    throw invalidPackage('This device-data file is larger than the supported 25 MB limit.');
  }
  if (packageData.format !== FORMAT || Number(packageData.version) !== VERSION) {
    throw invalidPackage('This file is not a supported AMS device-data package.');
  }
  if (!packageData.data || typeof packageData.data !== 'object') {
    throw invalidPackage('The device-data package has no readable payload.');
  }
  if (!text(packageData.package_id, 64) || !Number.isFinite(new Date(packageData.exported_at).getTime())) {
    throw invalidPackage('The device-data package has invalid export metadata.');
  }
  const users = packageData.data.users;
  const attendance = packageData.data.attendance;
  if (!Array.isArray(users) || users.length > MAX_USERS) {
    throw invalidPackage(`The package must contain no more than ${MAX_USERS.toLocaleString()} users.`);
  }
  if (!Array.isArray(attendance) || attendance.length > MAX_ATTENDANCE) {
    throw invalidPackage(`The package must contain no more than ${MAX_ATTENDANCE.toLocaleString()} attendance logs.`);
  }
  if (Number(packageData.counts?.users) !== users.length ||
      Number(packageData.counts?.attendance) !== attendance.length) {
    throw invalidPackage('The device-data package counts do not match its contents.');
  }
  const expected = checksumPackage(packageData);
  if (packageData.checksum?.algorithm !== 'sha256' || packageData.checksum?.value !== expected) {
    throw invalidPackage('The device-data checksum is invalid. The file may be incomplete or modified.');
  }
  if (!text(packageData.data.source?.transfer_key, 64)) {
    throw invalidPackage('The package is missing its device identity.');
  }

  const seenDeviceUserIds = new Set();
  for (const user of users) {
    const deviceUserId = integer(user?.device_user_id, 0);
    if (!/^\d{1,10}$/.test(text(user?.device_user_id, 32)) || deviceUserId < 1 || deviceUserId > 3000) {
      throw invalidPackage('The package contains an invalid device user ID.');
    }
    if (seenDeviceUserIds.has(String(deviceUserId))) {
      throw invalidPackage('The package contains a repeated device user ID.');
    }
    seenDeviceUserIds.add(String(deviceUserId));
  }
  for (const record of attendance) {
    if (!/^\d{1,10}$/.test(text(record?.enroll_id, 32))) {
      throw invalidPackage('The package contains an invalid attendance user ID.');
    }
    const time = normalizeDeviceTimestamp(record?.check_time, packageData.data.timezone || 'Asia/Kathmandu');
    if (time.error) {
      throw invalidPackage('The package contains an invalid or ambiguous attendance time. ' + time.error);
    }
  }
  return packageData;
}

function packageLogToDeviceLog(record) {
  const state = integer(record.in_out_mode, -1);
  const stateMap = {
    0: { checkType: 'check_in', isOvertime: false },
    1: { checkType: 'check_out', isOvertime: false },
    2: { checkType: 'check_out', isOvertime: false },
    3: { checkType: 'check_in', isOvertime: false },
    4: { checkType: 'check_in', isOvertime: true },
    5: { checkType: 'check_out', isOvertime: true },
  };
  const mapped = stateMap[state] || { checkType: null, isOvertime: false };
  return {
    enrollId: text(record.enroll_id, 32),
    deviceRecordId: record.device_record_id ?? null,
    verifyMode: record.verify_mode ?? null,
    inOutMode: record.in_out_mode ?? null,
    checkTime: record.check_time,
    checkType: mapped.checkType,
    isOvertime: mapped.isOvertime,
  };
}

function ensureSourceDevice(source) {
  const transferKey = text(source.transfer_key, 64);
  let device = db().prepare('SELECT * FROM device_configs WHERE transfer_key = ?').get(transferKey);
  if (device) return device;

  const result = db().prepare(`
    INSERT INTO device_configs (
      name, ip_address, port, model, location, connection_mode, transfer_key,
      is_active, auto_sync_enabled
    ) VALUES (?, ?, ?, ?, ?, 'offline', ?, 0, 0)
  `).run(
    `${text(source.name, 100) || 'Biometric device'} (Imported)`,
    text(source.ip_address, 64) || '0.0.0.0',
    integer(source.port, 4370),
    text(source.model, 120) || 'ZKTeco device',
    text(source.location, 200) || null,
    transferKey
  );
  return deviceRepository.findById(result.lastInsertRowid);
}

function splitEmployeeName(name) {
  const parts = text(name, 200).split(/\s+/).filter(Boolean);
  const firstName = parts.shift() || 'Device';
  return { firstName, lastName: parts.join(' ') || 'User' };
}

function earliestAttendanceDate(packageData, deviceUserId) {
  let earliest = null;
  for (const record of packageData.data.attendance) {
    if (String(record.enroll_id) !== String(deviceUserId)) continue;
    const date = String(record.check_time).slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(date) && (!earliest || date < earliest)) earliest = date;
  }
  return earliest;
}

function generatedEmployeeCode(transferKey, deviceUserId) {
  return `K40-${transferKey.replace(/[^a-z0-9]/gi, '').slice(0, 8).toUpperCase()}-${deviceUserId}`;
}

function attendanceDateRange(records = []) {
  let from = null;
  let to = null;
  for (const record of records) {
    const date = text(record?.normalizedCheckTime ?? record?.check_time, 64).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    if (!from || date < from) from = date;
    if (!to || date > to) to = date;
  }
  return from && to ? { from, to } : null;
}

function selectedPackageData(packageData, selectedDeviceUserIds) {
  if (selectedDeviceUserIds === undefined || selectedDeviceUserIds === null) {
    return {
      users: packageData.data.users,
      attendance: packageData.data.attendance,
    };
  }
  if (!Array.isArray(selectedDeviceUserIds) || selectedDeviceUserIds.length === 0) {
    throw invalidPackage('Select at least one device user to import.');
  }

  const requested = new Set(selectedDeviceUserIds.map((value) => text(value, 32)).filter(Boolean));
  if (requested.size !== selectedDeviceUserIds.length) {
    throw invalidPackage('The selected device users contain duplicate IDs.');
  }
  const available = new Set(packageData.data.users.map((user) => text(user.device_user_id, 32)));
  for (const deviceUserId of requested) {
    if (!available.has(deviceUserId)) {
      throw invalidPackage(`Selected device user ${deviceUserId} is not present in this package.`);
    }
  }

  return {
    users: packageData.data.users.filter((user) => requested.has(text(user.device_user_id, 32))),
    attendance: packageData.data.attendance.filter((record) => requested.has(text(record.enroll_id, 32))),
  };
}

function prepareUsers(packageData, device, usersToPrepare, { createUnmappedEmployees = false } = {}) {
  const summary = {
    total: usersToPrepare.length,
    created: 0,
    linked_existing: 0,
    already_linked: 0,
    needs_review: 0,
    conflicts: 0,
  };

  withTransaction(() => {
    for (const user of usersToPrepare) {
      const deviceUserId = text(user.device_user_id, 32);
      const hintedCode = text(user.employee?.employee_code, 100);
      const employeeCode = hintedCode || (createUnmappedEmployees
        ? generatedEmployeeCode(packageData.data.source.transfer_key, deviceUserId)
        : '');

      const existingUserMapping = db().prepare(`
        SELECT dum.*, e.employee_id AS employee_code
          FROM device_user_mapping dum
          JOIN employees e ON e.id = dum.employee_id
         WHERE dum.device_id = ?
           AND CAST(dum.device_user_id AS TEXT) = ?
      `).get(device.id, deviceUserId);
      if (existingUserMapping) {
        // If a package omitted an employee hint, retain the locally verified
        // device mapping instead of replacing it with a generated code.
        if (!hintedCode || String(existingUserMapping.employee_code) === hintedCode) {
          summary.already_linked += 1;
          summary.linked_existing += 1;
        } else {
          summary.conflicts += 1;
        }
        continue;
      }
      if (!employeeCode) {
        summary.needs_review += 1;
        continue;
      }

      let employee = db().prepare('SELECT * FROM employees WHERE employee_id = ?').get(employeeCode);
      let createdEmployee = false;
      if (employee && (Number(employee.is_active) !== 1 || employee.archived_at)) {
        summary.conflicts += 1;
        continue;
      }
      if (!employee) {
        const names = splitEmployeeName(user.employee?.employee_name || user.name);
        const result = db().prepare(`
          INSERT INTO employees (
            employee_id, first_name, last_name, device_enroll_id,
            device_display_name, hire_date, is_active
          ) VALUES (?, ?, ?, ?, ?, ?, 1)
        `).run(
          employeeCode,
          names.firstName,
          names.lastName,
          deviceUserId,
          text(user.name, 24) || null,
          earliestAttendanceDate(packageData, deviceUserId)
        );
        employee = db().prepare('SELECT * FROM employees WHERE id = ?').get(result.lastInsertRowid);
        createdEmployee = true;
        summary.created += 1;
      }

      const byEmployee = db().prepare(
        'SELECT * FROM device_user_mapping WHERE device_id = ? AND employee_id = ?'
      ).get(device.id, employee.id);
      if (byEmployee && String(byEmployee.device_user_id) !== deviceUserId) {
        summary.conflicts += 1;
        continue;
      }
      if (byEmployee) {
        summary.already_linked += 1;
        summary.linked_existing += 1;
        continue;
      }

      db().prepare(`
        INSERT INTO device_user_mapping (
          device_id, employee_id, device_user_id, device_user_name, direction, sync_status
        ) VALUES (?, ?, ?, ?, 0, 'synced')
      `).run(device.id, employee.id, deviceUserId, text(user.name, 100) || null);
      if (!createdEmployee) summary.linked_existing += 1;
    }
  });
  return summary;
}

function previewDeviceDataPackage(packageData) {
  validateDeviceDataPackage(packageData);
  const existingDevice = db().prepare('SELECT id FROM device_configs WHERE transfer_key = ?')
    .get(packageData.data.source.transfer_key);
  const attendanceByUser = new Map();
  for (const record of packageData.data.attendance) {
    const deviceUserId = text(record.enroll_id, 32);
    const current = attendanceByUser.get(deviceUserId) || { count: 0, records: [] };
    current.count += 1;
    current.records.push(record);
    attendanceByUser.set(deviceUserId, current);
  }
  const preview = {
    package_id: packageData.package_id,
    exported_at: packageData.exported_at,
    source: packageData.data.source,
    counts: { ...packageData.counts },
    date_range: attendanceDateRange(packageData.data.attendance),
    existing_source: !!existingDevice,
    users: { already_linked: 0, link_existing: 0, create_from_hint: 0, needs_review: 0, conflicts: 0, items: [] },
  };
  for (const user of packageData.data.users) {
    const deviceUserId = text(user.device_user_id, 32);
    const code = text(user.employee?.employee_code, 100);
    let importStatus = 'needs_review';
    let employeeCode = code || null;
    let employeeName = text(user.employee?.employee_name, 200) || null;

    const mapping = existingDevice
      ? db().prepare(`
          SELECT e.employee_id, e.first_name, e.last_name, e.is_active, e.archived_at
            FROM device_user_mapping dum
            JOIN employees e ON e.id = dum.employee_id
           WHERE dum.device_id = ? AND CAST(dum.device_user_id AS TEXT) = ?
           LIMIT 1
        `).get(existingDevice.id, deviceUserId)
      : null;

    if (mapping) {
      employeeCode = mapping.employee_id;
      employeeName = `${mapping.first_name || ''} ${mapping.last_name || ''}`.trim();
      importStatus = Number(mapping.is_active) === 1 && !mapping.archived_at && (!code || code === mapping.employee_id)
        ? 'already_linked'
        : 'conflict';
    } else if (code) {
      const employee = db().prepare('SELECT id, first_name, last_name, is_active, archived_at FROM employees WHERE employee_id = ?').get(code);
      if (!employee) {
        importStatus = 'create_from_hint';
      } else if (Number(employee.is_active) === 1 && !employee.archived_at) {
        // The destination name is authoritative for a proposed existing link.
        employeeName = `${employee.first_name || ''} ${employee.last_name || ''}`.trim();
        const mappedElsewhere = existingDevice
          ? db().prepare('SELECT device_user_id FROM device_user_mapping WHERE device_id = ? AND employee_id = ?')
            .get(existingDevice.id, employee.id)
          : null;
        importStatus = mappedElsewhere && String(mappedElsewhere.device_user_id) !== deviceUserId
          ? 'conflict'
          : 'link_existing';
      } else {
        importStatus = 'conflict';
      }
    }

    const summaryKey = importStatus === 'conflict' ? 'conflicts' : importStatus;
    preview.users[summaryKey] += 1;
    const attendance = attendanceByUser.get(deviceUserId) || { count: 0, records: [] };
    preview.users.items.push({
      device_user_id: deviceUserId,
      uid: integer(user.uid, 0),
      name: text(user.name, 100) || 'Unnamed user',
      privilege: integer(user.privilege, 0),
      card_no: user.card_no ?? null,
      employee_code: employeeCode,
      employee_name: employeeName,
      import_status: importStatus,
      importable: importStatus !== 'conflict',
      attendance_count: attendance.count,
      date_range: attendanceDateRange(attendance.records),
    });
  }
  preview.preview_token = deviceImportPreviewToken(packageData, preview);
  return preview;
}

async function importDeviceDataPackage(packageData, options = {}) {
  // Do not create a backup, device row or employee until consent is current.
  const preview = previewDeviceDataPackage(packageData);
  assertDeviceImportReview(preview, options);
  const selected = selectedPackageData(packageData, options.selectedDeviceUserIds);
  // A device package may contain multiple user selections, and retrying after
  // resolving an unmatched user is legitimate. Snapshot before any potential
  // device, employee, mapping or attendance write, including retried imports.
  const snapshot = createPreImportSnapshot();
  if (!verifySnapshot(snapshot) || !(await inspectSnapshotReadable(snapshot)).valid) {
    throw invalidPackage('Could not verify the SQLite recovery snapshot. Device data was not imported.');
  }
  // Independent backup verification awaited I/O; close that race by checking
  // the current destination mapping review again immediately before writes.
  assertDeviceImportReview(previewDeviceDataPackage(packageData), options);
  const device = ensureSourceDevice(packageData.data.source);
  const users = prepareUsers(packageData, device, selected.users, options);
  const logs = selected.attendance.map(packageLogToDeviceLog);
  const settings = {
    ...getCachedSettings(),
    timezone: packageData.data.timezone || getCachedSettings().timezone || 'Asia/Kathmandu',
  };
  let processed;
  try {
    // Hold the per-device operation lock for the entire offline batch
    // sequence. Each 50-event chunk is transaction-atomic; successful prior
    // chunks remain committed and recoverable from the verified snapshot.
    processed = await withDeviceLock(device.id, () => processDeviceLogs(
      logs, device, settings, { atomicChunkSize: 50 }
    ));
  } catch (error) {
    // The offline source device and employee mappings were prepared before
    // attendance chunks began. They may already exist even if the first chunk
    // failed. Never imply a failed import was completely rolled back.
    const committedBatches = Number(error.committedDeviceImportBatches || 0);
    const partial = new Error(
      committedBatches > 0
        ? 'Device import stopped after some verified attendance batches were saved. Earlier punches, employees and mappings may remain in AMS. Review before retrying.'
        : 'Device import stopped before an attendance batch completed. The imported source device and employee mappings may still exist in AMS. Review before retrying.'
    );
    partial.statusCode = 409;
    partial.code = 'DEVICE_IMPORT_PARTIAL';
    partial.partialImport = true;
    partial.committedBatches = committedBatches;
    partial.identitiesMayRemain = true;
    partial.backupVerified = true;
    partial.preparedUsers = users;
    throw partial;
  }
  if (processed.importedRecords.length > 0) {
    try {
      await resyncPunchedEmployees(processed.importedRecords);
    } catch (error) {
      console.warn(`[DeviceTransfer] Attendance summary refresh failed: ${error.message}`);
    }
  }

  // Store different selections and materially different retry outcomes, while
  // deduplicating identical retry summaries. Existing history rows remain
  // unchanged and visible after migration.
  const selectionDigest = crypto.createHash('sha256').update(JSON.stringify(
    selected.users.map((user) => String(user.device_user_id)).sort()
  )).digest('hex');
  const outcomeDigest = crypto.createHash('sha256').update(JSON.stringify({
    users, sync: processed.sync, date_range: attendanceDateRange(processed.records),
  })).digest('hex');
  db().prepare(`
    INSERT OR IGNORE INTO device_transfer_imports (
      package_id, checksum, source_transfer_key, source_name, device_id, exported_at,
      users_total, attendance_total, employees_created, employees_linked,
      employees_needing_review, attendance_imported, attendance_duplicate,
      attendance_unmatched, attendance_unknown_state, attendance_errors,
      selection_digest, outcome_digest
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    text(packageData.package_id, 64),
    packageData.checksum.value,
    packageData.data.source.transfer_key,
    packageData.data.source.name,
    device.id,
    packageData.exported_at,
    selected.users.length,
    logs.length,
    users.created,
    users.linked_existing,
    users.needs_review + users.conflicts,
    processed.sync.imported,
    processed.sync.duplicate,
    processed.sync.unmatched,
    processed.sync.unknown_state,
    processed.sync.errors,
    selectionDigest,
    outcomeDigest
  );
  saveDatabase();

  return {
    source: { id: device.id, name: device.name },
    users,
    attendance: processed.sync,
    date_range: attendanceDateRange(processed.records),
    backup_verified: true,
  };
}

function ensureDeviceTransferKey(deviceId) {
  const device = deviceRepository.findById(deviceId);
  if (!device) {
    const error = new Error('Device not found.');
    error.statusCode = 404;
    throw error;
  }
  if (device.connection_mode === 'offline') {
    const error = new Error('Imported offline sources cannot be exported as physical devices.');
    error.statusCode = 400;
    throw error;
  }
  if (!device.transfer_key) {
    db().prepare("UPDATE device_configs SET transfer_key = ?, updated_at = datetime('now') WHERE id = ?")
      .run(crypto.randomUUID(), device.id);
  }
  return deviceRepository.findById(device.id);
}

async function exportDeviceDataPackage(deviceId) {
  const device = ensureDeviceTransferKey(deviceId);
  const users = await getDeviceUsers(device.id);
  const rawRows = db().prepare(`
    SELECT raw_payload
      FROM raw_device_events
     WHERE device_id = ?
     ORDER BY normalized_check_time ASC, id ASC
  `).all(device.id);
  if (rawRows.length > MAX_ATTENDANCE) {
    const error = new Error(`This device has more than ${MAX_ATTENDANCE.toLocaleString()} stored logs. Export a smaller archive before continuing.`);
    error.statusCode = 413;
    throw error;
  }
  const attendance = rawRows.map((row) => {
    try {
      return JSON.parse(row.raw_payload);
    } catch (_) {
      const error = new Error('A stored device event is damaged and cannot be exported safely.');
      error.statusCode = 500;
      throw error;
    }
  });
  const settings = getCachedSettings();
  return buildDeviceDataPackage({
    source: device,
    users,
    attendance,
    timezone: settings.timezone || 'Asia/Kathmandu',
  });
}

function listDeviceTransferImports(limit = 20) {
  const safeLimit = Math.min(Math.max(integer(limit, 20), 1), 100);
  return db().prepare(`
    SELECT *
      FROM device_transfer_imports
     ORDER BY imported_at DESC, id DESC
     LIMIT ?
  `).all(safeLimit);
}

module.exports = {
  FORMAT,
  VERSION,
  buildDeviceDataPackage,
  validateDeviceDataPackage,
  serializeDeviceDataPackage,
  previewDeviceDataPackage,
  importDeviceDataPackage,
  exportDeviceDataPackage,
  listDeviceTransferImports,
};
