const { getDb } = require('../config/database');
const { signingIdentity } = require('./recordsSigningIdentity');
const { buildEnvelope, MAX_RECORDS, MAX_EVENTS, MAX_DATE_SPAN_DAYS } = require('./recordsTransferEnvelope');

function bad(message) {
  const error = new Error(message);
  error.statusCode = 400;
  throw error;
}
function dateValue(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) bad('Select a valid AD date.');
  const [y, m, d] = value.split('-').map(Number);
  const utc = Date.UTC(y, m - 1, d);
  const parsed = new Date(utc);
  if (parsed.getUTCFullYear() !== y || parsed.getUTCMonth() !== m - 1 || parsed.getUTCDate() !== d) bad('Invalid calendar date.');
  return utc;
}
function normalizeScope({ from, to, employeeCodes = [] } = {}) {
  const start = dateValue(from);
  const end = dateValue(to);
  if (end < start || (end - start) / 86400000 >= MAX_DATE_SPAN_DAYS) bad('Choose a range of 1-93 days.');
  if (!Array.isArray(employeeCodes) || employeeCodes.length > 5000 ||
    employeeCodes.some((c) => typeof c !== 'string' || !c || c.length > 100)) bad('Invalid employee selection.');
  return { from, to, employee_codes: [...new Set(employeeCodes)].sort() };
}
function exclusiveEnd(to) {
  const next = new Date(dateValue(to) + 86400000);
  return next.toISOString().slice(0, 10) + ' 00:00:00';
}
function getRows(sql, args = []) {
  return getDb().prepare(sql).all(...args);
}
function cleanSnapshot(value) {
  if (!value) return null;
  let object = value;
  if (typeof value === 'string') {
    try { object = JSON.parse(value); } catch (_) { return null; }
  }
  if (!object || typeof object !== 'object' || Array.isArray(object)) return null;
  const allowed = [
    'record_uid', 'check_time', 'check_type', 'is_overtime', 'source', 'notes',
    'date', 'status', 'note',
  ];
  return Object.fromEntries(allowed.filter((key) => Object.prototype.hasOwnProperty.call(object, key))
    .map((key) => [key, object[key]]));
}

