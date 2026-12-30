const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const protocol = require('../../shared/gatewayProtocol');
const { RemoteGatewayClient } = require('../src/gateway/remoteClient');

class FakeWebSocket extends EventEmitter {
  static OPEN = 1;
  static instances = [];

  constructor(_url, options) {
    super();
    this.readyState = FakeWebSocket.OPEN;
    this.sent = [];
    this.options = options;
    FakeWebSocket.instances.push(this);
  }

  send(raw) {
    this.sent.push(JSON.parse(String(raw)));
  }

  open() {
    this.emit('open');
  }

  close() {
    this.readyState = 3;
  }

  receive(message) {
    this.emit('message', JSON.stringify(message));
  }
}

function identityStore() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return {
    publicIdentity() {
      return {
        installationId: 'inst_' + 'c'.repeat(24),
        publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }),
      };
    },
    privateKeyPem() {
      return privateKey.export({ type: 'pkcs8', format: 'pem' });
    },
  };
}

test('remote client applies the action-specific deadline while awaiting a relay result', async () => {
  let timedAction = null;
  const client = new RemoteGatewayClient({
    WebSocketImpl: FakeWebSocket,
    identityStore: identityStore(),
    protocol,
    logger: { warn() {} },
    commandTimeoutMs(action) {
      timedAction = action;
      return 20;
    },
  });
  client.ws = new FakeWebSocket();

  try {
    const command = client.command(
      'inst_' + 'g'.repeat(24),
      'attendance.pull',
      1
    );
    const testDeadline = new Promise((_, reject) => {
      setTimeout(() => reject(new Error('Client did not apply the action-specific deadline.')), 250);
    });

    await assert.rejects(
      Promise.race([command, testDeadline]),
      /remote gateway command timed out/i
    );
    assert.equal(timedAction, 'attendance.pull');
    assert.equal(client.ws.sent[0].action, 'attendance.pull');
  } finally {
    await client.stop();
  }
});

test('remote client emits progress correlated to the pending command', async () => {
  FakeWebSocket.instances = [];
  const client = new RemoteGatewayClient({
    WebSocketImpl: FakeWebSocket,
    identityStore: identityStore(),
    protocol,
    logger: { warn() {} },
  });
  let command;

  try {
    client.configure({ relayUrl: 'wss://relay.example.com' });
    await client.start();
    const socket = FakeWebSocket.instances[0];
    socket.open();
    socket.receive({ type: 'client.ready', clientId: 'inst_' + 'c'.repeat(24) });

    const progressEvent = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for remote progress.')), 250);
      client.once('command-progress', (value) => {
        clearTimeout(timer);
        resolve(value);
      });
    });

    const gatewayId = 'inst_' + 'g'.repeat(24);
    command = client.command(gatewayId, 'attendance.pull', 7, {}, 1000);
    const request = socket.sent.find((message) => message.type === 'command.request');
    socket.receive({
      type: 'command.progress',
      requestId: request.requestId,
      gatewayId,
      action: 'attendance.pull',
      progress: { stage: 'processing', processed: 50, total: 100 },
    });

    assert.deepEqual(await progressEvent, {
      requestId: request.requestId,
      gatewayId,
      action: 'attendance.pull',
      deviceId: 7,
      progress: { stage: 'processing', processed: 50, total: 100 },
    });

    socket.receive({
      type: 'command.result',
      requestId: request.requestId,
      ok: true,
      result: { success: true },
    });
    await command;
  } finally {
    await client.stop();
    await command?.catch(() => {});
  }
});

test('remote client reports the real initial transport failure instead of a generic close', async () => {
  FakeWebSocket.instances = [];
  const client = new RemoteGatewayClient({
    WebSocketImpl: FakeWebSocket,
    identityStore: identityStore(),
    protocol,
    logger: { warn() {} },
  });

  try {
    client.configure({ relayUrl: 'wss://office.example-tailnet.ts.net/ams-relay' });
    await client.start();
    const connected = client.waitUntilConnected(250);
    const socket = FakeWebSocket.instances[0];
    const transportError = Object.assign(new Error('getaddrinfo ENOTFOUND office.example-tailnet.ts.net'), {
      code: 'ENOTFOUND',
    });
    socket.emit('error', transportError);
    socket.emit('close', 1006, Buffer.alloc(0));

    await assert.rejects(connected, /office sharing address.*internet connections/i);
    assert.match(client.getStatus().last_error, /office sharing address.*internet connections/i);
    assert.doesNotMatch(client.getStatus().last_error, /^Relay connection closed\.$/);
  } finally {
    await client.stop();
  }
});

