if (process.env.AMS_ACCEPTANCE_ISOLATED === 'true') {
  console.log('[AMS acceptance startup] entering actual backend server module');
}
require('dotenv').config();
process.env.NODE_ENV = process.env.NODE_ENV || 'development';
const { isAcceptanceMode, assertAcceptanceIsolation } = require('./config/acceptanceIsolation');
assertAcceptanceIsolation();
if (isAcceptanceMode()) {
  console.log('[AMS acceptance startup] verified disposable DB and mock-only environment');
}

const http = require('http');
const fs = require('fs');
const path = require('path');
const express = require('express');
const { Server } = require('socket.io');
const configureCors = require('./config/cors');
const healthRoutes = require('./routes/health');
const authRoutes = require('./routes/auth');
const { createApiRouter } = require('./routes/apiRouter');
const { initDatabase, getDb, testConnection, isDatabaseAvailable } = require('./config/database');
const { warmUpSettings } = require('./services/settings');
const { setSocketIO, startAutoSync, shutdown: shutdownSync } = require('./services/device/syncService');
const connectionManager = require('./services/device/connectionManager');
const bridgeHub = require('./services/device/bridgeHub');
const securityHeaders = require('./middlewares/securityHeaders');
const { frontendFallback } = require('./utils/frontendFallback');
const { authenticate, authenticateSocket, enforceTrustedOrigin } = require('./middlewares/auth');
const { bootstrapInitialUser } = require('./services/authService');
const { runMigrations } = require('./services/migrations');
const { logger } = require('./utils/logger');
if (isAcceptanceMode()) console.log('[AMS acceptance startup] backend dependencies loaded');

const app = express();
const server = http.createServer(app);
const PORT = process.env.PORT || 5001;

app.disable('x-powered-by');
if (process.env.TRUST_PROXY) {
  const trustProxy = Number(process.env.TRUST_PROXY);
  app.set('trust proxy', Number.isFinite(trustProxy) ? trustProxy : process.env.TRUST_PROXY);
}

// Baseline HTTP hardening and CORS.
app.use(securityHeaders);
const corsMiddleware = configureCors();
app.use(corsMiddleware);
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// Socket.IO uses the same authenticated session cookie as the HTTP API.
const socketOrigins = configureCors.configuredOrigins();

const io = new Server(server, {
  cors: {
    origin: socketOrigins,
    methods: ['GET', 'POST'],
    credentials: true,
  },
});

io.use(authenticateSocket);

io.on('connection', (socket) => {
  console.log(`Socket connected: id=${socket.id} user=${socket.data.user?.username || 'unknown'}`);
  socket.join('company');

  const expiresAt = Date.parse(socket.data.auth?.expiresAt || '');
  const expiryTimer = Number.isFinite(expiresAt)
    ? setTimeout(() => socket.disconnect(true), Math.max(1, expiresAt - Date.now()))
    : null;
  expiryTimer?.unref?.();

  socket.on('disconnect', () => {
    if (expiryTimer) clearTimeout(expiryTimer);
    console.log(`Socket disconnected: id=${socket.id}`);
  });
});

setSocketIO(io);
connectionManager.setSocketIO(io);

if (String(process.env.DEVICE_TRANSPORT || 'direct').toLowerCase() === 'bridge') {
  bridgeHub.attach(server);
  bridgeHub.on('connected', () => {
    if (!isAcceptanceMode()) autoConnectDevices();
  });
  logger.info(`Device transport: bridge (${process.env.BRIDGE_PATH || '/device-bridge'})`);
} else {
  logger.info('Device transport: direct');
}

// Public API routes.
app.use('/api', healthRoutes);
app.use('/api', (_req, res, next) => {
  if (!isDatabaseAvailable()) {
    return res.status(503).json({ code: 'AMS_DATABASE_UNAVAILABLE', error: 'Database unavailable. Stop editing and inspect the server before restarting.' });
  }
  next();
});
app.use('/api', authRoutes);

// All normal AMS business APIs require a valid authenticated session. Mutating
// browser requests must also originate from the configured frontend origin.
app.use('/api', authenticate, enforceTrustedOrigin, (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});
app.use('/api', createApiRouter());

