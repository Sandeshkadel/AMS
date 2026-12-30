const fs = require('node:fs');
const path = require('node:path');
const { getDb } = require('../config/database');
function db() { return getDb(); }
const deviceRepository = require('../repositories/deviceRepository');
const connectionManager = require('../services/device/connectionManager');
const bridgeHub = require('../services/device/bridgeHub');
const { getCachedSettings } = require('../services/settings');
const {
  startAutoSync,
  stopAutoSync,
  getAutoSyncStatus,
  getDeviceOperationStatus,
} = require('../services/device/syncService');
const { parseId, isValidIp } = require('../utils/validate');
const { testConnection, normalizePort, getDeviceInformation, managedConnectionTestResult } = require('../services/device/deviceDiagnostics');
const deviceDataTransferService = require('../services/device/deviceDataTransferService');
const { isAcceptanceMode } = require('../config/acceptanceIsolation');



function bridgeInstallerStatus() {
  const frontendDist = process.env.FRONTEND_DIST_PATH
    ? path.resolve(process.env.FRONTEND_DIST_PATH)
    : path.resolve(__dirname, '../../../frontend/dist');
  const installerPath = path.join(frontendDist, 'downloads', 'AMS-Bridge-Setup.exe');
  return {
    download_available: fs.existsSync(installerPath),
    download_url: '/downloads/AMS-Bridge-Setup.exe',
  };
}

function bridgeStatus(req, res) {
  const transport = String(process.env.DEVICE_TRANSPORT || 'direct').toLowerCase();
  if (transport !== 'bridge') {
    return res.json({
      bridge: {
        required: false,
        connected: null,
        transport,
      },
    });
  }

  return res.json({
    bridge: {
      required: true,
      ...bridgeHub.getStatus(),
      ...bridgeInstallerStatus(),
    },
  });
}

async function testDeviceConnection(req, res) {
  try {
    const ip_address = req.body?.ip_address;
    const port = normalizePort(req.body?.port ?? 4370);
    if (!ip_address || !isValidIp(ip_address)) {
      return res.status(400).json({ error: 'A valid IP address is required.' });
    }
    const result = await testConnection({ ip_address, port });
    res.json({ message: isAcceptanceMode() ? 'SIMULATED ONLY: no physical K40 handshake was attempted.' : 'Device is reachable and responded to the ZKTeco handshake.', result });
  } catch (error) {
    console.warn('Test device connection failed:', error.message);
    res.status(400).json({
      error: error.message || 'Device connection test failed.',
      result: { reachable: false, handshake: false },
    });
  }
}

async function testSavedDeviceConnection(req, res) {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid device ID.' });
    const device = deviceRepository.findById(id);
    if (!device) return res.status(404).json({ error: 'Device not found.' });
    if (Number(device.is_active) !== 1) {
      return res.status(409).json({ error: 'Device is deactivated. Reactivate before testing its connection.' });
    }

    // Do not open a second ZKTeco socket when this device is already held by
    // the realtime ConnectionManager. Some terminals allow only one active
    // command/session reliably, so a second handshake can fail even while the
    // managed realtime session is healthy.
    const managedResult = managedConnectionTestResult(connectionManager.getStatus(id));
    if (managedResult) {
      return res.json({
        message: 'Device is already connected through the managed realtime session.',
        result: managedResult,
      });
    }

    const result = await testConnection({ ip_address: device.ip_address, port: device.port });
    res.json({ message: 'Device is reachable and responded to the ZKTeco handshake.', result });
  } catch (error) {
    console.warn('Test saved device connection failed:', error.message);
    res.status(400).json({
      error: error.message || 'Device connection test failed.',
      result: { reachable: false, handshake: false },
    });
  }
}

