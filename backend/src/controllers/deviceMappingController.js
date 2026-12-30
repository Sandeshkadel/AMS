const mappingService = require('../services/device/deviceMapping');
const deviceRepository = require('../repositories/deviceRepository');
const deviceUserService = require('../services/device/deviceUserService');
const { isAcceptanceMode } = require('../config/acceptanceIsolation');

async function assertDeviceAccess(req, res, deviceId) {
  const device = await deviceRepository.findById(deviceId);
  if (!device) {
    res.status(404).json({ error: 'Device not found.' });
    return null;
  }
  return device;
}

async function listMappings(req, res) {
  try {
    const { deviceId } = req.params;
    const device = await assertDeviceAccess(req, res, deviceId);
    if (!device) return;
    const mappings = await mappingService.getMappings(deviceId, null);
    res.json({ mappings });
  } catch (error) {
    console.error('List mappings error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

async function createMapping(req, res) {
  try {
    const { deviceId } = req.params;
    const { employee_id, device_user_id, device_user_name, direction } = req.body;

    if (!employee_id || device_user_id === undefined) {
      return res.status(400).json({ error: 'employee_id and device_user_id are required.' });
    }

    const device = await assertDeviceAccess(req, res, deviceId);
    if (!device) return;

    const result = await mappingService.upsertMapping(deviceId, employee_id, device_user_id, device_user_name, direction, null);
    res.status(result.action === 'created' ? 201 : 200).json(result);
  } catch (error) {
    console.error('Create mapping error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

async function updateMapping(req, res) {
  try {
    const { deviceId, mappingId } = req.params;
    const { device_user_id, device_user_name } = req.body;
    const device = await assertDeviceAccess(req, res, deviceId);
    if (!device) return;
    const result = await mappingService.updateMapping(deviceId, parseInt(mappingId, 10), { device_user_id, device_user_name }, null);
    if (!result.success) return res.status(400).json({ error: result.error });
    res.json(result);
  } catch (error) {
    console.error('Update mapping error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

async function deleteMapping(req, res) {
  try {
    const { id } = req.params;
    const deleted = await mappingService.removeMapping(id, null);
    if (!deleted) return res.status(404).json({ error: 'Mapping not found.' });
    res.json({ message: 'AMS mapping unlinked. Physical K40 user and past attendance are preserved; future punches may require a new employee link.' });
  } catch (error) {
    console.error('Delete mapping error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

async function getUnmappedEmployees(req, res) {
  try {
    const { deviceId } = req.params;
    const device = await assertDeviceAccess(req, res, deviceId);
    if (!device) return;
    const employees = await mappingService.getUnmappedEmployees(deviceId, null);
    res.json({ employees });
  } catch (error) {
    console.error('Unmapped employees error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

async function getDeviceUsers(req, res) {
  try {
    const { deviceId } = req.params;
    const device = await assertDeviceAccess(req, res, deviceId);
    if (!device) return;
    const users = await deviceUserService.getDeviceUsers(deviceId);
    res.json({ users });
  } catch (error) {
    console.error('Get device users error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}



// Explicit hardware administration, never invoked by AMS employee edits.
async function createPhysicalDeviceUser(req, res) {
  try {
    if (!await assertDeviceAccess(req, res, req.params.deviceId)) return;
    const result = await deviceUserService.writePhysicalDeviceUser(
      req.params.deviceId, 'create', req.body || {}
    );
    return res.status(201).json({
      message: isAcceptanceMode()
        ? 'SIMULATED ONLY: user created on mock K40. AMS employee/mapping unchanged.'
        : 'Physical K40 user created and re-read. AMS employee/mapping unchanged.',
      result,
    });
  } catch (error) {
    return res.status(error.statusCode || 503).json({
      code: error.code || 'DEVICE_ROSTER_WRITE_FAILED',
      error: error.message || 'Could not safely create the K40 user.',
    });
  }
}

async function updatePhysicalDeviceUser(req, res) {
  try {
    if (!await assertDeviceAccess(req, res, req.params.deviceId)) return;
    const result = await deviceUserService.writePhysicalDeviceUser(
      req.params.deviceId, 'edit', {
        ...req.body,
        device_user_id: req.params.deviceUserId,
      }
    );
    return res.json({
      message: isAcceptanceMode()
        ? 'SIMULATED ONLY: user name changed on mock K40. AMS employee/mapping unchanged.'
        : 'Physical K40 user name updated and re-read. AMS employee/mapping unchanged.',
      result,
    });
  } catch (error) {
    return res.status(error.statusCode || 503).json({
      code: error.code || 'DEVICE_ROSTER_WRITE_FAILED',
      error: error.message || 'Could not safely edit the K40 user.',
    });
  }
}

async function linkDeviceUser(req, res) {
  try {
    const { deviceId, deviceUserId } = req.params;
    const employeeId = Number.parseInt(req.body?.employee_id, 10);
    if (!Number.isInteger(employeeId) || employeeId <= 0) {
      return res.status(400).json({ error: 'A valid employee_id is required.' });
    }
    const device = await assertDeviceAccess(req, res, deviceId);
    if (!device) return;
    const mapping = await deviceUserService.linkDeviceUserToEmployee(deviceId, deviceUserId, employeeId);
    res.json({ message: 'Device user linked to AMS employee.', mapping });
  } catch (error) {
    console.error('Link device user error:', error);
    res.status(error.statusCode || 500).json({ error: error.message || 'Unable to link device user.' });
  }
}

async function unlinkDeviceUser(req, res) {
  try {
    const { deviceId, deviceUserId } = req.params;
    const device = await assertDeviceAccess(req, res, deviceId);
    if (!device) return;
    const result = await deviceUserService.unlinkDeviceUser(deviceId, deviceUserId);
    res.json({ message: 'Mapping removed. Device user and AMS employee were preserved.', result });
  } catch (error) {
    console.error('Unlink device user error:', error);
    res.status(error.statusCode || 500).json({ error: error.message || 'Unable to unlink device user.' });
  }
}

async function importSingleDeviceUser(req, res) {
  try {
    const { deviceId, deviceUserId } = req.params;
    const device = await assertDeviceAccess(req, res, deviceId);
    if (!device) return;
    const employee = await deviceUserService.importDeviceUserAsEmployee(deviceId, deviceUserId, req.body || {});
    res.status(201).json({ message: 'Device user imported as AMS employee.', employee });
  } catch (error) {
    console.error('Import single device user error:', error);
    res.status(error.statusCode || 500).json({ error: error.message || 'Unable to import device user.' });
  }
}

async function reconcileDeviceUsers(req, res) {
  try {
    const { deviceId } = req.params;
    const device = await assertDeviceAccess(req, res, deviceId);
    if (!device) return;
    const result = await deviceUserService.getDeviceReconciliation(deviceId);
    res.json(result);
  } catch (error) {
    console.error('Reconcile device users error:', error);
    res.status(503).json({ error: error.message || 'Unable to reconcile device users.' });
  }
}

async function previewBulkDeviceUsers(req, res) {
  try {
    const { deviceId } = req.params;
    if (!await assertDeviceAccess(req, res, deviceId)) return;
    const preview = await deviceUserService.bulkImportPreview(deviceId);
    return res.json({ preview });
  } catch (error) {
    console.error('Bulk device user preview error:', error.message);
    return res.status(error.statusCode || 503).json({
      code: error.code || 'BULK_PREVIEW_FAILED', error: error.message,
    });
  }
}

async function bulkImportDeviceUsers(req, res) {
  try {
    const { deviceId } = req.params;
    if (!await assertDeviceAccess(req, res, deviceId)) return;
    const result = await deviceUserService.bulkImportUsers(deviceId, req.body || {});
    return res.json(result);
  } catch (error) {
    console.error('Bulk device user import error:', error.message);
    return res.status(error.statusCode || 409).json({
      code: error.code || 'BULK_IMPORT_FAILED', error: error.message,
    });
  }
}

async function importDeviceUsers(req, res) {
  try {
    const { deviceId } = req.params;
    const device = await assertDeviceAccess(req, res, deviceId);
    if (!device) return;
    return res.status(410).json({
      code: 'BULK_PREVIEW_REQUIRED',
      error: 'This legacy bulk-import route is disabled. Preview device users and confirm selected employees using /import-users/preview and /import-users/bulk.',
    });
  } catch (error) {
    console.error('Import device users error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

module.exports = { listMappings, createMapping, updateMapping, deleteMapping, getUnmappedEmployees, getDeviceUsers, createPhysicalDeviceUser, updatePhysicalDeviceUser, linkDeviceUser, unlinkDeviceUser, importSingleDeviceUser, reconcileDeviceUsers, importDeviceUsers, previewBulkDeviceUsers, bulkImportDeviceUsers };
