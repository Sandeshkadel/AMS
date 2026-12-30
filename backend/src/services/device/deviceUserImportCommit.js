// Complete the local AMS employee + device-user mapping as one transaction.
// A failed mapping must never hard-delete an AMS employee: rolling back the
// uncommitted insert preserves all previously committed AMS identities/history.
function commitDeviceUserImport(database, {
  deviceId, deviceUserId, employeeCode, firstName, lastName, deviceName,
}) {
  if (!database?.prepare || !database?.exec) {
    throw new Error('A transactional AMS database is required for device-user import.');
  }

  database.exec('BEGIN');
  try {
    const inserted = database.prepare(
      `INSERT INTO employees
        (employee_id, first_name, last_name, device_enroll_id, device_display_name, is_active)
       VALUES (?, ?, ?, ?, ?, 1)`
    ).run(employeeCode, firstName, lastName, String(deviceUserId),
      String(deviceName || '').slice(0, 24) || null);

    database.prepare(
      "INSERT INTO device_user_mapping (device_id, employee_id, device_user_id, device_user_name, direction, sync_status) VALUES (?, ?, ?, ?, 0, 'synced')"
    ).run(deviceId, inserted.lastInsertRowid, String(deviceUserId),
      String(deviceName || '').trim() || null);

    database.exec('COMMIT');
    return inserted.lastInsertRowid;
  } catch (error) {
    // Rolling back an in-flight INSERT is not a user-delete operation.
    // Never replace this with a compensating DELETE against employees.
    try { database.exec('ROLLBACK'); } catch (rollbackError) {
      error.rollbackError = rollbackError;
    }
    throw error;
  }
}

module.exports = { commitDeviceUserImport };
