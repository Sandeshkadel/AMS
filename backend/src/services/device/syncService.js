const { getDb, saveDatabase } = require('../../config/database');
function db() { return getDb(); }
const connectionManager = require('./connectionManager');
const deviceEventRepository = require('../../repositories/deviceEventRepository');
const attendanceRepository = require('../../repositories/attendanceRepository');
const { getCachedSettings } = require('../settings');
const { normalizeDeviceTimestamp } = require('./deviceTimestamp');
const { notifyInvalidPunchSequence } = require('../attendanceNotificationService');
const { buildAttendanceEventDto } = require('../attendanceEventDto');
const { resyncPunchedEmployees } = require('../sandwichSync');
const { validateDevicePunchType } = require('./punchState');

const deviceLocks = new Map();
const eventListeners = new Set();
const operationStateMap = new Map();
let io = null;

function createMutex() {
  let locked = false;
  const queue = [];
  return {
    acquire() { return new Promise(resolve => { if (!locked) { locked = true; resolve(); return; } queue.push(resolve); }); },
    release() { if (queue.length > 0) { queue.shift()(); return; } locked = false; },
  };
}

function getDeviceLock(deviceId) {
  if (!deviceLocks.has(deviceId)) deviceLocks.set(deviceId, createMutex());
  return deviceLocks.get(deviceId);
}

async function withDeviceLock(deviceId, fn) {
  const lock = getDeviceLock(deviceId);
  await lock.acquire();
  try { return await fn(); } finally { lock.release(); }
}

function operationSnapshot(deviceId) {
  const current = operationStateMap.get(deviceId);
  if (!current) return {
    active: false,
    deviceId,
    type: null,
    stage: null,
    startedAt: null,
    fetched: 0,
    total: null,
    processed: 0,
    message: null,
  };
  return { ...current };
}

function publishOperation(deviceId, patch = {}) {
  const previous = operationStateMap.get(deviceId) || {
    active: true,
    deviceId,
    type: 'device-operation',
    stage: 'starting',
    startedAt: new Date().toISOString(),
    fetched: 0,
    total: null,
    processed: 0,
    message: null,
  };
  const next = {
    ...previous,
    ...patch,
    active: patch.active === undefined ? true : !!patch.active,
    deviceId,
  };
  if (!next.startedAt) next.startedAt = new Date().toISOString();

  if (next.active) operationStateMap.set(deviceId, next);
  else operationStateMap.delete(deviceId);

  emitEvent('device:operation', next);
  return next;
}

function finishOperation(deviceId, patch = {}) {
  const current = operationStateMap.get(deviceId) || { deviceId };
  const finalState = {
    ...current,
    ...patch,
    active: false,
    deviceId,
    finishedAt: new Date().toISOString(),
  };
  operationStateMap.delete(deviceId);
  emitEvent('device:operation', finalState);
  return finalState;
}

function getDeviceOperationStatus(deviceId) {
  return operationSnapshot(deviceId);
}

function yieldToEventLoop() {
  return new Promise((resolve) => setImmediate(resolve));
}

function setSocketIO(socketIO) { io = socketIO; }

function emitEvent(event, data) {
  if (io) io.to('company').emit(event, data);
  for (const listener of eventListeners) {
    try { listener(event, data); } catch (error) {
      console.error('[SyncService] Event listener failed:', error.message);
    }
  }
}

function subscribeEvents(listener) {
  if (typeof listener !== 'function') throw new Error('Sync event listener must be a function.');
  eventListeners.add(listener);
  return () => eventListeners.delete(listener);
}

function deviceInfoPayload(deviceConfig) {
  return {
    id: deviceConfig.id,
    name: deviceConfig.name,
    ip: deviceConfig.ip_address,
    model: deviceConfig.model || null,
  };
}

function employeeForDeviceLog(outcome) {
  if (outcome?.employee) return outcome.employee;
  const dto = outcome?.record;
  if (!dto) return null;
  return {
    id: dto.employee_id,
    employee_id: dto.emp_code,
    first_name: dto.emp_name,
    last_name: '',
  };
}

function buildDeviceLogRecord(raw, normalizedCheckTime, outcome = {}) {
  const employee = employeeForDeviceLog(outcome);
  const employeeName = employee
    ? String(`${employee.first_name || ''} ${employee.last_name || ''}`).trim()
    : null;

  return {
    ...raw,
    enrollId: raw?.enrollId != null ? String(raw.enrollId) : '',
    checkTime: raw?.checkTime,
    normalizedCheckTime,
    checkType: raw?.checkType || null,
    isOvertime: !!raw?.isOvertime,
    employeeId: employee?.id ?? null,
    employeeCode: employee?.employee_id ?? outcome?.record?.emp_code ?? null,
    employeeName: employeeName || outcome?.record?.emp_name || null,
    ingestStatus: outcome.status || 'pending',
    ingestKey: outcome.ingestKey || null,
    attendanceRecordId: outcome.record?.id ?? outcome.attendanceRecordId ?? null,
    diagnostic: outcome.error || null,
  };
}

function buildEmployeeSummary(records) {
  const grouped = new Map();
  for (const record of records) {
    const enrollId = String(record.enrollId || '');
    if (!grouped.has(enrollId)) {
      grouped.set(enrollId, {
        enrollId,
        employeeName: record.employeeName || null,
        employeeCode: record.employeeCode || null,
        total: 0,
        checkIns: 0,
        checkOuts: 0,
        unknownStates: 0,
        uniqueDays: 0,
        firstDate: null,
        lastDate: null,
        _days: new Set(),
      });
    }
    const row = grouped.get(enrollId);
    row.total += 1;
    if (record.checkType === 'check_in') row.checkIns += 1;
    else if (record.checkType === 'check_out') row.checkOuts += 1;
    else row.unknownStates += 1;

    const date = String(record.normalizedCheckTime || record.checkTime || '').slice(0, 10);
    if (date) {
      row._days.add(date);
      if (!row.firstDate || date < row.firstDate) row.firstDate = date;
      if (!row.lastDate || date > row.lastDate) row.lastDate = date;
    }
    if (!row.employeeName && record.employeeName) row.employeeName = record.employeeName;
    if (!row.employeeCode && record.employeeCode) row.employeeCode = record.employeeCode;
  }

  return Array.from(grouped.values())
    .map((row) => {
      const result = { ...row, uniqueDays: row._days.size };
      delete result._days;
      return result;
    })
    .sort((a, b) => String(a.enrollId).localeCompare(String(b.enrollId), undefined, { numeric: true }));
}

