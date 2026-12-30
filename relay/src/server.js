const crypto = require('node:crypto');
const http = require('node:http');
const path = require('node:path');
const { WebSocketServer, WebSocket } = require('ws');
const { RelayStore } = require('./store');
const protocol = require('./protocol');

const PAIRING_TTL_MS = 10 * 60 * 1000;
const MAX_PAIRING_FAILURES = 5;
const MAX_ACTIVE_PAIRING_CODES = 3;
const MAX_GLOBAL_PAIRING_FAILURES = 40;
const MAX_PENDING_PAIRINGS = 10;
const MAX_INFLIGHT_COMMANDS = 8;
const MAX_WS_MESSAGE_BYTES = 64 * 1024;
const MAX_HOSTED_CONNECTIONS = 64;
const HOSTED_HELLO_TIMEOUT_MS = 10000;

class RelayServer {
  constructor({
    host = '127.0.0.1',
    port = 8787,
    storePath = path.resolve(__dirname, '../data/relay-store.json'),
    logger = console,
    commandTimeoutMs = protocol.remoteCommandTimeoutMs,
    approvedGatewayIdentity = null,
  } = {}) {
    this.host = host;
    this.port = Number(port);
    this.store = new RelayStore(storePath);
    this.requirePreProvisionedGateway = approvedGatewayIdentity !== null;
    if (approvedGatewayIdentity) {
      const { installationId, publicKeyPem } = approvedGatewayIdentity;
      if (!installationId || !publicKeyPem) throw new Error('Approved office gateway identity is incomplete.');
      const registered = Object.keys(this.store.state.gateways);
      if (registered.some((id) => id !== installationId)) {
        throw new Error('Relay is already provisioned for a different office gateway.');
      }
      this.store.registerIdentity('gateway', installationId, publicKeyPem);
    }
    this.logger = logger;
    this.commandTimeoutMs = commandTimeoutMs;
    this.httpServer = null;
    this.wss = null;
    this.gateways = new Map();
    this.clients = new Map();
    this.pairingCodes = new Map();
    this.pendingCommands = new Map();
    this.replayNonces = new Map();
    this.pairingFailures = new Map();
    this.pendingPairings = new Map();
    this.globalPairingFailures = [];
  }

  async start() {
    if (this.wss) return this.address();
    this.httpServer = http.createServer((request, response) => {
      this._handleHttpRequest(request, response);
    });
    this.wss = new WebSocketServer({ server: this.httpServer, maxPayload: MAX_WS_MESSAGE_BYTES });
    this.wss.on('connection', (ws) => this._handleConnection(ws));
    this.wss.on('error', (error) => {
      this.logger.error?.('[Relay] WebSocket server error:', error.message);
    });
    try {
      await new Promise((resolve, reject) => {
        this.httpServer.once('listening', resolve);
        this.httpServer.once('error', reject);
        this.httpServer.listen(this.port, this.host);
      });
    } catch (error) {
      this.httpServer = null;
      this.wss = null;
      throw error;
    }
    return this.address();
  }

  address() {
    const value = this.httpServer?.address?.();
    if (!value || typeof value === 'string') return value;
    return { host: value.address, port: value.port };
  }

  _handleHttpRequest(request, response) {
    const pathname = String(request.url || '').split('?', 1)[0];
    if ((request.method === 'GET' || request.method === 'HEAD') && pathname === '/health') {
      const body = JSON.stringify({ status: 'ok', service: 'ams-device-relay' });
      response.writeHead(200, {
        'Cache-Control': 'no-store',
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
      });
      response.end(request.method === 'HEAD' ? undefined : body);
      return;
    }
    response.writeHead(404, {
      'Cache-Control': 'no-store',
      'Content-Type': 'text/plain; charset=utf-8',
    });
    response.end('Not Found');
  }

  _send(ws, message) {
    if (ws?.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(message));
    return true;
  }

  _close(ws, code, reason) {
    try { ws.close(code, reason); } catch (_) {}
  }

