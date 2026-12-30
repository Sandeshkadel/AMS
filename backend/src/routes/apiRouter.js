'use strict';

const express = require('express');
const departmentRoutes = require('./departments');
const employeeRoutes = require('./employees');
const attendanceRoutes = require('./attendance');
const recordsTransferRoutes = require('./recordsTransfer');
const holidayRoutes = require('./holidays');
const leaveRoutes = require('./leaves');
const deviceRoutes = require('./devices');
const reportRoutes = require('./reports');
const settingsRoutes = require('./settings');
const deviceMappingRoutes = require('./deviceMappings');

/**
 * Single source of truth for all authenticated AMS business routes.
 * Mounted by both the HTTP server (server.js) and portless Desktop IPC (desktopApi.js)
 * so route wiring and safety guards (405 refusals, POST-only pulls, etc.) never drift.
 */
function createApiRouter() {
  const router = express.Router();
  router.use(departmentRoutes);
  router.use(employeeRoutes);
  router.use(attendanceRoutes);
  router.use(recordsTransferRoutes);
  router.use(holidayRoutes);
  router.use(leaveRoutes);
  router.use(deviceRoutes);
  router.use(reportRoutes);
  router.use(settingsRoutes);
  router.use(deviceMappingRoutes);
  return router;
}

module.exports = { createApiRouter };
