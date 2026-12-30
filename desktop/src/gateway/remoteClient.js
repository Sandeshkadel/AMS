const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');

const RECONNECT_MIN_MS = 2000;
const RECONNECT_MAX_MS = 30000;

function friendlyRelayConnectionError(error) {
  const code = String(error?.code || '').toUpperCase();
  const message = String(error?.message || error || '').trim();

  if (['ENOTFOUND', 'EAI_AGAIN'].includes(code) || /getaddrinfo|name.*not.*resolved/i.test(message)) {
    return 'The office PC address could not be reached. Check the office sharing address and the internet connections on both computers, then try again.';
  }
  if (code === 'ECONNREFUSED' || /connection refused/i.test(message)) {
    return 'The office PC is reachable, but AMS sharing is not running. Open AMS on the office PC and turn on Remote Access sharing.';
  }
  if (['ETIMEDOUT', 'ESOCKETTIMEDOUT'].includes(code) || /timed?\s*out/i.test(message)) {
    return 'The office PC did not respond. Keep AMS and the chosen secure sharing connection running on the office PC.';
  }
  if (/unexpected server response:\s*(401|403)/i.test(message)) {
    return 'Access was denied by the secure connection provider. Check its access policy or credentials.';
  }
  if (/unexpected server response:\s*404/i.test(message)) {
    return 'The connection address does not point to an AMS relay. Copy the complete address again from the office PC.';
  }
  if (/certificate|tls|ssl/i.test(message)) {
    return 'The secure connection could not be verified. Check that Windows date and time are correct on both PCs, then try again.';
  }
  if (code === 'ECONNRESET' || /socket hang up|connection reset/i.test(message)) {
    return 'The secure connection was interrupted. Keep AMS and its secure sharing connection running on the office PC, then try again.';
  }
  return message ? `Could not connect to the office PC: ${message}` : 'Could not connect to the office PC.';
}

function friendlyRelayCloseError(code, reason) {
  const reasonText = String(reason || '').trim();
  if (reasonText) return `The office relay closed the connection: ${reasonText}`;
  if (Number(code) === 1006) {
    return 'The office relay could not be reached. Check that office sharing is running and that the address is reachable.';
  }
  return `The office relay closed the connection${code ? ` (code ${code})` : ''}.`;
}

class RemoteGatewayClient extends EventEmitter {
  constructor({
    WebSocketImpl,
    identityStore,
    protocol,
    logger = console,
    commandTimeoutMs,
    trustStore = null,
  } = {}) {
    super();
    this.WebSocketImpl = WebSocketImpl;
    this.identityStore = identityStore;
    this.protocol = protocol;
    this.trustStore = trustStore;
    this.gatewayCandidates = new Map();
    this.logger = logger;
    this.commandTimeoutMs = commandTimeoutMs || protocol.remoteClientTimeoutMs;
    this.relayUrl = '';
    this.ws = null;
    this.state = 'disabled';
    this.stopping = false;
    this.reconnectAttempt = 0;
    this.reconnectTimer = null;
    this.lastError = null;
    this.gateways = [];
    // Reconnection is never evidence that cached gateway grants remain valid.
    this.gatewayListFresh = false;
    this.pending = new Map();
  }

  configure({ relayUrl } = {}) {
    this.relayUrl = String(relayUrl || '').trim();
    return this.getStatus();
  }

  getStatus() {
    return {
      state: this.state,
      connected: this.state === 'connected',
      relay_url: this.relayUrl,
      client_id: this.identityStore.publicIdentity().installationId,
      last_error: this.lastError,
      gateways: this.gateways,
      authorizations_fresh: this.gatewayListFresh,
      office_keys: Object.fromEntries(this.gateways.map(({ gatewayId }) => {
        const candidate = this.gatewayCandidates.get(gatewayId);
        const pinned = this.trustStore?.get(gatewayId) || null;
        let candidateFingerprint = null;
        try {
          if (candidate) candidateFingerprint = this.protocol.publicKeyFingerprint(candidate);
        } catch (_) {}
        return [gatewayId, {
          candidate_fingerprint: candidateFingerprint,
          pinned_fingerprint: pinned?.fingerprint || null,
          verified: !!pinned && candidateFingerprint === pinned.fingerprint,
        }];
      })),
    };
  }

