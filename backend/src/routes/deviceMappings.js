const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/deviceMappingController');
const { disabledMethodHandler } = require('./legacyDisabled');

router.get('/devices/:deviceId/mappings', ctrl.listMappings);
router.post('/devices/:deviceId/mappings', ctrl.createMapping);
router.put('/devices/:deviceId/mappings/:mappingId', ctrl.updateMapping);
router.delete('/device-mappings/:id', ctrl.deleteMapping);
router.get('/devices/:deviceId/unmapped-employees', ctrl.getUnmappedEmployees);
router.get('/devices/:deviceId/device-users', ctrl.getDeviceUsers);
// Explicit K40 administration only; both handlers require explicit confirmation from the hardware warning dialog.
router.post('/devices/:deviceId/users', ctrl.createPhysicalDeviceUser);
router.put('/devices/:deviceId/users/:deviceUserId', ctrl.updatePhysicalDeviceUser);
// This workflow intentionally permits editing the K40 user roster but not
// deleting physical users or rewriting their attendance/history.
router.delete('/devices/:deviceId/users/:deviceUserId', disabledMethodHandler(
  'Deleting physical K40 users is disabled in this device-management workflow.',
  'DEVICE_USER_DELETE_DISABLED'
));
router.post('/devices/:deviceId/users/:deviceUserId/link', ctrl.linkDeviceUser);
router.delete('/devices/:deviceId/users/:deviceUserId/link', ctrl.unlinkDeviceUser);
router.post('/devices/:deviceId/users/:deviceUserId/import', ctrl.importSingleDeviceUser);
router.get('/devices/:deviceId/reconciliation', ctrl.reconcileDeviceUsers);
router.get('/devices/:deviceId/import-users/preview', ctrl.previewBulkDeviceUsers);
router.post('/devices/:deviceId/import-users/bulk', ctrl.bulkImportDeviceUsers);
router.post('/devices/:deviceId/import-users', ctrl.importDeviceUsers);
router.post('/devices/:deviceId/sync-employee/:employeeId', disabledMethodHandler(
  'Legacy biometric sync removed; AMS mappings do not change the physical terminal.'
));
router.post('/devices/:deviceId/sync-all-employees', disabledMethodHandler(
  'Bulk biometric sync removed for device safety.'
));

module.exports = router;
