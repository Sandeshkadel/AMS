const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/settingsController');

router.get('/settings', ctrl.getSettings);
router.put('/settings', ctrl.updateSettings);
router.get('/settings/smtp', ctrl.getSmtpSettings);
router.put('/settings/smtp', ctrl.updateSmtpSettings);
router.post('/settings/smtp/test', ctrl.testSmtpSettings);

module.exports = router;
