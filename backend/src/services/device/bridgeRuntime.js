const { performDeviceRosterWrite } = require('./deviceRosterWrite');
const { EventEmitter } = require('node:events');
const WebSocket = require('ws');
const ZKTecoDevice = require('./zkteco');

const RECONNECT_MIN_MS = 2000;
const RECONNECT_MAX_MS = 30000;
const BRIDGE_MAX_MESSAGE_BYTES = 32 * 1024 * 1024;

function assertSecureBridgeUrl(value) {
  let url;
  try { url = new URL(String(value || '')); }
  catch (_) { throw new Error('AMS bridge address must be a valid ws:// or wss:// URL.'); }
  if (!['ws:', 'wss:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('AMS bridge URL must be ws:// or wss:// without embedded credentials.');
  }
  const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname.toLowerCase());
  if (url.protocol === 'ws:' && !isLocal) {
    throw new Error('Remote AMS Bridge connections require encrypted wss:// (HTTPS).');
  }
  return url;
}

function redactError(error) {
  const message = error?.message || String(error || 'Unknown bridge error');
  return message.replace(/Bearer\s+[^\s]+/gi, 'Bearer [REDACTED]');
}

function assertOfficeDeviceTarget(config, allowedDeviceIps = '', allowedDevicePorts = '4370') {
  const { isIP } = require('node:net');
  const ip = String(config?.ip_address || '');
  if (isIP(ip) !== 4) {
    throw new Error('Office Bridge accepts only IPv4 device addresses.');
  }
  const parts = ip.split('.').map(Number);
  const privateLan = parts[0] === 10 ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    (parts[0] === 192 && parts[1] === 168);
  if (!privateLan) {
    throw new Error('Office Bridge refuses public, loopback or link-local device targets.');
  }
  const port = Number(config?.port ?? 4370);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error('Office Bridge device port is invalid.');
  }
  const permittedPorts = String(allowedDevicePorts || '4370').split(',')
    .map((item) => item.trim()).filter(Boolean);
  if (!permittedPorts.includes(String(port))) {
    throw new Error('Device port is not on the office Bridge allowlist.');
  }
  const allowlist = String(allowedDeviceIps || '').split(',').map((item) => item.trim()).filter(Boolean);
  if (allowlist.length && !allowlist.includes(ip)) {
    throw new Error('Device IP is not on the office Bridge allowlist.');
  }
  return { ip, port };
}

function deviceKey(config) {
  return String(config?.id || `${config?.ip_address}:${config?.port || 4370}`);
}

async function safeCall(zk, methodName) {
  try {
    if (!zk || typeof zk[methodName] !== 'function') return null;
    return await zk[methodName]();
  } catch (_) {
    return null;
  }
}

class BridgeRuntime extends EventEmitter {
  constructor({
    url = 'ws://localhost:5001/device-bridge',
    token = '',
    WebSocketImpl = WebSocket,
    DeviceClass = ZKTecoDevice,
    logger = null,
    metadata = {},
    allowedDeviceIps = process.env.AMS_BRIDGE_ALLOWED_DEVICE_IPS || '',
    allowedDevicePorts = process.env.AMS_BRIDGE_ALLOWED_DEVICE_PORTS || '4370',
    allowDeviceWrites = String(process.env.AMS_BRIDGE_ALLOW_DEVICE_WRITES || '').toLowerCase() === 'true',
  } = {}) {
    super();
    this.url = String(url || '').trim();
    this.token = String(token || '');
    this.WebSocketImpl = WebSocketImpl;
    this.DeviceClass = DeviceClass;
    this.allowedDeviceIps = String(allowedDeviceIps || '');
    this.allowedDevicePorts = String(allowedDevicePorts || '4370');
    this.allowDeviceWrites = allowDeviceWrites === true;
    this.logger = logger;
    this.metadata = {
      appVersion: metadata?.appVersion ? String(metadata.appVersion).slice(0, 64) : null,
      machineName: metadata?.machineName ? String(metadata.machineName).slice(0, 128) : null,
      platform: metadata?.platform ? String(metadata.platform).slice(0, 64) : process.platform,
    };

    this.devices = new Map();
    this.queues = new Map();
    this.ws = null;
    this.reconnectTimer = null;
    this.reconnectAttempt = 0;
    this.shuttingDown = false;
    this.reconnectSuppressed = false;
    this.state = 'idle';
    this.lastConnectedAt = null;
    this.lastActivityAt = null;
    this.lastError = null;
  }

