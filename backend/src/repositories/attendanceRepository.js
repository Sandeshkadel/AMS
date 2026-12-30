const { getDb } = require('../config/database');
const { EFFECTIVE_JOIN_SQL } = require('../services/employeeEligibility');
function db() { return getDb(); }

const RECORD_SELECT = `
  SELECT ar.*, e.employee_id AS emp_code,
    e.first_name || ' ' || e.last_name AS emp_name,
    d.name AS department_name,
    (SELECT rde.raw_state FROM raw_device_events rde WHERE rde.attendance_record_id = ar.id ORDER BY rde.id DESC LIMIT 1) AS device_raw_state,
    (SELECT rde.verify_mode FROM raw_device_events rde WHERE rde.attendance_record_id = ar.id ORDER BY rde.id DESC LIMIT 1) AS verify_mode
  FROM attendance_records ar
  JOIN employees e ON ar.employee_id = e.id
  LEFT JOIN departments d ON e.department_id = d.id
`;

function buildListWhere({ employee_id, date, from, to, department_id } = {}) {
  const where = [];
  const params = [];
  if (employee_id) { where.push('ar.employee_id = ?'); params.push(employee_id); }
  if (department_id) { where.push('e.department_id = ?'); params.push(department_id); }
  if (date) {
    where.push('ar.check_time >= ? AND ar.check_time < ?');
    params.push(date + ' 00:00:00', nextDay(date) + ' 00:00:00');
  }
  if (from) {
    where.push('ar.check_time >= ?');
    params.push(/^\d{4}-\d{2}-\d{2}$/.test(from) ? from + ' 00:00:00' : from);
  }
  if (to) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(to)) {
      where.push('ar.check_time < ?');
      params.push(nextDay(to) + ' 00:00:00');
    } else {
      where.push('ar.check_time <= ?');
      params.push(to);
    }
  }
  return {
    whereClause: where.length > 0 ? 'WHERE ' + where.join(' AND ') : '',
    params,
  };
}

function list(filters = {}) {
  const { whereClause, params } = buildListWhere(filters);
  return db().prepare(`${RECORD_SELECT} ${whereClause} ORDER BY ar.check_time DESC`).all(...params);
}

function listPage(filters = {}, { limit = 250, offset = 0 } = {}) {
  const safeLimit = Math.min(Math.max(Number(limit) || 250, 1), 5000);
  const safeOffset = Math.max(Number(offset) || 0, 0);
  const { whereClause, params } = buildListWhere(filters);
  const records = db().prepare(
    `${RECORD_SELECT} ${whereClause} ORDER BY ar.check_time DESC LIMIT ? OFFSET ?`
  ).all(...params, safeLimit, safeOffset);
  const count = db().prepare(
    `SELECT COUNT(*) AS count
       FROM attendance_records ar
       JOIN employees e ON ar.employee_id = e.id
       LEFT JOIN departments d ON e.department_id = d.id
       ${whereClause}`
  ).get(...params);
  return { records, total: Number(count?.count || 0) };
}

function countByType(filters = {}) {
  const { whereClause, params } = buildListWhere(filters);
  const row = db().prepare(
    `SELECT
       COUNT(*) AS total,
       COUNT(DISTINCT ar.employee_id) AS employees,
       SUM(CASE WHEN ar.check_type = 'check_in' THEN 1 ELSE 0 END) AS check_ins,
       SUM(CASE WHEN ar.check_type = 'check_out' THEN 1 ELSE 0 END) AS check_outs
     FROM attendance_records ar
     JOIN employees e ON ar.employee_id = e.id
     LEFT JOIN departments d ON e.department_id = d.id
     ${whereClause}`
  ).get(...params);
  return {
    total: Number(row?.total || 0),
    employees: Number(row?.employees || 0),
    check_ins: Number(row?.check_ins || 0),
    check_outs: Number(row?.check_outs || 0),
  };
}

function findById(id) {
  return db().prepare(`${RECORD_SELECT} WHERE ar.id = ?`).get(id) || null;
}

