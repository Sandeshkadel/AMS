const { app, BrowserWindow, dialog, ipcMain, protocol, safeStorage, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

const APP_NAME = 'AMS Desktop';
const { getPackagedUserDataPath } = require('./userDataPath');
const {
  ensureDesktopDataLayout,
  createDatabaseBackup,
  needsVersionBackup,
  recordDesktopVersion,
  queueDatabaseImport,
  applyPendingDatabaseImport,
} = require('./dataSafety');

let mainWindow = null;
let desktopApi = null;
let desktopLayout = null;
let connectionManager = null;
let syncService = null;
let unsubscribeConnectionEvents = null;
let unsubscribeSyncEvents = null;
let runtimeShutdownComplete = false;
let runtimeShutdownStarted = false;
let gatewayConfigStore = null;
let gatewayManager = null;
let remoteGatewayClient = null;
let cloudRelayManager = null;
let cloudflareTunnelManager = null;
let tunnelTokenStore = null;
let installationIdentity = null;
let gatewayProtocol = null;
let attendanceTransfer = null;
let attendanceReceiveBusy = false;

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'ams',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
]);

function repoPath(...parts) {
  return path.resolve(__dirname, '..', '..', ...parts);
}

function appBundlePath(...parts) {
  return app.isPackaged
    ? path.join(app.getAppPath(), ...parts)
    : repoPath(...parts);
}

function backendSrcPath(...parts) {
  return app.isPackaged
    ? appBundlePath('runtime', 'backend', 'src', ...parts)
    : repoPath('backend', 'src', ...parts);
}

function requireBackend(...parts) {
  return require(backendSrcPath(...parts));
}

function frontendDistPath() {
  if (app.isPackaged) return appBundlePath('runtime', 'frontend');
  return repoPath('frontend', 'dist');
}

function sharedRuntimePath(...parts) {
  return app.isPackaged
    ? appBundlePath('runtime', 'shared', ...parts)
    : repoPath('shared', ...parts);
}

function relaySrcPath(...parts) {
  return app.isPackaged
    ? appBundlePath('runtime', 'relay', 'src', ...parts)
    : repoPath('relay', 'src', ...parts);
}

function loadDesktopEnvironment() {
  if (app.isPackaged) return;

  const backendPackage = repoPath('backend', 'package.json');
  const backendRequire = createRequire(backendPackage);
  const dotenv = backendRequire('dotenv');
  dotenv.config({ path: repoPath('backend', '.env') });
}

function configureStableUserDataPath() {
  if (!app.isPackaged) return;

  // Preserve Windows data layout; respect XDG_CONFIG_HOME on Ubuntu.
  const appDataRoot = process.platform === 'win32'
    ? (process.env.APPDATA || app.getPath('appData'))
    : app.getPath('appData');
  const location = getPackagedUserDataPath(process.platform, appDataRoot);
  if (location) app.setPath('userData', location);
}

function configureDesktopStorage() {
  if (app.isPackaged) {
    desktopLayout = ensureDesktopDataLayout(app.getPath('userData'));
    process.env.AMS_DB_PATH = desktopLayout.dbPath;
    return;
  }

  process.env.AMS_DB_PATH = process.env.AMS_DB_PATH || repoPath('backend', 'data', 'ams.db');
}

function resolveFrontendFile(requestUrl) {
  const url = new URL(requestUrl);
  const dist = frontendDistPath();
  const rawPath = decodeURIComponent(url.pathname || '/');
  const safeRelative = rawPath
    .replace(/^\/+/, '')
    .replace(/\\/g, '/');

  const distRoot = path.resolve(dist);
  const candidate = path.resolve(distRoot, safeRelative || 'index.html');
  const relative = path.relative(distRoot, candidate);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    return path.join(distRoot, 'index.html');
  }

  if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
    return candidate;
  }

  return path.join(dist, 'index.html');
}

function contentTypeFor(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return ({
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
  })[ext] || 'application/octet-stream';
}