  configure({ url, token } = {}) {
    if (url != null) this.url = String(url || '').trim();
    if (token != null) this.token = String(token || '');
    return this.getStatus();
  }

  validateConfiguration() {
    assertSecureBridgeUrl(this.url);
    if (this.token.length < 24) {
      throw new Error('Bridge key must be at least 24 characters.');
    }
  }

  getStatus() {
    return {
      state: this.state,
      connected: this.state === 'connected',
      url: this.url,
      reconnectAttempt: this.reconnectAttempt,
      lastConnectedAt: this.lastConnectedAt,
      lastActivityAt: this.lastActivityAt,
      lastError: this.lastError,
      localDeviceSessions: this.devices.size,
      deviceWritesAllowed: this.allowDeviceWrites,
      deviceIpAllowlistConfigured: !!this.allowedDeviceIps.trim(),
    };
  }

  _setState(state, extra = {}) {
    this.state = state;
    if (Object.prototype.hasOwnProperty.call(extra, 'lastError')) {
      this.lastError = extra.lastError;
    }
    this.emit('status', this.getStatus());
  }

  _log(level, message, meta = {}) {
    let safeMessage = String(message || '');
    if (this.token) safeMessage = safeMessage.replaceAll(this.token, '[REDACTED]');
    safeMessage = safeMessage.replace(/Bearer\s+[^\s]+/gi, 'Bearer [REDACTED]');
    const entry = {
      at: new Date().toISOString(),
      level,
      message: safeMessage,
      ...meta,
    };
    this.emit('log', entry);
    const method = this.logger?.[level] || this.logger?.log;
    if (typeof method === 'function') method.call(this.logger, safeMessage);
  }

  async start() {
    this.validateConfiguration();
    this.shuttingDown = false;
    this.reconnectSuppressed = false;
    this._clearReconnectTimer();
    await this._disconnectDevices();
    await this._disconnectSocket();
    this.reconnectAttempt = 0;
    this.lastError = null;
    this._connect();
  }

  async reconnect() {
    this.shuttingDown = false;
    this.reconnectSuppressed = false;
    this._clearReconnectTimer();
    await this._disconnectDevices();
    await this._disconnectSocket();
    this.reconnectAttempt = 0;
    this.lastError = null;
    this._connect();
  }

  async stop() {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    this._clearReconnectTimer();
    this._setState('stopping');
    await this._disconnectDevices();
    await this._disconnectSocket();
    this._setState('stopped');
    this._log('info', '[Bridge] stopped');
  }

  async testDevice({ ip_address, port = 4370, timeout = 5000 } = {}) {
    assertOfficeDeviceTarget({ ip_address, port }, this.allowedDeviceIps, this.allowedDevicePorts);
    const device = new this.DeviceClass(String(ip_address), Number(port || 4370));
    const startedAt = Date.now();
    try {
      const connected = await device.connect(Number(timeout || 5000), 1);
      await device.ping();
      const deviceTime = await safeCall(device.zk, 'getTime');
      const version = await safeCall(device.zk, 'getDeviceVersion');
      const name = await safeCall(device.zk, 'getDeviceName');
      return {
        reachable: true,
        handshake: true,
        ip_address: String(ip_address),
        port: Number(port || 4370),
        latency_ms: Date.now() - startedAt,
        session_id: connected?.sessionId || 0,
        device_time: deviceTime || null,
        device_name: name || null,
        version: version || null,
      };
    } finally {
      try { await device.disconnect(); } catch (_) {}
    }
  }

  _getOrCreateDevice(config) {
    const key = deviceKey(config);
    if (!this.devices.has(key)) {
      this.devices.set(
        key,
        new this.DeviceClass(config.ip_address, Number(config.port || 4370))
      );
    }
    return this.devices.get(key);
  }

