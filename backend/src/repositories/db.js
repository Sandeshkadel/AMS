const { getDb } = require('../config/database');

function withTransaction(fn) {
  const database = getDb();
  try {
    database.exec('BEGIN TRANSACTION');
    const result = fn();
    database.exec('COMMIT');
    return result;
  } catch (err) {
    database.exec('ROLLBACK');
    throw err;
  }
}

module.exports = { get db() { return getDb(); }, withTransaction };