function project(scope) {
  const d = getDb();
  const fromTime = scope.from + ' 00:00:00';
  const toTime = exclusiveEnd(scope.to);
  const selected = scope.employee_codes;
  const employeeWhere = selected.length
    ? `WHERE e.employee_id IN (${selected.map(() => '?').join(',')})`
    : '';
  const employeeRows = getRows(`
    SELECT e.id, e.employee_id AS code, e.first_name, e.last_name,
      e.hire_date, e.shift_start, e.shift_end, e.is_active,
      dept.code AS department_code
    FROM employees e
    LEFT JOIN departments dept ON dept.id = e.department_id
    ${employeeWhere}
    ORDER BY e.employee_id
    LIMIT 5001
  `, selected);
  if (employeeRows.length > 5000) bad('Too many employees; choose a smaller selection.');
  const selectedIds = employeeRows.map((row) => Number(row.id));
  const codes = employeeRows.map((row) => row.code);
  const idToCode = new Map(employeeRows.map((row) => [Number(row.id), row.code]));
  const employeeFilter = selectedIds.length ? `AND ar.employee_id IN (${selectedIds.map(() => '?').join(',')})` : 'AND 1=0';
  const attendance = getRows(`
    SELECT ar.id, ar.record_uid AS uid, ar.employee_id, ar.check_time,
      ar.check_type, ar.is_overtime, ar.source, ar.notes, ar.created_at
    FROM attendance_records ar
    WHERE ar.check_time >= ? AND ar.check_time < ? ${employeeFilter}
    ORDER BY ar.check_time, ar.id
    LIMIT ?
  `, [fromTime, toTime, ...selectedIds, MAX_RECORDS + 1]);
  if (attendance.length > MAX_RECORDS) bad('Too many attendance punches; choose a smaller range.');
  const idToUid = new Map(attendance.map((r) => [Number(r.id), r.uid]));
  const records = attendance.map(({ uid, employee_id, check_time, check_type, is_overtime, source, notes, created_at }) => ({
    uid, employee_code: idToCode.get(Number(employee_id)), check_time,
    check_type, is_overtime: Number(is_overtime) ? 1 : 0,
    source, notes: notes || null, created_at,
  }));
  const placeholders = selectedIds.map(() => '?').join(',');
  const day_status = selectedIds.length ? getRows(`
    SELECT employee_id, date, status, note FROM attendance_day_status
    WHERE date >= ? AND date <= ? AND employee_id IN (${placeholders})
    ORDER BY date, employee_id LIMIT ?
  `, [scope.from, scope.to, ...selectedIds, MAX_RECORDS + 1])
    .map((r) => ({ employee_code: idToCode.get(Number(r.employee_id)), date: r.date, status: r.status, note: r.note || null })) : [];
  if (day_status.length > MAX_RECORDS) bad('Too many day status corrections.');
  const sourceSlots = selectedIds.length ? getRows(`
    SELECT * FROM attendance_slot_selections
    WHERE date >= ? AND date <= ? AND employee_id IN (${placeholders})
    ORDER BY date, employee_id LIMIT ?
  `, [scope.from, scope.to, ...selectedIds, MAX_RECORDS + 1]) : [];
  if (sourceSlots.length > MAX_RECORDS) bad('Too many formatted slot selections.');
  const slotRef = (id) => {
    if (Number(id) === -1) return null;
    if (Number(id) === 0) return 0;
    const uid = idToUid.get(Number(id));
    if (!uid) bad('Slot refers to a punch outside this export. Include the original date or narrow the selection.');
    return uid;
  };
  const slot_selections = sourceSlots.map((row) => ({
    employee_code: idToCode.get(Number(row.employee_id)),
    date: row.date,
    check_in: slotRef(row.check_in_record_id),
    out1: slotRef(row.out1_record_id),
    in2: slotRef(row.in2_record_id),
    out2: slotRef(row.out2_record_id),
  }));
  const eventRows = selectedIds.length ? getRows(`
    SELECT event_uid, entity_type, employee_id, action, reason, before_json,
      after_json, actor_username, created_at, source_instance_id
    FROM attendance_change_events
    WHERE employee_id IN (${placeholders}) AND (
      date_before BETWEEN ? AND ? OR date_after BETWEEN ? AND ?
    )
    ORDER BY created_at, id
    LIMIT ?
  `, [...selectedIds, scope.from, scope.to, scope.from, scope.to, MAX_EVENTS + 1]) : [];
  if (eventRows.length > MAX_EVENTS) bad('Too many change events; select fewer dates or employees.');
  const events = eventRows.map((e) => ({
    uid: e.event_uid,
    employee_code: idToCode.get(Number(e.employee_id)),
    entity_type: e.entity_type, action: e.action, reason: e.reason,
    before: cleanSnapshot(e.before_json), after: cleanSnapshot(e.after_json),
    actor: e.actor_username || null,
    created_at: e.created_at,
    source: e.source_instance_id || null,
  }));
  const tombstones = events.filter((e) => e.action === 'delete').map((e) => ({
    event_uid: e.uid, employee_code: e.employee_code,
    date: e.before?.check_time?.slice(0, 10) || null,
    source_record_uid: e.before?.record_uid || null,
    created_at: e.created_at,
  }));
  const departmentCodes = [...new Set(employeeRows.map((r) => r.department_code).filter(Boolean))];
  const departments = departmentCodes.length ? getRows(`
    SELECT code, name FROM departments WHERE code IN (${departmentCodes.map(() => '?').join(',')})
    ORDER BY code
  `, departmentCodes) : [];
  const employees = employeeRows.map(({ code, first_name, last_name, department_code, hire_date,
    shift_start, shift_end, is_active }) => ({
    code, first_name, last_name, department_code: department_code || null,
    hire_date: hire_date || null, shift_start: shift_start || null,
    shift_end: shift_end || null, is_active: Number(is_active) ? 1 : 0,
  }));
  return {
    data: { departments, employees, records, day_status, slot_selections, events, tombstones },
    employeeCount: codes.length,
    recordCount: records.length,
  };
}

function createRecordsExport(options = {}) {
  // No export is exposed through HTTP until Phase 13 preview/trust is designed.
  const scope = normalizeScope(options);
  const projected = project(scope); // read first, so invalid ranges do not create a signing key
  const signing = signingIdentity();
  const zone = getDb().prepare("SELECT setting_value FROM system_settings WHERE setting_key = 'timezone'").get()?.setting_value || 'Asia/Kathmandu';
  return buildEnvelope({
    privateKey: signing.privateKey,
    source: { installation_id: signing.installationId, name: 'MIH AMS', timezone: zone },
    scope,
    data: projected.data,
  });
}

module.exports = { normalizeScope, project, createRecordsExport };