async function registerAppProtocol() {
  protocol.handle('ams', async (request) => {
    const filePath = resolveFrontendFile(request.url);
    if (!fs.existsSync(filePath)) {
      return new Response('AMS frontend build is missing. Run npm run build first.', {
        status: 503,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      });
    }

    const body = fs.readFileSync(filePath);
    const immutableAsset = filePath.includes(`${path.sep}assets${path.sep}`);
    return new Response(body, {
      status: 200,
      headers: {
        'content-type': contentTypeFor(filePath),
        'cache-control': immutableAsset ? 'public, max-age=31536000, immutable' : 'no-cache',
      },
    });
  });
}

async function initializeRuntime() {
  loadDesktopEnvironment();
  configureDesktopStorage();
  process.env.NODE_ENV = app.isPackaged ? 'production' : (process.env.NODE_ENV || 'development');
  process.env.DEVICE_TRANSPORT = 'direct';

  if (desktopLayout) {
    applyPendingDatabaseImport({
      dbPath: desktopLayout.dbPath,
      backupsDir: desktopLayout.backupsDir,
      pendingImportPath: desktopLayout.pendingImportPath,
    });

    createDatabaseBackup({
      dbPath: desktopLayout.dbPath,
      backupsDir: desktopLayout.backupsDir,
      force: needsVersionBackup(desktopLayout.versionStatePath, app.getVersion()),
      retain: 20,
    });
  }

  const { initDatabase, getDb, testConnection } = requireBackend('config', 'database');
  const { runMigrations } = requireBackend('services', 'migrations');
  const {
    ensureAuthSchema,
    authUserCount,
    bootstrapInitialUser,
  } = requireBackend('services', 'authService');
  const { warmUpSettings } = requireBackend('services', 'settings');
  const { DesktopApi } = requireBackend('services', 'desktopApi');
  connectionManager = requireBackend('services', 'device', 'connectionManager');
  syncService = requireBackend('services', 'device', 'syncService');

  await initDatabase();
  if (!testConnection()) throw new Error('AMS Desktop could not open the local database.');

  runMigrations();
  ensureAuthSchema();

  // Development can keep the existing .env bootstrap behavior. A packaged
  // first run with no users is handled interactively by the Desktop login UI.
  if (authUserCount() === 0 && process.env.AUTH_ADMIN_PASSWORD) {
    await bootstrapInitialUser();
  }

  // Keep a direct reference alive so database initialization is complete before
  // the first IPC request is accepted.
  if (!getDb()) throw new Error('AMS Desktop database initialization did not complete.');
  warmUpSettings();

  if (desktopLayout) {
    recordDesktopVersion(desktopLayout.versionStatePath, app.getVersion());
  }

  desktopApi = new DesktopApi();

  const gatewayRoot = desktopLayout?.root || repoPath('desktop', '.devdata');
  fs.mkdirSync(gatewayRoot, { recursive: true });

  const { InstallationIdentityStore } = require('./gateway/identityStore');
  const { GatewayConfigStore } = require('./gateway/configStore');
  const { GatewayManager } = require('./gateway/gatewayManager');
  const { RemoteGatewayClient } = require('./gateway/remoteClient');
  const { GatewayTrustStore } = require('./gateway/gatewayTrustStore');
  const { RelayServer } = require(relaySrcPath('server.js'));
  const { CloudRelayManager } = require('./gateway/cloudRelayManager');
  const { CloudflareTunnelManager } = require('./gateway/cloudflareTunnelManager');
  const { TunnelTokenStore } = require('./gateway/tunnelTokenStore');
  const { executeRemoteDeviceCommand } = requireBackend('services', 'device', 'remoteCommandService');
  const WebSocket = require('ws');

  gatewayProtocol = require(sharedRuntimePath('gatewayProtocol.js'));
  gatewayConfigStore = new GatewayConfigStore(path.join(gatewayRoot, 'gateway-config.json'));
  installationIdentity = new InstallationIdentityStore({
    filePath: path.join(gatewayRoot, 'gateway-identity.json'),
    protect: (value) => {
      if (!safeStorage.isEncryptionAvailable()) {
        throw new Error('Windows secure key storage is unavailable on this computer.');
      }
      return safeStorage.encryptString(String(value));
    },
    unprotect: (buffer) => {
      if (!safeStorage.isEncryptionAvailable()) {
        throw new Error('Windows secure key storage is unavailable on this computer.');
      }
      return safeStorage.decryptString(buffer);
    },
  });

  const { relayRoles } = require('./gateway/relayRoles');
  const gatewayConfig = gatewayConfigStore.read();
  const gatewayRoles = relayRoles(gatewayConfig);
  gatewayManager = new GatewayManager({
    WebSocketImpl: WebSocket,
    identityStore: installationIdentity,
    protocol: gatewayProtocol,
    executor: executeRemoteDeviceCommand,
  });
  gatewayManager.configure(gatewayConfig);

  remoteGatewayClient = new RemoteGatewayClient({
    WebSocketImpl: WebSocket,
    identityStore: installationIdentity,
    protocol: gatewayProtocol,
    trustStore: new GatewayTrustStore(path.join(gatewayRoot, 'office-trust.json'), gatewayProtocol),
  });
  remoteGatewayClient.configure({ relayUrl: gatewayRoles.remoteRelayUrl });
  const { AttendanceTransfer } = require('./gateway/attendanceTransfer');
  const { getCachedSettings, getDuplicatePunchGapMs } = requireBackend('services', 'settings');
  attendanceTransfer = new AttendanceTransfer({
    db: getDb(),
    command: (gatewayId, action, deviceId, payload = {}) =>
      remoteGatewayClient.command(gatewayId, action, deviceId, payload),
    duplicateGapMs: () => getDuplicatePunchGapMs(getCachedSettings()),
    localTimezone: () => getCachedSettings().timezone,
    // Fail closed during disconnects; a cached staged snapshot is not proof of
    // continuing office authorization.
    isAuthorizedGateway: (gatewayId) => {
      const status = remoteGatewayClient.getStatus();
      return status.connected === true && status.authorizations_fresh === true
        && status.gateways.some(
          (item) => item.gatewayId === gatewayId && item.online === true
        );
    },
  });

  cloudRelayManager = new CloudRelayManager({
    RelayServerImpl: RelayServer,
    approvedGatewayIdentity: installationIdentity.publicIdentity(),
    relayStorePath: path.join(gatewayRoot, 'cloud-relay-store.json'),
  });
  cloudflareTunnelManager = new CloudflareTunnelManager();
  tunnelTokenStore = new TunnelTokenStore({
    filePath: path.join(gatewayRoot, 'cloudflare-token.enc.json'),
    protect: (value) => {
      if (!safeStorage.isEncryptionAvailable()) {
        throw new Error('Windows encrypted credential storage is unavailable.');
      }
      return safeStorage.encryptString(value);
    },
    unprotect: (encrypted) => {
      if (!safeStorage.isEncryptionAvailable()) {
        throw new Error('Windows encrypted credential storage is unavailable.');
      }
      return safeStorage.decryptString(encrypted);
    },
  });

  const forwardEvent = (event, data) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send('ams:event', { event, data });
  };
  unsubscribeConnectionEvents = connectionManager.subscribeEvents(forwardEvent);
  unsubscribeSyncEvents = syncService.subscribeEvents(forwardEvent);

  gatewayManager.on('status', (status) => forwardEvent('gateway:status', status));
  gatewayManager.on('pairing', (pairing) => forwardEvent('gateway:pairing', pairing));
  remoteGatewayClient.on('status', (status) => forwardEvent('remote-gateway:status', status));
  remoteGatewayClient.on('paired', (pairing) => forwardEvent('remote-gateway:paired', pairing));
  remoteGatewayClient.on('gateways', (gateways) => forwardEvent('remote-gateway:list', gateways));
  remoteGatewayClient.on('command-progress', (progress) => forwardEvent('remote-command:progress', progress));
  remoteGatewayClient.on('gateway-authorizations-refreshed', (gatewayIds) => {
    // This event fires only for the relay's complete, post-reconnect gateway
    // grant list. Purge unconfirmed exports from offices that revoked access
    // while this Desktop was offline (even after a process restart).
    try {
      const reconciliation = attendanceTransfer.reconcileAuthorizations(gatewayIds);
      for (const gatewayId of reconciliation.revoked_gateways) {
        forwardEvent('remote-attendance:revoked', { gatewayId });
      }
    } catch (error) {
      console.error('[AMS] Could not reconcile remote attendance office grants:', error.message);
    }
  });
  remoteGatewayClient.on('gateway-revoked', ({ gatewayId }) => {
    try {
      attendanceTransfer.discardUnconfirmedForGateway(gatewayId);
    } catch (error) {
      console.error('[AMS] Could not clear revoked gateway attendance staging:', error.message);
    }
    forwardEvent('remote-attendance:revoked', { gatewayId });
  });
  cloudRelayManager.on('status', (status) => forwardEvent('cloud-relay:status', status));
  cloudflareTunnelManager.on('status', (status) => forwardEvent('cloudflare-tunnel:status', status));
}