test('revoked office gateway immediately rejects its pending remote commands without affecting other offices', async () => {
  FakeWebSocket.instances = [];
  const client = new RemoteGatewayClient({
    WebSocketImpl: FakeWebSocket,
    identityStore: identityStore(),
    protocol,
    logger: { warn() {} },
  });
  const gatewayId = 'inst_' + 'g'.repeat(24);
  const otherGatewayId = 'inst_' + 'h'.repeat(24);
  let revokedEvent = null;
  client.once('gateway-revoked', (event) => { revokedEvent = event; });
  let revokedCommand;
  let otherCommand;

  try {
    // Start through the actual transport lifecycle so the socket's 'message'
    // listener is installed. Directly assigning client.ws skips that listener.
    client.configure({ relayUrl: 'wss://relay.example.com' });
    await client.start();
    const socket = FakeWebSocket.instances[0];
    socket.open();
    socket.receive({ type: 'client.ready', clientId: 'inst_' + 'c'.repeat(24) });
    socket.receive({
      type: 'gateway.list.result',
      gateways: [{ gatewayId, online: true }, { gatewayId: otherGatewayId, online: true }],
    });

    revokedCommand = client.command(gatewayId, 'device.status', 7, {}, 5000);
    otherCommand = client.command(otherGatewayId, 'device.status', 7, {}, 5000);
    assert.equal(client.pending.size, 2);

    const otherRequest = socket.sent.find((message) =>
      message.type === 'command.request' && message.gatewayId === otherGatewayId);
    assert.ok(otherRequest, 'The other office command should be pending');

    socket.receive({ type: 'gateway.revoked', gatewayId });

    await assert.rejects(revokedCommand, (error) =>
      error.code === 'GATEWAY_ACCESS_REVOKED' && /revoked/i.test(error.message));
    assert.deepEqual(revokedEvent, { gatewayId });
    assert.equal(client.pending.size, 1);
    assert.deepEqual(client.gateways, [{ gatewayId: otherGatewayId, online: true }]);

    socket.receive({
      type: 'command.result',
      requestId: otherRequest.requestId,
      ok: true,
      result: { status: 'online' },
    });
    assert.deepEqual(await otherCommand, { status: 'online' });
    assert.equal(client.pending.size, 0);
  } finally {
    await client.stop();
    await revokedCommand?.catch(() => {});
    await otherCommand?.catch(() => {});
  }
});

test('reconnection waits for a fresh grant list and ignores old-socket or presence-only grants', async () => {
  FakeWebSocket.instances = [];
  const client = new RemoteGatewayClient({
    WebSocketImpl: FakeWebSocket, identityStore: identityStore(),
    protocol, logger: { warn() {} },
  });
  const gatewayId = 'inst_' + 'g'.repeat(24);
  const grants = [];
  client.on('gateway-authorizations-refreshed', (ids) => grants.push(ids));
  try {
    client.configure({ relayUrl: 'wss://relay.example.com' });
    await client.start();
    const oldSocket = FakeWebSocket.instances[0];
    oldSocket.open();
    oldSocket.receive({ type: 'client.ready', clientId: 'inst_' + 'c'.repeat(24) });
    assert.equal(client.getStatus().authorizations_fresh, false);
    oldSocket.receive({
      type: 'gateway.list.result', gateways: [{ gatewayId, online: true }],
    });
    assert.equal(client.getStatus().authorizations_fresh, true);
    assert.deepEqual(grants, [[gatewayId]]);

    // The office revokes access while this computer is disconnected.
    oldSocket.emit('close', 1006, Buffer.alloc(0));
    assert.equal(client.getStatus().authorizations_fresh, false);
    // A late frame on the disconnected socket must not restore access.
    oldSocket.receive({
      type: 'gateway.list.result', gateways: [{ gatewayId, online: true }],
    });
    assert.equal(client.getStatus().authorizations_fresh, false);

    clearTimeout(client.reconnectTimer);
    client._connect();
    const newSocket = FakeWebSocket.instances[1];
    newSocket.open();
    newSocket.receive({ type: 'client.ready', clientId: 'inst_' + 'c'.repeat(24) });
    // An unsolicited presence event is not proof of renewed authorization.
    newSocket.receive({ type: 'gateway.presence', gatewayId, online: true });
    assert.equal(client.getStatus().authorizations_fresh, false);
    newSocket.receive({ type: 'gateway.list.result', gateways: [] });
    assert.equal(client.getStatus().authorizations_fresh, true);
    assert.deepEqual(client.getStatus().gateways, []);
    assert.deepEqual(grants, [[gatewayId], []]);
    newSocket.receive({ type: 'gateway.presence', gatewayId, online: true });
    assert.deepEqual(client.getStatus().gateways, []);
  } finally {
    await client.stop();
  }
});