function buildLogSummary(records) {
  return {
    totalRecords: records.length,
    totalEmployees: new Set(records.map((record) => String(record.enrollId || ''))).size,
    totalCheckIns: records.filter((record) => record.checkType === 'check_in').length,
    totalCheckOuts: records.filter((record) => record.checkType === 'check_out').length,
    totalUnknownStates: records.filter((record) => !record.checkType).length,
  };
}

// Public realtime/live path: one event, one synchronous transaction.
// Offline chunks call the internal helper under their own transaction.
function syncSingleRecord(record, deviceConfig, timezone, settings = getCachedSettings()) {
  db().exec('BEGIN');
  try {
    const outcome = ingestRecordInTransaction(record, deviceConfig, timezone, settings);
    db().exec('COMMIT');
    return outcome;
  } catch (error) {
    try { db().exec('ROLLBACK'); } catch (_) {}
    throw error;
  }
}

function ingestRecordInTransaction(record, deviceConfig, timezone, settings) {
  const normalized = normalizeDeviceTimestamp(record.checkTime, timezone || 'Asia/Kathmandu');
  const sqliteDate = normalized.value;
  const staged = deviceEventRepository.stage(record, deviceConfig, sqliteDate);
  const baseOutcome = {
    ingestKey: staged.ingest_key,
    normalizedCheckTime: sqliteDate,
  };

  if (normalized.error) {
    deviceEventRepository.markStatus(staged.ingest_key, 'error', { errorMessage: normalized.error });
    return { ...baseOutcome, status: 'error', error: normalized.error };
  }

  if (!staged.is_new && staged.ingest_status === 'imported') {
    const existing = staged.attendance_record_id
      ? attendanceRepository.findById(staged.attendance_record_id)
      : null;
    const dto = existing ? buildAttendanceEventDto(existing, deviceInfoPayload(deviceConfig)) : null;
    return { ...baseOutcome, status: 'duplicate', record: dto, attendanceRecordId: staged.attendance_record_id || null };
  }
  if (!staged.is_new && staged.ingest_status === 'duplicate') {
    return { ...baseOutcome, status: 'duplicate', attendanceRecordId: staged.attendance_record_id || null };
  }
  if (!staged.is_new && staged.ingest_status === 'unknown_state') {
    return { ...baseOutcome, status: 'unknown_state', error: staged.error_message || null };
  }

  const punchType = validateDevicePunchType(record);
  if (!punchType.valid) {
    const mismatch = punchType.hasRawState && punchType.expectedType &&
      ['check_in', 'check_out'].includes(record?.checkType);
    const status = mismatch ? 'error' : 'unknown_state';
    const message = mismatch
      ? `K40 status conflict: raw state ${punchType.rawState} means ${punchType.expectedType} (overtime=${punchType.expectedOvertime}), but the imported punch was ${punchType.actualType} (overtime=${punchType.actualOvertime}). No attendance was created from this inconsistent record.`
      : `Unsupported ZKTeco punch state: ${record?.inOutMode ?? record?.state ?? 'unknown'}`;
    deviceEventRepository.markStatus(staged.ingest_key, status, { errorMessage: message });
    return { ...baseOutcome, status, error: message };
  }

  // Device punches are resolved only through the per-device mapping table.
  // A global enroll-ID fallback is intentionally avoided because the same
  // enroll ID can represent different people on different terminals.
  const emp = deviceConfig?.id
    ? db().prepare(
        `SELECT e.id, e.first_name, e.last_name, e.employee_id, e.device_enroll_id
           FROM device_user_mapping dum
           JOIN employees e ON e.id = dum.employee_id
          WHERE dum.device_id = ?
            AND CAST(dum.device_user_id AS TEXT) = ?
            AND e.is_active = 1
            AND e.archived_at IS NULL
          LIMIT 1`
      ).get(deviceConfig.id, String(record.enrollId))
    : null;

  if (!emp) {
    const message = `No active device mapping for enroll ID ${record.enrollId}`;
    deviceEventRepository.markStatus(staged.ingest_key, 'unmatched', { errorMessage: message });
    return { ...baseOutcome, status: 'unmatched', error: message };
  }

  const incomingType = record.checkType;
  const incomingOvertime = record.isOvertime ? 1 : 0;

  const exact = db().prepare(
    'SELECT id FROM attendance_records WHERE employee_id = ? AND check_time = ? AND check_type = ? AND is_overtime = ? LIMIT 1'
  ).get(emp.id, sqliteDate, incomingType, incomingOvertime);
  if (exact) {
    deviceEventRepository.markStatus(staged.ingest_key, 'duplicate', {
      employeeId: emp.id,
      attendanceRecordId: exact.id,
      checkType: incomingType,
      isOvertime: incomingOvertime,
    });
    return { ...baseOutcome, status: 'duplicate', employee: emp, attendanceRecordId: exact.id };
  }

  // Do not discard near-in-time punches here. They may be real short outings.
  // Consecutive same-button double presses remain visible in the raw/event log
  // and are marked grey/ignored by the shared workday calculator.

  const deviceSerial = record.deviceSerial || record.serialNumber || null;
  let insertResult;
  try {
    insertResult = db().prepare(
      `INSERT INTO attendance_records (
        employee_id, check_time, check_type, is_overtime,
        device_id, device_ip, device_model, device_serial, device_sn,
        ingest_key, source
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'device')`
    ).run(
      emp.id, sqliteDate, incomingType, incomingOvertime,
      deviceConfig.id || null, deviceConfig.ip_address || null,
      deviceConfig.model || null, deviceSerial, deviceSerial, staged.ingest_key
    );
  } catch (error) {
    if (String(error.message || '').includes('UNIQUE')) {
      const existing = db().prepare('SELECT id FROM attendance_records WHERE ingest_key = ? LIMIT 1').get(staged.ingest_key);
      if (existing) {
        deviceEventRepository.markStatus(staged.ingest_key, 'imported', {
          employeeId: emp.id, attendanceRecordId: existing.id,
          checkType: incomingType, isOvertime: incomingOvertime,
        });
        return { ...baseOutcome, status: 'duplicate', employee: emp, attendanceRecordId: existing.id };
      }
    }
    throw error;
  }

  deviceEventRepository.markStatus(staged.ingest_key, 'imported', {
    employeeId: emp.id, attendanceRecordId: insertResult.lastInsertRowid,
    checkType: incomingType, isOvertime: incomingOvertime,
  });
  const stored = attendanceRepository.findById(insertResult.lastInsertRowid);
  if (!incomingOvertime) {
    const attendanceDate = String(sqliteDate).slice(0, 10);
    void notifyInvalidPunchSequence(emp.id, attendanceDate).catch((error) => {
      console.error('Attendance punch notification failed:', error.message);
    });
  }
  return {
    ...baseOutcome, status: 'imported', employee: emp,
    record: buildAttendanceEventDto(stored, deviceInfoPayload(deviceConfig)),
    attendanceRecordId: insertResult.lastInsertRowid,
  };
}

