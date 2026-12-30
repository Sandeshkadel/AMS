const crypto = require('crypto');
const { getDb } = require('../config/database');

function db() {
  return getDb();
}

function stringValue(value) {
  return value === null || value === undefined ? '' : String(value);
}

function safeJson(value) {
  try {
    return JSON.stringify(value);
  } catch (_) {
    return JSON.stringify({ serialization_error: true });
  }
}

function createIngestKey(record, deviceConfig, normalizedCheckTime) {
  const deviceId = stringValue(deviceConfig?.id);
  const deviceRecordId = record?.deviceRecordId ?? record?.uid ?? null;

  const identity = [
    'zk',
    deviceId,
    'event',
    stringValue(record?.enrollId),
    // Valid keys stay byte-for-byte compatible with historical imports.
    normalizedCheckTime == null ? 'invalid-time:' + stringValue(record?.checkTime) : stringValue(normalizedCheckTime),
    stringValue(record?.inOutMode ?? record?.state),
    stringValue(record?.verifyMode ?? record?.type),
    'uid',
    stringValue(deviceRecordId),
  ];

  return crypto.createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}

function getByKey(ingestKey) {
  return db().prepare('SELECT * FROM raw_device_events WHERE ingest_key = ?').get(ingestKey) || null;
}

function listUnmatchedForDeviceUser(deviceId, deviceUserId) {
  return db().prepare(`
    SELECT *
      FROM raw_device_events
     WHERE device_id = ?
       AND CAST(enroll_id AS TEXT) = ?
       AND ingest_status = 'unmatched'
     ORDER BY normalized_check_time ASC, id ASC
  `).all(deviceId, String(deviceUserId));
}

function stage(record, deviceConfig, normalizedCheckTime) {
  const ingestKey = createIngestKey(record, deviceConfig, normalizedCheckTime);
  const existing = getByKey(ingestKey);

  if (existing) {
    db().prepare(`
      UPDATE raw_device_events
         SET seen_count = seen_count + 1,
             last_seen_at = datetime('now'),
             raw_payload = ?
       WHERE ingest_key = ?
    `).run(safeJson(record), ingestKey);
    return { ...getByKey(ingestKey), is_new: false };
  }

  db().prepare(`
    INSERT INTO raw_device_events (
      ingest_key, device_id, device_name, device_ip, enroll_id, device_record_id,
      raw_state, verify_mode, raw_check_time, normalized_check_time,
      check_type, is_overtime, ingest_status, raw_payload
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
  `).run(
    ingestKey,
    deviceConfig?.id ?? null,
    deviceConfig?.name ?? null,
    deviceConfig?.ip_address ?? null,
    record?.enrollId ?? null,
    record?.deviceRecordId ?? record?.uid ?? null,
    record?.inOutMode ?? record?.state ?? null,
    record?.verifyMode ?? record?.type ?? null,
    record?.checkTime == null ? null : String(record.checkTime),
    normalizedCheckTime ?? null,
    record?.checkType ?? null,
    record?.isOvertime ? 1 : 0,
    safeJson(record)
  );

  return { ...getByKey(ingestKey), is_new: true };
}

function markStatus(ingestKey, status, {
  employeeId = null,
  attendanceRecordId = null,
  errorMessage = null,
  checkType,
  isOvertime,
} = {}) {
  db().prepare(`
    UPDATE raw_device_events
       SET ingest_status = ?,
           employee_id = ?,
           attendance_record_id = ?,
           error_message = ?,
           check_type = COALESCE(?, check_type),
           is_overtime = COALESCE(?, is_overtime),
           last_seen_at = datetime('now')
     WHERE ingest_key = ?
  `).run(
    status,
    employeeId,
    attendanceRecordId,
    errorMessage,
    checkType === undefined ? null : checkType,
    isOvertime === undefined ? null : (isOvertime ? 1 : 0),
    ingestKey
  );
  return getByKey(ingestKey);
}

module.exports = {
  createIngestKey,
  getByKey,
  listUnmatchedForDeviceUser,
  stage,
  markStatus,
};