async function listDevices(req, res) {
  try {
    const rows = deviceRepository.list();
    const status = rows.map((d) => ({
      ...d,
      is_online: connectionManager.getStatus(d.id).online,
      sync_status: getAutoSyncStatus(d.id),
      operation_status: getDeviceOperationStatus(d.id),
      connection_status: connectionManager.getStatus(d.id).status,
    }));
    res.json({ devices: status });
  } catch (error) {
    console.error('List devices error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

async function createDevice(req, res) {
  try {
    const { name, ip_address, port, model, location } = req.body;
    if (!name || !ip_address) return res.status(400).json({ error: 'Name and IP address are required.' });
    if (!isValidIp(ip_address)) return res.status(400).json({ error: 'Invalid IP address format.' });
    const device = deviceRepository.create({ name, ip_address, port, model, location });
    res.status(201).json({ message: 'Device created', device });
  } catch (error) {
    console.error('Create device error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

async function updateDevice(req, res) {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid device ID.' });
    const existing = deviceRepository.findById(id);
    if (!existing) return res.status(404).json({ error: 'Device not found.' });
    const { name, ip_address, port, model, location, is_active } = req.body;
    if (is_active !== undefined && typeof is_active !== 'boolean') {
      return res.status(400).json({ error: 'is_active must be a boolean.' });
    }
    if (ip_address && !isValidIp(ip_address)) return res.status(400).json({ error: 'Invalid IP address format.' });

    const endpointChanged =
      (ip_address !== undefined && ip_address !== existing.ip_address) ||
      (port !== undefined && Number(port) !== Number(existing.port));
    const shouldRemainManaged =
      is_active !== false &&
      !!existing.auto_sync_enabled;

    if (is_active === false || endpointChanged) {
      stopAutoSync(id);
      await connectionManager.disconnect(id).catch(() => {});
    }

    const device = deviceRepository.update(id, {
      name,
      ip_address,
      port,
      model,
      location,
      is_active,
      auto_sync_enabled: is_active === false ? false : undefined,
    });

    let lifecycle_warning = null;
    if (endpointChanged && shouldRemainManaged && device.is_active) {
      try {
        await connectionManager.connect(id);
        await startAutoSync(id);
      } catch (error) {
        lifecycle_warning = `Device settings were saved, but reconnect failed: ${error.message}`;
      }
    }

    res.json({ message: 'Device updated', device, lifecycle_warning });
  } catch (error) {
    console.error('Update device error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}


async function connectDevice(req, res) {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid device ID.' });
    const existing = deviceRepository.findById(id);
    if (!existing) return res.status(404).json({ error: 'Device not found.' });
    if (Number(existing.is_active) !== 1) {
      return res.status(409).json({ error: 'Device is deactivated in AMS. Reactivate it before connecting.' });
    }
    deviceRepository.setAutoSyncEnabled(id, true);
    const result = await connectionManager.connect(id);

    // A user-initiated Connect should confirm the device session promptly.
    // Start realtime without blocking the response on a full historical pull.
    let lifecycle_warning = null;
    try {
      await startAutoSync(id, { skipInitialRecovery: true });
    } catch (error) {
      lifecycle_warning = `Device connected, but realtime startup failed: ${error.message}`;
      console.warn(`[DeviceController] Realtime startup failed device=${id}: ${error.message}`);
    }

    const status = connectionManager.getStatus(id);
    res.json({ message: 'Device connected', status, result, lifecycle_warning });
  } catch (error) {
    console.error('Connect device error:', error);
    res.status(503).json({ error: error.message || 'Unable to connect to the device.' });
  }
}

async function disconnectDevice(req, res) {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid device ID.' });
    const existing = deviceRepository.findById(id);
    if (!existing) return res.status(404).json({ error: 'Device not found.' });
    deviceRepository.setAutoSyncEnabled(id, false);
    stopAutoSync(id);
    await connectionManager.disconnect(id);
    res.json({ message: 'Device disconnected', auto_sync_enabled: false });
  } catch (error) {
    console.error('Disconnect device error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}


async function deviceInfo(req, res) {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid device ID.' });
    const device = deviceRepository.findById(id);
    if (!device) return res.status(404).json({ error: 'Device not found.' });
    if (Number(device.is_active) !== 1) {
      return res.status(409).json({ error: 'Device is deactivated. Reactivate before reading device information.' });
    }
    const info = await getDeviceInformation(id, device);
    res.json({ info });
  } catch (error) {
    console.error('Device info error:', error);
    res.status(503).json({ error: error.message || 'Unable to read device information.' });
  }
}

async function deviceStatus(req, res) {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid device ID.' });
    const status = connectionManager.getStatus(id);
    res.json({
      status,
      sync_status: getAutoSyncStatus(id),
      operation_status: getDeviceOperationStatus(id),
    });
  } catch (error) {
    console.error('Device status error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

async function pullLogsFromDevice(req, res) {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid device ID.' });
    const existing = deviceRepository.findById(id);
    if (!existing) return res.status(404).json({ error: 'Device not found.' });
    if (Number(existing.is_active) !== 1) {
      return res.status(409).json({ error: 'Device is deactivated. Reactivate before pulling logs.' });
    }
    const forceFull = String(req.query?.full || '').toLowerCase() === '1'
      || String(req.query?.full || '').toLowerCase() === 'true'
      || req.body?.full === true;
    const { pullLogsFromDevice } = require('../services/device/syncService');
    const result = await pullLogsFromDevice(id, { forceFull });
    res.json({ message: 'Logs pulled from device', ...result, result });
  } catch (error) {
    console.error('Pull logs error:', error);
    res.status(error.statusCode || 502).json({ error: error.message || 'Unable to read attendance logs from the device.', ...(error.committedDeviceEvents !== undefined ? { committed_device_events: error.committedDeviceEvents, partial: error.committedDeviceEvents > 0 } : {}) });
  }
}

async function syncLogsToDatabase(req, res) {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid device ID.' });
    const existing = deviceRepository.findById(id);
    if (!existing) return res.status(404).json({ error: 'Device not found.' });
    if (Number(existing.is_active) !== 1) {
      return res.status(409).json({ error: 'Device is deactivated. Reactivate before syncing logs.' });
    }
    const forceFull = String(req.query?.full || '').toLowerCase() === '1'
      || String(req.query?.full || '').toLowerCase() === 'true'
      || req.body?.full === true;
    const { syncLogsToDatabase } = require('../services/device/syncService');
    const result = await syncLogsToDatabase(id, { forceFull });
    res.json({ message: 'Logs synced to database', ...result, result });
  } catch (error) {
    console.error('Sync logs error:', error);
    res.status(error.statusCode || 502).json({ error: error.message || 'Unable to synchronize attendance logs from the device.', ...(error.committedDeviceEvents !== undefined ? { committed_device_events: error.committedDeviceEvents, partial: error.committedDeviceEvents > 0 } : {}) });
  }
}

async function getAutoSyncStatusCtrl(req, res) {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid device ID.' });
    const status = getAutoSyncStatus(id);
    res.json({ status });
  } catch (error) {
    console.error('Get auto sync status error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

async function toggleAutoSync(req, res) {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid device ID.' });
    const existing = deviceRepository.findById(id);
    if (!existing) return res.status(404).json({ error: 'Device not found.' });
    const { enable } = req.body || {};
    if (typeof enable !== 'boolean') {
      return res.status(400).json({ error: 'Auto-sync enable must be true or false.' });
    }
    if (enable && Number(existing.is_active) !== 1) {
      return res.status(409).json({ error: 'Device is deactivated. Reactivate it before enabling auto-sync.' });
    }
    deviceRepository.setAutoSyncEnabled(id, enable);
    if (enable) {
      startAutoSync(id).catch((error) => {
        console.warn(`[DeviceController] Background auto-sync enable failed device=${id}: ${error.message}`);
      });
      res.json({
        message: 'Auto-sync enabled. Recovery and real-time sync are starting in the background.',
        auto_sync_enabled: true,
        sync_starting: true,
      });
    } else {
      stopAutoSync(id);
      res.json({ message: 'Auto-sync disabled', auto_sync_enabled: false });
    }
  } catch (error) {
    console.error('Toggle auto sync error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

function transferRequestFromRequest(req) {
  let payload;
  if (Buffer.isBuffer(req.body)) {
    try {
      payload = JSON.parse(req.body.toString('utf8'));
    } catch (_) {
      const error = new Error('The selected device-data file is not valid JSON.');
      error.statusCode = 400;
      throw error;
    }
  } else {
    payload = req.body;
  }
  return {
    packageData: payload?.package || payload,
    options: payload?.package && payload?.options && typeof payload.options === 'object'
      ? payload.options
      : {},
  };
}

async function exportDeviceData(req, res) {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid device ID.' });
    const packageData = await deviceDataTransferService.exportDeviceDataPackage(id);
    const safeName = String(packageData.data.source.name || 'device')
      .replace(/[^a-z0-9_-]+/gi, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 50) || 'device';
    const date = packageData.exported_at.slice(0, 10);
    // Bound the actual wire/download bytes before sending any response headers.
    const bytes = deviceDataTransferService.serializeDeviceDataPackage(packageData);
    res.setHeader('Content-Type', 'application/vnd.mih.ams-device-data+json');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}-${date}.ams-device-data.json"`);
    res.setHeader('Content-Length', String(bytes.length));
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.send(bytes);
  } catch (error) {
    console.error('Export device data error:', error.message);
    return res.status(error.statusCode || 502).json({ error: error.message || 'Unable to export device data.' });
  }
}

async function previewDeviceData(req, res) {
  try {
    const { packageData } = transferRequestFromRequest(req);
    const preview = deviceDataTransferService.previewDeviceDataPackage(packageData);
    return res.json({ preview });
  } catch (error) {
    return res.status(error.statusCode || 400).json({ error: error.message || 'Unable to read this device-data file.' });
  }
}

async function importDeviceData(req, res) {
  try {
    const { packageData, options } = transferRequestFromRequest(req);
    const result = await deviceDataTransferService.importDeviceDataPackage(
      packageData,
      {
        createUnmappedEmployees: options.create_unmapped_employees === true,
        selectedDeviceUserIds: options.selected_device_user_ids,
        previewToken: options.preview_token,
        confirmationText: options.confirmation_text,
        acknowledgeUnverifiedSource: options.acknowledge_unverified_source === true,
        approvedExistingLinks: options.approved_existing_links,
      }
    );
    return res.json({ message: 'Device data imported.', result });
  } catch (error) {
    console.error('Import device data error:', error.message);
    return res.status(error.statusCode || 400).json({
      error: error.message || 'Unable to import device data.',
      code: error.code || undefined,
      partial_import: error.partialImport === true,
      committed_batches: error.partialImport === true ? error.committedBatches : undefined,
      backup_verified: error.partialImport === true ? error.backupVerified === true : undefined,
    });
  }
}

function listDeviceDataImports(req, res) {
  try {
    return res.json({ imports: deviceDataTransferService.listDeviceTransferImports(req.query?.limit) });
  } catch (error) {
    return res.status(500).json({ error: 'Unable to load device-data import history.' });
  }
}

module.exports = {
  bridgeStatus,
  listDevices, createDevice, updateDevice, testDeviceConnection, testSavedDeviceConnection,
  connectDevice, disconnectDevice, deviceStatus, deviceInfo,
  pullLogsFromDevice, syncLogsToDatabase,
  getAutoSyncStatus: getAutoSyncStatusCtrl, toggleAutoSync,
  exportDeviceData, previewDeviceData, importDeviceData, listDeviceDataImports,
};
