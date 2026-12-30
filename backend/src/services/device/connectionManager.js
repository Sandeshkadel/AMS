const { getDb } = require('../../config/database');
function db() { return getDb(); }
const { getOrCreateConnector, removeConnector } = require('./connectors/registry');
const { getCachedSettings } = require('../settings');
const { deviceErrorMessage } = require('./deviceErrors');

const HEARTBEAT_INTERVAL_MS = 30000;
const RECONNECT_BASE_DELAY_MS = 2000;
const RECONNECT_MAX_DELAY_MS = 60000;
const MAX_FAILED_PINGS = 2;
const STATUS_EVENT = 'device:status';

class ConnectionManager {
  constructor() {
    this.io = null;
    this.connections = new Map();
    this.connectPromises = new Map();
    this.disconnectPromises = new Map();
    this.reconnectHandlers = new Map();
    this.eventListeners = new Set();
    this.shuttingDown = false;
  }

  setSocketIO(io) {
    this.io = io;
  }

  _emit(event, data) {
    if (this.io) this.io.to('company').emit(event, data);
    for (const listener of this.eventListeners) {
      try { listener(event, data); } catch (error) {
        console.error('[ConnectionManager] Event listener failed:', error.message);
      }
    }
  }

  subscribeEvents(listener) {
    if (typeof listener !== 'function') throw new Error('Device event listener must be a function.');
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  get(deviceId) {
    return this.connections.get(deviceId);
  }

  emitEvent(event, data) {
    this._emit(event, data);
  }

  getStatus(deviceId) {
    const c = this.connections.get(deviceId);
    if (!c) {
      return { online: false, status: 'disconnected', reconnectAttempts: 0, lastPingAt: null, lastError: null };
    }
    return {
      online: c.status === 'connected',
      status: c.status,
      reconnectAttempts: c.reconnectAttempts,
      lastPingAt: c.lastPingAt,
      lastError: c.lastError || null,
      deviceName: c.config?.name || null,
    };
  }

  getAllStatuses() {
    const result = {};
    for (const [deviceId] of this.connections) {
      result[deviceId] = this.getStatus(deviceId);
    }
    return result;
  }

  _assertActiveDevice(deviceId) {
    const config = db().prepare('SELECT * FROM device_configs WHERE id = ?').get(deviceId);
    if (!config) {
      const error = new Error('Device not found.');
      error.code = 'DEVICE_NOT_FOUND';
      throw error;
    }
    if (Number(config.is_active) !== 1) {
      const error = new Error('Device is deactivated in AMS. No K40 connection was opened.');
      error.code = 'DEVICE_INACTIVE';
      throw error;
    }
    return config;
  }

  _owns(deviceId, entry) {
    return !this.shuttingDown && this.connections.get(deviceId) === entry && !this.disconnectPromises.has(deviceId);
  }

  _cancelled() {
    return Object.assign(new Error('Device connection was cancelled. Refresh its status before connecting again.'), { code: 'DEVICE_CONNECTION_CANCELLED' });
  }

  async connect(deviceId) {
    this._assertActiveDevice(deviceId);
    if (this.shuttingDown || this.disconnectPromises.has(deviceId)) throw this._cancelled();
    if (this.connectPromises.has(deviceId)) return this.connectPromises.get(deviceId);
    if (this.connections.get(deviceId)?.closing) throw this._cancelled();
    // Defer execution until the in-flight promise is registered.
    const promise = Promise.resolve().then(() => this._doConnect(deviceId)).finally(() => {
      if (this.connectPromises.get(deviceId) === promise) this.connectPromises.delete(deviceId);
    });
    this.connectPromises.set(deviceId, promise);
    return promise;
  }

  async _doConnect(deviceId) {
    if (this.shuttingDown || this.disconnectPromises.has(deviceId)) throw this._cancelled();
    const config = this._assertActiveDevice(deviceId);
    const existing = this.connections.get(deviceId);
    if (existing?.status === 'connected' && existing.connector) return this.getStatus(deviceId);
    if (existing) this._clearTimers(deviceId);
    const entry = {
      connector: null, config, status: 'connecting', heartbeatTimer: null,
      reconnectTimer: null, reconnectAttempts: existing?.reconnectAttempts || 0,
      lastPingAt: null, lastError: null, failedPings: 0, streaming: false,
      pingInFlight: false, closing: null,
    };
    this.connections.set(deviceId, entry);
    this._emit(STATUS_EVENT, { deviceId, deviceName: config.name, status: 'connecting' });

    try {
      if (!this._owns(deviceId, entry)) throw this._cancelled();
      entry.connector = getOrCreateConnector(config);
      const runtimeSettings = getCachedSettings();
      const timeout = Math.max(1000, (parseInt(runtimeSettings.connection_timeout_seconds || '8', 10) || 8) * 1000);
      await entry.connector.connect(timeout, 1);
      if (!this._owns(deviceId, entry)) throw this._cancelled();
      const current = this._assertActiveDevice(deviceId);
      if (current.ip_address !== config.ip_address || Number(current.port) !== Number(config.port) || current.model !== config.model) throw this._cancelled();
      entry.status = 'connected';
      entry.reconnectAttempts = 0;
      entry.lastPingAt = new Date();
      this._attachSocketWatchers(deviceId);
      this._startHeartbeat(deviceId);
      this._emit(STATUS_EVENT, { deviceId, deviceName: config.name, status: 'connected' });
      return this.getStatus(deviceId);
    } catch (err) {
      // The handshake owns its connector until it settles. Disconnect waits
      // for this cleanup before allowing any new connection.
      this._detachSocketWatchers(entry);
      if (entry.connector) {
        try { await entry.connector.disconnect(); } catch (_) {}
        entry.connector = null;
      }
      removeConnector(deviceId, { disconnect: false });
      if (!this._owns(deviceId, entry)) throw this._cancelled();
      if (['DEVICE_INACTIVE','DEVICE_NOT_FOUND','DEVICE_CONNECTION_CANCELLED'].includes(err.code)) {
        this._clearTimers(deviceId);
        this.connections.delete(deviceId);
        this._emit(STATUS_EVENT, { deviceId, deviceName: config.name, status: 'disconnected' });
        throw err;
      }
      const message = deviceErrorMessage(err, 'The biometric device did not respond. Confirm power and network reachability.');
      entry.status = 'offline';
      entry.lastError = message;
      this._emit(STATUS_EVENT, { deviceId, deviceName: config.name, status: 'offline', error: message });
      this._scheduleReconnect(deviceId);
      throw new Error('Connection failed: ' + message);
    }
  }

  async ensureConnected(deviceId, config) {
    this._assertActiveDevice(deviceId);
    const entry = this.connections.get(deviceId);
    if (entry && entry.connector && entry.status === 'connected') {
      return entry.connector;
    }
    await this.connect(deviceId);
    const connected = this.connections.get(deviceId);
    if (!connected || connected.status !== 'connected' || !connected.connector) {
      throw new Error('Device is offline');
    }
    return connected.connector;
  }

  async disconnect(deviceId) {
    if (this.disconnectPromises.has(deviceId)) return this.disconnectPromises.get(deviceId);
    const entry = this.connections.get(deviceId);
    const pending = this.connectPromises.get(deviceId);
    this._clearTimers(deviceId);
    this.connections.delete(deviceId);
    this._detachSocketWatchers(entry);
    const closing = Promise.resolve().then(async () => {
      if (pending) await pending.catch(() => {});
      if (entry?.closing) await entry.closing;
      if (entry?.connector) {
        try { await entry.connector.disconnect(); } catch (_) {}
        entry.connector = null;
      }
      removeConnector(deviceId, { disconnect: false });
      this._emit(STATUS_EVENT, { deviceId, deviceName: entry?.config?.name || null, status: 'disconnected' });
      console.info('[ConnectionManager] Disconnected device=' + deviceId);
    }).finally(() => {
      if (this.disconnectPromises.get(deviceId) === closing) this.disconnectPromises.delete(deviceId);
    });
    this.disconnectPromises.set(deviceId, closing);
    return closing;
  }

  setStreaming(deviceId, streaming) {
    const entry = this.connections.get(deviceId);
    if (entry) entry.streaming = !!streaming;
  }

  onReconnected(deviceId, handler) {
    if (!this.reconnectHandlers.has(deviceId)) {
      this.reconnectHandlers.set(deviceId, []);
    }
    this.reconnectHandlers.get(deviceId).push(handler);
  }

  async shutdown() {
    this.shuttingDown = true;
    const ids = [...new Set([...this.connections.keys(), ...this.connectPromises.keys(), ...this.disconnectPromises.keys()])];
    for (const id of ids) {
      try { await this.disconnect(id); } catch (err) { console.warn(`[ConnectionManager] Shutdown disconnect failed device=${id}:`, err.message); }
    }
    this.connections.clear();
    console.info('[ConnectionManager] All connections closed');
  }

  _detachSocketWatchers(entry) {
    if (!entry?.watchers) return;
    const { socket, onClose, onError } = entry.watchers;
    socket.removeListener('close', onClose);
    socket.removeListener('error', onError);
    entry.watchers = null;
  }

  _attachSocketWatchers(deviceId) {
    const entry = this.connections.get(deviceId);
    const socket = entry?.connector?.getSocket?.();
    if (!socket || entry.watchers) return;
    const current = () => this._owns(deviceId, entry) && entry.status === 'connected';
    const lost = reason => {
      if (current()) this._handleDisconnect(deviceId, reason, entry).catch(error => {
        console.warn('[ConnectionManager] Socket cleanup failed:', error.message);
      });
    };
    const onClose = () => lost('Socket closed');
    const onError = err => lost(err?.message || 'Socket error');
    socket.on('close', onClose);
    socket.on('error', onError);
    entry.watchers = { socket, onClose, onError };
  }

  _startHeartbeat(deviceId) {
    const entry = this.connections.get(deviceId);
    if (!entry || entry.heartbeatTimer) return;
    entry.heartbeatTimer = setInterval(() => this._heartbeat(deviceId, entry).catch(error => console.warn('[ConnectionManager] Heartbeat failed:', error.message)), HEARTBEAT_INTERVAL_MS);
    entry.heartbeatTimer.unref?.();
  }

  async _heartbeat(deviceId, entry = this.connections.get(deviceId)) {
    if (!entry || !this._owns(deviceId, entry) || entry.status !== 'connected' || !entry.connector || entry.pingInFlight) return;
    entry.pingInFlight = true;
    try {
      const socket = entry.streaming ? entry.connector.getSocket?.() : null;
      if (socket) {
        if (socket.readyState !== 'open') {
          await this._handleDisconnect(deviceId, 'Socket not open during real-time streaming', entry);
          return;
        }
      } else {
        await entry.connector.ping();
      }
      if (!this._owns(deviceId, entry) || entry.status !== 'connected') return;
      entry.failedPings = 0;
      entry.lastPingAt = new Date();
    } catch (err) {
      if (!this._owns(deviceId, entry) || entry.status !== 'connected') return;
      entry.failedPings = (entry.failedPings || 0) + 1;
      if (entry.failedPings >= MAX_FAILED_PINGS) {
        await this._handleDisconnect(deviceId, 'Heartbeat failed: ' + err.message, entry);
      }
    } finally { entry.pingInFlight = false; }
  }

  async _handleDisconnect(deviceId, reason, entry = this.connections.get(deviceId)) {
    if (!entry || !this._owns(deviceId, entry) || entry.status !== 'connected') return;
    this._clearTimers(deviceId);
    this._detachSocketWatchers(entry);
    const connector = entry.connector;
    entry.connector = null;
    entry.streaming = false;
    entry.status = 'offline';
    entry.lastError = reason || 'Connection lost';
    entry.closing = Promise.resolve().then(async () => {
      if (connector) { try { await connector.disconnect(); } catch (_) {} }
      removeConnector(deviceId, { disconnect: false });
    });
    await entry.closing;
    entry.closing = null;
    if (!this._owns(deviceId, entry)) return;
    this._emit(STATUS_EVENT, { deviceId, deviceName: entry.config?.name || null, status: 'offline', error: entry.lastError });
    this._scheduleReconnect(deviceId);
  }

  _scheduleReconnect(deviceId) {
    const entry = this.connections.get(deviceId);
    if (!entry || !this._owns(deviceId, entry) || entry.reconnectTimer) return;
    const runtimeSettings = getCachedSettings();
    const maxRetries = Math.max(0, parseInt(runtimeSettings.device_retry_attempts || '2', 10) || 0);
    if (maxRetries === 0 || entry.reconnectAttempts >= maxRetries) {
      entry.status = 'offline';
      this._emit(STATUS_EVENT, {
        deviceId,
        deviceName: entry.config?.name || null,
        status: 'offline',
        error: entry.lastError || 'Reconnect attempts exhausted',
        retryExhausted: true,
      });
      return;
    }
    entry.reconnectAttempts += 1;
    const delay = Math.min(RECONNECT_BASE_DELAY_MS * Math.pow(2, entry.reconnectAttempts - 1), RECONNECT_MAX_DELAY_MS);
    entry.status = 'reconnecting';
    console.warn(`[ConnectionManager] Reconnect scheduled device=${deviceId} attempt=${entry.reconnectAttempts} in ${delay}ms`);
    this._emit(STATUS_EVENT, { deviceId, deviceName: entry.config?.name || null, status: 'reconnecting', attempt: entry.reconnectAttempts, delay });
    entry.reconnectTimer = setTimeout(async () => {
      entry.reconnectTimer = null;
      if (!this._owns(deviceId, entry)) return;
      try {
        await this.connect(deviceId);
        if (this.getStatus(deviceId).online && !this.disconnectPromises.has(deviceId)) this._notifyReconnected(deviceId);
      } catch (error) {
        // connect() owns failure cleanup and retry scheduling. Do not start
        // another handshake or resurrect a cancelled connection here.
        if (this._owns(deviceId, entry) && ['DEVICE_INACTIVE','DEVICE_NOT_FOUND'].includes(error.code)) {
          await this.disconnect(deviceId);
        }
      }
    }, delay);
    entry.reconnectTimer.unref?.();
  }

  _notifyReconnected(deviceId) {
    const handlers = this.reconnectHandlers.get(deviceId) || [];
    for (const handler of handlers) {
      try { handler(deviceId); } catch (err) { console.error('[ConnectionManager] Reconnect handler error:', err.message); }
    }
  }

  _clearTimers(deviceId) {
    const entry = this.connections.get(deviceId);
    if (entry) {
      if (entry.heartbeatTimer) clearInterval(entry.heartbeatTimer);
      if (entry.reconnectTimer) clearTimeout(entry.reconnectTimer);
      entry.heartbeatTimer = null;
      entry.reconnectTimer = null;
    }
  }
}

module.exports = new ConnectionManager();
