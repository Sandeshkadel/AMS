const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const protocol = require('../../shared/gatewayProtocol');
const { GatewayManager } = require('../src/gateway/gatewayManager');

class FakeWebSocket extends EventEmitter {
  static OPEN = 1;
  static instances = [];

  constructor() {
    super();
    this.readyState = 0;
    this.sent = [];
    FakeWebSocket.instances.push(this);
  }

  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.emit('open');
  }

  receive(message) {
    this.emit('message', JSON.stringify(message));
  }

  send(raw) {
    this.sent.push(JSON.parse(String(raw)));
  }

  close() {
    this.readyState = 3;
  }
}

function identityStore() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const installationId = 'inst_' + 'g'.repeat(24);
  return {
    publicIdentity() {
      return {
        installationId,
        publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }),
      };
    },
    privateKeyPem() {
      return privateKey.export({ type: 'pkcs8', format: 'pem' });
    },
  };
}

function waitFor(predicate, timeoutMs = 500) {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const poll = () => {
      const result = predicate();
      if (result) return resolve(result);
      if (Date.now() - startedAt >= timeoutMs) {
        return reject(new Error('Timed out waiting for Gateway output.'));
      }
      setTimeout(poll, 5);
    };
    poll();
  });
}

test('office Gateway forwards executor progress before the final command response', async () => {
  FakeWebSocket.instances = [];
  const manager = new GatewayManager({
    WebSocketImpl: FakeWebSocket,
    identityStore: identityStore(),
    protocol,
    logger: { warn() {} },
    async executor({ onProgress }) {
      onProgress({ stage: 'reading', fetched: 40, total: 100 });
      return { success: true };
    },
  });
  manager.configure({ gateway_enabled: true, relay_url: 'wss://relay.example.com' });

  try {
    await manager.start();
    const socket = FakeWebSocket.instances[0];
    socket.open();
    socket.receive({ type: 'gateway.ready' });
    socket.receive({
      type: 'command.forward',
      requestId: 'request-1',
      clientId: 'inst_' + 'c'.repeat(24),
      action: 'attendance.pull',
      deviceId: 1,
      payload: {},
    });

    await waitFor(() => socket.sent.find((message) => message.type === 'command.response'));
    const progress = socket.sent.find((message) => message.type === 'command.progress');
    const response = socket.sent.find((message) => message.type === 'command.response');

    assert.ok(progress);
    assert.equal(progress.requestId, 'request-1');
    assert.equal(progress.action, 'attendance.pull');
    assert.deepEqual(progress.payload, { stage: 'reading', fetched: 40, total: 100 });
    assert.equal(response.payload.ok, true);
  } finally {
    await manager.stop();
  }
});

test('office gateway serializes each physical device even after a relay request times out', async () => {
  FakeWebSocket.instances = [];
  let releaseFirst;
  let executions = 0;
  const firstFinished = new Promise((resolve) => { releaseFirst = resolve; });
  const manager = new GatewayManager({
    WebSocketImpl: FakeWebSocket, identityStore: identityStore(), protocol,
    logger: { warn() {} },
    async executor() {
      executions++;
      if (executions === 1) await firstFinished;
      return { success: true };
    },
  });
  manager.configure({ gateway_enabled: true, relay_url: 'wss://relay.example.com' });
  try {
    await manager.start();
    const socket = FakeWebSocket.instances[0];
    socket.open();
    socket.receive({ type: 'gateway.ready' });
    const forward = (requestId, deviceId, action = 'attendance.pull') => {
      socket.receive({ type: 'command.forward', requestId, clientId: 'inst_' + 'c'.repeat(24), action, deviceId, payload: {} });
    };
    forward('first', 7);
    await waitFor(() => manager.activeDeviceCommands.has(7));
    // Simulate a relay timing out; the real executor is still running.
    forward('overlap', 7);
    const busy = await waitFor(() => socket.sent.find((m) => m.type === 'command.response' && m.requestId === 'overlap'));
    assert.equal(busy.payload.code, 'REMOTE_DEVICE_BUSY');
    assert.equal(executions, 1);
    forward('independent', 8);
    const independent = await waitFor(() => socket.sent.find((m) => m.type === 'command.response' && m.requestId === 'independent'));
    assert.equal(independent.payload.ok, true);
    releaseFirst();
    const first = await waitFor(() => socket.sent.find((m) => m.type === 'command.response' && m.requestId === 'first'));
    assert.equal(first.payload.ok, true);
    assert.equal(manager.activeDeviceCommands.size, 0);
    forward('after', 7);
    const after = await waitFor(() => socket.sent.find((m) => m.type === 'command.response' && m.requestId === 'after'));
    assert.equal(after.payload.ok, true);
    assert.equal(executions, 3);
  } finally {
    releaseFirst();
    await manager.stop();
  }
});

