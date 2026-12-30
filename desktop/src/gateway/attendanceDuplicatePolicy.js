/**
 * Compare AMS SQLite local wall-clock punch times without using the host PC's
 * timezone (which can differ from the AMS organization timezone).
 *
 * Match the existing syncService's backward-looking duplicate interval:
 * same employee and check_type within [incoming - interval, incoming].
 * The destination's own configured interval is authoritative.
 */
function duplicateWindowStart(checkTime, gapMs) {
  if (!Number.isSafeInteger(gapMs) || gapMs < 0 || gapMs > 31 * 24 * 60 * 60 * 1000) {
    const error = new Error('Invalid local duplicate-punch interval.');
    error.code = 'INVALID_DUPLICATE_INTERVAL';
    throw error;
  }
  if (gapMs === 0) return null;
  const value = String(checkTime || '');
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) {
    const error = new Error('Attendance timestamp is invalid.');
    error.code = 'INVALID_ATTENDANCE_TIME';
    throw error;
  }
  // The 'Z' makes Date.UTC arithmetic independent of machine timezone.
  // The value is treated as a local wall-clock label, not a UTC instant.
  const timestamp = Date.parse(value.replace(' ', 'T') + 'Z');
  if (!Number.isFinite(timestamp)
    || new Date(timestamp).toISOString().slice(0, 19).replace('T', ' ') !== value) {
    const error = new Error('Attendance timestamp is invalid.');
    error.code = 'INVALID_ATTENDANCE_TIME';
    throw error;
  }
  return new Date(timestamp - gapMs).toISOString().slice(0, 19).replace('T', ' ');
}

function findNearDuplicate(db, { employeeId, checkTime, checkType, gapMs }) {
  const windowStart = duplicateWindowStart(checkTime, gapMs);
  if (!windowStart) return null;
  return db.prepare(
    'SELECT id FROM attendance_records WHERE employee_id = ? AND check_time >= ? AND check_time <= ? AND check_type = ? LIMIT 1'
  ).get(employeeId, windowStart, checkTime, checkType) || null;
}

module.exports = { duplicateWindowStart, findNearDuplicate };
