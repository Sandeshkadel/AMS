const { EventEmitter } = require('node:events');

const RECONNECT_MIN_MS = 2000;
const RECONNECT_MAX_MS = 30000;

class GatewayManager extends EventEmitter {
  constructor({
    WebSocketImpl,
    identityStore,
    protocol,
    executor,
    logger = console,
  } = {}) {
    super();
    this.WebSocketImpl = WebSocketImpl;
    this.identityStore = identityStore;
    this.protocol = protocol;
    this.executor = executor;
    this.logger = logger;
    this.config = { enabled: false, relay_url: '' };
    this.ws = null;
    this.reconnectTimer = null;
    this.reconnectAttempt = 0;
    this.stopping = false;
    this.state = 'disabled';
    this.lastError = null;
    this.lastConnectedAt = null;
    this.lastActivityAt = null;
    this.pairing = null;
    this.authorizedClients = [];
    this.pendingPairings = [];
    // Track real executor lifetime, not the relay's shorter request timeout.
    this.activeDeviceCommands = new Set();
  }

  configure(config = {}) {
    this.config = {
      enabled: config.gateway_enabled === true,
      relay_url: String(config.relay_url || '').trim(),
    };
    return this.getStatus();
  }

  getStatus() {
    const identity = this.identityStore?.publicIdentity?.();
    return {
      enabled: this.config.enabled,
      state: this.state,
      connected: this.state === 'connected',
      relay_url: this.config.relay_url,
      gateway_id: identity?.installationId || null,
      public_key: identity?.publicKeyPem || null,
      public_key_fingerprint: identity?.publicKeyPem
        ? this.protocol.publicKeyFingerprint(identity.publicKeyPem) : null,
      reconnect_attempt: this.reconnectAttempt,
      last_connected_at: this.lastConnectedAt,
      last_activity_at: this.lastActivityAt,
      last_error: this.lastError,
      pairing: this.pairing,
      authorized_clients: this.authorizedClients,
      pending_pairings: this.pendingPairings,
    };
  }

  _setState(state, error = null) {
    this.state = state;
    this.lastError = error ? String(error.message || error) : null;
    this.emit('status', this.getStatus());
  }

  _scheduleReconnect() {
    if (this.stopping || !this.config.enabled) return;
    clearTimeout(this.reconnectTimer);
    this.reconnectAttempt += 1;
    const delay = Math.min(
      RECONNECT_MIN_MS * Math.pow(2, this.reconnectAttempt - 1),
      RECONNECT_MAX_MS
    );
    this._setState('reconnecting', this.lastError);
    this.reconnectTimer = setTimeout(() => this._connect(), delay);
    this.reconnectTimer.unref?.();
  }

  _signed(type, extra = {}) {
    const identity = this.identityStore.publicIdentity();
    return this.protocol.createSignedEnvelope({
      type,
      actorId: identity.installationId,
      gatewayId: identity.installationId,
      requestId: extra.requestId || '',
      action: extra.action || '',
      payload: extra.payload ?? null,
      privateKeyPem: this.identityStore.privateKeyPem(),
    });
  }

  async start() {
    if (!this.config.enabled) {
      await this.stop();
      this._setState('disabled');
      return this.getStatus();
    }
    if (!this.config.relay_url) throw new Error('Relay URL is required when Remote Gateway is enabled.');

    this.stopping = false;
    clearTimeout(this.reconnectTimer);
    await this._disconnectSocket();
    this.reconnectAttempt = 0;
    this.lastError = null;
    this._connect();
    return this.getStatus();
  }

  async restart(config) {
    if (config) this.configure(config);
    await this.stop();
    return this.start();
  }

  async stop() {
    this.stopping = true;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    await this._disconnectSocket();
    this.reconnectAttempt = 0;
    this.pairing = null;
    this.pendingPairings = [];
    if (this.config.enabled) this._setState('stopped');
    else this._setState('disabled');
  }