  async _ensureConnected(config, timeout = 8000) {
    const device = this._getOrCreateDevice(config);
    if (!device.connected) await device.connect(timeout, 1);
    return device;
  }

  _serialize(config, operation) {
    const key = deviceKey(config);
    const previous = this.queues.get(key) || Promise.resolve();
    const next = previous.catch(() => {}).then(operation);
    const tracked = next.finally(() => {
      if (this.queues.get(key) === tracked) this.queues.delete(key);
    });
    this.queues.set(key, tracked);
    return tracked;
  }

  async _restorePersistentDevice(config, wasConnected, wasStreaming) {
    if (!wasConnected || this.shuttingDown) return;
    const key = deviceKey(config);
    const restored = new this.DeviceClass(config.ip_address, Number(config.port || 4370));
    try {
      await restored.connect(8000, 1);
      if (this.shuttingDown) {
        try { await restored.disconnect(); } catch (_) {}
        return;
      }
      this.devices.set(key, restored);
      if (wasStreaming) {
        await restored.startRealTimeLogs((event) => this._sendAttendanceEvent(config, event));
      }
    } catch (error) {
      this.devices.delete(key);
      try { await restored.disconnect(); } catch (_) {}
      this._log('warn', `[Bridge] unable to restore device ${key}: ${redactError(error)}`);
    }
  }

  async _withIsolatedDeviceCommand(config, operation, { restore = true, timeout = 8000 } = {}) {
    const key = deviceKey(config);
    const persistent = this.devices.get(key);
    const wasConnected = !!persistent?.connected;
    const wasStreaming = !!persistent?.realTimeActive;

    if (persistent) {
      persistent.stopRealTimeLogs();
      try { await persistent.disconnect(); } catch (_) {}
      this.devices.delete(key);
    }

    const commandDevice = new this.DeviceClass(config.ip_address, Number(config.port || 4370));
    try {
      await commandDevice.connect(Number(timeout || 8000), 1);
      return await operation(commandDevice);
    } finally {
      try { await commandDevice.disconnect(); } catch (_) {}
      if (restore) {
        await this._restorePersistentDevice(config, wasConnected, wasStreaming);
      }
    }
  }

  _sendAttendanceEvent(config, event) {
    if (!this.ws || this.ws.readyState !== this.WebSocketImpl.OPEN) return;
    try {
      this.ws.send(JSON.stringify({
        type: 'attendance',
        deviceId: config?.id ?? deviceKey(config),
        event,
      }));
    } catch (error) {
      this._log('warn', `[Bridge] failed to send attendance event: ${redactError(error)}`);
      return;
    }
    this.lastActivityAt = new Date().toISOString();
    this.emit('status', this.getStatus());
  }