  trustOffice(gatewayId, independentlyVerifiedFingerprint) {
    const office = String(gatewayId || '');
    if (!this.gatewayListFresh || !this.gateways.some((item) => item.gatewayId === office)) {
      const error = new Error('Connect to the office and refresh its authorized identity first.');
      error.code = 'OFFICE_GRANT_NOT_READY';
      throw error;
    }
    if (!this.trustStore) {
      const error = new Error('Office trust storage is unavailable.');
      error.code = 'OFFICE_TRUST_UNAVAILABLE';
      throw error;
    }
    const candidate = this.gatewayCandidates.get(office);
    if (!candidate) {
      const error = new Error('Office public key is unavailable. Refresh your connection.');
      error.code = 'OFFICE_KEY_MISSING';
      throw error;
    }
    const pinned = this.trustStore.pin(office, candidate, independentlyVerifiedFingerprint);
    this.emit('status', this.getStatus());
    return { gatewayId: office, fingerprint: pinned.fingerprint };
  }

  _trustedOfficeKey(gatewayId) {
    const office = String(gatewayId || '');
    const pinned = this.trustStore?.get(office);
    if (!pinned) {
      const error = new Error('Verify the office key fingerprint on both computers before transferring attendance.');
      error.code = 'OFFICE_KEY_NOT_VERIFIED';
      throw error;
    }
    const candidate = this.gatewayCandidates.get(office);
    if (!this.gatewayListFresh || !candidate || !this.gateways.some((item) => item.gatewayId === office)) {
      const error = new Error('A fresh office identity and authorization list is required.');
      error.code = 'OFFICE_GRANT_NOT_READY';
      throw error;
    }
    if (this.protocol.publicKeyFingerprint(candidate) !== pinned.fingerprint) {
      const error = new Error('Office public key changed. Attendance export is blocked.');
      error.code = 'OFFICE_KEY_CHANGED';
      throw error;
    }
    return pinned.publicKeyPem;
  }

  _verifyOfficeResult(message, pending) {
    const proof = message.officeProof;
    const publicKey = this._trustedOfficeKey(pending.gatewayId);
    const payload = proof?.payload;
    const matches = proof?.type === 'command.response'
      && proof.actorId === pending.gatewayId
      && proof.gatewayId === pending.gatewayId
      && proof.requestId === String(message.requestId || '')
      && proof.action === pending.action
      && payload?.clientId === this.identityStore.publicIdentity().installationId
      && payload?.deviceId === pending.deviceId
      && payload?.ok === message.ok
      && this.protocol.hashPayload(payload?.result ?? null) === this.protocol.hashPayload(message.result ?? null)
      && (payload?.code || null) === (message.code || null)
      && (payload?.error || null) === (message.error || null);
    if (!matches || !this.protocol.verifyEnvelope(publicKey, proof, proof?.signature)) {
      const error = new Error('The office attendance response failed end-to-end signature verification.');
      error.code = 'OFFICE_RESULT_SIGNATURE_INVALID';
      throw error;
    }
    this.protocol.assertFreshEnvelope(proof);
  }

  _setState(state, error = null) {
    this.state = state;
    this.lastError = error ? String(error.message || error) : null;
    this.emit('status', this.getStatus());
  }

  _signed(type, extra = {}) {
    const identity = this.identityStore.publicIdentity();
    return this.protocol.createSignedEnvelope({
      type,
      actorId: identity.installationId,
      gatewayId: extra.gatewayId || '',
      requestId: extra.requestId || '',
      action: extra.action || '',
      payload: extra.payload ?? null,
      privateKeyPem: this.identityStore.privateKeyPem(),
    });
  }

  async start() {
    if (!this.relayUrl) {
      await this.stop();
      this._setState('disabled');
      return this.getStatus();
    }
    this.stopping = false;
    this.gatewayListFresh = false;
    this.gatewayCandidates.clear();
    clearTimeout(this.reconnectTimer);
    await this._disconnect();
    this.reconnectAttempt = 0;
    this._connect();
    return this.getStatus();
  }

  async restart(config) {
    if (config) this.configure(config);
    await this.stop();
    return this.start();
  }

