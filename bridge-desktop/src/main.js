const {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  Tray,
  nativeImage,
  safeStorage,
  shell,
} = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { BridgeRuntime } = require('../../backend/src/services/device/bridgeRuntime');

const APP_NAME = 'AMS Bridge';
const TRAY_ICON_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAA6klEQVR4nNVX2w3EIAyDqlOwGmswRtfoal2D+wKdaBriHIRepP7wsN3EROBzzm5lbEvZnXM7NxlSHJae6zg9Ne6pEowk7gm5lWAmOYW/cZMWIpabsAqw+vuWjz0FXFzHSYHCOLAAiridQ4RAHuDINesgAQgosl4k4AkspFg/rQiVCSnCMoZmqpsBFBDdDzeinsPRo/ieTvg3Ano1HW5CTXtF9quOIdVytadFJCCkSBL0SCXZE3sALYV0PWRCKSgiFvYA13JN7gO/kFFRS/B0b58Vhe9dndAqC988twzMFtHik0+zEsvehpbxAenTaxOMI3lOAAAAAElFTkSuQmCC';

let mainWindow = null;
let tray = null;
let quitting = false;
let runtime = null;
let settingsCache = null;
const recentLogs = [];

function userDataPath(...parts) {
  return path.join(app.getPath('userData'), ...parts);
}

function configPath() {
  return userDataPath('settings.json');
}

function logsDirectory() {
  return userDataPath('logs');
}

function logPath() {
  return path.join(logsDirectory(), 'bridge.log');
}

function ensureRuntimeDirectories() {
  fs.mkdirSync(logsDirectory(), { recursive: true });
}

function readSettingsFile() {
  try {
    return JSON.parse(fs.readFileSync(configPath(), 'utf8'));
  } catch (_) {
    return {};
  }
}

function decryptToken(encryptedToken) {
  if (!encryptedToken) return '';
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Windows protected credential storage is unavailable.');
  }
  try {
    return safeStorage.decryptString(Buffer.from(encryptedToken, 'base64'));
  } catch (_) {
    throw new Error('The saved bridge key could not be decrypted on this Windows account.');
  }
}

function loadSettings() {
  const raw = readSettingsFile();
  let token = '';
  let credentialError = null;
  if (raw.encryptedToken) {
    try {
      token = decryptToken(raw.encryptedToken);
    } catch (error) {
      credentialError = error.message;
    }
  }

  settingsCache = {
    serverUrl: String(raw.serverUrl || '').trim(),
    token,
    hasToken: !!raw.encryptedToken && !credentialError,
    credentialError,
    startWithWindows: raw.startWithWindows === true,
    autoConnect: raw.autoConnect !== false,
    minimizeToTray: raw.minimizeToTray !== false,
  };
  return settingsCache;
}

function publicSettings() {
  const settings = settingsCache || loadSettings();
  return {
    serverUrl: settings.serverUrl,
    hasToken: settings.hasToken || settings.token.length >= 24,
    credentialError: settings.credentialError,
    startWithWindows: settings.startWithWindows,
    autoConnect: settings.autoConnect,
    minimizeToTray: settings.minimizeToTray,
  };
}

function normalizeServerUrl(value) {
  const source = String(value || '').trim().replace(/\/+$/, '');
  if (!source) throw new Error('AMS server address is required.');

  let parsed;
  try {
    parsed = new URL(source);
  } catch (_) {
    throw new Error('Enter a valid AMS server address, for example https://ams.example.com.');
  }

  if (!['https:', 'http:'].includes(parsed.protocol)) {
    throw new Error('AMS server address must start with https:// or http://.');
  }

  if (parsed.username || parsed.password) {
    throw new Error('Do not include credentials in the AMS server address.');
  }
  const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname.toLowerCase());
  if (parsed.protocol === 'http:' && !isLocal) {
    throw new Error('Office Bridge requires HTTPS for any remote AMS server (unsecured HTTP is allowed only on localhost).');
  }

  return parsed.origin;
}

function bridgeUrlFor(serverUrl) {
  const parsed = new URL(String(serverUrl || '').trim());
  const origin = normalizeServerUrl(serverUrl);
  const wsUrl = new URL(origin);
  wsUrl.protocol = wsUrl.protocol === 'https:' ? 'wss:' : 'ws:';
  const customPath = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname.replace(/\/+$/, '') : '';
  wsUrl.pathname = customPath || '/device-bridge';
  wsUrl.search = '';
  wsUrl.hash = '';
  return wsUrl.toString();
}

function applyLoginStartup(enabled) {
  app.setLoginItemSettings({
    openAtLogin: enabled === true,
    args: enabled === true ? ['--hidden'] : [],
  });
}

