// Read-only inspection of a specifically selected existing AMS SQLite image.
// Never initializes/migrates/saves the selected database. Prints counts only.
const fs = require('node:fs');
const path = require('node:path');
const initSqlJs = require('sql.js');

async function diagnose(filename) {
  if (!filename) throw new Error('Pass an explicit existing .db file path. Example: node backend/scripts/diagnose-records.js C:\\temp\\test.db');
  const absolutePath = path.resolve(filename);
  if (!fs.existsSync(absolutePath) || !fs.statSync(absolutePath).isFile()) {
    throw new Error('Database file does not exist: ' + absolutePath);
  }
  const SQL = await initSqlJs();
  const db = new SQL.Database(fs.readFileSync(absolutePath));
  try {
    const has = (name) => db.exec('SELECT 1 FROM sqlite_master WHERE type = ? AND name = ?', ['table', name]).length > 0;
    const query = (sql) => {
      const results = db.exec(sql);
      if (!results.length) return [];
      return results[0].values.map((values) => Object.fromEntries(results[0].columns.map((key, i) => [key, values[i]])));
    };
    const first = (sql) => query(sql)[0] || null;
    const result = {
      database: absolutePath,
      employee_total: has('employees') ? first('SELECT COUNT(*) AS n FROM employees').n : null,
      employee_without_punches: has('employees') && has('attendance_records')
        ? first('SELECT COUNT(*) AS n FROM employees e WHERE NOT EXISTS (SELECT 1 FROM attendance_records a WHERE a.employee_id = e.id)').n : null,
      saved_punches: has('attendance_records') ? first('SELECT COUNT(*) AS n FROM attendance_records').n : null,
      earliest_punch: has('attendance_records') ? first('SELECT MIN(check_time) AS value FROM attendance_records')?.value : null,
      latest_punch: has('attendance_records') ? first('SELECT MAX(check_time) AS value FROM attendance_records')?.value : null,
      staged_device_events: has('raw_device_events')
        ? query('SELECT ingest_status AS status, COUNT(*) AS count FROM raw_device_events GROUP BY ingest_status ORDER BY ingest_status') : [],
      latest_device_file_import: has('device_transfer_imports')
        ? first('SELECT attendance_total, attendance_imported, attendance_duplicate, attendance_unmatched, attendance_unknown_state, attendance_errors, employees_created, employees_needing_review FROM device_transfer_imports ORDER BY id DESC LIMIT 1') : null,
    };
    console.log(JSON.stringify(result, null, 2));
    return result;
  } finally {
    db.close();
  }
}

if (require.main === module) {
  diagnose(process.argv[2]).catch((error) => {
    console.error('Records diagnosis failed: ' + error.message);
    process.exitCode = 1;
  });
}

module.exports = { diagnose };
