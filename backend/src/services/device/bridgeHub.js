const crypto = require('crypto');
const { EventEmitter } = require('node:events');
const { WebSocketServer, WebSocket } = require('ws');

const DEFAULT_PATH = '/device-bridge';
const DEFAULT_TIMEOUT_MS = 15000;
const MAX_BRIDGE_PAYLOAD_BYTES = 32 * 1024 * 1024;
const HEARTBEAT_INTERVAL_MS = 30000;

function safeEqual(left, right) {
  const a = Buffer.from(String(left || ''));
  const b = Buffer.from(String(right || ''));
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

class BridgeHub extends EventEmitter {
  constructor() {
    super();
    this.wss = null;
    this.socket = null;
    this.heartbeatTimer = null;
    this.pending = new Map();
    this.attendanceListeners = new Map();
    this.path = process.env.BRIDGE_PATH || DEFAULT_PATH;
    this.attached = false;
    this.bridgeInfo = null;
    this.connectedAt = null;
    this.lastSeenAt = null;
    this.lastDisconnectedAt = null;
  }

  attach(httpServer) {
    if (this.attached) return;
    const expectedToken = process.env.BRIDGE_TOKEN || '';
    if (expectedToken.length < 24) {
      throw new Error('BRIDGE_TOKEN must be at least 24 characters when DEVICE_TRANSPORT=bridge.');
    }

    this.attached = true;
    this.wss = new WebSocketServer({ noServer: true, maxPayload: MAX_BRIDGE_PAYLOAD_BYTES });

    httpServer.on('upgrade', (request, socket, head) => {
      let pathname = '';
      try {
        pathname = new URL(request.url, 'http://localhost').pathname;
      } catch (_) {
        return;
      }
      if (pathname !== this.path) return;

      const authorization = request.headers.authorization || '';
      const suppliedToken = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';

      if (!expectedToken || !safeEqual(expectedToken, suppliedToken)) {
        try { socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n'); } catch (_) {}
        socket.destroy();
        return;
      }

      this.wss.handleUpgrade(request, socket, head, (ws) => {
        this.wss.emit('connection', ws, request);
      });
    });

    this.wss.on('connection', (ws) => {
      if (this.socket && this.socket.readyState === WebSocket.OPEN) {
        try { this.socket.close(4001, 'Replaced by newer bridge connection'); } catch (_) {}
      }
      this.socket = ws;
      ws.isAlive = true;
      this.connectedAt = new Date().toISOString();
      this.lastSeenAt = this.connectedAt;
      this.bridgeInfo = null;
      this._startHeartbeat();
      console.info('[BridgeHub] Office device bridge connected');
      this.emit('connected');

      ws.on('pong', () => {
        ws.isAlive = true;
        this.lastSeenAt = new Date().toISOString();
      });
      ws.on('message', (raw) => {
        ws.isAlive = true;
        this.lastSeenAt = new Date().toISOString();
        this._handleMessage(raw);
      });
      ws.on('close', () => {
        if (this.socket === ws) {
          this.socket = null;
          this.lastDisconnectedAt = new Date().toISOString();
          this._stopHeartbeat();
          this._rejectPending(new Error('Office device bridge disconnected'));
        }
        console.warn('[BridgeHub] Office device bridge disconnected');
      });
      ws.on('error', (error) => {
        console.warn('[BridgeHub] Bridge socket error:', error.message);
      });
    });
  }

  isConnected() {
    return !!this.socket && this.socket.readyState === WebSocket.OPEN;
  }

  getStatus() {
    return {
      connected: this.isConnected(),
      path: this.path,
      transport: 'websocket',
      connected_at: this.connectedAt,
      last_seen_at: this.lastSeenAt,
      last_disconnected_at: this.lastDisconnectedAt,
      bridge: this.bridgeInfo,
    };
  }

  async command(action, device, payload = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
    if (!this.isConnected()) {
      const error = new Error('Office device bridge is offline');
      error.code = 'BRIDGE_OFFLINE';
      throw error;
    }

    const requestId = crypto.randomUUID();
    const message = {
      type: 'command',
      requestId,
      action,
      device: {
        id: device?.id ?? null,
        name: device?.name || null,
        ip_address: device?.ip_address,
        port: Number(device?.port || 4370),
        model: device?.model || 'ZKTeco',
      },
      payload,
    };

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        const error = new Error(`Bridge command timed out: ${action}`);
        error.code = 'BRIDGE_TIMEOUT';
        reject(error);
      }, timeoutMs);
      timer.unref?.();

      this.pending.set(requestId, { resolve, reject, timer, action });

      try {
        this.socket.send(JSON.stringify(message));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(requestId);
        reject(error);
      }
    });
  }

  _handleMessage(raw) {
    let message;
    try {
      message = JSON.parse(String(raw));
    } catch (_) {
      return;
    }

    if (message?.type === 'hello') {
      this.bridgeInfo = {
        protocol_version:
          message.protocolVersion != null && Number.isInteger(Number(message.protocolVersion))
            ? Number(message.protocolVersion)
            : null,
        app_version: message.appVersion ? String(message.appVersion).slice(0, 64) : null,
        machine_name: message.machineName ? String(message.machineName).slice(0, 128) : null,
        platform: message.platform ? String(message.platform).slice(0, 64) : null,
      };
      return;
    }

    if (message?.type === 'attendance' && message.deviceId != null && message.event) {
      const listeners = this.attendanceListeners.get(String(message.deviceId));
      if (!listeners) return;
      for (const listener of listeners) {
        try { listener(message.event); } catch (error) {
          console.error('[BridgeHub] Realtime attendance listener failed:', error.message);
        }
      }
      return;
    }

    if (message?.type === 'event' && message.event === 'attendance' && message.deviceId != null) {
      const listeners = this.attendanceListeners.get(String(message.deviceId));
      if (listeners) {
        for (const listener of listeners) {
          try { listener(message.data); } catch (error) {
            console.error('[BridgeHub] Attendance listener failed:', error.message);
          }
        }
      }
      return;
    }

    if (message?.type !== 'response' || !message.requestId) return;
    const pending = this.pending.get(message.requestId);
    if (!pending) return;

    clearTimeout(pending.timer);
    this.pending.delete(message.requestId);

    if (message.ok) {
      pending.resolve(message.result);
    } else {
      const error = new Error(message.error || `Bridge command failed: ${pending.action}`);
      error.code = message.code || 'BRIDGE_COMMAND_FAILED';
      pending.reject(error);
    }
  }

  onAttendance(deviceId, listener) {
    const key = String(deviceId);
    if (!this.attendanceListeners.has(key)) this.attendanceListeners.set(key, new Set());
    this.attendanceListeners.get(key).add(listener);
  }

  offAttendance(deviceId, listener) {
    const key = String(deviceId);
    const listeners = this.attendanceListeners.get(key);
    if (!listeners) return;
    listeners.delete(listener);
    if (listeners.size === 0) this.attendanceListeners.delete(key);
  }

  _rejectPending(error) {
    for (const [requestId, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.pending.delete(requestId);
    }
  }

  _startHeartbeat() {
    this._stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      const ws = this.socket;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        this._stopHeartbeat();
        return;
      }
      if (ws.isAlive === false) {
        console.warn('[BridgeHub] Bridge heartbeat timed out; terminating stale socket');
        try { ws.terminate(); } catch (_) {}
        return;
      }
      ws.isAlive = false;
      try { ws.ping(); } catch (_) {}
    }, HEARTBEAT_INTERVAL_MS);
    this.heartbeatTimer.unref?.();
  }

  _stopHeartbeat() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  async shutdown() {
    this._stopHeartbeat();
    this._rejectPending(new Error('Bridge hub shutting down'));
    this.attendanceListeners.clear();
    if (this.socket) {
      try { this.socket.close(1001, 'Server shutting down'); } catch (_) {}
      this.socket = null;
    }
    if (this.wss) {
      await new Promise((resolve) => this.wss.close(() => resolve()));
      this.wss = null;
    }
  }
}

const bridgeHub = new BridgeHub();

module.exports = bridgeHub;
module.exports.BridgeHub = BridgeHub;