function writeSettings(next) {
  const currentFile = readSettingsFile();
  const serverUrl = normalizeServerUrl(next.serverUrl);
  let encryptedToken = currentFile.encryptedToken || '';

  if (String(next.token || '').trim()) {
    const token = String(next.token).trim();
    if (token.length < 24) throw new Error('Bridge key must be at least 24 characters.');
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('Windows protected credential storage is unavailable. Bridge key was not saved.');
    }
    encryptedToken = safeStorage.encryptString(token).toString('base64');
  }

  if (!encryptedToken) throw new Error('Bridge key is required.');

  const payload = {
    serverUrl,
    encryptedToken,
    startWithWindows: next.startWithWindows === true,
    autoConnect: next.autoConnect !== false,
    minimizeToTray: next.minimizeToTray !== false,
  };

  fs.writeFileSync(configPath(), JSON.stringify(payload, null, 2), 'utf8');
  settingsCache = {
    ...payload,
    token: decryptToken(encryptedToken),
    hasToken: true,
    credentialError: null,
  };

  applyLoginStartup(payload.startWithWindows);

  return publicSettings();
}

function redact(value) {
  const token = settingsCache?.token;
  let text = String(value || '');
  if (token) text = text.split(token).join('[REDACTED]');
  return text.replace(/Bearer\s+[^\s]+/gi, 'Bearer [REDACTED]');
}

function recordLog(entry) {
  const safe = {
    at: entry?.at || new Date().toISOString(),
    level: ['info', 'warn', 'error'].includes(entry?.level) ? entry.level : 'info',
    message: redact(entry?.message || ''),
  };

  recentLogs.push(safe);
  if (recentLogs.length > 300) recentLogs.shift();

  try {
    ensureRuntimeDirectories();
    const targetLog = logPath();
    try {
      const stat = fs.statSync(targetLog);
      if (stat.size >= 2 * 1024 * 1024) {
        fs.renameSync(targetLog, `${targetLog}.1`);
      }
    } catch (_) {}
    fs.appendFileSync(targetLog, JSON.stringify(safe) + '\n', 'utf8');
  } catch (_) {}

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('bridge:log', safe);
  }
}

function broadcastStatus(status) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('bridge:status-changed', status);
  }
  updateTrayMenu(status);
}

function createRuntime() {
  const settings = settingsCache || loadSettings();
  runtime = new BridgeRuntime({
    url: settings.serverUrl ? bridgeUrlFor(settings.serverUrl) : 'ws://localhost/device-bridge',
    token: settings.token || '',
    metadata: {
      appVersion: app.getVersion(),
      machineName: os.hostname(),
      platform: process.platform,
    },
  });

  runtime.on('status', broadcastStatus);
  runtime.on('log', recordLog);
  runtime.on('command', (event) => {
    const target = event.device?.name || event.device?.ip_address || 'device';
    recordLog({
      level: 'info',
      message: `Command: ${event.action} → ${target}`,
    });
  });
}

async function applyRuntimeSettings() {
  if (!runtime) createRuntime();
  const settings = settingsCache || loadSettings();
  runtime.configure({
    url: settings.serverUrl ? bridgeUrlFor(settings.serverUrl) : '',
    token: settings.token,
  });
}

async function connectBridge() {
  await applyRuntimeSettings();
  const settings = settingsCache || loadSettings();
  if (!settings.serverUrl) throw new Error('Configure the AMS server first.');
  if (settings.token.length < 24) throw new Error('Configure a valid bridge key first.');
  await runtime.start();
  return runtime.getStatus();
}

async function disconnectBridge() {
  if (!runtime) createRuntime();
  await runtime.stop();
  return runtime.getStatus();
}

async function reconnectBridge() {
  await applyRuntimeSettings();
  const settings = settingsCache || loadSettings();
  if (!settings.serverUrl || settings.token.length < 24) {
    throw new Error('Configure the AMS server and bridge key first.');
  }
  await runtime.reconnect();
  return runtime.getStatus();
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 780,
    height: 620,
    minWidth: 640,
    minHeight: 520,
    show: false,
    title: APP_NAME,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '..', 'src', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'src', 'renderer', 'index.html'));
  mainWindow.once('ready-to-show', () => {
    if (!process.argv.includes('--hidden')) mainWindow.show();
  });

  mainWindow.on('close', (event) => {
    const settings = settingsCache || loadSettings();
    if (!quitting && settings.minimizeToTray) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
}

function showWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) createWindow();
  mainWindow.show();
  mainWindow.focus();
}

