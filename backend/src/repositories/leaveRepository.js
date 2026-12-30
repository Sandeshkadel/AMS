const { getDb } = require('../config/database');
function db() { return getDb(); }

function list({ employee_id, status, leave_type } = {}) {
  const where = [];
  const params = [];
  if (employee_id) { where.push('lr.employee_id = ?'); params.push(employee_id); }
  if (status) { where.push('lr.status = ?'); params.push(status); }
  if (leave_type) { where.push('lr.leave_type = ?'); params.push(leave_type); }
  const whereClause = where.length > 0 ? 'WHERE ' + where.join(' AND ') : '';
  return db().prepare(
    `SELECT lr.*, e.first_name || ' ' || e.last_name AS emp_name, e.employee_id AS emp_code
     FROM leave_requests lr
     JOIN employees e ON lr.employee_id = e.id
     ${whereClause}
     ORDER BY lr.created_at DESC`
  ).all(...params);
}

function findById(id) {
  return db().prepare('SELECT * FROM leave_requests WHERE id = ?').get(id) || null;
}

function deleteAutoLeaveForEmployee(employeeId, startDate, endDate) {
  if (startDate && endDate) {
    const result = db().prepare(
      `DELETE FROM leave_requests WHERE employee_id = ? AND auto_generated = 1 AND (start_date <= ? AND end_date >= ?)`
    ).run(employeeId, endDate, startDate);
    return result.changes;
  }
  const result = db().prepare('DELETE FROM leave_requests WHERE employee_id = ? AND auto_generated = 1').run(employeeId);
  return result.changes;
}

function insertAutoLeaveRowsUnsafe(employeeId, rows) {
  if (!rows || rows.length === 0) return 0;
  const insert = db().prepare(
    `INSERT INTO leave_requests (
      employee_id, leave_type, start_date, end_date, reason, status,
      is_sandwich, sandwich_block_start, sandwich_block_end, auto_generated
    ) VALUES (?, 'unpaid', ?, ?, ?, 'approved', ?, ?, ?, 1)`
  );
  let inserted = 0;
  for (const r of rows) {
    const result = insert.run(
      employeeId,
      r.leave_date,
      r.leave_date,
      r.is_sandwich
        ? 'Sandwich leave: a holiday/weekend block bracketed by away days'
        : 'Absence: a completed working day with no attendance',
      r.is_sandwich ? 1 : 0,
      r.is_sandwich ? (r.block_start || null) : null,
      r.is_sandwich ? (r.block_end || null) : null
    );
    inserted += result.changes;
  }
  return inserted;
}

function insertAutoLeaveRows(employeeId, rows) {
  db().exec('BEGIN');
  try {
    const inserted = insertAutoLeaveRowsUnsafe(employeeId, rows);
    db().exec('COMMIT');
    return inserted;
  } catch (error) {
    try { db().exec('ROLLBACK'); } catch (_) {}
    throw error;
  }
}

function replaceAutoLeaveRows(employeeId, startDate, endDate, rows) {
  db().exec('BEGIN');
  try {
    let removed;
    if (startDate && endDate) {
      removed = db().prepare(
        `DELETE FROM leave_requests
          WHERE employee_id = ?
            AND auto_generated = 1
            AND start_date <= ?
            AND end_date >= ?`
      ).run(employeeId, endDate, startDate).changes;
    } else {
      removed = db().prepare(
        'DELETE FROM leave_requests WHERE employee_id = ? AND auto_generated = 1'
      ).run(employeeId).changes;
    }

    const inserted = insertAutoLeaveRowsUnsafe(employeeId, rows || []);
    db().exec('COMMIT');
    return { removed, inserted };
  } catch (error) {
    try { db().exec('ROLLBACK'); } catch (_) {}
    throw error;
  }
}

function listAutoLeaveForEmployee(employeeId, startDate, endDate) {
  if (!startDate || !endDate) return [];
  return db().prepare(
    `SELECT start_date, end_date, is_sandwich FROM leave_requests
     WHERE employee_id = ? AND auto_generated = 1 AND (start_date <= ? AND end_date >= ?)`
  ).all(employeeId, endDate, startDate);
}

function findSandwichRows({ employee_id, start_date, end_date } = {}) {
  const where = ['lr.is_sandwich = 1'];
  const params = [];
  if (employee_id) { where.push('lr.employee_id = ?'); params.push(employee_id); }
  if (start_date) { where.push('lr.start_date >= ?'); params.push(start_date); }
  if (end_date) { where.push('lr.end_date <= ?'); params.push(end_date); }
  return db().prepare(
    `SELECT lr.*, e.first_name || ' ' || e.last_name AS emp_name, e.employee_id AS emp_code
     FROM leave_requests lr
     JOIN employees e ON lr.employee_id = e.id
     WHERE ${where.join(' AND ')}
     ORDER BY lr.employee_id, lr.start_date`
  ).all(...params);
}

module.exports = { list, findById, deleteAutoLeaveForEmployee, listAutoLeaveForEmployee, insertAutoLeaveRows, replaceAutoLeaveRows, findSandwichRows };