  _handleConnection(ws) {
    if (this.requirePreProvisionedGateway && this.wss.clients.size > MAX_HOSTED_CONNECTIONS) {
      this._close(ws, 1013, 'Relay connection capacity reached');
      return;
    }
    const context = {
      role: null,
      id: null,
    };
    const helloTimer = this.requirePreProvisionedGateway
      ? setTimeout(() => {
          if (!context.role) this._close(ws, 1008, 'Installation authentication timed out');
        }, HOSTED_HELLO_TIMEOUT_MS)
      : null;
    helloTimer?.unref?.();

    ws.on('message', (raw) => {
      let message;
      try {
        message = JSON.parse(String(raw));
      } catch (_) {
        this._send(ws, {
          type: 'error',
          code: 'RELAY_MESSAGE_REJECTED',
          error: 'Relay message must be valid JSON.',
        });
        return;
      }

      this._handleMessage(ws, context, message).catch((error) => {
        this.logger.warn?.('[Relay] Message rejected:', error.message);
        const requestId = message.type === 'command.request'
          ? String(message.requestId || '')
          : '';
        this._send(ws, requestId
          ? {
              type: 'command.result',
              requestId,
              ok: false,
              code: error.code || 'RELAY_MESSAGE_REJECTED',
              error: error.message || 'Relay request rejected.',
            }
          : {
              type: 'error',
              code: error.code || 'RELAY_MESSAGE_REJECTED',
              error: error.message || 'Relay request rejected.',
            });
      });
    });

    ws.on('close', () => {
      if (helloTimer) clearTimeout(helloTimer);
      if (context.role === 'gateway' && this.gateways.get(context.id) === ws) {
        this.gateways.delete(context.id);
        for (const [clientId, pending] of this.pendingPairings) {
          if (pending.gatewayId === context.id) {
            this.pendingPairings.delete(clientId);
            this._send(pending.clientSocket, { type: 'error', code: 'PAIRING_GATEWAY_OFFLINE', error: 'The office computer disconnected before approving the request.' });
          }
        }
        for (const [code, pairing] of this.pairingCodes) {
          if (pairing.gatewayId === context.id) this.pairingCodes.delete(code);
        }
        this._notifyGatewayPresence(context.id, false);
      }
      if (context.role === 'client' && this.clients.get(context.id) === ws) {
        this.clients.delete(context.id);
        this.pendingPairings.delete(context.id);
      }
      for (const [requestId, pending] of this.pendingCommands) {
        if (pending.gatewaySocket === ws || pending.clientSocket === ws) {
          clearTimeout(pending.timer);
          this.pendingCommands.delete(requestId);
          if (pending.clientSocket !== ws) {
            this._send(pending.clientSocket, {
              type: 'command.result',
              requestId,
              ok: false,
              error: 'Remote connection closed before the command completed.',
              code: 'REMOTE_CONNECTION_CLOSED',
            });
          }
        }
      }
    });
  }

  _checkReplay(actorId, nonce, timestamp) {
    const now = Date.now();
    const bucket = this.replayNonces.get(actorId) || new Map();
    for (const [key, seenAt] of bucket) {
      if (now - seenAt > protocol.DEFAULT_MAX_AGE_MS) bucket.delete(key);
    }
    if (bucket.has(nonce)) {
      const error = new Error('Signed message nonce was already used.');
      error.code = 'REPLAY_DETECTED';
      throw error;
    }
    bucket.set(nonce, Number(timestamp));
    this.replayNonces.set(actorId, bucket);
  }

  _verifySignedMessage(role, id, message, publicKeyOverride = null) {
    protocol.assertFreshEnvelope(message);
    const publicKey = publicKeyOverride || this.store.publicKey(role, id);
    if (!publicKey || !protocol.verifyEnvelope(publicKey, message, message.signature)) {
      const error = new Error('Signed relay message could not be verified.');
      error.code = 'INVALID_SIGNATURE';
      throw error;
    }
    this._checkReplay(id, String(message.nonce), Number(message.timestamp));
  }

