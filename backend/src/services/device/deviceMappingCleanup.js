// A device-user mapping can be removed without deleting the AMS employee or
// previously imported attendance. The legacy employees.device_enroll_id must
// also be released when no other mapping relies on that same enrollment ID.
function unlinkMappingRecord(database, mapping) {
  if (!database?.prepare || !database?.exec || !mapping?.id || !mapping?.employee_id) {
    throw new Error('A saved mapping and AMS database are required for unlink.');
  }
  database.exec('BEGIN');
  try {
    const deleted = database.prepare(
      'DELETE FROM device_user_mapping WHERE id = ?'
    ).run(mapping.id);
    if (!deleted.changes) {
      database.exec('ROLLBACK');
      return { removed: false, enrollment_cleared: false };
    }
    const employee = database.prepare(
      'SELECT device_enroll_id FROM employees WHERE id = ?'
    ).get(mapping.employee_id);
    const enrollId = String(mapping.device_user_id);
    let enrollmentCleared = false;
    if (employee?.device_enroll_id != null &&
        String(employee.device_enroll_id) === enrollId) {
      const stillLinked = database.prepare(
        'SELECT id FROM device_user_mapping WHERE employee_id = ? AND CAST(device_user_id AS TEXT) = ? LIMIT 1'
      ).get(mapping.employee_id, enrollId);
      if (!stillLinked) {
        const cleared = database.prepare(
          "UPDATE employees SET device_enroll_id = NULL, updated_at = datetime('now') WHERE id = ? AND CAST(device_enroll_id AS TEXT) = ?"
        ).run(mapping.employee_id, enrollId);
        enrollmentCleared = cleared.changes > 0;
      }
    }
    database.exec('COMMIT');
    return { removed: true, enrollment_cleared: enrollmentCleared };
  } catch (error) {
    try { database.exec('ROLLBACK'); } catch (_) {}
    throw error;
  }
}

module.exports = { unlinkMappingRecord };
