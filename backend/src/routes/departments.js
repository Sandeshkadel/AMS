const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/departmentController');

router.get('/departments', ctrl.listDepartments);
router.get('/departments/:id', ctrl.getDepartment);
router.post('/departments', ctrl.createDepartment);
router.put('/departments/:id', ctrl.updateDepartment);
router.delete('/departments/:id', ctrl.deleteDepartment);

module.exports = router;