  async _executeCommand(message) {
    const config = message.device || {};
    const payload = message.payload || {};

    assertOfficeDeviceTarget(config, this.allowedDeviceIps, this.allowedDevicePorts);

    this.lastActivityAt = new Date().toISOString();
    this.emit('command', {
      at: this.lastActivityAt,
      action: message.action,
      device: {
        id: config.id ?? null,
        name: config.name || null,
        ip_address: config.ip_address,
        port: Number(config.port || 4370),
      },
    });

    if (message.action === 'testConnection') {
      return this.testDevice({
        ip_address: config.ip_address,
        port: config.port,
        timeout: Number(payload.timeout || 5000),
      });
    }

    return this._serialize(config, async () => {
      switch (message.action) {
        case 'connect': {
          const device = await this._ensureConnected(config, Number(payload.timeout || 8000));
          return device.getStatus();
        }
        case 'disconnect': {
          const key = deviceKey(config);
          const device = this.devices.get(key);
          if (device) {
            await device.disconnect();
            this.devices.delete(key);
          }
          return { connected: false };
        }
        case 'connectionStatus': {
          const device = this.devices.get(deviceKey(config));
          return { connected: !!device?.connected, streaming: !!device?.realTimeActive };
        }
        case 'ping': {
          const device = this.devices.get(deviceKey(config));
          if (!device?.connected) return false;
          if (typeof device.ping === 'function' && !device.realTimeActive) {
            try {
              await device.ping();
              return true;
            } catch (_) {
              return false;
            }
          }
          return true;
        }
        case 'getAttendanceSize': {
          return this._withIsolatedDeviceCommand(config, async (device) => {
            if (typeof device.getAttendanceSize === 'function') {
              try {
                const raw = await device.getAttendanceSize();
                const parsed = typeof raw === 'number'
                  ? raw
                  : raw?.logCounts ?? raw?.logCount ?? raw?.attendanceCount ?? raw?.size ?? null;
                if (parsed !== null) return parsed;
              } catch (_) {}
            }
            const capacity = await safeCall(device.zk, 'getInfo');
            return capacity?.logCounts ?? capacity?.logCount ?? capacity?.attendanceCount ?? null;
          });
        }
        case 'pullAttendanceLogs':
        case 'pullAttendanceLogsFresh':
          return this._withIsolatedDeviceCommand(
            config,
            (device) => device.pullAttendanceLogs(),
            { timeout: Number(payload.timeout || 8000) }
          );
        case 'getDeviceUsers':
          return this._withIsolatedDeviceCommand(config, (device) => device.zk.getUsers());
        case 'setDeviceUser': {
          if (!this.allowDeviceWrites) {
            const error = new Error(
              'Physical K40 writes are disabled on this office Bridge. Set AMS_BRIDGE_ALLOW_DEVICE_WRITES=true on the office PC to opt in.'
            );
            error.code = 'BRIDGE_DEVICE_WRITES_DISABLED';
            error.statusCode = 403;
            throw error;
          }
          // Office-side independent opt-in and input validation also run here.
          return this._withIsolatedDeviceCommand(config, (device) => performDeviceRosterWrite(device.zk, payload));
        }
        case 'startRealTimeLogs': {
          const device = await this._ensureConnected(config);
          device.stopRealTimeLogs();
          await device.startRealTimeLogs((event) => this._sendAttendanceEvent(config, event));
          return { streaming: true };
        }
        case 'stopRealTimeLogs': {
          const device = this.devices.get(deviceKey(config));
          if (device) device.stopRealTimeLogs();
          return { streaming: false };
        }
        case 'getDeviceInfo': {
          return this._withIsolatedDeviceCommand(config, async (device) => {
            const zk = device.zk;
            const capacity = await safeCall(zk, 'getInfo');
            return {
              capacity,
              version: await safeCall(zk, 'getDeviceVersion'),
              device_name: await safeCall(zk, 'getDeviceName'),
              platform: await safeCall(zk, 'getPlatform'),
              os: await safeCall(zk, 'getOS'),
              device_time: await safeCall(zk, 'getTime'),
              attendance_size:
                capacity?.logCounts ??
                capacity?.logCount ??
                capacity?.attendanceCount ??
                null,
              vendor: await safeCall(zk, 'getVendor'),
              mac_address: await safeCall(zk, 'getMacAddress'),
              ip_address: config.ip_address,
              port: Number(config.port || 4370),
              model: config.model || null,
            };
          });
        }
        default:
          throw new Error(`Unsupported bridge action: ${message.action}`);
      }
    });
  }

  _sendResponse(requestId, ok, result, error) {
    if (!this.ws || this.ws.readyState !== this.WebSocketImpl.OPEN) return;
    try {
      this.ws.send(JSON.stringify({
        type: 'response',
        requestId,
        ok,
        result: ok ? result : undefined,
        error: ok ? undefined : redactError(error),
        code: ok ? undefined : error?.code || 'BRIDGE_AGENT_ERROR',
      }));
    } catch (sendError) {
      this._log('warn', `[Bridge] failed to send command response: ${redactError(sendError)}`);
    }
  }

  async _disconnectDevices() {
    const active = Array.from(this.devices.values());
    this.devices.clear();
    this.queues.clear();
    for (const device of active) {
      try { await device.disconnect(); } catch (_) {}
    }
  }

