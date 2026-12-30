const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/recordsTransferController');
const envelopeBody = express.raw({
  type: 'application/vnd.mih.ams-records+json',
  limit: '17mb',
});

router.post('/records-transfer/export', ctrl.exportRecords);
router.post('/records-transfer/preview', envelopeBody, ctrl.preview);
router.post('/records-transfer/trust', envelopeBody, ctrl.trustSource);
router.post('/records-transfer/import', envelopeBody, ctrl.importRecords);
router.get('/records-transfer/imports', ctrl.listImports);

module.exports = router;
