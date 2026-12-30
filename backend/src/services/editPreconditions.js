// Value snapshots, not second-resolution timestamps. Legacy callers may omit
// a precondition; current browser workflows always submit one.
function conflict(message, code) {
  return Object.assign(new Error(message), { statusCode: 409, code });
}

function assertSnapshot(expected, current, fields, message, code) {
  if (expected === undefined) return;
  if (!expected || typeof expected !== 'object' || Array.isArray(expected) ||
      fields.some(key => !Object.hasOwn(expected, key) ||
        (expected[key] !== null && !['string','number','boolean'].includes(typeof expected[key])))) {
    throw Object.assign(new Error('Invalid edit snapshot. Refresh before editing.'), { statusCode: 400 });
  }
  if (fields.some(key => expected[key] !== current[key])) throw conflict(message, code);
}

function punchSnapshot(record) {
  return { id: Number(record.id), check_time: record.check_time, check_type: record.check_type,
    is_overtime: Number(!!record.is_overtime), notes: record.notes || '' };
}
function assertPunchSnapshot(expected, record) {
  assertSnapshot(expected, punchSnapshot(record), ['id','check_time','check_type','is_overtime','notes'],
    'This punch changed in another session. Refresh and review it before retrying.', 'ATTENDANCE_RECORD_CONFLICT');
}

function assertDaySnapshot(expected, record) {
  assertSnapshot(expected, { status: record?.status ?? null, note: record?.note || null }, ['status','note'],
    'This day correction changed in another session. Refresh and review it before retrying.', 'DAY_STATUS_CONFLICT');
}

function assertSettingsSnapshot(expected, current, updates) {
  assertSnapshot(expected, current, Object.keys(updates),
    'One or more settings you edited changed in another session. Reload Settings and review before saving again.', 'SETTINGS_CONFLICT');
}

module.exports = { assertPunchSnapshot, assertDaySnapshot, assertSettingsSnapshot, conflict, punchSnapshot };