  async _handleHello(ws, context, message, role) {
    const expectedType = role + '.hello';
    if (message.type !== expectedType) return false;

    const actorId = String(message.actorId || '');
    const publicKey = String(message.payload?.publicKey || '');
    if (!/^inst_[A-Za-z0-9_-]{20,80}$/.test(actorId) || !publicKey.includes('BEGIN PUBLIC KEY')) {
      throw new Error('Invalid installation identity.');
    }

    this._verifySignedMessage(role, actorId, message, publicKey);
    // A publicly reachable socket must never be able to claim a new office owner.
    // The single office gateway is bootstrapped through the loopback-only relay.
    if (role === 'gateway' && !this.store.publicKey('gateway', actorId)) {
      if (this.requirePreProvisionedGateway) {
        const error = new Error('Office gateway identity has not been approved locally.');
        error.code = 'GATEWAY_IDENTITY_NOT_APPROVED';
        throw error;
      }
      const existingGateways = Object.keys(this.store.state.gateways);
      if (existingGateways.length > 0) {
        const error = new Error('A different office gateway is already registered.');
        error.code = 'GATEWAY_IDENTITY_NOT_APPROVED';
        throw error;
      }
      if (ws._socket?.remoteAddress && !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(ws._socket.remoteAddress)) {
        const error = new Error('Office gateway enrollment must originate from this computer.');
        error.code = 'GATEWAY_LOCAL_ENROLLMENT_REQUIRED';
        throw error;
      }
    }
    const registeredKey = this.store.publicKey(role, actorId);
    if (registeredKey && registeredKey !== publicKey) {
      throw Object.assign(new Error('Installation public key does not match the registered key.'),
        { code: 'IDENTITY_KEY_MISMATCH' });
    }
    // Unapproved internet clients must not fill the durable identity store:
    // hold their verified key only on this socket until office approval.
    if (role === 'gateway' || !this.requirePreProvisionedGateway) {
      this.store.registerIdentity(role, actorId, publicKey);
    }
    context.role = role;
    context.id = actorId;
    context.publicKey = publicKey;

    if (role === 'gateway') {
      const previous = this.gateways.get(actorId);
      if (previous && previous !== ws) this._close(previous, 4001, 'Gateway connection replaced');
      this.gateways.set(actorId, ws);
      this._notifyGatewayPresence(actorId, true);
      this._send(ws, { type: 'gateway.ready', gatewayId: actorId });
    } else {
      const previous = this.clients.get(actorId);
      if (previous && previous !== ws) this._close(previous, 4001, 'Client connection replaced');
      this.clients.set(actorId, ws);
      this._send(ws, { type: 'client.ready', clientId: actorId });
    }
    return true;
  }

  _requireAuthenticated(context) {
    if (!context.role || !context.id) {
      const error = new Error('Relay connection is not authenticated.');
      error.code = 'RELAY_AUTH_REQUIRED';
      throw error;
    }
  }

  _verifyContextMessage(context, message) {
    this._requireAuthenticated(context);
    if (String(message.actorId || '') !== context.id) {
      const error = new Error('Signed message actor does not match the connection identity.');
      error.code = 'ACTOR_MISMATCH';
      throw error;
    }
    this._verifySignedMessage(context.role, context.id, message, context.publicKey);
  }

  _recordPairingFailure(clientId) {
    const now = Date.now();
    this.globalPairingFailures = this.globalPairingFailures.filter((time) => now - time < PAIRING_TTL_MS);
    this.globalPairingFailures.push(now);
    const existing = this.pairingFailures.get(clientId) || [];
    const recent = existing.filter((timestamp) => now - timestamp < PAIRING_TTL_MS);
    recent.push(now);
    this.pairingFailures.set(clientId, recent);
    return recent.length;
  }

  _clearPairingFailures(clientId) {
    this.pairingFailures.delete(clientId);
  }

  _newPairingCode(gatewayId) {
    this._prunePairingCodes();
    let code;
    do {
      code = String(crypto.randomInt(10000000, 100000000));
    } while (this.pairingCodes.has(code));

    const expiresAt = Date.now() + PAIRING_TTL_MS;
    // Invalidate previous codes when the owner creates a new one.
    for (const [existingCode, entry] of this.pairingCodes) {
      if (entry.gatewayId === gatewayId) this.pairingCodes.delete(existingCode);
    }
    if (this.pairingCodes.size >= MAX_ACTIVE_PAIRING_CODES) {
      throw Object.assign(new Error('Too many active pairing invitations.'), { code: 'PAIRING_CAPACITY_REACHED' });
    }
    this.pairingCodes.set(code, { gatewayId, expiresAt });
    return { code, expiresAt };
  }

  _prunePairingCodes() {
    const now = Date.now();
    for (const [code, entry] of this.pairingCodes) {
      if (entry.expiresAt <= now) this.pairingCodes.delete(code);
    }
  }

  _notifyGatewayPresence(gatewayId, online) {
    for (const clientId of this.store.state.authorizations[gatewayId] || []) {
      const client = this.clients.get(clientId);
      this._send(client, {
        type: 'gateway.presence',
        gatewayId,
        online,
      });
    }
  }