function create({ employee_id, check_time, check_type, notes, is_overtime }) {
  const overtime = is_overtime ? 1 : 0;
  if (!['check_in', 'check_out'].includes(check_type)) {
    throw new Error('Invalid attendance check_type.');
  }
  const type = check_type;
  try {
    const result = db().prepare(
      `INSERT INTO attendance_records (employee_id, check_time, check_type, is_overtime, source, notes)
       VALUES (?, ?, ?, ?, 'manual', ?)`
    ).run(employee_id, check_time, type, overtime, notes || null);
    return { changes: result.changes, lastInsertRowid: result.lastInsertRowid };
  } catch (err) {
    if (err.message.includes('UNIQUE')) return { changes: 0, lastInsertRowid: null };
    throw err;
  }
}

function update(id, { check_time, check_type, notes, is_overtime }) {
  db().prepare(`UPDATE attendance_records SET
    check_time = ?,
    check_type = ?,
    notes = ?,
    is_overtime = ?,
    source = 'override'
    WHERE id = ?`).run(
    check_time,
    check_type,
    notes,
    is_overtime ? 1 : 0,
    id
  );
}

function remove(id) {
  db().prepare('DELETE FROM attendance_records WHERE id = ?').run(id);
}

function findExactDuplicate(employee_id, check_time, check_type, excludeId = null, isOvertime = 0) {
  let sql = 'SELECT id FROM attendance_records WHERE employee_id = ? AND check_time = ? AND check_type = ? AND is_overtime = ?';
  const params = [employee_id, check_time, check_type, isOvertime ? 1 : 0];
  if (excludeId) { sql += ' AND id <> ?'; params.push(excludeId); }
  sql += ' LIMIT 1';
  return db().prepare(sql).get(...params) || null;
}

function findExistingKeys(chunks, includeOvertime = false) {
  const existingKeys = new Set();
  if (!chunks || chunks.length === 0) return existingKeys;
  for (const r of chunks) {
    let sql = 'SELECT employee_id, check_time, check_type, is_overtime FROM attendance_records WHERE employee_id = ? AND check_time = ? AND check_type = ?';
    const params = [r.employee_id, r.check_time, r.check_type];
    if (includeOvertime) { sql += ' AND is_overtime = ?'; params.push(r.is_overtime); }
    const row = db().prepare(sql).get(...params);
    if (row) {
      existingKeys.add(includeOvertime
        ? `${row.employee_id}|${row.check_time}|${row.check_type}|${row.is_overtime}`
        : `${row.employee_id}|${row.check_time}|${row.check_type}`);
    }
  }
  return existingKeys;
}

function findNearDuplicate(employee_id, check_type, windowStart, checkTime, isOvertime = 0) {
  return db().prepare(
    `SELECT id FROM attendance_records WHERE employee_id = ? AND check_type = ? AND is_overtime = ?
      AND check_time >= ? AND check_time <= ? ORDER BY check_time DESC, id DESC LIMIT 1`
  ).get(employee_id, check_type, isOvertime ? 1 : 0, windowStart, checkTime) || null;
}

function bulkInsertManual(rows, notes, onInserted = null) {
  if (!rows || rows.length === 0) return 0;
  let inserted = 0;
  const exists = db().prepare(
    `SELECT id FROM attendance_records
      WHERE employee_id = ? AND check_time = ? AND check_type = ? AND is_overtime = ?
      LIMIT 1`
  );
  const insert = db().prepare(
    `INSERT INTO attendance_records (employee_id, check_time, check_type, is_overtime, source, notes)
     VALUES (?, ?, ?, ?, 'manual', ?)`
  );

  db().exec('BEGIN');
  try {
    for (const r of rows) {
      if (exists.get(r[0], r[1], r[2], r[3])) continue;
      const result = insert.run(r[0], r[1], r[2], r[3], notes || null);
      if (result.changes && onInserted) onInserted(result.lastInsertRowid, r);
      inserted += result.changes;
    }
    db().exec('COMMIT');
    return inserted;
  } catch (error) {
    try { db().exec('ROLLBACK'); } catch (_) {}
    throw error;
  }
}

function bulkInsertDevice(rows) {
  if (!rows || rows.length === 0) return 0;
  let inserted = 0;
  const insert = db().prepare(
    `INSERT OR IGNORE INTO attendance_records (employee_id, check_time, check_type, is_overtime, device_ip, device_sn, source)
     VALUES (?, ?, ?, ?, ?, ?, 'device')`
  );
  db().exec('BEGIN');
  for (const r of rows) {
    const result = insert.run(r[0], r[1], r[2], r[3] || 0, r[4], r[5] || null);
    inserted += result.changes;
  }
  db().exec('COMMIT');
  return inserted;
}

