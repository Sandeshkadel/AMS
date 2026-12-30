const { getDb } = require('../config/database');
function db() { return getDb(); }

function list() {
  return db().prepare('SELECT * FROM departments ORDER BY created_at DESC').all();
}

function findById(id) {
  return db().prepare('SELECT * FROM departments WHERE id = ?').get(id) || null;
}

function existsByNameOrCode(name, code, excludeId = null) {
  let sql = 'SELECT id FROM departments WHERE (name = ? OR code = ?)';
  const params = [name, code];
  if (excludeId) { sql += ' AND id != ?'; params.push(excludeId); }
  sql += ' LIMIT 1';
  return !!db().prepare(sql).get(...params);
}

function create({ name, code, description }) {
  const result = db().prepare('INSERT INTO departments (name, code, description) VALUES (?, ?, ?)').run(name, code, description || null);
  return findById(result.lastInsertRowid);
}

function update(id, { name, code, description, is_active }) {
  db().prepare(`UPDATE departments SET
    name = COALESCE(?, name), code = COALESCE(?, code),
    description = COALESCE(?, description), is_active = COALESCE(?, is_active),
    updated_at = datetime('now')
    WHERE id = ?`).run(
    name || null, code || null,
    description !== undefined ? description : null,
    is_active !== undefined ? (is_active ? 1 : 0) : null, id
  );
  return findById(id);
}

function clearEmployeeDepartment(departmentId) {
  db().prepare('UPDATE employees SET department_id = NULL WHERE department_id = ?').run(departmentId);
}

function remove(id) {
  db().prepare('DELETE FROM departments WHERE id = ?').run(id);
}

module.exports = { list, findById, existsByNameOrCode, create, update, clearEmployeeDepartment, remove };