  async _handleMessage(ws, context, message) {
    if (!context.role) {
      if (await this._handleHello(ws, context, message, 'gateway')) return;
      if (await this._handleHello(ws, context, message, 'client')) return;
      throw new Error('The first relay message must authenticate this installation.');
    }

    this._verifyContextMessage(context, message);

    if (message.type === 'pairing.create') {
      if (context.role !== 'gateway') throw new Error('Only a gateway can create a pairing code.');
      const pairing = this._newPairingCode(context.id);
      this._send(ws, {
        type: 'pairing.code',
        code: pairing.code,
        expiresAt: new Date(pairing.expiresAt).toISOString(),
      });
      return;
    }

    if (message.type === 'pairing.claim') {
      if (context.role !== 'client') throw new Error('Only a remote client can claim a pairing code.');
      this._prunePairingCodes();
      const code = String(message.payload?.code || '').trim();
      const recentGlobalFailures = this.globalPairingFailures.filter((time) => Date.now() - time < PAIRING_TTL_MS);
      this.globalPairingFailures = recentGlobalFailures;
      if (recentGlobalFailures.length >= MAX_GLOBAL_PAIRING_FAILURES) {
        throw Object.assign(new Error('Pairing temporarily unavailable due to too many failed attempts.'), { code: 'PAIRING_RATE_LIMITED' });
      }
      const pairing = this.pairingCodes.get(code);
      if (!pairing) {
        const failures = this._recordPairingFailure(context.id);
        if (failures >= MAX_PAIRING_FAILURES) {
          this._close(ws, 4008, 'Too many invalid pairing attempts');
        }
        const error = new Error('Pairing code is invalid or expired.');
        error.code = 'INVALID_PAIRING_CODE';
        throw error;
      }
      if (!this.gateways.has(pairing.gatewayId)) {
        const error = new Error('The office gateway is offline. Request a new pairing code when it reconnects.');
        error.code = 'GATEWAY_OFFLINE';
        throw error;
      }
      if (pairing.gatewayId === context.id) {
        const error = new Error('A Desktop cannot pair to its own Gateway identity.');
        error.code = 'SELF_PAIRING_NOT_ALLOWED';
        throw error;
      }
      this.pairingCodes.delete(code);
      this._clearPairingFailures(context.id);
      if (this.requirePreProvisionedGateway) {
        for (const [id, request] of this.pendingPairings) {
          if (request.expiresAt <= Date.now() || request.clientSocket.readyState !== WebSocket.OPEN) this.pendingPairings.delete(id);
        }
        if (!this.pendingPairings.has(context.id) && this.pendingPairings.size >= MAX_PENDING_PAIRINGS) {
          throw Object.assign(new Error('Too many computers are waiting for office approval.'), { code: 'PAIRING_APPROVAL_CAPACITY' });
        }
        this.pendingPairings.set(context.id, { gatewayId: pairing.gatewayId, clientSocket: ws, publicKey: context.publicKey, expiresAt: Date.now() + PAIRING_TTL_MS });
        this._send(this.gateways.get(pairing.gatewayId), { type: 'pairing.approval-request', clientId: context.id });
        this._send(ws, { type: 'pairing.pending', gatewayId: pairing.gatewayId });
        return;
      }
      this.store.authorize(pairing.gatewayId, context.id);
      this._send(this.gateways.get(pairing.gatewayId), {
        type: 'pairing.client-authorized',
        clientId: context.id,
        online: true,
      });
      this._send(ws, {
        type: 'pairing.accepted',
        gatewayId: pairing.gatewayId,
        online: this.gateways.has(pairing.gatewayId),
      });
      this._notifyGatewayPresence(pairing.gatewayId, this.gateways.has(pairing.gatewayId));
      return;
    }

    if (message.type === 'pairing.decision') {
      if (context.role !== 'gateway') throw new Error('Only the office gateway may approve pairing.');
      const clientId = String(message.payload?.clientId || '');
      const approved = message.payload?.approved === true;
      const pending = this.pendingPairings.get(clientId);
      if (!pending || pending.gatewayId !== context.id || pending.expiresAt < Date.now()) {
        throw Object.assign(new Error('Pairing request is missing or expired.'), { code: 'PAIRING_NOT_PENDING' });
      }
      this.pendingPairings.delete(clientId);
      if (!approved) {
        this._send(pending.clientSocket, { type: 'error', code: 'PAIRING_DECLINED', error: 'Office owner declined the pairing request.' });
        return;
      }
      if (pending.clientSocket.readyState !== WebSocket.OPEN || this.clients.get(clientId) !== pending.clientSocket) return;
      // Persist the previously authenticated remote identity only AFTER the
      // office owner approves it, then persist the authorization relationship.
      this.store.registerIdentity('client', clientId, pending.publicKey);
      this.store.authorize(context.id, clientId);
      this._send(ws, { type: 'pairing.client-authorized', clientId, online: true });
      this._send(pending.clientSocket, { type: 'pairing.accepted', gatewayId: context.id, online: true });
      this._notifyGatewayPresence(context.id, true);
      return;
    }

    if (message.type === 'gateway.clients') {
      if (context.role !== 'gateway') throw new Error('Only a Gateway can list its authorized clients.');
      const clients = this.store.clientsForGateway(context.id).map((clientId) => ({
        clientId,
        online: this.clients.has(clientId),
      }));
      this._send(ws, { type: 'gateway.clients.result', clients });
      return;
    }

    if (message.type === 'pairing.revoke') {
      if (context.role !== 'gateway') throw new Error('Only a Gateway can revoke a paired client.');
      const clientId = String(message.payload?.clientId || '');
      const revoked = this.store.revoke(context.id, clientId);
      this._send(ws, { type: 'pairing.revoked', clientId, revoked });
      if (revoked) {
        // Revocation terminates any queued responses to this client immediately.
        // The office executor may continue to finish safely, but its results
        // are no longer delivered to a revoked installation.
        for (const [requestId, pending] of this.pendingCommands) {
          if (pending.gatewayId !== context.id || pending.clientId !== clientId) continue;
          clearTimeout(pending.timer);
          this.pendingCommands.delete(requestId);
          this._send(pending.clientSocket, {
            type: 'command.result',
            requestId,
            ok: false,
            code: 'GATEWAY_ACCESS_REVOKED',
            error: 'Office access was revoked before this command finished.',
          });
        }
        this._send(this.clients.get(clientId), {
          type: 'gateway.revoked',
          gatewayId: context.id,
        });
      }
      return;
    }

    if (message.type === 'gateway.list') {
      if (context.role !== 'client') throw new Error('Only a remote client can list paired gateways.');
      const gateways = this.store.gatewaysForClient(context.id).map((gatewayId) => ({
        gatewayId,
        online: this.gateways.has(gatewayId),
        // Untrusted candidate only. Remote Desktop requires independent
        // office fingerprint confirmation before pinning this public key.
        publicKeyPem: this.store.publicKey('gateway', gatewayId),
      }));
      this._send(ws, { type: 'gateway.list.result', gateways });
      return;
    }

    if (message.type === 'command.request') {
      if (context.role !== 'client') throw new Error('Only a remote client can send a device command.');
      const gatewayId = String(message.gatewayId || '');
      const requestId = String(message.requestId || '');
      const action = protocol.assertReadOnlyRemoteAction(message.action);
      if (!requestId) throw new Error('Remote command request ID is required.');
      if (!this.store.isAuthorized(gatewayId, context.id)) {
        const error = new Error('This client is not authorized for that gateway.');
        error.code = 'GATEWAY_NOT_AUTHORIZED';
        throw error;
      }
      if (this.pendingCommands.has(requestId)) throw new Error('Remote command request ID is already in use.');
      const deviceId = Number(message.payload?.deviceId || 0);
      if (!Number.isSafeInteger(deviceId) || deviceId < 0) {
        throw Object.assign(new Error('Invalid biometric device identifier.'), { code: 'INVALID_DEVICE_ID' });
      }
      if (this.pendingCommands.size && [...this.pendingCommands.values()].some((pending) =>
        pending.gatewayId === gatewayId && pending.deviceId === deviceId
      )) {
        throw Object.assign(new Error('This device already has an active remote operation.'), { code: 'REMOTE_DEVICE_BUSY' });
      }
      if (this.pendingCommands.size >= MAX_INFLIGHT_COMMANDS) {
        throw Object.assign(new Error('Too many simultaneous device operations.'), { code: 'REMOTE_COMMAND_CAPACITY' });
      }

      const gatewaySocket = this.gateways.get(gatewayId);
      if (!gatewaySocket || gatewaySocket.readyState !== WebSocket.OPEN) {
        const error = new Error('The selected office gateway is offline.');
        error.code = 'GATEWAY_OFFLINE';
        throw error;
      }

      const commandTimeoutMs = this.commandTimeoutMs(action);
      const timer = setTimeout(() => {
        const pending = this.pendingCommands.get(requestId);
        if (!pending) return;
        this.pendingCommands.delete(requestId);
        this._send(pending.clientSocket, {
          type: 'command.result',
          requestId,
          ok: false,
          error: 'Remote device command timed out.',
          code: 'REMOTE_COMMAND_TIMEOUT',
        });
      }, commandTimeoutMs);
      timer.unref?.();

      this.pendingCommands.set(requestId, {
        clientSocket: ws,
        gatewaySocket,
        clientId: context.id,
        gatewayId,
        action,
        deviceId,
        timer,
      });

      this._send(gatewaySocket, {
        type: 'command.forward',
        requestId,
        clientId: context.id,
        action,
        deviceId,
        payload: message.payload?.payload || {},
      });
      return;
    }

    if (message.type === 'command.progress') {
      if (context.role !== 'gateway') throw new Error('Only a gateway can report device command progress.');
      const requestId = String(message.requestId || '');
      const pending = this.pendingCommands.get(requestId);
      if (!pending || pending.gatewayId !== context.id || pending.gatewaySocket !== ws) return;
      if (!this.store.isAuthorized(pending.gatewayId, pending.clientId)) {
        clearTimeout(pending.timer);
        this.pendingCommands.delete(requestId);
        return;
      }

      this._send(pending.clientSocket, {
        type: 'command.progress',
        requestId,
        gatewayId: pending.gatewayId,
        action: pending.action,
        progress: message.payload ?? null,
      });
      return;
    }

    if (message.type === 'command.response') {
      if (context.role !== 'gateway') throw new Error('Only a gateway can return a device command response.');
      const requestId = String(message.requestId || '');
      const pending = this.pendingCommands.get(requestId);
      if (!pending || pending.gatewayId !== context.id || pending.gatewaySocket !== ws) return;
      if (!this.store.isAuthorized(pending.gatewayId, pending.clientId)) {
        clearTimeout(pending.timer);
        this.pendingCommands.delete(requestId);
        return;
      }
      clearTimeout(pending.timer);
      this.pendingCommands.delete(requestId);

      const response = message.payload || {};
      this._send(pending.clientSocket, {
        type: 'command.result',
        requestId,
        ok: response.ok === true,
        result: response.result ?? null,
        error: response.error || null,
        code: response.code || null,
        // Preserve original signed gateway envelope. The relay cannot
        // rewrite its bytes without breaking Ed25519 verification.
        officeProof: message,
      });
      return;
    }

    throw new Error('Unsupported relay message type.');
  }