async function applyGatewayRuntimeConfig(config) {
  const { relayRoles } = require('./gateway/relayRoles');
  const roles = relayRoles(config);
  // Stop the obsolete role first to avoid using the same installation
  // identity as both a remote client and an office on a hosted relay.
  if (roles.office) {
    await remoteGatewayClient.restart({ relayUrl: '' });
    await gatewayManager.restart(config);
  } else {
    await gatewayManager.restart({ ...config, gateway_enabled: false });
    await remoteGatewayClient.restart({ relayUrl: roles.remoteRelayUrl });
  }
}

function requireAttendanceUser(event) {
  const { requireDesktopSession } = require('./gateway/importAuthorization');
  return requireDesktopSession(desktopApi, event, mainWindow);
}

function registerIpc() {
  ipcMain.handle('ams:request', async (_event, request) => {
    if (!desktopApi) {
      return {
        status: 503,
        data: { error: 'AMS Desktop runtime is still starting.' },
        headers: {},
      };
    }
    return desktopApi.request(request);
  });

  ipcMain.handle('ams:runtime', () => ({
    desktop: true,
    portless: true,
    databasePath: process.env.AMS_DB_PATH || null,
    backupDirectory: desktopLayout?.backupsDir || null,
    deviceTransport: 'direct',
  }));

  ipcMain.handle('ams:device-statuses', () => (
    connectionManager?.getAllStatuses?.() || {}
  ));

  ipcMain.handle('ams:gateway-status', () => ({
    config: gatewayConfigStore?.read?.() || {
      gateway_enabled: false,
      relay_url: '',
    },
    gateway: gatewayManager?.getStatus?.() || null,
    remote: remoteGatewayClient?.getStatus?.() || null,
    cloudRelay: cloudRelayManager?.getStatus?.() || null,
    cloudflareTunnel: cloudflareTunnelManager?.getStatus?.() || null,
    cloudflareTokenConfigured: tunnelTokenStore?.hasToken?.() === true,
  }));

  ipcMain.handle('ams:gateway-config', async (event, patch = {}) => {
    if (!gatewayConfigStore || !gatewayManager || !remoteGatewayClient) {
      return { ok: false, error: 'Remote Gateway runtime is unavailable.' };
    }
    let config = null;
    try {
      requireAttendanceUser(event);
      config = gatewayConfigStore.write(patch);
      await applyGatewayRuntimeConfig(config);
      if (config.relay_url && config.gateway_enabled !== true) {
        await remoteGatewayClient.waitUntilConnected(12000);
      }
      return {
        ok: true,
        config,
        gateway: gatewayManager.getStatus(),
        remote: remoteGatewayClient.getStatus(),
      };
    } catch (error) {
      return {
        ok: false,
        saved: !!config,
        error: error.message || 'Unable to update Remote Gateway settings.',
        config: config || gatewayConfigStore.read(),
        gateway: gatewayManager.getStatus(),
        remote: remoteGatewayClient.getStatus(),
      };
    }
  });

  ipcMain.handle('ams:cloud-relay-start', async (event, request = {}) => {
    if (!cloudRelayManager || !gatewayConfigStore || !cloudflareTunnelManager || !tunnelTokenStore) {
      return { ok: false, error: 'Cloudflare sharing is unavailable.' };
    }
    const previous = gatewayConfigStore.read();
    let localStarted = false;
    let tunnelStarted = false;
    try {
      requireAttendanceUser(event);
      const { publicTunnelUrl } = require('./gateway/cloudflareTunnelManager');
      const url = publicTunnelUrl(typeof request === 'string' ? request : request.publicUrl);
      const newToken = typeof request === 'object' ? String(request.token || '').trim() : '';
      if (previous.gateway_enabled && !previous.cloud_relay_enabled) {
        throw new Error('Turn off the other office-sharing mode before enabling Cloudflare.');
      }
      if (newToken) tunnelTokenStore.save(newToken);
      const token = tunnelTokenStore.read();
      if (!token) throw new Error('Paste the tunnel token from Cloudflare to enable remote sharing.');
      const local = await cloudRelayManager.start();
      localStarted = true;
      await cloudflareTunnelManager.stop();
      await cloudflareTunnelManager.start({ token, publicUrl: url });
      tunnelStarted = true;
      const config = gatewayConfigStore.write({
        cloud_relay_enabled: true, cloud_relay_url: url,
        gateway_enabled: true, relay_url: local.local_url,
      });
      await applyGatewayRuntimeConfig(config);
      return {
        ok: true, config, status: cloudRelayManager.getStatus(),
        tunnel: cloudflareTunnelManager.getStatus(), remote_url: url,
      };
    } catch (error) {
      if (tunnelStarted || cloudflareTunnelManager?.child) {
        try { await cloudflareTunnelManager.stop(); } catch (_) {}
      }
      try {
        gatewayConfigStore.write(previous);
        await applyGatewayRuntimeConfig(previous);
      } catch (rollbackError) {
        console.warn('[AMS Desktop] Sharing rollback failed:', rollbackError.message);
      }
      if (localStarted && !previous.cloud_relay_enabled) {
        try { await cloudRelayManager.stop(); } catch (_) {}
      }
      return { ok: false, error: error.message || 'Unable to enable Cloudflare sharing.' };
    }
  });

  ipcMain.handle('ams:cloud-relay-stop', async (event) => {
    if (!cloudRelayManager || !gatewayConfigStore || !cloudflareTunnelManager) {
      return { ok: false, error: 'Cloudflare sharing unavailable.' };
    }
    try {
      requireAttendanceUser(event);
      await cloudflareTunnelManager.stop();
      const config = gatewayConfigStore.write({
        cloud_relay_enabled: false, gateway_enabled: false, relay_url: '',
      });
      await applyGatewayRuntimeConfig(config);
      const status = await cloudRelayManager.stop();
      return { ok: true, status, config, tunnel: cloudflareTunnelManager.getStatus() };
    } catch (error) {
      return { ok: false, error: error.message || 'Could not stop remote sharing.' };
    }
  });

  ipcMain.handle('ams:pairing-decision', async (event, request = {}) => {
    try {
      requireAttendanceUser(event);
      gatewayManager.decidePairing(request.clientId, request.approved);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error.message || 'Could not respond to pairing request.' };
    }
  });

  ipcMain.handle('ams:gateway-clients', async (event) => {
    try {
      requireAttendanceUser(event);
      const status = gatewayManager?.getStatus?.();
      const clients = status?.connected
        ? await gatewayManager.refreshAuthorizedClients()
        : status?.authorized_clients || [];
      return { ok: true, clients };
    } catch (error) {
      return { ok: false, error: error.message || 'Unable to load authorized remote clients.' };
    }
  });

  ipcMain.handle('ams:gateway-revoke', async (event, clientId) => {
    try {
      requireAttendanceUser(event);
      const result = await gatewayManager.revokeClient(String(clientId || ''));
      return { ok: true, ...result };
    } catch (error) {
      return { ok: false, error: error.message || 'Unable to revoke remote access.' };
    }
  });

  ipcMain.handle('ams:gateway-pairing', async (event) => {
    try {
      requireAttendanceUser(event);
      const pairing = await gatewayManager.createPairingCode();
      return { ok: true, pairing };
    } catch (error) {
      return { ok: false, error: error.message || 'Unable to create a pairing code.' };
    }
  });

  ipcMain.handle('ams:remote-pair', async (event, code) => {
    try {
      requireAttendanceUser(event);
      const pairing = await remoteGatewayClient.claimPairingCode(code);
      return { ok: true, pairing };
    } catch (error) {
      return { ok: false, error: error.message || 'Unable to claim the pairing code.' };
    }
  });

  ipcMain.handle('ams:remote-gateways', () => ({
    ok: true,
    gateways: remoteGatewayClient?.getStatus?.().gateways || [],
  }));

  ipcMain.handle('ams:office-key-trust', async (event, request = {}) => {
    try {
      requireAttendanceUser(event);
      const office = remoteGatewayClient.trustOffice(
        String(request.gatewayId || ''),
        String(request.independentlyVerifiedFingerprint || '')
      );
      return { ok: true, office };
    } catch (error) {
      return {
        ok: false,
        error: error.message || 'Office identity verification failed.',
        code: error.code || 'OFFICE_TRUST_FAILED',
      };
    }
  });

  ipcMain.handle('ams:remote-command', async (event, request = {}) => {
    try {
      requireAttendanceUser(event);
      const result = await remoteGatewayClient.command(
        String(request.gatewayId || ''),
        String(request.action || ''),
        Number(request.deviceId || 0),
        request.payload || {}
      );
      return { ok: true, result };
    } catch (error) {
      return {
        ok: false,
        error: error.message || 'Remote device command failed.',
        code: error.code || 'REMOTE_COMMAND_FAILED',
      };
    }
  });

  ipcMain.handle('ams:remote-attendance-receive', async (event, request = {}) => {
    try {
      const session = requireAttendanceUser(event);
      if (attendanceReceiveBusy) {
        return { ok: false, code: 'TRANSFER_BUSY', error: 'Another attendance transfer is already in progress.' };
      }
      attendanceReceiveBusy = true;
      try {
        const result = await attendanceTransfer.receive(request.gatewayId, request.deviceId);
        const { assertSameDesktopSession } = require('./gateway/importAuthorization');
        assertSameDesktopSession(desktopApi, session);
        return { ok: true, result };
      } finally {
        attendanceReceiveBusy = false;
      }
    } catch (error) {
      return {
        ok: false, error: error.message || 'Could not receive attendance records.',
        code: error.code || 'REMOTE_ATTENDANCE_RECEIVE_FAILED',
      };
    }
  });

  ipcMain.handle('ams:remote-attendance-pending', async (event, request = {}) => {
    try {
      requireAttendanceUser(event);
      const transfers = attendanceTransfer.listReadyTransfers(request.gatewayId);
      return { ok: true, transfers };
    } catch (error) {
      return { ok: false, error: error.message || 'Unable to list staged attendance.',
        code: error.code || 'REMOTE_ATTENDANCE_PENDING_FAILED' };
    }
  });

  ipcMain.handle('ams:remote-attendance-review', async (event, request = {}) => {
    try {
      requireAttendanceUser(event);
      const preview = attendanceTransfer.previewImport(request.transferId, request.offset || 0);
      return { ok: true, preview };
    } catch (error) {
      return { ok: false, code: error.code || 'EMPLOYEE_REVIEW_FAILED', error: error.message };
    }
  });

  ipcMain.handle('ams:remote-attendance-approve-employee', async (event, request = {}) => {
    try {
      const session = requireAttendanceUser(event);
      const preview = attendanceTransfer.previewImport(request.transferId);
      const code = String(request.sourceEmployeeCode || '');
      const people = attendanceTransfer.db.prepare(
        'SELECT id, employee_id, first_name, last_name FROM employees WHERE employee_id = ? AND archived_at IS NULL AND is_active = 1 LIMIT 2'
      ).all(code);
      const local = people.length === 1 ? people[0] : null;
      if (!local || !attendanceTransfer.db.prepare(
        'SELECT source_event_key FROM remote_attendance_staging WHERE transfer_id = ? AND employee_code = ? LIMIT 1'
      ).get(preview.transfer_id, code)) {
        return { ok: false, code: 'EMPLOYEE_IDENTITY_UNMATCHED',
          error: 'No matching active local employee exists in the staged office records.' };
      }
      const choice = await dialog.showMessageBox(mainWindow, {
        type: 'warning',
        buttons: ['Cancel', 'Approve identity'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        title: 'Review office employee identity',
        message: 'Are these actually the same person?',
        detail: `Office gateway: ${preview.gateway_id}\nOffice employee code: ${code}\nLocal employee: ${local.first_name} ${local.last_name} (${local.employee_id})\n\nMatching codes alone do not establish identity. Verify this person's identity independently before approving.`,
      });
      if (choice.response !== 1) return { ok: false, code: 'MAPPING_CANCELED', canceled: true };
      const { assertSameDesktopSession } = require('./gateway/importAuthorization');
      assertSameDesktopSession(desktopApi, session);
      const mapping = attendanceTransfer.approveMatchingEmployee(
        request.transferId, code, session.user.id
      );
      return { ok: true, mapping };
    } catch (error) {
      return { ok: false, code: error.code || 'EMPLOYEE_REVIEW_FAILED', error: error.message };
    }
  });

  ipcMain.handle('ams:remote-attendance-import', async (event, request = {}) => {
    try {
      const session = requireAttendanceUser(event);
      if (request.confirmed !== true) {
        return { ok: false, code: 'IMPORT_CONFIRMATION_REQUIRED', error: 'Explicit import confirmation is required.' };
      }
      const preview = attendanceTransfer.previewImport(request.transferId);
      const choice = await dialog.showMessageBox(mainWindow, {
        type: 'warning',
        buttons: ['Cancel', 'Import attendance'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        title: 'Confirm remote attendance import',
        message: `Import attendance from a verified office?`,
        detail: `Source office: ${preview.gateway_id}\nRecords staged: ${preview.total_records}\nReviewed employee mappings: ${preview.reviewed_employees} of ${preview.total_employees}\n\nOnly records with explicitly reviewed employee mappings will be imported. Other records stay staged.`,
      });
      if (choice.response !== 1) {
        return { ok: false, canceled: true, code: 'IMPORT_CANCELED' };
      }
      const { assertSameDesktopSession } = require('./gateway/importAuthorization');
      assertSameDesktopSession(desktopApi, session);
      const { affectedRecords, ...result } = attendanceTransfer.importConfirmed(request.transferId);
      if (affectedRecords.length) {
        try {
          const { resyncPunchedEmployees } = requireBackend('services', 'sandwichSync');
          await resyncPunchedEmployees(affectedRecords);
        } catch (syncError) {
          // Attendance records were committed, so do not incorrectly report import failure.
          result.recalculation_warning = syncError.message || 'Derived attendance recalculation failed.';
        }
      }
      return { ok: true, result };
    } catch (error) {
      return {
        ok: false, error: error.message || 'Could not import attendance records.',
        code: error.code || 'REMOTE_ATTENDANCE_IMPORT_FAILED',
      };
    }
  });

  ipcMain.handle('ams:import-database', async () => {
    if (!app.isPackaged || !desktopLayout) {
      return { ok: false, error: 'Database import is available in the installed Desktop application.' };
    }

    const { authUserCount } = requireBackend('services', 'authService');
    if (authUserCount() > 0) {
      return { ok: false, error: 'Database import is only available during first-run setup.' };
    }

    const selection = await dialog.showOpenDialog(mainWindow, {
      title: 'Import existing AMS database',
      properties: ['openFile'],
      filters: [
        { name: 'AMS Database', extensions: ['db'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });

    if (selection.canceled || !selection.filePaths?.[0]) {
      return { ok: false, canceled: true };
    }

    try {
      queueDatabaseImport({
        sourcePath: selection.filePaths[0],
        pendingImportPath: desktopLayout.pendingImportPath,
      });

      setTimeout(() => {
        app.relaunch();
        app.exit(0);
      }, 250);

      return { ok: true, restarting: true };
    } catch (error) {
      return { ok: false, error: error.message || 'Database import failed.' };
    }
  });
}

async function startDesktopGatewayRuntime() {
  if (!gatewayConfigStore || !gatewayManager || !remoteGatewayClient) return;
  let config = gatewayConfigStore.read();
  if (config.cloud_relay_enabled) {
    try {
      const { publicTunnelUrl } = require('./gateway/cloudflareTunnelManager');
      const publicUrl = publicTunnelUrl(config.cloud_relay_url);
      const token = tunnelTokenStore?.read();
      if (!token) throw new Error('Encrypted Cloudflare token is missing.');
      const status = await cloudRelayManager.start();
      await cloudflareTunnelManager.start({ token, publicUrl });
      config = { ...config, gateway_enabled: true, relay_url: status.local_url };
    } catch (error) {
      console.warn('[AMS Desktop] Cloudflare sharing did not start:', error.message);
      try { await cloudflareTunnelManager?.stop?.(); } catch (_) {}
      try { await cloudRelayManager?.stop?.(); } catch (_) {}
      return;
    }
  }

  const { relayRoles } = require('./gateway/relayRoles');
  const roles = relayRoles(config);
  if (roles.remote) {
    remoteGatewayClient.configure({ relayUrl: roles.remoteRelayUrl });
    remoteGatewayClient.start().catch((error) => {
      console.warn('[AMS Desktop] Remote relay client startup failed:', error.message);
    });
  }
  if (roles.office) {
    gatewayManager.configure(config);
    gatewayManager.start().catch((error) => {
      console.warn('[AMS Desktop] Office Gateway startup failed:', error.message);
    });
  }
}

async function startDesktopDeviceRuntime() {
  if (!connectionManager || !syncService) return;

  const { getDb } = requireBackend('config', 'database');
  const rows = getDb()
    .prepare('SELECT id FROM device_configs WHERE is_active = 1 AND auto_sync_enabled = 1')
    .all();

  if (rows.length === 0) {
    console.log('[AMS Desktop] No active devices configured for auto-connect.');
    return;
  }

  console.log(`[AMS Desktop] Auto-connecting ${rows.length} configured device(s)...`);
  for (const row of rows) {
    connectionManager.connect(row.id)
      .then(() => syncService.startAutoSync(row.id))
      .catch((error) => {
        console.warn(`[AMS Desktop] Auto-connect device=${row.id} failed: ${error.message}`);
      });
  }
}

async function shutdownRuntime() {
  if (runtimeShutdownComplete || runtimeShutdownStarted) return;
  runtimeShutdownStarted = true;

  try { unsubscribeConnectionEvents?.(); } catch (_) {}
  try { unsubscribeSyncEvents?.(); } catch (_) {}
  unsubscribeConnectionEvents = null;
  unsubscribeSyncEvents = null;

  try { await gatewayManager?.stop?.(); } catch (error) {
    console.warn('[AMS Desktop] Gateway shutdown failed:', error.message);
  }
  try { await remoteGatewayClient?.stop?.(); } catch (error) {
    console.warn('[AMS Desktop] Remote client shutdown failed:', error.message);
  }
  try { await cloudflareTunnelManager?.stop?.(); } catch (error) {
    console.warn('[AMS Desktop] Cloudflare tunnel shutdown failed:', error.message);
  }
  try { await cloudRelayManager?.stop?.(); } catch (error) {
    console.warn('[AMS Desktop] Cloud relay shutdown failed:', error.message);
  }
  try { await syncService?.shutdown?.(); } catch (error) {
    console.warn('[AMS Desktop] Sync shutdown failed:', error.message);
  }
  try { await connectionManager?.shutdown?.(); } catch (error) {
    console.warn('[AMS Desktop] Device shutdown failed:', error.message);
  }

  runtimeShutdownComplete = true;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    title: APP_NAME,
    width: 1440,
    height: 900,
    minWidth: 1080,
    minHeight: 680,
    show: false,
    backgroundColor: '#f8fafc',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.removeMenu();
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) {
      shell.openExternal(url).catch((error) => {
        console.warn('[AMS Desktop] Unable to open external link:', error.message);
      });
    }
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('ams://app')) event.preventDefault();
  });

  mainWindow.once('ready-to-show', () => mainWindow?.show());
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  return mainWindow.loadURL('ams://app/');
}

configureStableUserDataPath();

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.whenReady().then(async () => {
    await registerAppProtocol();
    registerIpc();
    await initializeRuntime();
    await createWindow();
    await startDesktopGatewayRuntime();
    await startDesktopDeviceRuntime();
  }).catch((error) => {
    console.error('[AMS Desktop] startup failed:', error);
    app.quit();
  });

  app.on('activate', () => {
    if (mainWindow) mainWindow.show();
  });

  app.on('before-quit', (event) => {
    if (runtimeShutdownComplete) return;
    event.preventDefault();
    shutdownRuntime().finally(() => app.quit());
  });

  app.on('window-all-closed', () => {
    app.quit();
  });
}
