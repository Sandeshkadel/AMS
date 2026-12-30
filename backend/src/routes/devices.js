const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/deviceController');
const { disabledMethodHandler } = require('./legacyDisabled');
const deviceDataBody = express.raw({
  type: 'application/vnd.mih.ams-device-data+json',
  // Import requests wrap the verified package with a bounded user selection.
  limit: '26mb',
});

router.get('/devices', ctrl.listDevices);
router.get('/devices/bridge/status', ctrl.bridgeStatus);
router.post('/devices/test-connection', ctrl.testDeviceConnection);
router.post('/devices', ctrl.createDevice);
router.put('/devices/:id', ctrl.updateDevice);
router.delete('/devices/:id', disabledMethodHandler(
  'Deleting AMS devices and mappings is disabled. Deactivate the device instead.',
  'DEVICE_DELETION_REMOVED'
));
router.post('/devices/:id/test-connection', ctrl.testSavedDeviceConnection);
router.post('/devices/:id/connect', ctrl.connectDevice);
router.post('/devices/:id/disconnect', ctrl.disconnectDevice);
router.get('/devices/:id/status', ctrl.deviceStatus);
router.get('/devices/:id/info', ctrl.deviceInfo);
// Pulling logs writes to AMS storage; never trigger it with an ordinary GET.
router.get('/devices/:id/pull-logs', disabledMethodHandler(
  'Use POST to explicitly pull attendance logs.'
));
router.post('/devices/:id/pull-logs', ctrl.pullLogsFromDevice);
router.post('/devices/:id/data-transfer/export', ctrl.exportDeviceData);
router.post('/devices/:id/sync-to-db', ctrl.syncLogsToDatabase);
router.get('/devices/:id/sync-status', ctrl.getAutoSyncStatus);
router.post('/devices/:id/auto-sync', ctrl.toggleAutoSync);
router.post('/device-data-transfer/preview', deviceDataBody, ctrl.previewDeviceData);
router.post('/device-data-transfer/import', deviceDataBody, ctrl.importDeviceData);
router.get('/device-data-transfer/imports', ctrl.listDeviceDataImports);

module.exports = router;
