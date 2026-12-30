const crypto = require('node:crypto');

const MAX_BULK_USERS = 500;
const DEVICE_USER_ID_PATTERN = /^(?:[1-9]|[1-9][0-9]{1,2}|[12][0-9]{3}|3000)$/;

function fail(code, message, statusCode = 409) {
  return Object.assign(new Error(message), { code, statusCode });
}

function buildBulkPreview(deviceId, deviceUsers, existingEmployees) {
  if (!Array.isArray(deviceUsers) || !Array.isArray(existingEmployees)) {
    throw fail('INVALID_BULK_SOURCE', 'Device users and local employees are required.', 400);
  }
  const physical = deviceUsers.filter((user) => user.mapping_status !== 'ams_only')
    .sort((a, b) => String(a.device_user_id || '').localeCompare(
      String(b.device_user_id || ''), undefined, { numeric: true }
    ));
  if (physical.length > MAX_BULK_USERS) {
    throw fail('BULK_IMPORT_LIMIT', 'Device has too many users for one safe bulk import. Limit: 500.', 413);
  }

  const mappedCodes = new Set(existingEmployees.map((e) => String(e.employee_id)));
  const enrolled = new Set(existingEmployees.map((e) => String(e.device_enroll_id || '')).filter(Boolean));
  const repeated = new Map();
  for (const user of physical) {
    const code = String(user.device_user_id || '');
    repeated.set(code, (repeated.get(code) || 0) + 1);
  }

  let next = 1;
  for (const employee of existingEmployees) {
    const m = /^EMP(\d+)$/i.exec(String(employee.employee_id));
    if (m) next = Math.max(next, Number(m[1]) + 1);
  }
  const rows = physical.map((user) => {
    const deviceUserId = String(user.device_user_id || '');
    const name = String(user.name || '').trim();
    const reasons = [];
    if (!DEVICE_USER_ID_PATTERN.test(deviceUserId)) reasons.push('invalid_device_user_id');
    if (repeated.get(deviceUserId) !== 1) reasons.push('duplicate_device_user_id');
    if (user.mapping_status !== 'device_only') reasons.push('already_mapped');
    if (enrolled.has(deviceUserId)) reasons.push('enrollment_id_conflict');
    if (!name) reasons.push('missing_name');
    const parts = name.split(/\s+/).filter(Boolean);
    const first = parts.shift() || 'Device';
    const last = parts.join(' ') || 'User';
    const entry = {
      device_user_id: deviceUserId,
      device_name: name,
      first_name: first.slice(0, 100),
      last_name: last.slice(0, 100),
      status: reasons.length ? 'skip' : 'eligible',
      reasons,
    };
    if (!reasons.length) {
      let code;
      do {
        code = 'EMP' + String(next++).padStart(3, '0');
      } while (mappedCodes.has(code));
      mappedCodes.add(code);
      entry.employee_id = code;
    }
    return entry;
  }).sort((a, b) => a.device_user_id.localeCompare(b.device_user_id, undefined, { numeric: true }));

  const canonical = rows.map((r) => ({
    device_user_id: r.device_user_id, device_name: r.device_name,
    status: r.status, reasons: r.reasons, employee_id: r.employee_id || null,
  }));
  const token = crypto.createHash('sha256')
    .update(JSON.stringify([String(deviceId), canonical])).digest('hex');
  return {
    device_id: Number(deviceId),
    preview_token: token,
    total: rows.length,
    eligible: rows.filter((r) => r.status === 'eligible').length,
    skipped: rows.filter((r) => r.status === 'skip').length,
    rows,
  };
}

function selectBulkRows(preview, expectedToken, selectedIds) {
  if (typeof expectedToken !== 'string' || expectedToken !== preview.preview_token) {
    throw fail('BULK_PREVIEW_CHANGED',
      'Device users or AMS employees changed since preview. Refresh the preview before importing.');
  }
  if (!Array.isArray(selectedIds) || selectedIds.length === 0 || selectedIds.length > MAX_BULK_USERS) {
    throw fail('INVALID_BULK_SELECTION', 'Choose at least one eligible device user.', 400);
  }
  const unique = new Set(selectedIds.map(String));
  if (unique.size !== selectedIds.length) {
    throw fail('INVALID_BULK_SELECTION', 'The selection contains repeated device user IDs.', 400);
  }
  const eligible = new Map(preview.rows.filter((r) => r.status === 'eligible')
    .map((r) => [r.device_user_id, r]));
  return [...unique].map((id) => {
    if (!eligible.has(id)) throw fail('BULK_IMPORT_CONFLICT', 'Selected device user is no longer eligible.');
    return eligible.get(id);
  });
}

function applyBulkRows(database, deviceId, selected) {
  if (!database?.prepare || !database?.exec || !Array.isArray(selected)) {
    throw fail('INVALID_BULK_COMMIT', 'A valid local AMS database and selected users are required.', 400);
  }
  const results = [];
  database.exec('BEGIN');
  try {
    const insertEmployee = database.prepare(`INSERT INTO employees
      (employee_id, first_name, last_name, device_enroll_id, device_display_name, is_active)
      VALUES (?, ?, ?, ?, ?, 1)`);
    const insertMapping = database.prepare(`INSERT INTO device_user_mapping
      (device_id, employee_id, device_user_id, device_user_name, direction, sync_status)
      VALUES (?, ?, ?, ?, 0, 'synced')`);
    for (const item of selected) {
      const created = insertEmployee.run(item.employee_id, item.first_name, item.last_name,
        item.device_user_id, item.device_name.slice(0, 24));
      insertMapping.run(deviceId, created.lastInsertRowid, item.device_user_id, item.device_name);
      results.push({
        device_user_id: item.device_user_id,
        employee_id: item.employee_id,
        employee_name: [item.first_name, item.last_name].join(' '),
        status: 'created',
      });
    }
    database.exec('COMMIT');
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
  return results;
}


async function reconcileBulkImportedAttendance(results, reconcileUser) {
  const attendance = { retried: 0, imported: 0, duplicate: 0, unmatched: 0, errors: 0 };
  for (const result of results) {
    let recovered;
    try {
      recovered = await reconcileUser(result.device_user_id);
    } catch (error) {
      recovered = { retried: 0, imported: 0, errors: 1, error: error.message };
    }
    result.attendance_reconciliation = {
      retried: Number(recovered?.retried || 0),
      imported: Number(recovered?.imported || 0),
      duplicate: Number(recovered?.duplicate || 0),
      unmatched: Number(recovered?.unmatched || 0),
      errors: Number(recovered?.errors || 0),
      ...(recovered?.error ? { warning: recovered.error } : {}),
    };
    for (const key of Object.keys(attendance)) {
      attendance[key] += result.attendance_reconciliation[key];
    }
  }
  return attendance;
}

module.exports = { MAX_BULK_USERS, buildBulkPreview, selectBulkRows, applyBulkRows, reconcileBulkImportedAttendance };