async function processDeviceLogs(logs, deviceConfig, settings, {
  emitAttendance = true,
  onProgress = null,
  atomicChunkSize = 0,
  // Only for isolated transaction-failure tests; never configurable by HTTP.
  testFailAtIndex = null,
} = {}) {
  const timezone = settings.timezone || 'Asia/Kathmandu';
  const sync = {
    fetched: logs.length,
    imported: 0,
    duplicate: 0,
    skipped: 0,
    unmatched: 0,
    unknown_state: 0,
    errors: 0,
  };
  const importedRecords = [];
  const records = [];

  function consume(log, outcome) {
    if (outcome.status === 'imported') {
      sync.imported += 1;
      importedRecords.push(outcome.record);
      if (emitAttendance) {
        emitEvent('attendance:new', {
          record: outcome.record,
          deviceInfo: deviceInfoPayload(deviceConfig),
        });
      }
    } else if (outcome.status === 'duplicate') {
      sync.duplicate += 1;
      sync.skipped += 1;
    } else if (outcome.status === 'unmatched') {
      sync.unmatched += 1;
    } else if (outcome.status === 'unknown_state') {
      sync.unknown_state += 1;
    } else if (outcome.status === 'error') {
      sync.errors += 1;
    }
    records.push(buildDeviceLogRecord(log, outcome.normalizedCheckTime, outcome));
    const processedCount = records.length;
    if (typeof onProgress === 'function' && (
      processedCount === logs.length || processedCount === 1 || processedCount % 50 === 0
    )) {
      onProgress({ processed: processedCount, total: logs.length, sync: { ...sync } });
    }
  }

  if (atomicChunkSize !== 0) {
    if (!Number.isSafeInteger(atomicChunkSize) || atomicChunkSize < 1 || atomicChunkSize > 100) {
      throw new Error('Offline device-data transaction chunk size must be 1–100.');
    }
    // The synchronous work in each small SQLite transaction has no await:
    // other requests cannot interleave writes into this transaction. Only
    // successfully committed results are published to listeners.
    for (let start = 0; start < logs.length; start += atomicChunkSize) {
      const staged = [];
      db().exec('BEGIN');
      try {
        for (let i = start; i < Math.min(logs.length, start + atomicChunkSize); i += 1) {
          const outcome = ingestRecordInTransaction(logs[i], deviceConfig, timezone, settings);
          if (outcome.status === 'error') {
            throw new Error('Device-data import batch failed; no events from this batch were committed.');
          }
          staged.push([logs[i], outcome]);
          if (process.env.NODE_ENV === 'test' && testFailAtIndex === i) {
            throw new Error('Injected device-data batch failure');
          }
        }
        db().exec('COMMIT');
      } catch (error) {
        try { db().exec('ROLLBACK'); } catch (_) {}
        error.committedDeviceImportBatches = Math.floor(start / atomicChunkSize);
        throw error;
      }
      // Do not emit attendance events or advance counters for rolled-back
      // batches. Progress is emitted after commit only.
      for (const [log, outcome] of staged) consume(log, outcome);
      await yieldToEventLoop();
    }
  } else {
    // Live pulls commit one event at a time. SQL failures stop the pull;
    // earlier committed events remain durable and retry is idempotent.
    for (const log of logs) {
      let outcome;
      try {
        outcome = syncSingleRecord(log, deviceConfig, timezone, settings);
      } catch (error) {
        error.committedDeviceEvents = records.length;
        throw error;
      }
      consume(log, outcome);
      if (records.length % 50 === 0) await yieldToEventLoop();
    }
  }

  return {
    records, importedRecords, summary: buildLogSummary(records),
    employeeSummary: buildEmployeeSummary(records), sync,
  };
}