test('gateway refuses unsafe commands and oversized results with structured responses', async () => {
  FakeWebSocket.instances = [];
  let executions = 0;
  const manager = new GatewayManager({
    WebSocketImpl: FakeWebSocket, identityStore: identityStore(), protocol,
    logger: { warn() {} },
    async executor() {
      executions++;
      return { users: ['z'.repeat(70 * 1024)] };
    },
  });
  manager.configure({ gateway_enabled: true, relay_url: 'wss://relay.example.com' });
  try {
    await manager.start();
    const socket = FakeWebSocket.instances[0];
    socket.open();
    socket.receive({ type: 'gateway.ready' });
    socket.receive({ type: 'command.forward', requestId: 'forbidden', action: 'users.sync', deviceId: 1, payload: {} });
    const forbidden = await waitFor(() => socket.sent.find((m) => m.type === 'command.response' && m.requestId === 'forbidden'));
    assert.equal(forbidden.payload.code, 'REMOTE_ACTION_FORBIDDEN');
    socket.receive({ type: 'command.forward', requestId: 'invalid', action: 'device.info', deviceId: -1, payload: {} });
    const invalid = await waitFor(() => socket.sent.find((m) => m.type === 'command.response' && m.requestId === 'invalid'));
    assert.equal(invalid.payload.code, 'INVALID_DEVICE_ID');
    socket.receive({ type: 'command.forward', requestId: 'large', action: 'users.list', deviceId: 1, payload: {} });
    const large = await waitFor(() => socket.sent.find((m) => m.type === 'command.response' && m.requestId === 'large'));
    assert.equal(large.payload.code, 'REMOTE_RESULT_TOO_LARGE');
    assert.equal(executions, 1);
    assert.equal(manager.activeDeviceCommands.size, 0);
  } finally {
    await manager.stop();
  }
});

test('gateway drops oversized progress without interrupting the final command response', async () => {
  FakeWebSocket.instances = [];
  const manager = new GatewayManager({
    WebSocketImpl: FakeWebSocket, identityStore: identityStore(), protocol,
    logger: { warn() {} },
    async executor({ onProgress }) {
      onProgress({ stage: 'reading', data: 'x'.repeat(20 * 1024) });
      onProgress({ stage: 'complete', processed: 1 });
      return { success: true };
    },
  });
  manager.configure({ gateway_enabled: true, relay_url: 'wss://relay.example.com' });
  try {
    await manager.start();
    const socket = FakeWebSocket.instances[0];
    socket.open();
    socket.receive({ type: 'gateway.ready' });
    socket.receive({ type: 'command.forward', requestId: 'bounded-progress', action: 'attendance.pull', deviceId: 4, payload: {} });
    const response = await waitFor(() => socket.sent.find((m) => m.type === 'command.response' && m.requestId === 'bounded-progress'));
    assert.equal(response.payload.ok, true);
    const updates = socket.sent.filter((m) => m.type === 'command.progress' && m.requestId === 'bounded-progress');
    assert.equal(updates.length, 1);
    assert.equal(updates[0].payload.stage, 'complete');
  } finally {
    await manager.stop();
  }
});

test('office reconnect clears approvals and codes belonging to the closed socket', async () => {
  FakeWebSocket.instances = [];
  const manager = new GatewayManager({
    WebSocketImpl: FakeWebSocket, identityStore: identityStore(), protocol,
    logger: { warn() {} }, async executor() { return {}; },
  });
  manager.configure({ gateway_enabled: true, relay_url: 'wss://relay.example.com' });
  try {
    await manager.start();
    const socket = FakeWebSocket.instances[0];
    socket.open();
    socket.receive({ type: 'gateway.ready' });
    socket.receive({ type: 'pairing.approval-request', clientId: 'inst_' + 'c'.repeat(24) });
    socket.receive({ type: 'pairing.code', code: '12345678', expiresAt: new Date().toISOString() });
    await waitFor(() => manager.getStatus().pending_pairings.length === 1);
    assert.ok(manager.getStatus().pairing);
    socket.emit('close');
    assert.equal(manager.getStatus().pending_pairings.length, 0);
    assert.equal(manager.getStatus().pairing, null);
  } finally {
    await manager.stop();
  }
});
