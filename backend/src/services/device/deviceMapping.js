const { getDb } = require('../../config/database');
function db() { return getDb(); }
const connectionManager = require('./connectionManager');
const { sanitizeDeviceUser } = require('./deviceUserContract');
const { unlinkMappingRecord } = require('./deviceMappingCleanup');

function getMappings(deviceId) {
  return db().prepare(
    `SELECT dum.*, e.employee_id AS emp_code, e.first_name || ' ' || e.last_name AS emp_name
     FROM device_user_mapping dum
     JOIN employees e ON dum.employee_id = e.id
     WHERE dum.device_id = ?
     ORDER BY dum.device_user_id`
  ).all(deviceId);
}

function getMappingByEmployee(deviceId, employeeId) {
  return db().prepare('SELECT * FROM device_user_mapping WHERE device_id = ? AND employee_id = ?').get(deviceId, employeeId) || null;
}

function getMappingByDeviceUser(deviceId, deviceUserId) {
  return db().prepare('SELECT * FROM device_user_mapping WHERE device_id = ? AND device_user_id = ?').get(deviceId, deviceUserId) || null;
}

function upsertMapping(deviceId, employeeId, deviceUserId, deviceUserName, direction) {
  const existing = db().prepare('SELECT id FROM device_user_mapping WHERE device_id = ? AND employee_id = ?').get(deviceId, employeeId);
  if (existing) {
    db().prepare('UPDATE device_user_mapping SET device_user_id = ?, device_user_name = ?, direction = ?, sync_status = ? WHERE id = ?').run(
      deviceUserId, deviceUserName || null, direction || 0, 'pending', existing.id
    );
    return { id: existing.id, action: 'updated' };
  }
  const result = db().prepare(
    'INSERT INTO device_user_mapping (device_id, employee_id, device_user_id, device_user_name, direction, sync_status) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(deviceId, employeeId, deviceUserId, deviceUserName || null, direction || 0, 'pending');
  return { id: result.lastInsertRowid, action: 'created' };
}

function updateEnrollId(deviceId, employeeId, newEnrollId) {
  db().prepare("UPDATE device_user_mapping SET device_user_id = ?, sync_status = 'pending' WHERE device_id = ? AND employee_id = ?").run(newEnrollId, deviceId, employeeId);
}

function removeMapping(id) {
  const mapping = db().prepare('SELECT * FROM device_user_mapping WHERE id = ?').get(id);
  if (!mapping) return false;
  const cleaned = unlinkMappingRecord(db(), mapping);
  if (cleaned.removed) {
    connectionManager.emitEvent('device:user-unmapped', {
      deviceId: Number(mapping.device_id),
      deviceUserId: String(mapping.device_user_id),
      employeeId: Number(mapping.employee_id),
    });
  }
  return cleaned.removed;
}

async function updateMapping(deviceId, mappingId, fields) {
  const mapping = db().prepare('SELECT * FROM device_user_mapping WHERE id = ? AND device_id = ?').get(mappingId, deviceId);
  if (!mapping) return { success: false, error: 'Mapping not found.' };

  let newDeviceUserId = mapping.device_user_id;
  if (fields.device_user_id !== undefined && fields.device_user_id !== null) {
    const raw = String(fields.device_user_id).trim();
    if (!/^\d{1,4}$/.test(raw) || parseInt(raw, 10) < 1 || parseInt(raw, 10) > 3000) {
      return { success: false, error: 'Device user ID must be a number between 1 and 3000.' };
    }
    if (String(mapping.device_user_id) !== raw) {
      const conflict = db().prepare('SELECT id FROM device_user_mapping WHERE device_id = ? AND device_user_id = ? AND id <> ?').get(deviceId, raw, mappingId);
      if (conflict) return { success: false, error: `Device user ID ${raw} is already used.` };
      newDeviceUserId = raw;
      db().prepare('UPDATE employees SET device_enroll_id = ? WHERE id = ?').run(raw, mapping.employee_id);
    }
  }

  let newName = mapping.device_user_name;
  if (fields.device_user_name !== undefined) {
    const trimmed = String(fields.device_user_name).trim();
    newName = trimmed ? trimmed.slice(0, 24) : null;
  }

  db().prepare("UPDATE device_user_mapping SET device_user_id = ?, device_user_name = ?, sync_status = 'pending' WHERE id = ?").run(newDeviceUserId, newName, mappingId);

  // Local mapping edits never write to physical K40 enrollments.
  return { success: true, message: 'AMS mapping updated without changing the device', mapping: { id: mappingId, device_id: deviceId, employee_id: mapping.employee_id, device_user_id: newDeviceUserId, device_user_name: newName }, push: null };
}

function getUnmappedEmployees(deviceId) {
  return db().prepare(
    `SELECT e.* FROM employees e WHERE e.id NOT IN (SELECT employee_id FROM device_user_mapping WHERE device_id = ?) AND e.is_active = 1 ORDER BY e.first_name`
  ).all(deviceId);
}

async function getDeviceUsers(deviceId) {
  try {
    const device = db().prepare('SELECT * FROM device_configs WHERE id = ?').get(deviceId);
    if (!device) return [];
    if (Number(device.is_active) !== 1) {
      const error = new Error('Device is deactivated in AMS.');
      error.code = 'DEVICE_INACTIVE';
      throw error;
    }
    const connector = await connectionManager.ensureConnected(deviceId, device);
    const users = await connector.getDeviceUsers();
    return (users.data || []).map((u) => sanitizeDeviceUser(u));
  } catch (err) {
    console.error(`[deviceMapping] Failed to get device users for device=${deviceId}:`, err.message);
    throw err;
  }
}

async function importDeviceUsersAsEmployees(deviceId) {
  const device = db().prepare('SELECT * FROM device_configs WHERE id = ?').get(deviceId);
  if (!device) return { success: false, error: 'Device not found' };
  let users;
  try { users = await getDeviceUsers(deviceId); } catch (err) { return { success: false, error: `Failed to read device: ${err.message}` }; }
  const existingRows = db().prepare('SELECT id, device_enroll_id, employee_id FROM employees').all();
  const existingByEnroll = new Map();
  for (const e of existingRows) { if (e.device_enroll_id) existingByEnroll.set(String(e.device_enroll_id), e); }
  const codeRows = db().prepare("SELECT employee_id FROM employees WHERE employee_id LIKE 'EMP%'").all();
  let nextCode = 1;
  for (const row of codeRows) { const num = parseInt(row.employee_id.replace(/^EMP/, ''), 10); if (!isNaN(num) && num >= nextCode) nextCode = num + 1; }
  const pad = n => String(n).padStart(3, '0');
  const results = [];
  for (const u of users) {
    const enrollId = String(u.device_user_id);
    if (existingByEnroll.has(enrollId)) { results.push({ device_user_id: enrollId, name: u.name, status: 'exists' }); continue; }
    const rawName = (u.name || '').trim();
    const [firstName, ...rest] = rawName.split(/\s+/).filter(Boolean);
    const displayName = firstName || `Device User ${enrollId}`;
    const employeeCode = `EMP${pad(nextCode)}`;
    const insertRes = db().prepare('INSERT INTO employees (employee_id, first_name, last_name, device_enroll_id) VALUES (?, ?, ?, ?)').run(employeeCode, displayName, rest.join(' ') || '', enrollId);
    try { upsertMapping(deviceId, insertRes.lastInsertRowid, enrollId, rawName || null, 0); } catch (mErr) { console.warn(`[deviceMapping] Import mapping failed:`, mErr.message); }
    nextCode += 1;
    results.push({ device_user_id: enrollId, name: u.name, status: 'created', employee_id: employeeCode });
  }
  return { success: true, device_id: deviceId, total: users.length, created: results.filter(r => r.status === 'created').length, results };
}

module.exports = {
  getMappings, getMappingByEmployee, getMappingByDeviceUser,
  upsertMapping, updateEnrollId, removeMapping, updateMapping,
  getUnmappedEmployees, getDeviceUsers, importDeviceUsersAsEmployees,
};