  async stop() {
    for (const pending of this.pendingCommands.values()) clearTimeout(pending.timer);
    this.pendingCommands.clear();
    this.pairingCodes.clear();
    this.pendingPairings.clear();
    this.pairingFailures.clear();
    this.globalPairingFailures = [];
    this.gateways.clear();
    this.clients.clear();

    const httpServer = this.httpServer;
    const wss = this.wss;
    this.httpServer = null;
    this.wss = null;
    if (!wss) return;
    for (const client of wss.clients) {
      try { client.close(1001, 'Relay shutting down'); } catch (_) {}
    }
    await new Promise((resolve) => wss.close(() => resolve()));
    if (httpServer?.listening) {
      await new Promise((resolve, reject) => {
        httpServer.close((error) => (error ? reject(error) : resolve()));
      });
    }
  }
}

if (require.main === module) {
  // This standalone relay is local-only. Cloudflare publishes it through
  // an outbound connector managed by the office AMS Desktop.
  const host = '127.0.0.1';
  if (process.env.HOST && !['127.0.0.1', 'localhost', '::1'].includes(process.env.HOST)) {
    console.error('The AMS relay cannot listen on a public network interface.');
    process.exitCode = 1;
  } else {
    const relay = new RelayServer({
      host, port: Number(process.env.PORT || 8787),
      storePath: process.env.AMS_RELAY_STORE || path.resolve(__dirname, '../data/relay-store.json'),
    });
    relay.start().then((address) => {
      console.log(`AMS local relay listening at ws://127.0.0.1:${address.port}`);
    }).catch((error) => {
      console.error('Local relay failed:', error.message);
      process.exitCode = 1;
    });
    const shutdown = () => relay.stop().finally(() => process.exit(0));
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  }
}

module.exports = { RelayServer };