async function reprocessUnmatchedEventsForDeviceUser(deviceId, deviceUserId, {
  settings = getCachedSettings(),
  timezone = null,
} = {}) {
  const deviceConfig = db().prepare('SELECT * FROM device_configs WHERE id = ?').get(deviceId);
  if (!deviceConfig) throw Object.assign(new Error('Device not found'), { statusCode: 404 });

  const staged = deviceEventRepository.listUnmatchedForDeviceUser(deviceId, deviceUserId);
  const logs = [];
  let invalidPayloads = 0;

  for (const event of staged) {
    try {
      const payload = JSON.parse(String(event.raw_payload || ''));
      if (!payload || typeof payload !== 'object') throw new Error('Invalid staged payload');
      logs.push(payload);
    } catch (error) {
      invalidPayloads += 1;
      deviceEventRepository.markStatus(event.ingest_key, 'error', {
        errorMessage: 'Stored device event could not be read for reconciliation.',
      });
    }
  }

  if (logs.length === 0) {
    return {
      retried: staged.length,
      imported: 0,
      duplicate: 0,
      unmatched: 0,
      invalid: invalidPayloads,
      errors: invalidPayloads,
    };
  }

  const effectiveSettings = {
    ...(settings || {}),
    timezone: timezone || settings?.timezone || 'Asia/Kathmandu',
  };
  const processed = await processDeviceLogs(logs, deviceConfig, effectiveSettings);
  if (processed.importedRecords.length > 0) {
    try {
      await resyncPunchedEmployees(processed.importedRecords);
    } catch (error) {
      console.error(`[SyncService] Reconciled attendance sandwich sync failed device=${deviceId}:`, error.message);
    }
  }

  return {
    retried: staged.length,
    ...processed.sync,
    invalid: invalidPayloads,
    errors: processed.sync.errors + invalidPayloads,
    timezone: effectiveSettings.timezone,
  };
}

const {
  extractAttendanceCount,
  shouldSkipFullPull,
  filterLogsByWatermark,
  newestPunchTimeFromLogs,
} = require('./syncWatermark');

