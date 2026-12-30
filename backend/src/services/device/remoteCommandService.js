const deviceRepository = require('../../repositories/deviceRepository');
const { AttendanceExportService } = require('./attendanceExportService');
const attendanceExports = new AttendanceExportService();
const connectionManager = require('./connectionManager');
const syncService = require('./syncService');
const deviceMapping = require('./deviceMapping');
const {
  testConnection,
  getDeviceInformation,
  managedConnectionTestResult,
} = require('./deviceDiagnostics');

function requireDevice(deviceId) {
  const id = Number(deviceId);
  if (!Number.isInteger(id) || id <= 0) {
    const error = new Error('A valid device ID is required.');
    error.code = 'INVALID_DEVICE_ID';
    throw error;
  }
  const device = deviceRepository.findById(id);
  if (!device) {
    const error = new Error('Device not found.');
    error.code = 'DEVICE_NOT_FOUND';
    throw error;
  }
  return { id, device };
}

async function executeRemoteDeviceCommand({ action, deviceId, payload = {}, clientId, onProgress } = {}) {
  if (['attendance.export.open', 'attendance.export.page', 'attendance.export.close'].includes(action)) {
    const { id } = requireDevice(deviceId);
    return attendanceExports.execute({ action, deviceId: id, clientId, payload });
  }
  if (action === 'devices.list') {
    const devices = deviceRepository.list().map((device) => ({
      ...device,
      connection_status: connectionManager.getStatus(device.id),
      sync_status: syncService.getAutoSyncStatus(device.id),
    }));
    return { devices };
  }

  const { id, device } = requireDevice(deviceId);

  // Status may still be inspected, but a deactivated device must never be
  // contacted through remote pairing or manual pull endpoints.
  if (Number(device.is_active) !== 1 && action !== 'device.status' && action !== 'device.disconnect') {
    const error = new Error('Device is deactivated in AMS. Reactivate it before requesting device operations.');
    error.code = 'DEVICE_INACTIVE';
    throw error;
  }

  switch (action) {
    case 'device.status':
      return { device, status: connectionManager.getStatus(id) };

    case 'device.test': {
      const managed = managedConnectionTestResult(connectionManager.getStatus(id));
      if (managed) return { device, result: managed, managed: true };
      const result = await testConnection({
        ip_address: device.ip_address,
        port: device.port,
      });
      return { device, result, managed: false };
    }

    case 'device.connect': {
      if (Number(device.is_active) !== 1) {
        const error = new Error('Device is deactivated in AMS. Reactivate it before connecting.');
        error.code = 'DEVICE_INACTIVE';
        throw error;
      }
      deviceRepository.setAutoSyncEnabled(id, true);
      const result = await connectionManager.connect(id);
      let lifecycleWarning = null;
      try {
        await syncService.startAutoSync(id, { skipInitialRecovery: true });
      } catch (error) {
        lifecycleWarning = `Device connected, but realtime startup failed: ${error.message}`;
      }
      return {
        device,
        result,
        status: connectionManager.getStatus(id),
        lifecycle_warning: lifecycleWarning,
      };
    }

    case 'device.disconnect':
      deviceRepository.setAutoSyncEnabled(id, false);
      syncService.stopAutoSync(id);
      await connectionManager.disconnect(id);
      return { device, status: connectionManager.getStatus(id) };

    case 'device.info':
      return { device, info: await getDeviceInformation(id, device) };

    case 'attendance.pull': {
      const unsubscribe = typeof onProgress === 'function'
        ? syncService.subscribeEvents((event, data) => {
          if (event === 'device:operation' && Number(data?.deviceId) === id) {
            onProgress(data);
          }
        })
        : null;
      try {
        return { device, result: await syncService.pullLogsFromDevice(id) };
      } finally {
        unsubscribe?.();
      }
    }

    case 'users.list':
      return { device, users: await deviceMapping.getDeviceUsers(id) };

    default: {
      const error = new Error('Remote device command is not implemented.');
      error.code = 'REMOTE_ACTION_NOT_IMPLEMENTED';
      throw error;
    }
  }
}

module.exports = { executeRemoteDeviceCommand };