  _connect() {
    if (this.stopping || !this.config.enabled) return;
    this._setState('connecting');

    const ws = new this.WebSocketImpl(this.config.relay_url);
    this.ws = ws;

    ws.on('open', () => {
      const identity = this.identityStore.publicIdentity();
      const hello = this._signed('gateway.hello', {
        payload: { publicKey: identity.publicKeyPem },
      });
      ws.send(JSON.stringify(hello));
    });

    ws.on('message', (raw) => {
      this.lastActivityAt = new Date().toISOString();
      this._handleMessage(raw).catch((error) => {
        this.logger.warn?.('[Gateway] Message failed:', error.message);
      });
    });

    ws.on('close', () => {
      if (this.ws !== ws) return;
      this.ws = null;
      // Office approvals are socket-scoped at the relay. Never resurrect a
      // stale pairing request after the connection breaks.
      this.pendingPairings = [];
      this.pairing = null;
      if (this.stopping) return;
      this.lastError = 'Relay connection closed.';
      this._scheduleReconnect();
    });

    ws.on('error', (error) => {
      this.lastError = error.message;
      this.emit('status', this.getStatus());
    });
  }

  async _disconnectSocket() {
    const ws = this.ws;
    this.ws = null;
    if (!ws) return;
    try { ws.close(1000, 'Gateway stopping'); } catch (_) {}
  }

  _send(message) {
    if (!this.ws || this.ws.readyState !== this.WebSocketImpl.OPEN) {
      throw new Error('Remote Gateway relay is offline.');
    }
    this.ws.send(JSON.stringify(message));
    this.lastActivityAt = new Date().toISOString();
  }

  async createPairingCode(timeoutMs = 10000) {
    if (this.state !== 'connected') throw new Error('Remote Gateway is not connected to the relay.');

    return new Promise((resolve, reject) => {
      const onPairing = (pairing) => {
        clearTimeout(timer);
        resolve(pairing);
      };
      const timer = setTimeout(() => {
        this.off('pairing', onPairing);
        reject(new Error('Pairing code request timed out.'));
      }, timeoutMs);
      timer.unref?.();

      this.once('pairing', onPairing);
      try {
        this._send(this._signed('pairing.create'));
      } catch (error) {
        clearTimeout(timer);
        this.off('pairing', onPairing);
        reject(error);
      }
    });
  }

  refreshAuthorizedClients(timeoutMs = 10000) {
    if (this.state !== 'connected') return Promise.reject(new Error('Remote Gateway is not connected to the relay.'));

    return new Promise((resolve, reject) => {
      const onClients = (clients) => {
        clearTimeout(timer);
        resolve(clients);
      };
      const timer = setTimeout(() => {
        this.off('clients', onClients);
        reject(new Error('Authorized-client request timed out.'));
      }, timeoutMs);
      timer.unref?.();

      this.once('clients', onClients);
      try {
        this._send(this._signed('gateway.clients'));
      } catch (error) {
        clearTimeout(timer);
        this.off('clients', onClients);
        reject(error);
      }
    });
  }

  revokeClient(clientId, timeoutMs = 10000) {
    if (this.state !== 'connected') return Promise.reject(new Error('Remote Gateway is not connected to the relay.'));
    const target = String(clientId || '');
    if (!target) return Promise.reject(new Error('Remote client ID is required.'));

    return new Promise((resolve, reject) => {
      const onRevoked = (result) => {
        if (result?.clientId !== target) return;
        clearTimeout(timer);
        this.off('revoked', onRevoked);
        resolve(result);
      };
      const timer = setTimeout(() => {
        this.off('revoked', onRevoked);
        reject(new Error('Remote-access revoke request timed out.'));
      }, timeoutMs);
      timer.unref?.();

      this.on('revoked', onRevoked);
      try {
        this._send(this._signed('pairing.revoke', {
          payload: { clientId: target },
        }));
      } catch (error) {
        clearTimeout(timer);
        this.off('revoked', onRevoked);
        reject(error);
      }
    });
  }

  decidePairing(clientId, approved) {
    if (this.state !== 'connected') throw new Error('Office gateway is offline.');
    const target = String(clientId || '');
    if (!this.pendingPairings.includes(target)) throw new Error('No pending request for this computer.');
    this._send(this._signed('pairing.decision', { payload: { clientId: target, approved: approved === true } }));
    this.pendingPairings = this.pendingPairings.filter((id) => id !== target);
    this.emit('status', this.getStatus());
  }