async function pullLogsFromDevice(deviceId, { forceFull = false } = {}) {
  const deviceConfig = db().prepare('SELECT * FROM device_configs WHERE id = ?').get(deviceId);
  if (!deviceConfig) return { success: false, error: 'Device not found' };
  if (Number(deviceConfig.is_active) !== 1) {
    const error = new Error('Device is deactivated. Reactivate it before pulling logs.');
    error.code = 'DEVICE_INACTIVE';
    throw error;
  }

  const requestStartedAt = Date.now();
  publishOperation(deviceId, {
    type: 'pull-logs',
    stage: 'queued',
    message: 'Waiting for the device to become available...',
    startedAt: new Date().toISOString(),
    fetched: 0,
    total: null,
    processed: 0,
  });

  return withDeviceLock(deviceId, async () => {
    const lockAcquiredAt = Date.now();
    const currentDevice = db().prepare('SELECT * FROM device_configs WHERE id = ?').get(deviceId);
    if (!currentDevice || Number(currentDevice.is_active) !== 1 || currentDevice.ip_address !== deviceConfig.ip_address || Number(currentDevice.port) !== Number(deviceConfig.port) || currentDevice.model !== deviceConfig.model) {
      const error = Object.assign(new Error('Device settings changed while the pull was queued. Refresh before retrying.'), { code: 'DEVICE_OPERATION_CANCELLED', statusCode: 409 });
      finishOperation(deviceId, { stage: 'error', message: error.message, error: error.message });
      throw error;
    }
    Object.assign(deviceConfig, currentDevice);
    const timings = {
      queued_ms: lockAcquiredAt - requestStartedAt,
      prepare_ms: 0,
      read_ms: 0,
      process_ms: 0,
      restore_ms: 0,
      total_ms: 0,
    };

    const settings = getCachedSettings();
    const stateBeforePull = syncStateMap.get(deviceId);
    const realtimeWasActive = !!stateBeforePull?.realtime;
    const statusBeforePull = connectionManager.getStatus(deviceId);
    const wasConnected = !!statusBeforePull?.online;
    const shouldRestoreAuto =
      Number(deviceConfig.auto_sync_enabled) === 1 &&
      Number(deviceConfig.is_active) === 1;

    let logs = [];
    let pullError = null;
    let restoreError = null;
    let responsePayload = null;

    try {
      const prepareStartedAt = Date.now();
      publishOperation(deviceId, {
        stage: 'preparing',
        message: 'Preparing an exclusive K40 session...',
      });

      // A K40 is most reliable when a full-history download is the only
      // terminal command session. Stop realtime/heartbeat traffic first.
      if (stateBeforePull) stopAutoSync(deviceId);
      if (connectionManager.get(deviceId)) {
        await connectionManager.disconnect(deviceId).catch((error) => {
          console.warn(`[SyncService] Pull preparation disconnect failed device=${deviceId}: ${error.message}`);
        });
      }
      timings.prepare_ms = Date.now() - prepareStartedAt;

      const readStartedAt = Date.now();
      const { createConnector } = require('./connectors/registry');
      const commandConnector = createConnector(deviceConfig);

      // Fast no-op count check before paying for a full K40 buffer transfer.
      let sizeCheck = { skip: false, reason: 'skipped_check', bufferResetDetected: false, remoteSize: null };
      if (typeof commandConnector.getAttendanceSize === 'function') {
        try {
          const rawSize = await commandConnector.getAttendanceSize();
          const count = extractAttendanceCount(rawSize);
          sizeCheck = shouldSkipFullPull({
            remoteSize: count,
            lastLogCount: deviceConfig.last_log_count,
            forceFull,
          });
        } catch (error) {
          console.warn(`[SyncService] getAttendanceSize unavailable device=${deviceId}: ${error.message}`);
        }
      }

      if (sizeCheck.skip) {
        timings.read_ms = Date.now() - readStartedAt;
        timings.total_ms = Date.now() - requestStartedAt;
        responsePayload = {
          success: true,
          skipped: true,
          reason: sizeCheck.reason,
          sync_mode: 'skipped_no_new_logs',
          log_count: sizeCheck.remoteSize,
          total_fetched: 0,
          candidates_processed: 0,
          skipped_by_watermark: 0,
          buffer_reset_detected: false,
          records: [],
          records_total: 0,
          records_truncated: false,
          summary: buildLogSummary([]),
          employeeSummary: [],
          sync: {
            fetched: 0,
            imported: 0,
            duplicate: 0,
            skipped: 0,
            unmatched: 0,
            unknown_state: 0,
            errors: 0,
          },
          timings,
        };
        return responsePayload;
      }

      publishOperation(deviceId, {
        stage: 'reading',
        message: 'Reading attendance logs from the device...',
        fetched: 0,
        total: sizeCheck.remoteSize,
      });

      // Use a fresh short-lived command connector. Never reuse the managed
      // realtime connector after it has been disconnected/removed.
      logs = await commandConnector.pullAttendanceLogsFresh((progress = {}) => {
        publishOperation(deviceId, {
          stage: 'reading',
          message: 'Reading attendance logs from the device...',
          fetched: Number(progress.fetched || 0),
          total: Number.isFinite(Number(progress.total)) ? Number(progress.total) : null,
        });
      });
      timings.read_ms = Date.now() - readStartedAt;
      const readConfig = db().prepare('SELECT * FROM device_configs WHERE id = ?').get(deviceId);
      if (!readConfig || Number(readConfig.is_active) !== 1 || readConfig.ip_address !== deviceConfig.ip_address || Number(readConfig.port) !== Number(deviceConfig.port) || readConfig.model !== deviceConfig.model) {
        throw Object.assign(new Error('Device endpoint or activation changed during the read. No fetched logs were imported; review before retrying.'), { statusCode: 409, code: 'DEVICE_OPERATION_CANCELLED' });
      }

      const watermarked = filterLogsByWatermark(logs, deviceConfig.last_punch_time, {
        forceFull: forceFull || sizeCheck.bufferResetDetected,
      });
      const candidateLogs = watermarked.candidates;
      const syncMode = watermarked.applied ? 'incremental_watermark' : 'full';

      const processStartedAt = Date.now();
      publishOperation(deviceId, {
        stage: 'processing',
        message: watermarked.applied
          ? `Processing ${candidateLogs.length} new log(s) (${watermarked.skippedCount} older skipped)...`
          : 'Processing attendance logs locally...',
        fetched: logs.length,
        total: candidateLogs.length,
        processed: 0,
      });

      const processed = await processDeviceLogs(candidateLogs, deviceConfig, settings, {
        onProgress(progress) {
          publishOperation(deviceId, {
            stage: 'processing',
            message: `Processing attendance logs locally... ${progress.processed}/${progress.total}`,
            processed: progress.processed,
            total: progress.total,
            fetched: logs.length,
          });
        },
      });

      if (processed.importedRecords.length > 0) {
        try {
          await resyncPunchedEmployees(processed.importedRecords);
        } catch (error) {
          console.error('[SyncService] Sandwich resync failed:', error.message);
        }
      }

      const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
      const hadProcessingErrors = Number(processed.sync?.errors || 0) > 0;
      const nextLogCount = hadProcessingErrors
        ? deviceConfig.last_log_count
        : (sizeCheck.remoteSize !== null ? sizeCheck.remoteSize : logs.length);
      const validPunchTime = hadProcessingErrors
        ? deviceConfig.last_punch_time
        : newestPunchTimeFromLogs(processed.records, deviceConfig.last_punch_time, {
            resetFallback: forceFull || sizeCheck.bufferResetDetected,
          });
      const nextFullReconcile = !hadProcessingErrors && syncMode === 'full'
        ? now
        : (deviceConfig.last_full_reconcile_at || null);
      db().prepare(
        `UPDATE device_configs
            SET last_sync_at = ?,
                last_log_count = ?,
                last_punch_time = ?,
                last_full_reconcile_at = ?
          WHERE id = ?`
      ).run(now, nextLogCount, validPunchTime, nextFullReconcile, deviceId);
      saveDatabase();
      timings.process_ms = Date.now() - processStartedAt;

      const responseLimit = Math.min(
        Math.max(parseInt(process.env.DEVICE_PULL_RESPONSE_LIMIT || '2000', 10) || 2000, 100),
        10000
      );
      const responseRecords = processed.records.slice(-responseLimit);

      responsePayload = {
        success: true,
        skipped: false,
        sync_mode: syncMode,
        log_count: nextLogCount,
        total_fetched: logs.length,
        candidates_processed: candidateLogs.length,
        skipped_by_watermark: watermarked.skippedCount,
        buffer_reset_detected: sizeCheck.bufferResetDetected,
        records: responseRecords,
        records_total: processed.records.length,
        records_truncated: processed.records.length > responseRecords.length,
        records_response_limit: responseLimit,
        summary: processed.summary,
        employeeSummary: processed.employeeSummary,
        sync: processed.sync,
        timings,
      };

      return responsePayload;
    } catch (error) {
      pullError = error;
      throw error;
    } finally {
      const restoreStartedAt = Date.now();

      // Respect a user's Disconnect/deactivation or endpoint change during a long pull.
      let restoreAllowed = false;
      try {
        const latest = db().prepare('SELECT * FROM device_configs WHERE id = ?').get(deviceId);
        restoreAllowed = !!latest && Number(latest.is_active) === 1 && Number(latest.auto_sync_enabled) === Number(deviceConfig.auto_sync_enabled) && latest.ip_address === deviceConfig.ip_address && Number(latest.port) === Number(deviceConfig.port) && latest.model === deviceConfig.model;
      } catch (_) { /* Persistence failure: do not reopen a device. */ }
      if (restoreAllowed && (wasConnected || shouldRestoreAuto || realtimeWasActive)) {
        publishOperation(deviceId, {
          type: 'pull-logs',
          stage: 'restoring',
          message: 'Restoring the managed device connection...',
          active: true,
        });

        try {
          await connectionManager.connect(deviceId);
          if (shouldRestoreAuto) {
            await startAutoSync(deviceId, { skipInitialRecovery: true });
          }
        } catch (error) {
          restoreError = error;
          console.warn(`[SyncService] Unable to restore device after Pull Logs device=${deviceId}: ${error.message}`);
          if (!pullError) {
            emitEvent('device:status', {
              deviceId,
              deviceName: deviceConfig.name,
              status: 'offline',
              error: `Logs were pulled, but reconnect failed: ${error.message}`,
            });
          }
        }
      }

      timings.restore_ms = Date.now() - restoreStartedAt;
      timings.total_ms = Date.now() - requestStartedAt;

      if (responsePayload) {
        responsePayload.timings = { ...timings };
        if (restoreError) {
          responsePayload.restore_warning = `Logs were pulled, but reconnect failed: ${restoreError.message}`;
        }
      }

      finishOperation(deviceId, {
        type: 'pull-logs',
        stage: pullError ? 'error' : 'complete',
        message: pullError
          ? (pullError.message || 'Unable to pull attendance logs.')
          : restoreError
            ? `Pulled ${logs.length} attendance record(s), but reconnect failed.`
            : `Pulled ${logs.length} attendance record(s).`,
        error: pullError?.message || restoreError?.message || null,
        fetched: logs.length,
        total: logs.length || null,
        processed: responsePayload?.records_total || pullError?.committedDeviceEvents || 0,
      });

      console.info(
        `[SyncService] Pull Logs device=${deviceId} records=${logs.length} ` +
        `queue=${timings.queued_ms}ms prepare=${timings.prepare_ms}ms ` +
        `read=${timings.read_ms}ms process=${timings.process_ms}ms ` +
        `restore=${timings.restore_ms}ms total=${timings.total_ms}ms`
      );
    }
  });
}

