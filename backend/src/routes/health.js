const express = require('express');
const router = express.Router();
const { isDatabaseAvailable } = require('../config/database');

router.get('/health', (req, res) => {
  if (!isDatabaseAvailable()) {
    return res.status(503).json({ status: 'unavailable', code: 'AMS_DATABASE_UNAVAILABLE' });
  }
  res.status(200).json({
    status: 'ok',
    message: 'Attendance Management System API is running',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
  });
});

module.exports = router;
