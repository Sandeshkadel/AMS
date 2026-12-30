function fail(code, message) {
  return Object.assign(new Error(message), { code });
}

function validateTimezone(value, source = false) {
  const zone = String(value || '');
  if (!zone || zone.length > 100
    || !zone.split('/').every((segment) => /^[A-Za-z0-9_+-]+$/.test(segment))) {
    throw fail(source ? 'TRANSFER_INVALID_TIMEZONE' : 'INVALID_LOCAL_TIMEZONE',
      'Attendance IANA timezone is missing or invalid.');
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
  } catch (_) {
    throw fail(source ? 'TRANSFER_INVALID_TIMEZONE' : 'INVALID_LOCAL_TIMEZONE',
      'Attendance IANA timezone is missing or invalid.');
  }
  return zone;
}

// Fail closed instead of converting signed office wall-clock timestamps.
// This is deliberately stricter than interpreting aliases or OS timezone.
function assertMatchingTimezone(sourceTimezone, localTimezone) {
  const source = validateTimezone(sourceTimezone, true);
  const local = validateTimezone(localTimezone);
  if (source !== local) {
    throw fail('ATTENDANCE_TIMEZONE_MISMATCH',
      `Office timezone (${source}) differs from this Desktop (${local}). Set and verify both AMS timezones before importing attendance.`);
  }
  return local;
}

module.exports = { validateTimezone, assertMatchingTimezone };