function mountFrontend() {
  if (String(process.env.SERVE_FRONTEND || 'false').toLowerCase() !== 'true') {
    app.get('/', (req, res) => {
      res.json({ message: 'MIH Group Pvt Ltd - Attendance Management System' });
    });
    return;
  }

  const configuredPath = process.env.FRONTEND_DIST_PATH;
  const frontendDist = configuredPath
    ? path.resolve(configuredPath)
    : path.resolve(__dirname, '../../frontend/dist');
  const indexFile = path.join(frontendDist, 'index.html');

  if (!fs.existsSync(indexFile)) {
    console.warn(`Frontend serving enabled but index.html was not found at ${indexFile}`);
    app.get('/', (req, res) => {
      res.status(503).json({
        error: 'Frontend build is missing.',
        hint: 'Run npm run build before starting with SERVE_FRONTEND=true.',
      });
    });
    return;
  }

  app.use(express.static(frontendDist, {
    index: false,
    setHeaders(res, filePath) {
      if (filePath.includes(`${path.sep}assets${path.sep}`)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
    },
  }));

  app.get('*', frontendFallback(indexFile, process.env.BRIDGE_PATH || '/device-bridge'));

  console.log(`Serving frontend from ${frontendDist}`);
}

mountFrontend();

// Final Express error handler so CORS rejections and unhandled route errors
// always return structured JSON instead of default HTML pages.
app.use((err, _req, res, next) => {
  if (res.headersSent) return next(err);
  const status = Number(err?.statusCode || err?.status) || 500;
  logger.error('Unhandled HTTP error:', err?.message || err);
  res.status(status).json({
    error: status >= 500 ? 'Internal server error.' : (err?.message || 'Request failed.'),
    ...(err?.code ? { code: err.code } : {}),
  });
});


function autoConnectDevices() {
  try {
    const rows = getDb().prepare('SELECT id FROM device_configs WHERE is_active = 1 AND auto_sync_enabled = 1').all();
    if (rows.length === 0) {
      console.log('No active devices to auto-connect');
      return;
    }
    console.log(`Auto-connecting ${rows.length} active device(s)...`);
    for (const d of rows) {
      connectionManager
        .connect(d.id)
        .then(() => startAutoSync(d.id))
        .catch(err => logger.warn(`Auto-connect device=${d.id} failed:`, err.message));
    }
  } catch (err) {
    logger.error('Auto-connect devices error:', err.message);
  }
}

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`Received ${signal}, shutting down gracefully...`);
  try {
    await shutdownSync();
    await connectionManager.shutdown();
    if (String(process.env.DEVICE_TRANSPORT || 'direct').toLowerCase() === 'bridge') {
      await bridgeHub.shutdown();
    }
    await new Promise((resolve) => io.close(() => resolve()));
  } catch (err) {
    logger.error('Shutdown error:', err.message);
  }
  server.close(() => {
    logger.info('HTTP server closed');
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

function listenHttpServer() {
  return new Promise((resolve, reject) => {
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };

    const onError = (error) => {
      server.off('listening', onListening);
      if (error?.code === 'EADDRINUSE') {
        const friendly = new Error(
          `Port ${PORT} is already in use. Another AMS backend (or another app) is already running. Stop that process or set a different PORT.`
        );
        friendly.code = 'EADDRINUSE';
        reject(friendly);
        return;
      }
      reject(error);
    };

    server.once('error', onError);
    server.once('listening', onListening);
    if (isAcceptanceMode()) server.listen(PORT, '127.0.0.1');
    else if (String(process.env.AMS_BIND_HOST || '').trim()) {
      server.listen(PORT, String(process.env.AMS_BIND_HOST).trim());
    } else server.listen(PORT);
  });
}

async function startServer() {
  if (isAcceptanceMode()) console.log('[AMS acceptance startup] initializing disposable SQLite');
  await initDatabase();
  const dbConnected = testConnection();
  if (dbConnected) {
    if (isAcceptanceMode()) console.log('[AMS acceptance startup] running migrations');
    runMigrations();
    require('./services/defaultOfficeDevice').ensureDefaultOfficeDevice();
    if (isAcceptanceMode()) console.log('[AMS acceptance startup] initializing temporary login');
    await bootstrapInitialUser();
    warmUpSettings();
  } else {
    throw new Error('Database unavailable; refusing to start AMS.');
  }

  if (isAcceptanceMode()) console.log('[AMS acceptance startup] binding 127.0.0.1 HTTP listener');
  await listenHttpServer();

  logger.info(`Server running on http://localhost:${PORT}`);
  logger.info(`Health check: http://localhost:${PORT}/api/health`);
  logger.info('Company: MIH Group Pvt Ltd');

  if (isAcceptanceMode()) console.log('ISOLATED ACCEPTANCE: loopback only, disposable SQLite, simulated K40; no live hardware');
  else if (dbConnected) startDailySandwichSync();
  if (!isAcceptanceMode()) autoConnectDevices();
}

let sandwichSyncRunning = false;
function startDailySandwichSync() {
  const { syncOrg } = require('./services/sandwichSync');
  let firstRun = true;
  const run = async () => {
    if (sandwichSyncRunning) return;
    sandwichSyncRunning = true;
    try {
      await syncOrg();
      if (firstRun) logger.info('Sandwich leave data backfilled');
    } catch (err) {
      logger.warn('Periodic sandwich sync failed:', err.message);
    } finally {
      sandwichSyncRunning = false;
      firstRun = false;
    }
  };
  const intervalMs = 6 * 60 * 60 * 1000;
  setInterval(run, intervalMs).unref();
  run();
}

// The isolated HTTP acceptance runner starts this exact server in-process so
// Windows child-process launches cannot silently hang before printing logs.
// This does not alter normal Desktop/hosted startup behavior.
if (process.env.AMS_ACCEPTANCE_EMBEDDED === 'true') {
  if (!isAcceptanceMode()) {
    throw new Error('Embedded AMS startup is reserved for verified isolated acceptance only.');
  }
} else {
  startServer().catch((error) => {
    logger.error('Server startup failed:', error.message);
    process.exitCode = 1;
  });
}

module.exports = { startServer, server, io };
