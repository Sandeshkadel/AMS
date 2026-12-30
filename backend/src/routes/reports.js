const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/reportController');

router.get('/reports/monthly-summary', ctrl.getMonthlySummary);
router.get('/reports/export-attendance', ctrl.exportAttendance);
router.get('/reports/export-formatted-attendance', ctrl.exportFormattedAttendance);
router.get('/reports/export-monthly', ctrl.exportMonthlySummary);

module.exports = router;
