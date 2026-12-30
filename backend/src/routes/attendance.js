const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/attendanceController');

router.get('/attendance', ctrl.listAttendance);
router.get('/attendance/formatted', ctrl.getFormattedAttendanceTable);
router.put('/attendance/formatted/selection', ctrl.putFormattedAttendanceSelection);
router.get('/attendance/summary', ctrl.getDailySummary);
router.get('/attendance/punctuality-summary', ctrl.getPunctualitySummary);
router.get('/attendance/stats', ctrl.getDailyStats);
router.get('/attendance/day-status', ctrl.listDayStatuses);
router.get('/attendance/history/record/:id', ctrl.getAttendanceRecordHistory);
router.get('/attendance/history/employee/:employee_id/:date', ctrl.getAttendanceEmployeeDayHistory);
router.put('/attendance/day-status', ctrl.setDayStatus);
router.post('/attendance', ctrl.addAttendance);
router.put('/attendance/day-correction', ctrl.correctAttendanceDay);
router.post('/attendance/bulk-mark', ctrl.bulkMarkAttendance);
router.post('/attendance/bulk-delete', ctrl.bulkDeleteAttendance);
router.post('/attendance/sync', ctrl.syncFromDevice);
router.put('/attendance/:id', ctrl.updateAttendance);
router.delete('/attendance/:id', ctrl.deleteAttendance);

module.exports = router;
