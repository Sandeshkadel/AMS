const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');
const protocol = require('../src/protocol');
const { RelayServer } = require('../src/server');
const { GatewayManager } = require('../../desktop/src/gateway/gatewayManager');
const { RemoteGatewayClient } = require('../../desktop/src/gateway/remoteClient');

function identityStore(marker) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const installationId = `inst_${marker.repeat(24)}`;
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

function waitForEvent(emitter, event, predicate, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      emitter.off(event, onEvent);
    };
    const onEvent = (value) => {
      if (!predicate(value)) return;
      cleanup();
      resolve(value);
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting for ${event}.`));
    }, timeoutMs);
    timer.unref?.();
    emitter.on(event, onEvent);
  });
}

test('two Desktop identities pair, route progress/results, and enforce revocation through a real relay', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-desktop-relay-e2e-'));
  const logger = { warn() {}, error() {} };
  const relay = new RelayServer({
    host: '127.0.0.1',
    port: 0,
    storePath: path.join(root, 'relay-store.json'),
    logger,
  });
  const gatewayIdentity = identityStore('g');
  const clientIdentity = identityStore('c');
  const executed = [];
  const gateway = new GatewayManager({
    WebSocketImpl: WebSocket,
    identityStore: gatewayIdentity,
    protocol,
    logger,
    async executor(command) {
      executed.push({
        action: command.action,
        deviceId: command.deviceId,
        clientId: command.clientId,
      });
      if (command.action === 'attendance.pull') {
        command.onProgress({ stage: 'reading', fetched: 40, total: 100 });
        await new Promise((resolve) => setImmediate(resolve));
        command.onProgress({ stage: 'processing', processed: 100, total: 100 });
        return { sync: { fetched: 100, imported: 3 } };
      }
      return { success: true };
    },
  });
  const client = new RemoteGatewayClient({
    WebSocketImpl: WebSocket,
    identityStore: clientIdentity,
    protocol,
    logger,
  });

  try {
    const address = await relay.start();
    const relayUrl = `ws://127.0.0.1:${address.port}`;

    gateway.configure({ gateway_enabled: true, relay_url: relayUrl });
    const gatewayConnected = waitForEvent(gateway, 'status', (status) => status.connected);
    await gateway.start();
    await gatewayConnected;

    client.configure({ relayUrl });
    const clientConnected = waitForEvent(client, 'status', (status) => status.connected);
    await client.start();
    await clientConnected;

    const pairing = await gateway.createPairingCode();
    const accepted = await client.claimPairingCode(pairing.code);
    const gatewayId = gatewayIdentity.publicIdentity().installationId;
    const clientId = clientIdentity.publicIdentity().installationId;
    assert.equal(accepted.gatewayId, gatewayId);

    const listed = await waitForEvent(client, 'gateways', (gateways) => (
      gateways.some((item) => item.gatewayId === gatewayId && item.online)
    ));
    assert.equal(listed.length, 1);

    const progress = [];
    client.on('command-progress', (value) => progress.push(value));
    const result = await client.command(gatewayId, 'attendance.pull', 7);

    assert.deepEqual(result, { sync: { fetched: 100, imported: 3 } });
    assert.deepEqual(executed, [{
      action: 'attendance.pull',
      deviceId: 7,
      clientId,
    }]);
    assert.deepEqual(progress.map((item) => item.progress.stage), ['reading', 'processing']);
    assert.ok(progress.every((item) => item.gatewayId === gatewayId && item.deviceId === 7));

    const revoked = await gateway.revokeClient(clientId);
    assert.equal(revoked.revoked, true);
    await waitForEvent(client, 'gateways', (gateways) => (
      !gateways.some((item) => item.gatewayId === gatewayId)
    ));

    await assert.rejects(
      () => client.command(gatewayId, 'device.status', 7, {}, 300),
      (error) => error.code === 'GATEWAY_NOT_AUTHORIZED'
    );
  } finally {
    await client.stop();
    await gateway.stop();
    await relay.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
