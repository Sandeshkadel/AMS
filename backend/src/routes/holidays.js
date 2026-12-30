const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/holidayController');

router.get('/holidays', ctrl.listHolidays);
router.post('/holidays', ctrl.createHoliday);
router.put('/holidays/:id', ctrl.updateHoliday);
router.delete('/holidays/:id', ctrl.deleteHoliday);

module.exports = router;