async function syncLogsToDatabase(deviceId, options = {}) {
  return pullLogsFromDevice(deviceId, options);
}

async function importAttendanceFromDevice(deviceId, { startDate, endDate } = {}) {
  return pullLogsFromDevice(deviceId);
}

const autoSyncIntervals = new Map();
const syncStateMap = new Map();


async function processRealtimeRecord(deviceId, deviceConfig, record, syncState, connector) {
  return withDeviceLock(deviceId, async () => {
    const settings = getCachedSettings();
    const timezone = settings.timezone || 'Asia/Kathmandu';
    if (!ownsStream(deviceId, syncState, connector)) return;
    const current = db().prepare('SELECT * FROM device_configs WHERE id = ?').get(deviceId);
    if (!current || Number(current.is_active) !== 1 || Number(current.auto_sync_enabled) !== 1) return;
    const outcome = syncSingleRecord(record, current, timezone, settings);
    saveDatabase();

    const state = syncStateMap.get(deviceId);
    if (state) {
      state.lastSyncAt = new Date();
      state.lastSyncCount = outcome.status === 'imported' ? 1 : 0;
      state.lastDiagnostics = {
        fetched: 1,
        imported: outcome.status === 'imported' ? 1 : 0,
        duplicate: outcome.status === 'duplicate' ? 1 : 0,
        unmatched: outcome.status === 'unmatched' ? 1 : 0,
        unknown_state: outcome.status === 'unknown_state' ? 1 : 0,
        errors: outcome.status === 'error' ? 1 : 0,
      };
    }

    if (outcome.status !== 'imported' || !outcome.record) return outcome;

    emitEvent('attendance:new', {
      record: outcome.record,
      deviceInfo: deviceInfoPayload(deviceConfig),
    });

    try {
      await resyncPunchedEmployees([outcome.record]);
    } catch (error) {
      console.error(`[SyncService] Realtime sandwich resync failed device=${deviceId}:`, error.message);
    }

    return outcome;
  });
}

function ownsStream(deviceId, syncState, connector) {
  return !!syncState && !syncState.cancelled && syncStateMap.get(deviceId) === syncState && connectionManager.get(deviceId)?.connector === connector && connectionManager.getStatus(deviceId).online;
}

async function ensureRealtimeStream(deviceId, deviceConfig, connector, syncState) {
  if (!ownsStream(deviceId, syncState, connector) || syncState.realtimeConnector === connector || syncState.realtimeStarting) return;
  syncState.realtimeStarting = true;

  try {
    await connector.startRealTimeLogs((record) => {
      if (!ownsStream(deviceId, syncState, connector)) return;
      processRealtimeRecord(deviceId, deviceConfig, record, syncState, connector).catch((error) => {
        console.error(`[SyncService] Realtime record failed device=${deviceId}:`, error.message);
      });
    });

    if (!ownsStream(deviceId, syncState, connector)) {
      // Do not stop a newer stream on the same connector.
      if (connectionManager.get(deviceId)?.connector !== connector || !syncStateMap.has(deviceId)) connector.stopRealTimeLogs?.();
      return;
    }
    syncState.realtime = true;
    syncState.realtimeConnector = connector;
    syncState.status = 'realtime';
    connectionManager.setStreaming(deviceId, true);
    emitEvent('device:status', {
      deviceId,
      deviceName: deviceConfig.name,
      status: 'realtime',
      lastSyncAt: syncState.lastSyncAt,
    });
    console.info(`[SyncService] Realtime stream active device=${deviceId}`);
  } catch (error) {
    if (!ownsStream(deviceId, syncState, connector)) return;
    syncState.realtime = false;
    syncState.realtimeConnector = null;
    if (syncState.status !== 'syncing') syncState.status = 'idle';
    connectionManager.setStreaming(deviceId, false);
    emitEvent('device:status', {
      deviceId,
      deviceName: deviceConfig.name,
      status: 'polling',
      lastSyncAt: syncState.lastSyncAt,
      error: `Realtime unavailable: ${error.message}`,
    });
    console.warn(`[SyncService] Realtime unavailable device=${deviceId}; polling fallback remains active: ${error.message}`);
  } finally {
    syncState.realtimeStarting = false;
  }
}


