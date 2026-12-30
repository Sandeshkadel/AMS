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
const { GatewayTrustStore } = require('../../desktop/src/gateway/gatewayTrustStore');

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

test('cloud pairing stays pending until the office gateway approves and revocation still works', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-desktop-relay-e2e-'));
  const logger = { warn() {}, error() {} };
  const gatewayIdentity = identityStore('g');
  const relay = new RelayServer({
    host: '127.0.0.1',
    port: 0,
    storePath: path.join(root, 'relay-store.json'),
    logger,
    approvedGatewayIdentity: gatewayIdentity.publicIdentity(),
  });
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
    trustStore: new GatewayTrustStore(path.join(root, 'office-trust.json'), protocol),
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
    let resolvedBeforeApproval = false;
    const pendingClaim = client.claimPairingCode(pairing.code).then((accepted) => {
      resolvedBeforeApproval = true;
      return accepted;
    });
    const pending = await waitForEvent(gateway, 'status', (status) => status.pending_pairings?.length === 1);
    assert.equal(resolvedBeforeApproval, false);
    gateway.decidePairing(pending.pending_pairings[0], true);
    const accepted = await pendingClaim;
    const gatewayId = gatewayIdentity.publicIdentity().installationId;
    const clientId = clientIdentity.publicIdentity().installationId;
    assert.equal(accepted.gatewayId, gatewayId);

    const listed = await waitForEvent(client, 'gateways', (gateways) => (
      gateways.some((item) => item.gatewayId === gatewayId && item.online)
    ));
    assert.equal(listed.length, 1);
    // Fingerprint arrives through an independent office-side identity, not
    // the relay's untrusted candidate key.
    const officeFingerprint = protocol.publicKeyFingerprint(
      gatewayIdentity.publicIdentity().publicKeyPem
    );
    const trustedOffice = client.trustOffice(gatewayId, officeFingerprint);
    assert.equal(trustedOffice.fingerprint, officeFingerprint);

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

    // Exercise the entire client -> signed relay -> office gateway ->
    // executor -> result chain, not just a direct snapshot-service unit test.
    for (const action of ['attendance.export.open', 'attendance.export.page', 'attendance.export.close']) {
      const result = await client.command(gatewayId, action, 7, {
        snapshot_id: 'test-snapshot', page_index: 0,
      });
      assert.deepEqual(result, { success: true }, `${action} must reach the office executor`);
      assert.ok(executed.some((item) => (
        item.action === action && item.deviceId === 7 && item.clientId === clientId
      )));
    }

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
