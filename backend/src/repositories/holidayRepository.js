const { getDb } = require('../config/database');
function db() { return getDb(); }

function list({ year } = {}) {
  let sql = 'SELECT h.* FROM holidays h';
  const params = [];
  if (year) {
    const y = parseInt(year, 10);
    if (!isNaN(y) && y > 2000 && y < 2100) {
      sql += ' WHERE CAST(h.date AS TEXT) LIKE ?';
      params.push(`${y}%`);
    }
  }
  sql += ' ORDER BY h.date ASC';
  return db().prepare(sql).all(...params);
}

function findById(id) {
  return db().prepare('SELECT * FROM holidays WHERE id = ?').get(id) || null;
}

function findExactDuplicate(name, date, excludeId = null) {
  let sql = 'SELECT id FROM holidays WHERE lower(trim(name)) = lower(trim(?)) AND date = ?';
  const params = [name, date];
  if (excludeId) {
    sql += ' AND id <> ?';
    params.push(excludeId);
  }
  sql += ' LIMIT 1';
  return db().prepare(sql).get(...params) || null;
}

function create({ name, date, description, is_recurring }) {
  const result = db().prepare('INSERT INTO holidays (name, date, description, is_recurring) VALUES (?, ?, ?, ?)').run(
    name, date, description || null, is_recurring ? 1 : 0
  );
  return findById(result.lastInsertRowid);
}

function update(id, { name, date, description, is_recurring }) {
  db().prepare(`UPDATE holidays SET
    name = COALESCE(?, name), date = COALESCE(?, date),
    description = COALESCE(?, description), is_recurring = COALESCE(?, is_recurring),
    updated_at = datetime('now')
    WHERE id = ?`).run(
    name || null, date || null,
    description !== undefined ? description : null,
    is_recurring !== undefined ? (is_recurring ? 1 : 0) : null, id
  );
  return findById(id);
}

function remove(id) {
  db().prepare('DELETE FROM holidays WHERE id = ?').run(id);
}

module.exports = { list, findById, findExactDuplicate, create, update, remove };