function statusLabel(status) {
  if (!status) return 'Idle';
  switch (status.state) {
    case 'connected': return 'Connected';
    case 'connecting': return 'Connecting…';
    case 'reconnecting': return 'Reconnecting…';
    case 'authorization_error': return 'Authorization failed';
    case 'configuration_error': return 'Configuration required';
    case 'stopped': return 'Stopped';
    default: return 'Idle';
  }
}

function updateTrayMenu(status = runtime?.getStatus()) {
  if (!tray) return;
  tray.setToolTip(`AMS Bridge — ${statusLabel(status)}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `Status: ${statusLabel(status)}`, enabled: false },
    { type: 'separator' },
    { label: 'Open AMS Bridge', click: showWindow },
    {
      label: 'Reconnect',
      enabled: !!settingsCache?.serverUrl && !!settingsCache?.hasToken,
      click: () => reconnectBridge().catch((error) => recordLog({ level: 'error', message: error.message })),
    },
    { type: 'separator' },
    {
      label: 'Start with Windows',
      type: 'checkbox',
      checked: settingsCache?.startWithWindows === true,
      click: (item) => {
        const raw = readSettingsFile();
        raw.startWithWindows = item.checked;
        fs.writeFileSync(configPath(), JSON.stringify(raw, null, 2), 'utf8');
        settingsCache.startWithWindows = item.checked;
        applyLoginStartup(item.checked);
      },
    },
    { label: 'Exit', click: () => { quitting = true; app.quit(); } },
  ]));
}

function createTray() {
  const image = nativeImage.createFromBuffer(Buffer.from(TRAY_ICON_BASE64, 'base64'));
  tray = new Tray(image);
  tray.on('double-click', showWindow);
  updateTrayMenu();
}

function registerIpc() {
  ipcMain.handle('settings:get', () => publicSettings());

  ipcMain.handle('settings:save', async (_event, next) => {
    const wasRunning = ['connected', 'connecting', 'reconnecting'].includes(runtime?.getStatus()?.state);
    const saved = writeSettings(next || {});
    await applyRuntimeSettings();

    if (wasRunning || saved.autoConnect) {
      await runtime.start();
    }
    updateTrayMenu(runtime.getStatus());
    return saved;
  });

  ipcMain.handle('bridge:status', () => {
    if (!runtime) createRuntime();
    return runtime.getStatus();
  });

  ipcMain.handle('bridge:connect', () => connectBridge());
  ipcMain.handle('bridge:disconnect', () => disconnectBridge());
  ipcMain.handle('bridge:reconnect', () => reconnectBridge());

  ipcMain.handle('bridge:test-device', async (_event, device) => {
    if (!runtime) createRuntime();
    const ip = String(device?.ip_address || '').trim();
    if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip)) {
      throw new Error('Enter a valid IPv4 address for the device.');
    }
    const port = Number(device?.port || 4370);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('Device port must be between 1 and 65535.');
    }
    recordLog({ level: 'info', message: `Testing local device ${ip}:${port}` });
    const result = await runtime.testDevice({ ip_address: ip, port });
    recordLog({
      level: 'info',
      message: `Device reachable: ${ip}:${port} (${result.latency_ms}ms)`,
    });
    return result;
  });

  ipcMain.handle('logs:get', () => recentLogs.slice(-200));
  ipcMain.handle('logs:clear', () => {
    recentLogs.length = 0;
    try { fs.rmSync(logPath(), { force: true }); } catch (_) {}
    return true;
  });
  ipcMain.handle('logs:open-folder', () => {
    ensureRuntimeDirectories();
    return shell.openPath(logsDirectory());
  });

  ipcMain.handle('app:set-start-with-windows', (_event, enabled) => {
    const raw = readSettingsFile();
    raw.startWithWindows = enabled === true;
    fs.writeFileSync(configPath(), JSON.stringify(raw, null, 2), 'utf8');
    settingsCache.startWithWindows = enabled === true;
    applyLoginStartup(enabled === true);
    updateTrayMenu();
    return settingsCache.startWithWindows;
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', showWindow);

  app.whenReady().then(async () => {
    app.setName(APP_NAME);
    ensureRuntimeDirectories();
    loadSettings();
    createRuntime();
    registerIpc();
    createWindow();
    createTray();

    if (settingsCache.startWithWindows) {
      applyLoginStartup(true);
    }

    if (settingsCache.autoConnect && settingsCache.serverUrl && settingsCache.token.length >= 24) {
      connectBridge().catch((error) => {
        recordLog({ level: 'error', message: `Automatic connection failed: ${error.message}` });
      });
    }
  });

  app.on('before-quit', () => {
    quitting = true;
    runtime?.stop().catch(() => {});
  });

  app.on('window-all-closed', () => {
    // Keep the bridge alive in the Windows tray.
  });
}