  async _handleMessage(raw) {
    let message;
    try { message = JSON.parse(String(raw)); } catch (_) { return; }

    if (message.type === 'gateway.ready') {
      this.pendingPairings = [];
      this.reconnectAttempt = 0;
      this.lastConnectedAt = new Date().toISOString();
      this._setState('connected');
      this.refreshAuthorizedClients().catch(() => {});
      return;
    }

    if (message.type === 'gateway.clients.result') {
      this.authorizedClients = Array.isArray(message.clients) ? message.clients : [];
      this.emit('clients', this.authorizedClients);
      this.emit('status', this.getStatus());
      return;
    }

    if (message.type === 'pairing.approval-request') {
      const clientId = String(message.clientId || '');
      if (clientId && !this.pendingPairings.includes(clientId)) this.pendingPairings.push(clientId);
      this.emit('status', this.getStatus());
      return;
    }

    if (message.type === 'pairing.client-authorized') {
      const clientId = String(message.clientId || '');
      const existing = this.authorizedClients.find((client) => client.clientId === clientId);
      if (existing) existing.online = !!message.online;
      else this.authorizedClients.push({ clientId, online: !!message.online });
      this.authorizedClients = [...this.authorizedClients];
      this.emit('clients', this.authorizedClients);
      this.emit('status', this.getStatus());
      return;
    }

    if (message.type === 'pairing.revoked') {
      const clientId = String(message.clientId || '');
      if (message.revoked) {
        this.authorizedClients = this.authorizedClients.filter((client) => client.clientId !== clientId);
      }
      const result = { clientId, revoked: !!message.revoked };
      this.emit('revoked', result);
      this.emit('clients', this.authorizedClients);
      this.emit('status', this.getStatus());
      return;
    }

    if (message.type === 'pairing.code') {
      this.pairing = {
        code: String(message.code || ''),
        expires_at: message.expiresAt || null,
      };
      this.emit('pairing', this.pairing);
      this.emit('status', this.getStatus());
      return;
    }

    if (message.type !== 'command.forward') return;

    const action = String(message.action || '');
    const requestId = String(message.requestId || '');
    const deviceId = Number(message.deviceId);
    const reportProgress = (progress) => {
      try {
        const safeProgress = progress || {};
        if (Buffer.byteLength(JSON.stringify(safeProgress), 'utf8') > 16 * 1024) {
          this.logger.warn?.('[Gateway] Oversized progress update omitted.');
          return;
        }
        this._send(this._signed('command.progress', {
          requestId,
          action,
          payload: safeProgress,
        }));
      } catch (error) {
        this.logger.warn?.('[Gateway] Unable to report command progress:', error.message);
      }
    };

    let payload;
    let lockHeld = false;
    try {
      this.protocol.assertReadOnlyRemoteAction(action);
      if (!Number.isSafeInteger(deviceId) || deviceId < 0) {
        throw Object.assign(new Error('Invalid biometric device identifier.'), { code: 'INVALID_DEVICE_ID' });
      }
      if (this.activeDeviceCommands.has(deviceId)) {
        throw Object.assign(new Error('This device already has an active operation.'), { code: 'REMOTE_DEVICE_BUSY' });
      }
      this.activeDeviceCommands.add(deviceId);
      lockHeld = true;
      const result = await this.executor({
        action,
        deviceId,
        payload: message.payload || {},
        clientId: message.clientId || null,
        onProgress: reportProgress,
      });
      payload = { ok: true, result };
    } catch (error) {
      payload = {
        ok: false,
        error: error.message || 'Remote device command failed.',
        code: error.code || 'REMOTE_COMMAND_FAILED',
      };
    } finally {
      if (lockHeld) this.activeDeviceCommands.delete(deviceId);
    }

    // Preserve the relay's 64 KiB inbound limit without dropping the connection
    // when a biometric reader returns a large attendance or user record set.
    if (Buffer.byteLength(JSON.stringify(payload), 'utf8') > 48 * 1024) {
      payload = {
        ok: false,
        error: 'Device returned too many records for one remote response. Narrow the request or use a paginated transfer.',
        code: 'REMOTE_RESULT_TOO_LARGE',
      };
    }
    this._send(this._signed('command.response', {
      requestId,
      action,
      // The actor/device bindings are signed along with this result.
      payload: { ...payload, clientId: String(message.clientId || ''), deviceId },
    }));
  }
}

module.exports = { GatewayManager };