  _clearReconnectTimer() {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  _scheduleReconnect() {
    if (this.shuttingDown || this.reconnectSuppressed) return;
    this.reconnectAttempt += 1;
    const delay = Math.min(
      RECONNECT_MIN_MS * Math.pow(2, this.reconnectAttempt - 1),
      RECONNECT_MAX_MS
    );
    this._setState('reconnecting');
    this._log('warn', `[Bridge] disconnected; reconnecting in ${delay}ms`);
    this._clearReconnectTimer();
    this.reconnectTimer = setTimeout(() => this._connect(), delay);
    this.reconnectTimer.unref?.();
  }

  async _disconnectSocket() {
    const socket = this.ws;
    this.ws = null;
    if (!socket) return;
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 1000);
      timer.unref?.();
      socket.once?.('close', () => {
        clearTimeout(timer);
        resolve();
      });
      try { socket.close(1000, 'Bridge stopping'); } catch (_) { resolve(); }
    });
  }

  _connect() {
    if (this.shuttingDown) return;

    try {
      this.validateConfiguration();
    } catch (error) {
      this.lastError = redactError(error);
      this._setState('configuration_error', { lastError: this.lastError });
      this._log('error', `[Bridge] ${this.lastError}`);
      return;
    }

    this._setState('connecting');
    this._log('info', `[Bridge] connecting to ${this.url}`);

    const socket = new this.WebSocketImpl(this.url, {
      headers: { Authorization: `Bearer ${this.token}` },
      maxPayload: BRIDGE_MAX_MESSAGE_BYTES,
    });
    this.ws = socket;

    socket.on('open', () => {
      if (this.ws !== socket || this.shuttingDown) return;
      this.reconnectAttempt = 0;
      this.lastConnectedAt = new Date().toISOString();
      this.lastActivityAt = this.lastConnectedAt;
      this.lastError = null;
      this._setState('connected');
      this._log('info', '[Bridge] connected to AMS');
      try {
        socket.send(JSON.stringify({
          type: 'hello',
          protocolVersion: 1,
          appVersion: this.metadata.appVersion,
          machineName: this.metadata.machineName,
          platform: this.metadata.platform,
        }));
      } catch (_) {}
    });

    socket.on('message', async (raw) => {
      if (this.ws !== socket || this.shuttingDown) return;
      let message;
      try { message = JSON.parse(String(raw)); } catch (_) { return; }
      if (message?.type !== 'command' || !message.requestId) return;

      this.lastActivityAt = new Date().toISOString();
      this.emit('status', this.getStatus());

      try {
        const result = await this._executeCommand(message);
        this._sendResponse(message.requestId, true, result);
      } catch (error) {
        this._log('error', `[Bridge] ${message.action} failed: ${redactError(error)}`);
        this._sendResponse(message.requestId, false, null, error);
      }
    });

    socket.on('unexpected-response', (_request, response) => {
      if (this.ws !== socket) return;
      const statusCode = Number(response?.statusCode || 0);
      if (statusCode === 401 || statusCode === 403) {
        this.lastError = 'Bridge authorization failed. Check the bridge key.';
        this.reconnectSuppressed = true;
        this._setState('authorization_error', { lastError: this.lastError });
        this._log('error', `[Bridge] ${this.lastError}`);
        try { socket.close(); } catch (_) {}
      }
    });

    socket.on('close', async () => {
      if (this.ws !== socket) return;
      this.ws = null;
      await this._disconnectDevices();
      if (!this.shuttingDown && !this.reconnectSuppressed) this._scheduleReconnect();
    });

    socket.on('error', (error) => {
      if (this.ws !== socket) return;
      this.lastError = redactError(error);
      this._log('warn', `[Bridge] websocket error: ${this.lastError}`);
      this.emit('status', this.getStatus());
    });
  }
}

module.exports = {
  BridgeRuntime,
  deviceKey,
  redactError,
  assertSecureBridgeUrl,
  assertOfficeDeviceTarget,
  BRIDGE_MAX_MESSAGE_BYTES,
};
