const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/leaveController');

router.get('/leaves', ctrl.listLeaves);
router.get('/leaves/sandwich-details', ctrl.sandwichDetails);

module.exports = router;
