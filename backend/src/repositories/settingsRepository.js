const { getDb } = require('../config/database');
function db() { return getDb(); }

function rowsToSettings(rows = []) {
  const settings = {};
  for (const row of rows) {
    if (!row || row.setting_key == null) continue;
    settings[row.setting_key] = row.setting_value;
  }
  return settings;
}

function getSettings() {
  const rows = db().prepare('SELECT setting_key, setting_value FROM system_settings').all();
  return rowsToSettings(rows);
}

function upsertMany(updates) {
  const upsert = db().prepare(
    'INSERT INTO system_settings (setting_key, setting_value) VALUES (?, ?) ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value'
  );
  db().exec('BEGIN');
  try {
    for (const [key, value] of Object.entries(updates)) {
      upsert.run(key, String(value));
    }
    db().exec('COMMIT');
  } catch (error) {
    try { db().exec('ROLLBACK'); } catch (_) {}
    throw error;
  }
}

module.exports = { getSettings, upsertMany, rowsToSettings };
