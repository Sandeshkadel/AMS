const database = require('./db');

function db() {
  return database.db;
}

const EMPLOYEE_SELECT = `
  SELECT e.*, d.name AS department_name, d.code AS department_code,
         (SELECT dum.device_user_name FROM device_user_mapping dum
           WHERE dum.employee_id = e.id
           ORDER BY dum.id LIMIT 1) AS device_display_name
  FROM employees e
  LEFT JOIN departments d ON e.department_id = d.id
`;

function buildListWhere({ department_id, is_active, search } = {}) {
  const where = ['e.archived_at IS NULL'];
  const params = [];
  if (department_id) {
    where.push('e.department_id = ?');
    params.push(department_id);
  }
  if (is_active !== undefined && is_active !== null && is_active !== '') {
    where.push('e.is_active = ?');
    params.push(is_active === 'true' || is_active === 1 ? 1 : 0);
  }
  if (search) {
    where.push('(e.employee_id LIKE ? OR e.first_name LIKE ? OR e.last_name LIKE ?)');
    const term = `%${search}%`;
    params.push(term, term, term);
  }
  return { whereClause: `WHERE ${where.join(' AND ')}`, params };
}

function list(filters = {}) {
  const { whereClause, params } = buildListWhere(filters);
  return db().prepare(`${EMPLOYEE_SELECT} ${whereClause} ORDER BY e.created_at DESC`).all(...params);
}

function listPage(filters = {}, { limit = 100, offset = 0 } = {}) {
  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 5000);
  const safeOffset = Math.max(Number(offset) || 0, 0);
  const { whereClause, params } = buildListWhere(filters);
  const employees = db().prepare(
    `${EMPLOYEE_SELECT} ${whereClause} ORDER BY e.created_at DESC LIMIT ? OFFSET ?`
  ).all(...params, safeLimit, safeOffset);
  const count = db().prepare(
    `SELECT COUNT(*) AS count FROM employees e ${whereClause}`
  ).get(...params);
  return { employees, total: Number(count?.count || 0) };
}

function directorySummary() {
  const row = db().prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END) AS active,
      SUM(CASE WHEN is_active = 0 THEN 1 ELSE 0 END) AS inactive,
      SUM(CASE WHEN device_enroll_id IS NOT NULL AND trim(device_enroll_id) <> '' THEN 1 ELSE 0 END) AS device_enrolled
    FROM employees
    WHERE archived_at IS NULL
  `).get();
  return {
    total: Number(row?.total || 0),
    active: Number(row?.active || 0),
    inactive: Number(row?.inactive || 0),
    device_enrolled: Number(row?.device_enrolled || 0),
  };
}

function findById(id) {
  return db().prepare(`${EMPLOYEE_SELECT} WHERE e.id = ?`).get(id) || null;
}

function existsByCode(employeeId) {
  const row = db().prepare('SELECT id FROM employees WHERE employee_id = ? LIMIT 1').get(employeeId);
  return !!row;
}

function create(data) {
  const result = db().prepare(
    `INSERT INTO employees
      (employee_id, first_name, last_name, email, phone, department_id, designation,
       device_id, device_enroll_id, hire_date, shift_start, shift_end, grace_period_minutes,
       late_threshold_minutes, working_hours_full_day, working_hours_half_day)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    data.employee_id, data.first_name, data.last_name,
    data.email || null, data.phone || null,
    data.department_id || null, data.designation || null,
    data.device_id || null, data.device_enroll_id || null,
    data.hire_date || null,
    data.shift_start || null, data.shift_end || null,
    data.grace_period_minutes || null,
    data.late_threshold_minutes || null,
    data.working_hours_full_day || null,
    data.working_hours_half_day || null,
  );
  return findById(result.lastInsertRowid);
}

function update(id, data) {
  db().prepare(
    `UPDATE employees SET
       first_name = ?,
       last_name = ?,
       email = ?,
       phone = ?,
       department_id = ?,
       designation = ?,
       device_id = ?,
       device_enroll_id = ?,
       hire_date = ?,
       is_active = ?,
       shift_start = ?,
       shift_end = ?,
       grace_period_minutes = ?,
       late_threshold_minutes = ?,
       working_hours_full_day = ?,
       working_hours_half_day = ?,
       updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    data.first_name,
    data.last_name,
    data.email,
    data.phone,
    data.department_id,
    data.designation,
    data.device_id,
    data.device_enroll_id,
    data.hire_date,
    data.is_active ? 1 : 0,
    data.shift_start,
    data.shift_end,
    data.grace_period_minutes,
    data.late_threshold_minutes,
    data.working_hours_full_day,
    data.working_hours_half_day,
    id,
  );
  return findById(id);
}

// Find employees by device enroll id (used when pulling raw device logs).
function findByDeviceEnrollIds(enrollIds) {
  if (!enrollIds || enrollIds.length === 0) return [];
  const placeholders = enrollIds.map(() => '?').join(',');
  return db().prepare(
    `SELECT id, first_name, last_name, employee_id, device_enroll_id,
            shift_start, shift_end, grace_period_minutes, late_threshold_minutes,
            working_hours_full_day, working_hours_half_day
     FROM employees
     WHERE archived_at IS NULL AND (device_enroll_id IN (${placeholders}) OR employee_id IN (${placeholders}))`
  ).all(...enrollIds, ...enrollIds);
}

// The employee record linked to a user login (employee self-service).
function findByUserId(userId) {
  return db().prepare('SELECT * FROM employees WHERE user_id = ?').get(userId) || null;
}

module.exports = { list, listPage, directorySummary, findById, existsByCode, create, update, findByDeviceEnrollIds, findByUserId };