  waitUntilConnected(timeoutMs = 12000) {
    if (this.state === 'connected') return Promise.resolve(this.getStatus());

    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        this.off('status', onStatus);
      };
      const onStatus = (status) => {
        if (status.connected) {
          cleanup();
          resolve(status);
          return;
        }
        if (status.state === 'reconnecting' && status.last_error) {
          cleanup();
          reject(new Error(status.last_error));
        }
        if (['disabled', 'stopped'].includes(status.state)) {
          cleanup();
          reject(new Error('The office connection is not enabled.'));
        }
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(
          'Connection timed out. Confirm office sharing is Ready and both PCs have internet access.'
        ));
      }, timeoutMs);

      this.on('status', onStatus);
    });
  }

  async stop() {
    this.stopping = true;
    this.gatewayListFresh = false;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    await this._disconnect();
    this._rejectPending(new Error('Remote gateway client stopped.'));
    this.reconnectAttempt = 0;
    this._setState(this.relayUrl ? 'stopped' : 'disabled');
  }

  _connect() {
    if (this.stopping || !this.relayUrl) return;
    this._setState('connecting');
    const ws = new this.WebSocketImpl(this.relayUrl);
    this.ws = ws;
    let transportError = null;

    ws.on('open', () => {
      const identity = this.identityStore.publicIdentity();
      ws.send(JSON.stringify(this._signed('client.hello', {
        payload: { publicKey: identity.publicKeyPem },
      })));
    });

    ws.on('message', (raw) => {
      // Ignore frames arriving late from a replaced/disconnected socket.
      if (this.ws !== ws) return;
      this._handleMessage(raw);
    });

    ws.on('close', (code, reason) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.gatewayListFresh = false;
      this.gatewayCandidates.clear();
      if (this.stopping) return;
      const message = transportError || friendlyRelayCloseError(code, reason);
      this._rejectPending(new Error(message));
      this.lastError = message;
      this.logger.warn?.(`[Remote Gateway] ${message}`);
      this._scheduleReconnect();
    });

    ws.on('error', (error) => {
      transportError = friendlyRelayConnectionError(error);
      this.lastError = transportError;
      this.emit('status', this.getStatus());
    });
  }

  _scheduleReconnect() {
    if (this.stopping || !this.relayUrl) return;
    this.reconnectAttempt += 1;
    const delay = Math.min(RECONNECT_MIN_MS * Math.pow(2, this.reconnectAttempt - 1), RECONNECT_MAX_MS);
    this._setState('reconnecting', this.lastError);
    this.reconnectTimer = setTimeout(() => this._connect(), delay);
    this.reconnectTimer.unref?.();
  }

  async _disconnect() {
    const ws = this.ws;
    this.ws = null;
    if (!ws) return;
    try { ws.close(1000, 'Remote client stopping'); } catch (_) {}
  }

  _send(message) {
    if (!this.ws || this.ws.readyState !== this.WebSocketImpl.OPEN) {
      throw new Error('Device relay is offline.');
    }
    this.ws.send(JSON.stringify(message));
  }

  claimPairingCode(code, timeoutMs = 120000) {
    const pairingCode = String(code || '').trim();
    if (!/^\d{8}$/.test(pairingCode)) {
      return Promise.reject(new Error('Pairing code must be 8 digits.'));
    }

    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        this.off('paired', onPaired);
        this.off('relay-error', onError);
      };
      const onPaired = (pairing) => {
        cleanup();
        resolve(pairing);
      };
      const onError = (message) => {
        cleanup();
        const error = new Error(message?.error || 'Pairing request was rejected.');
        error.code = message?.code || 'PAIRING_REJECTED';
        reject(error);
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error('Pairing request timed out.'));
      }, timeoutMs);
      timer.unref?.();

      this.once('paired', onPaired);
      this.once('relay-error', onError);
      try {
        this._send(this._signed('pairing.claim', {
          payload: { code: pairingCode },
        }));
      } catch (error) {
        cleanup();
        reject(error);
      }
    });
  }

  listGateways() {
    this._send(this._signed('gateway.list'));
  }

  command(gatewayId, action, deviceId, payload = {}, timeoutMs) {
    this.protocol.assertReadOnlyRemoteAction(action);
    if (action.startsWith('attendance.export.')) this._trustedOfficeKey(gatewayId);
    const effectiveTimeoutMs = timeoutMs ?? this.commandTimeoutMs(action);
    const requestId = crypto.randomUUID();
    const message = this._signed('command.request', {
      gatewayId,
      requestId,
      action,
      payload: { deviceId: Number(deviceId), payload },
    });

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error('Remote gateway command timed out.'));
      }, effectiveTimeoutMs);
      timer.unref?.();

      this.pending.set(requestId, {
        resolve,
        reject,
        timer,
        gatewayId: String(gatewayId || ''),
        action: String(action || ''),
        deviceId: Number(deviceId || 0),
      });
      try {
        this._send(message);
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(requestId);
        reject(error);
      }
    });
  }

  _handleMessage(raw) {
    let message;
    try { message = JSON.parse(String(raw)); } catch (_) { return; }

    if (message.type === 'client.ready') {
      this.gatewayListFresh = false;
      this.reconnectAttempt = 0;
      this._setState('connected');
      this.listGateways();
      return;
    }

    if (message.type === 'pairing.pending') {
      this.emit('pairing-pending', { gatewayId: message.gatewayId });
      return;
    }

    if (message.type === 'pairing.accepted') {
      this.emit('paired', {
        gatewayId: message.gatewayId,
        online: !!message.online,
      });
      this.listGateways();
      return;
    }

    if (message.type === 'gateway.list.result') {
      // This is an authoritative refresh, unlike incremental presence events.
      // It must arrive before staged office data can be imported after reconnect.
      if (!Array.isArray(message.gateways)) {
        this.gatewayListFresh = false;
        return;
      }
      const gateways = message.gateways.filter((item) =>
        item && /^inst_[A-Za-z0-9_-]{20,80}$/.test(String(item.gatewayId || ''))
      ).map((item) => ({ gatewayId: String(item.gatewayId), online: item.online === true }));
      this.gatewayCandidates = new Map(message.gateways
        .filter((item) => item && gateways.some((g) => g.gatewayId === item.gatewayId)
          && typeof item.publicKeyPem === 'string')
        .map((item) => [String(item.gatewayId), item.publicKeyPem]));
      this.gateways = gateways;
      this.gatewayListFresh = true;
      this.emit('gateway-authorizations-refreshed', gateways.map((item) => item.gatewayId));
      this.emit('gateways', this.gateways);
      this.emit('status', this.getStatus());
      return;
    }

    if (message.type === 'gateway.presence') {
      // Only the authoritative full grant list can introduce a gateway.
      if (!this.gatewayListFresh) return;
      const gatewayId = String(message.gatewayId || '');
      const existing = this.gateways.find((gateway) => gateway.gatewayId === gatewayId);
      if (!existing) return;
      existing.online = message.online === true;
      this.gateways = [...this.gateways];
      this.emit('gateways', this.gateways);
      this.emit('status', this.getStatus());
      return;
    }

    if (message.type === 'gateway.revoked') {
      const gatewayId = String(message.gatewayId || '');
      this.gatewayCandidates.delete(gatewayId);
      const revokedError = new Error('Office access was revoked.');
      revokedError.code = 'GATEWAY_ACCESS_REVOKED';
      for (const [requestId, pending] of this.pending) {
        if (pending.gatewayId !== gatewayId) continue;
        clearTimeout(pending.timer);
        this.pending.delete(requestId);
        pending.reject(revokedError);
      }
      this.gateways = this.gateways.filter((gateway) => gateway.gatewayId !== gatewayId);
      this.emit('gateway-revoked', { gatewayId });
      this.emit('gateways', this.gateways);
      this.emit('status', this.getStatus());
      return;
    }

    if (message.type === 'command.progress') {
      const requestId = String(message.requestId || '');
      const pending = this.pending.get(requestId);
      if (!pending) return;
      this.emit('command-progress', {
        requestId,
        gatewayId: pending.gatewayId,
        action: pending.action,
        deviceId: pending.deviceId,
        progress: message.progress || {},
      });
      return;
    }

    if (message.type === 'command.result') {
      const pending = this.pending.get(String(message.requestId || ''));
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(String(message.requestId));
      try {
        // Relay-generated failures (offline, access revoked, timeout) do not
        // have office signatures; they can fail safely but never fake success.
        if (message.ok && pending.action.startsWith('attendance.export.')) {
          this._verifyOfficeResult(message, pending);
        }
        if (message.ok) pending.resolve(message.result);
        else {
          const error = new Error(message.error || 'Remote device command failed.');
          error.code = message.code || 'REMOTE_COMMAND_FAILED';
          pending.reject(error);
        }
      } catch (error) {
        pending.reject(error);
      }
      return;
    }

    if (message.type === 'error') {
      this.emit('relay-error', message);
    }
  }

  _rejectPending(error) {
    for (const [requestId, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.pending.delete(requestId);
    }
  }
}

module.exports = { RemoteGatewayClient };