async function startAutoSync(deviceId, { skipInitialRecovery = false } = {}) {
  if (autoSyncIntervals.has(deviceId)) return;
  const configured = db().prepare('SELECT * FROM device_configs WHERE id = ?').get(deviceId);
  if (!configured || Number(configured.is_active) !== 1 || Number(configured.auto_sync_enabled) !== 1) return;

  const settings = getCachedSettings();
  const intervalSeconds = Math.max(60, parseInt(settings.sync_interval_seconds || '300', 10) || 300);
  const intervalMs = intervalSeconds * 1000;

  const syncState = {
    lastSyncAt: null,
    lastSyncCount: 0,
    status: 'idle',
    lastPollTime: null,
    lastDiagnostics: null,
    realtime: false,
    realtimeStarting: false,
    realtimeConnector: null,
    cancelled: false,
  };
  syncStateMap.set(deviceId, syncState);

  const doSync = async () => {
    if (
      syncState.cancelled ||
      syncStateMap.get(deviceId) !== syncState ||
      syncState.status === 'syncing' ||
      connectionManager.shuttingDown
    ) return;
    try {
      const deviceConfig = db().prepare('SELECT * FROM device_configs WHERE id = ?').get(deviceId);
      if (!deviceConfig || Number(deviceConfig.is_active) !== 1 || Number(deviceConfig.auto_sync_enabled) !== 1) {
        stopAutoSync(deviceId);
        return;
      }

      let connector;
      try {
        connector = await connectionManager.ensureConnected(deviceId, deviceConfig);
      } catch (error) {
        if (syncState.cancelled || syncStateMap.get(deviceId) !== syncState) return;
        syncState.realtime = false;
        syncState.realtimeConnector = null;
        syncState.status = 'error';
        emitEvent('device:status', {
          deviceId,
          deviceName: deviceConfig.name,
          status: 'error',
          lastSyncAt: syncState.lastSyncAt,
          error: error.message || 'Device connection failed',
        });
        return;
      }

      if (Number(deviceConfig.auto_sync_enabled) !== 1 || Number(deviceConfig.is_active) !== 1) {
        stopAutoSync(deviceId);
        return;
      }

      if (!ownsStream(deviceId, syncState, connector)) return;
      // Realtime can drop individual packets while the socket remains healthy.
      // Always perform periodic read-only catch-up over the connector's own
      // isolated command session; never send bulk reads on the realtime socket.
      if (typeof connector.pullAttendanceLogsFresh !== 'function') {
        syncState.status = syncState.realtime ? 'realtime' : 'error';
        syncState.lastDiagnostics = { warning: 'Dedicated recovery read unavailable; missed events may need manual recovery.' };
        return;
      }

      syncState.status = 'syncing';
      emitEvent('device:status', {
        deviceId,
        deviceName: deviceConfig.name,
        status: 'syncing',
        lastSyncAt: syncState.lastSyncAt,
      });

      // Recovery pulls and manual Pull Logs share the same per-device lock.
      // This prevents two full-history requests from competing on the terminal.
      await withDeviceLock(deviceId, async () => {
        if (syncState.cancelled || syncStateMap.get(deviceId) !== syncState) return;
        if (!ownsStream(deviceId, syncState, connector)) return;

        // Re-read device config inside the lock so we never evaluate or overwrite
        // watermarks using a stale pre-lock snapshot.
        const freshConfig = db().prepare('SELECT * FROM device_configs WHERE id = ?').get(deviceId);
        if (!freshConfig || Number(freshConfig.is_active) !== 1 || Number(freshConfig.auto_sync_enabled) !== 1) {
          stopAutoSync(deviceId);
          return;
        }
        Object.assign(deviceConfig, freshConfig);

        // Phase C: fast size-check reconciliation before downloading the full buffer.
        let sizeCheck = { skip: false, reason: 'skipped_check', bufferResetDetected: false, remoteSize: null };
        if (typeof connector.getAttendanceSize === 'function') {
          try {
            const rawSize = await connector.getAttendanceSize();
            const count = extractAttendanceCount(rawSize);
            sizeCheck = shouldSkipFullPull({
              remoteSize: count,
              lastLogCount: freshConfig.last_log_count,
              forceFull: false,
            });
          } catch (error) {
            console.warn(`[SyncService] Periodic getAttendanceSize unavailable device=${deviceId}: ${error.message}`);
          }
        }

        if (sizeCheck.skip) {
          const now = new Date();
          syncState.lastPollTime = now;
          syncState.lastDiagnostics = {
            skipped: true,
            reason: sizeCheck.reason,
            log_count: sizeCheck.remoteSize,
          };
          syncState.status = syncState.realtime ? 'realtime' : 'idle';
          emitEvent('device:status', {
            deviceId,
            deviceName: freshConfig.name,
            status: syncState.status,
            lastSyncAt: syncState.lastSyncAt,
          });
          return;
        }

        const logs = await connector.pullAttendanceLogsFresh();
        if (!ownsStream(deviceId, syncState, connector)) return;
        const afterReadConfig = db().prepare('SELECT * FROM device_configs WHERE id = ?').get(deviceId);
        if (!afterReadConfig || Number(afterReadConfig.is_active) !== 1 || afterReadConfig.ip_address !== freshConfig.ip_address || Number(afterReadConfig.port) !== Number(freshConfig.port) || afterReadConfig.model !== freshConfig.model) {
          console.warn(`[SyncService] Device settings changed during periodic read device=${deviceId}; discarding fetched logs.`);
          return;
        }

        const watermarked = filterLogsByWatermark(logs, afterReadConfig.last_punch_time, {
          forceFull: sizeCheck.bufferResetDetected,
        });
        const settings2 = getCachedSettings();
        const processed = await processDeviceLogs(watermarked.candidates, afterReadConfig, settings2);

        if (processed.importedRecords.length > 0) {
          try {
            await resyncPunchedEmployees(processed.importedRecords);
          } catch (error) {
            console.error(`[SyncService] Sandwich resync failed device=${deviceId}:`, error.message);
          }
        }

        const now = new Date();
        const nowSql = now.toISOString().slice(0, 19).replace('T', ' ');
        const hadProcessingErrors = Number(processed.sync?.errors || 0) > 0;
        const nextLogCount = hadProcessingErrors
          ? afterReadConfig.last_log_count
          : (sizeCheck.remoteSize !== null ? sizeCheck.remoteSize : logs.length);
        const validPunchTime = hadProcessingErrors
          ? afterReadConfig.last_punch_time
          : newestPunchTimeFromLogs(processed.records, afterReadConfig.last_punch_time, {
              resetFallback: sizeCheck.bufferResetDetected,
            });
        const nextFullReconcile = !hadProcessingErrors && !watermarked.applied
          ? nowSql
          : (afterReadConfig.last_full_reconcile_at || null);

        syncState.lastSyncAt = now;
        syncState.lastSyncCount = processed.sync.imported;
        syncState.lastPollTime = now;
        syncState.lastDiagnostics = {
          ...processed.sync,
          sync_mode: watermarked.applied ? 'incremental_watermark' : 'full',
          total_fetched: logs.length,
          candidates_processed: watermarked.candidates.length,
          skipped_by_watermark: watermarked.skippedCount,
          log_count: nextLogCount,
          buffer_reset_detected: sizeCheck.bufferResetDetected,
        };
        db().prepare(
          `UPDATE device_configs
              SET last_sync_at = ?,
                  last_log_count = ?,
                  last_punch_time = ?,
                  last_full_reconcile_at = ?
            WHERE id = ?`
        ).run(nowSql, nextLogCount, validPunchTime, nextFullReconcile, deviceId);
        saveDatabase();

        emitEvent('device:synced', {
          deviceId,
          deviceName: afterReadConfig.name,
          importedRecords: processed.sync.imported,
          sync: processed.sync,
          lastSyncAt: now,
        });
      });

      if (!ownsStream(deviceId, syncState, connector)) return;
      await ensureRealtimeStream(deviceId, deviceConfig, connector, syncState);
      if (syncState.cancelled || syncStateMap.get(deviceId) !== syncState) return;
      syncState.status = syncState.realtime && ownsStream(deviceId, syncState, connector) ? 'realtime' : 'polling';
    } catch (err) {
      if (syncState.cancelled || syncStateMap.get(deviceId) !== syncState) return;
      syncState.status = 'error';
      syncState.lastDiagnostics = { warning: err.message || 'Device sync failed', committedDeviceEvents: err.committedDeviceEvents || 0 };
      emitEvent('device:status', {
        deviceId,
        deviceName: connectionManager.get(deviceId)?.config?.name || null,
        status: syncState.status,
        lastSyncAt: syncState.lastSyncAt,
        error: err.message || 'Device sync failed',
      });
      console.error(`[SyncService] Auto-sync device=${deviceId} failed:`, err.message);
    }
  };

  autoSyncIntervals.set(deviceId, setInterval(doSync, intervalMs));

  const deviceConfig = db().prepare('SELECT * FROM device_configs WHERE id = ?').get(deviceId);
  if (skipInitialRecovery && deviceConfig) {
    try {
      const connector = await connectionManager.ensureConnected(deviceId, deviceConfig);
      await ensureRealtimeStream(deviceId, deviceConfig, connector, syncState);
    } catch (error) {
      console.warn(`[SyncService] Initial realtime restore skipped device=${deviceId}: ${error.message}`);
    }
  } else {
    await doSync();
  }
}