function countCheckInsForDate(employeeId, dateStart, dateEnd) {
  const row = db().prepare(
    `SELECT COUNT(*) AS cnt FROM attendance_records WHERE employee_id = ? AND check_time >= ? AND check_time < ? AND check_type = 'check_in'`
  ).get(employeeId, dateStart, dateEnd);
  return row ? row.cnt : 0;
}

function findRecordByKey(employeeId, checkTime, checkType, isOvertime) {
  let sql = `${RECORD_SELECT} WHERE ar.employee_id = ? AND ar.check_time = ? AND ar.check_type = ?`;
  const params = [employeeId, checkTime, checkType];
  if (isOvertime !== undefined) { sql += ' AND ar.is_overtime = ?'; params.push(isOvertime ? 1 : 0); }
  sql += ' ORDER BY ar.id DESC LIMIT 1';
  return db().prepare(sql).get(...params) || null;
}

function dailySummary({ date, department_id } = {}) {
  let sql = `
    SELECT e.id AS employee_id, e.employee_id AS emp_code,
      e.first_name || ' ' || e.last_name AS emp_name,
      e.designation, d.name AS department_name,
      e.shift_start, e.shift_end,
      e.grace_period_minutes, e.late_threshold_minutes,
      e.working_hours_full_day, e.working_hours_half_day,
      e.hire_date, e.created_at,
      MIN(CASE WHEN ar.check_type = 'check_in' AND ar.is_overtime = 0 THEN ar.check_time END) AS first_check_in,
      MAX(CASE WHEN ar.check_type = 'check_out' AND ar.is_overtime = 0 THEN ar.check_time END) AS last_check_out,
      GROUP_CONCAT(CASE WHEN ar.check_type = 'check_in' AND ar.is_overtime = 0 THEN ar.check_time END) AS check_ins,
      GROUP_CONCAT(CASE WHEN ar.check_type = 'check_out' AND ar.is_overtime = 0 THEN ar.check_time END) AS check_outs,
      GROUP_CONCAT(CASE WHEN ar.check_type = 'check_in' AND ar.is_overtime = 1 THEN ar.check_time END) AS ot_check_ins,
      GROUP_CONCAT(CASE WHEN ar.check_type = 'check_out' AND ar.is_overtime = 1 THEN ar.check_time END) AS ot_check_outs
    FROM employees e
    LEFT JOIN attendance_records ar
      ON e.id = ar.employee_id AND ar.check_time >= ? AND ar.check_time < ?
    LEFT JOIN departments d ON e.department_id = d.id
    WHERE e.is_active = 1 AND ${EFFECTIVE_JOIN_SQL} <= ?
  `;
  const params = [date + ' 00:00:00', nextDay(date) + ' 00:00:00', date];
  if (department_id) { sql += ' AND e.department_id = ?'; params.push(department_id); }
  sql += ' GROUP BY e.id ORDER BY e.employee_id';
  return db().prepare(sql).all(...params);
}

function dailyStats(date) {
  const targetStart = date + ' 00:00:00';
  const targetEnd = nextDay(date) + ' 00:00:00';
  const total = db().prepare(
    `SELECT COUNT(*) AS count FROM employees e WHERE is_active = 1 AND ${EFFECTIVE_JOIN_SQL} <= ?`
  ).get(date);
  const present = db().prepare(
    `SELECT COUNT(DISTINCT employee_id) AS count FROM attendance_records WHERE check_type = 'check_in' AND is_overtime = 0 AND check_time >= ? AND check_time < ?`
  ).get(targetStart, targetEnd);
  return { totalEmployees: total.count, presentCount: present.count, start: targetStart, end: targetEnd };
}

function touchDeviceLastSync(deviceId) {
  db().prepare("UPDATE device_configs SET last_sync_at = datetime('now') WHERE id = ?").run(deviceId);
}

function nextDay(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d + 1);
  return dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
}

module.exports = {
  list, listPage, countByType, findById, create, update, remove,
  findExactDuplicate, findExistingKeys, findNearDuplicate,
  bulkInsertManual, bulkInsertDevice, countCheckInsForDate,
  findRecordByKey, dailySummary, dailyStats, touchDeviceLastSync,
};
