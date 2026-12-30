const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');
const { RelayServer } = require('../src/server');
const protocol = require('../src/protocol');

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ams-relay-test-'));
}

function keys() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return {
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
}

function openSocket(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

function nextMessage(ws, predicate, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMessage);
      reject(new Error('Timed out waiting for relay message.'));
    }, timeoutMs);

    const onMessage = (raw) => {
      let message;
      try { message = JSON.parse(String(raw)); } catch (_) { return; }
      if (!predicate(message)) return;
      clearTimeout(timer);
      ws.off('message', onMessage);
      resolve(message);
    };

    ws.on('message', onMessage);
  });
}

function signed(privateKeyPem, type, actorId, extra = {}) {
  return protocol.createSignedEnvelope({
    type,
    actorId,
    gatewayId: extra.gatewayId || '',
    requestId: extra.requestId || '',
    action: extra.action || '',
    payload: extra.payload ?? null,
    privateKeyPem,
  });
}

test('relay pairs installations, enforces allowlist, routes commands, and blocks replay', async () => {
  const root = tempRoot();
  const relay = new RelayServer({
    host: '127.0.0.1',
    port: 0,
    storePath: path.join(root, 'relay-store.json'),
    logger: { warn() {} },
  });
  let gatewaySocket;
  let clientSocket;

  try {
    const address = await relay.start();
    const url = `ws://127.0.0.1:${address.port}`;
    const gatewayId = 'inst_' + 'g'.repeat(24);
    const clientId = 'inst_' + 'c'.repeat(24);
    const gatewayKeys = keys();
    const clientKeys = keys();

    gatewaySocket = await openSocket(url);
    const gatewayReady = nextMessage(gatewaySocket, (message) => message.type === 'gateway.ready');
    gatewaySocket.send(JSON.stringify(signed(
      gatewayKeys.privateKeyPem,
      'gateway.hello',
      gatewayId,
      { payload: { publicKey: gatewayKeys.publicKeyPem } }
    )));
    assert.equal((await gatewayReady).gatewayId, gatewayId);

    clientSocket = await openSocket(url);
    const clientReady = nextMessage(clientSocket, (message) => message.type === 'client.ready');
    clientSocket.send(JSON.stringify(signed(
      clientKeys.privateKeyPem,
      'client.hello',
      clientId,
      { payload: { publicKey: clientKeys.publicKeyPem } }
    )));
    assert.equal((await clientReady).clientId, clientId);

    const pairingCodeMessage = nextMessage(gatewaySocket, (message) => message.type === 'pairing.code');
    gatewaySocket.send(JSON.stringify(signed(
      gatewayKeys.privateKeyPem,
      'pairing.create',
      gatewayId
    )));
    const pairing = await pairingCodeMessage;
    assert.match(pairing.code, /^\d{8}$/);

    const pairingAccepted = nextMessage(clientSocket, (message) => message.type === 'pairing.accepted');
    clientSocket.send(JSON.stringify(signed(
      clientKeys.privateKeyPem,
      'pairing.claim',
      clientId,
      { payload: { code: pairing.code } }
    )));
    const accepted = await pairingAccepted;
    assert.equal(accepted.gatewayId, gatewayId);
    assert.equal(relay.store.isAuthorized(gatewayId, clientId), true);

    const requestId = crypto.randomUUID();
    const forwarded = nextMessage(gatewaySocket, (message) => (
      message.type === 'command.forward' && message.requestId === requestId
    ));

    clientSocket.send(JSON.stringify(signed(
      clientKeys.privateKeyPem,
      'command.request',
      clientId,
      {
        gatewayId,
        requestId,
        action: 'devices.list',
        payload: { deviceId: 0, payload: {} },
      }
    )));

    const command = await forwarded;
    assert.equal(command.action, 'devices.list');
    assert.equal(command.clientId, clientId);

    const clientProgress = nextMessage(clientSocket, (message) => (
      message.type === 'command.progress' && message.requestId === requestId
    ), 500);
    gatewaySocket.send(JSON.stringify(signed(
      gatewayKeys.privateKeyPem,
      'command.progress',
      gatewayId,
      {
        requestId,
        action: 'devices.list',
        payload: { stage: 'reading', fetched: 25, total: 100 },
      }
    )));
    const progress = await clientProgress;
    assert.deepEqual(progress.progress, { stage: 'reading', fetched: 25, total: 100 });

    const clientResult = nextMessage(clientSocket, (message) => (
      message.type === 'command.result' && message.requestId === requestId
    ));
    gatewaySocket.send(JSON.stringify(signed(
      gatewayKeys.privateKeyPem,
      'command.response',
      gatewayId,
      {
        requestId,
        action: 'devices.list',
        payload: {
          ok: true,
          result: { devices: [{ id: 1, name: 'Office K40' }] },
        },
      }
    )));

    const result = await clientResult;
    assert.equal(result.ok, true);
    assert.deepEqual(result.result.devices, [{ id: 1, name: 'Office K40' }]);

    const revokedAtGateway = nextMessage(gatewaySocket, (message) => (
      message.type === 'pairing.revoked' && message.clientId === clientId
    ));
    const revokedAtClient = nextMessage(clientSocket, (message) => (
      message.type === 'gateway.revoked' && message.gatewayId === gatewayId
    ));
    gatewaySocket.send(JSON.stringify(signed(
      gatewayKeys.privateKeyPem,
      'pairing.revoke',
      gatewayId,
      { payload: { clientId } }
    )));
    assert.equal((await revokedAtGateway).revoked, true);
    await revokedAtClient;
    assert.equal(relay.store.isAuthorized(gatewayId, clientId), false);

    const unauthorizedRequestId = crypto.randomUUID();
    const unauthorizedAfterRevoke = nextMessage(clientSocket, (message) => (
      message.type === 'command.result'
      && message.requestId === unauthorizedRequestId
      && message.code === 'GATEWAY_NOT_AUTHORIZED'
    ));
    clientSocket.send(JSON.stringify(signed(
      clientKeys.privateKeyPem,
      'command.request',
      clientId,
      {
        gatewayId,
        requestId: unauthorizedRequestId,
        action: 'device.status',
        payload: { deviceId: 1, payload: {} },
      }
    )));
    await unauthorizedAfterRevoke;

    const rejectedActionRequestId = crypto.randomUUID();
    const rejectedAction = nextMessage(clientSocket, (message) => (
      message.type === 'command.result'
      && message.requestId === rejectedActionRequestId
      && message.code === 'REMOTE_ACTION_FORBIDDEN'
    ));
    clientSocket.send(JSON.stringify(signed(
      clientKeys.privateKeyPem,
      'command.request',
      clientId,
      {
        gatewayId,
        requestId: rejectedActionRequestId,
        action: 'os.exec',
        payload: { deviceId: 0, payload: { command: 'whoami' } },
      }
    )));
    await rejectedAction;

    const forbiddenSyncId = crypto.randomUUID();
    const forbiddenSync = nextMessage(clientSocket, (message) => (
      message.type === 'command.result'
      && message.requestId === forbiddenSyncId
      && message.code === 'REMOTE_ACTION_FORBIDDEN'
    ));
    clientSocket.send(JSON.stringify(signed(
      clientKeys.privateKeyPem,
      'command.request',
      clientId,
      {
        gatewayId,
        requestId: forbiddenSyncId,
        action: 'users.sync',
        payload: { deviceId: 1, payload: {} },
      }
    )));
    await forbiddenSync;

    const listMessage = signed(clientKeys.privateKeyPem, 'gateway.list', clientId);
    const firstList = nextMessage(clientSocket, (message) => message.type === 'gateway.list.result');
    clientSocket.send(JSON.stringify(listMessage));
    await firstList;

    const replayRejected = nextMessage(clientSocket, (message) => (
      message.type === 'error' && message.code === 'REPLAY_DETECTED'
    ));
    clientSocket.send(JSON.stringify(listMessage));
    await replayRejected;
  } finally {
    try { gatewaySocket?.close(); } catch (_) {}
    try { clientSocket?.close(); } catch (_) {}
    await relay.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('relay applies the action-specific deadline to forwarded commands', async () => {
  const root = tempRoot();
  let timedAction = null;
  const relay = new RelayServer({
    host: '127.0.0.1',
    port: 0,
    storePath: path.join(root, 'relay-store.json'),
    logger: { warn() {} },
    commandTimeoutMs(action) {
      timedAction = action;
      return 20;
    },
  });
  let gatewaySocket;
  let clientSocket;

  try {
    const address = await relay.start();
    const url = `ws://127.0.0.1:${address.port}`;
    const gatewayId = 'inst_' + 'g'.repeat(24);
    const clientId = 'inst_' + 'c'.repeat(24);
    const gatewayKeys = keys();
    const clientKeys = keys();

    gatewaySocket = await openSocket(url);
    const gatewayReady = nextMessage(gatewaySocket, (message) => message.type === 'gateway.ready');
    gatewaySocket.send(JSON.stringify(signed(
      gatewayKeys.privateKeyPem,
      'gateway.hello',
      gatewayId,
      { payload: { publicKey: gatewayKeys.publicKeyPem } }
    )));
    await gatewayReady;

    clientSocket = await openSocket(url);
    const clientReady = nextMessage(clientSocket, (message) => message.type === 'client.ready');
    clientSocket.send(JSON.stringify(signed(
      clientKeys.privateKeyPem,
      'client.hello',
      clientId,
      { payload: { publicKey: clientKeys.publicKeyPem } }
    )));
    await clientReady;
    relay.store.authorize(gatewayId, clientId);

    const requestId = crypto.randomUUID();
    const forwarded = nextMessage(gatewaySocket, (message) => (
      message.type === 'command.forward' && message.requestId === requestId
    ));
    const timedOut = nextMessage(clientSocket, (message) => (
      message.type === 'command.result'
      && message.requestId === requestId
      && message.code === 'REMOTE_COMMAND_TIMEOUT'
    ), 250);

    clientSocket.send(JSON.stringify(signed(
      clientKeys.privateKeyPem,
      'command.request',
      clientId,
      {
        gatewayId,
        requestId,
        action: 'attendance.pull',
        payload: { deviceId: 1, payload: {} },
      }
    )));

    await forwarded;
    await timedOut;
    assert.equal(timedAction, 'attendance.pull');
  } finally {
    try { gatewaySocket?.close(); } catch (_) {}
    try { clientSocket?.close(); } catch (_) {}
    await relay.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('revocation aborts in-flight office results even if the gateway finishes later', async () => {
  const root = tempRoot();
  const relay = new RelayServer({
    host: '127.0.0.1', port: 0,
    storePath: path.join(root, 'relay-store.json'),
    logger: { warn() {} },
  });
  let gatewaySocket;
  let clientSocket;
  try {
    const address = await relay.start();
    const url = `ws://127.0.0.1:${address.port}`;
    const gatewayId = 'inst_' + 'g'.repeat(24);
    const clientId = 'inst_' + 'c'.repeat(24);
    const gatewayKeys = keys();
    const clientKeys = keys();
    gatewaySocket = await openSocket(url);
    const gatewayReady = nextMessage(gatewaySocket, (message) => message.type === 'gateway.ready');
    gatewaySocket.send(JSON.stringify(signed(gatewayKeys.privateKeyPem,
      'gateway.hello', gatewayId, { payload: { publicKey: gatewayKeys.publicKeyPem } })));
    await gatewayReady;
    clientSocket = await openSocket(url);
    const clientReady = nextMessage(clientSocket, (message) => message.type === 'client.ready');
    clientSocket.send(JSON.stringify(signed(clientKeys.privateKeyPem,
      'client.hello', clientId, { payload: { publicKey: clientKeys.publicKeyPem } })));
    await clientReady;
    relay.store.authorize(gatewayId, clientId);

    const requestId = crypto.randomUUID();
    const forwarded = nextMessage(gatewaySocket,
      (message) => message.type === 'command.forward' && message.requestId === requestId);
    clientSocket.send(JSON.stringify(signed(clientKeys.privateKeyPem,
      'command.request', clientId, {
        gatewayId, requestId, action: 'attendance.export.page',
        payload: { deviceId: 7, payload: { snapshot_id: 'sample', page_index: 0 } },
      })));
    await forwarded;
    assert.equal(relay.pendingCommands.size, 1);

    const canceled = nextMessage(clientSocket,
      (message) => message.type === 'command.result'
        && message.requestId === requestId
        && message.code === 'GATEWAY_ACCESS_REVOKED');
    const revoked = nextMessage(gatewaySocket,
      (message) => message.type === 'pairing.revoked' && message.clientId === clientId);
    gatewaySocket.send(JSON.stringify(signed(gatewayKeys.privateKeyPem,
      'pairing.revoke', gatewayId, { payload: { clientId } })));
    assert.equal((await revoked).revoked, true);
    await canceled;
    assert.equal(relay.pendingCommands.size, 0);
    assert.equal(relay.store.isAuthorized(gatewayId, clientId), false);

    let lateForwarded = false;
    const countLate = (raw) => {
      const message = JSON.parse(String(raw));
      if (message.type === 'command.result' && message.requestId === requestId && message.ok) lateForwarded = true;
    };
    clientSocket.on('message', countLate);
    gatewaySocket.send(JSON.stringify(signed(gatewayKeys.privateKeyPem,
      'command.response', gatewayId, {
        requestId, action: 'attendance.export.page',
        payload: { ok: true, result: { shouldNotArrive: true } },
      })));
    await new Promise((resolve) => setTimeout(resolve, 35));
    clientSocket.off('message', countLate);
    assert.equal(lateForwarded, false);
  } finally {
    try { gatewaySocket?.close(); } catch (_) {}
    try { clientSocket?.close(); } catch (_) {}
    await relay.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('reconnected remote desktop receives fresh empty grants after revocation while offline', async () => {
  const root = tempRoot();
  const relay = new RelayServer({
    host: '127.0.0.1', port: 0, storePath: path.join(root, 'relay-store.json'),
    logger: { warn() {} },
  });
  let office;
  let firstClient;
  let reconnectedClient;
  try {
    const address = await relay.start();
    const url = `ws://127.0.0.1:${address.port}`;
    const gatewayId = 'inst_' + 'g'.repeat(24);
    const clientId = 'inst_' + 'c'.repeat(24);
    const gatewayKeys = keys();
    const clientKeys = keys();

    office = await openSocket(url);
    const officeReady = nextMessage(office, (message) => message.type === 'gateway.ready');
    office.send(JSON.stringify(signed(gatewayKeys.privateKeyPem, 'gateway.hello',
      gatewayId, { payload: { publicKey: gatewayKeys.publicKeyPem } })));
    await officeReady;

    firstClient = await openSocket(url);
    const firstReady = nextMessage(firstClient, (message) => message.type === 'client.ready');
    firstClient.send(JSON.stringify(signed(clientKeys.privateKeyPem, 'client.hello',
      clientId, { payload: { publicKey: clientKeys.publicKeyPem } })));
    await firstReady;
    relay.store.authorize(gatewayId, clientId);

    const firstList = nextMessage(firstClient,
      (message) => message.type === 'gateway.list.result');
    firstClient.send(JSON.stringify(signed(clientKeys.privateKeyPem, 'gateway.list', clientId)));
    const authorizedOffices = (await firstList).gateways;
    assert.equal(authorizedOffices.length, 1);
    assert.equal(authorizedOffices[0].gatewayId, gatewayId);
    assert.equal(authorizedOffices[0].online, true);
    assert.equal(authorizedOffices[0].publicKeyPem, gatewayKeys.publicKeyPem);

    // The remote computer disconnects and cannot receive gateway.revoked.
    const clientClosed = new Promise((resolve) => firstClient.once('close', resolve));
    firstClient.close();
    await clientClosed;

    const revokeResult = nextMessage(office,
      (message) => message.type === 'pairing.revoked' && message.clientId === clientId);
    office.send(JSON.stringify(signed(gatewayKeys.privateKeyPem, 'pairing.revoke',
      gatewayId, { payload: { clientId } })));
    assert.equal((await revokeResult).revoked, true);

    reconnectedClient = await openSocket(url);
    const ready = nextMessage(reconnectedClient, (message) => message.type === 'client.ready');
    reconnectedClient.send(JSON.stringify(signed(clientKeys.privateKeyPem,
      'client.hello', clientId, { payload: { publicKey: clientKeys.publicKeyPem } })));
    await ready;
    const freshGrants = nextMessage(reconnectedClient,
      (message) => message.type === 'gateway.list.result');
    reconnectedClient.send(JSON.stringify(signed(clientKeys.privateKeyPem, 'gateway.list', clientId)));
    assert.deepEqual((await freshGrants).gateways, []);
    assert.equal(relay.store.isAuthorized(gatewayId, clientId), false);
  } finally {
    try { office?.close(); } catch (_) {}
    try { firstClient?.close(); } catch (_) {}
    try { reconnectedClient?.close(); } catch (_) {}
    await relay.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