function stopAutoSync(deviceId) {
  const interval = autoSyncIntervals.get(deviceId);
  if (interval) { clearInterval(interval); autoSyncIntervals.delete(deviceId); }

  const syncState = syncStateMap.get(deviceId);
  if (syncState) syncState.cancelled = true;

  const entry = connectionManager.get(deviceId);
  if (entry?.connector?.stopRealTimeLogs) {
    try { entry.connector.stopRealTimeLogs(); } catch (_) {}
  }
  connectionManager.setStreaming(deviceId, false);
  syncStateMap.delete(deviceId);
}

function getAutoSyncStatus(deviceId) {
  const syncState = syncStateMap.get(deviceId);
  if (!syncState) return { active: false, deviceId, status: 'inactive', lastSyncAt: null, lastSyncCount: 0, lastPollTime: null };
  const settings = getCachedSettings();
  const intervalMs = Math.max(60, parseInt(settings.sync_interval_seconds || '300', 10) || 300) * 1000;
  return {
    active: true,
    deviceId,
    intervalMs,
    status: syncState.status === 'realtime' && !ownsStream(deviceId, syncState, syncState.realtimeConnector) ? 'offline' : syncState.status,
    realtime: !!syncState.realtime && ownsStream(deviceId, syncState, syncState.realtimeConnector),
    lastSyncAt: syncState.lastSyncAt,
    lastSyncCount: syncState.lastSyncCount,
    lastPollTime: syncState.lastPollTime,
    lastDiagnostics: syncState.lastDiagnostics || null,
  };
}

async function restartAutoSync(deviceId) { stopAutoSync(deviceId); await startAutoSync(deviceId); }

async function shutdown() {
  for (const [deviceId] of autoSyncIntervals) stopAutoSync(deviceId);
}

module.exports = {
  setSocketIO, subscribeEvents, emitEvent, pullLogsFromDevice, syncLogsToDatabase,
  importAttendanceFromDevice, startAutoSync, stopAutoSync,
  getAutoSyncStatus, getDeviceOperationStatus, restartAutoSync, shutdown,
  // Exported for isolated contract/integration regression tests.
  syncSingleRecord, processDeviceLogs, reprocessUnmatchedEventsForDeviceUser, withDeviceLock,
};
