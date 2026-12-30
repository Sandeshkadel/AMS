const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const protocol = require('../../shared/gatewayProtocol');
const { GatewayTrustStore } = require('../src/gateway/gatewayTrustStore');
const { RemoteGatewayClient } = require('../src/gateway/remoteClient');

const officeId = 'inst_' + 'g'.repeat(24);
const clientId = 'inst_' + 'c'.repeat(24);

function keys() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return {
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
}

class Socket extends EventEmitter {
  static OPEN = 1;
  static instances = [];
  constructor() {
    super();
    this.readyState = 1;
    this.sent = [];
    Socket.instances.push(this);
  }
  send(raw) { this.sent.push(JSON.parse(String(raw))); }
  close() { this.readyState = 3; }
  open() { this.emit('open'); }
  receive(body) { this.emit('message', JSON.stringify(body)); }
}

test('office key can be pinned only with independently matching fingerprint and survives restart', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-office-pin-'));
  try {
    const storePath = path.join(root, 'office.json');
    const office = keys();
    const attacker = keys();
    const trusted = new GatewayTrustStore(storePath, protocol);
    const fingerprint = protocol.publicKeyFingerprint(office.publicKeyPem);
    assert.throws(() => trusted.pin(officeId, office.publicKeyPem, 'A'.repeat(64)),
      (error) => error.code === 'OFFICE_FINGERPRINT_MISMATCH');
    assert.equal(trusted.get(officeId), null);
    assert.equal(trusted.pin(officeId, office.publicKeyPem, fingerprint).fingerprint, fingerprint);
    assert.equal(new GatewayTrustStore(storePath, protocol).get(officeId).fingerprint, fingerprint);
    assert.throws(() => trusted.pin(officeId, attacker.publicKeyPem,
      protocol.publicKeyFingerprint(attacker.publicKeyPem)),
      (error) => error.code === 'OFFICE_KEY_CHANGED');
    assert.equal(new GatewayTrustStore(storePath, protocol).get(officeId).publicKeyPem, office.publicKeyPem);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('remote attendance export requires office pin and rejects altered, forged or mismatched proof', async () => {
  Socket.instances = [];
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-office-proof-'));
  const office = keys();
  const impostor = keys();
  const clientKeys = keys();
  const identityStore = {
    publicIdentity() { return { installationId: clientId, publicKeyPem: clientKeys.publicKeyPem }; },
    privateKeyPem() { return clientKeys.privateKeyPem; },
  };
  const trustStore = new GatewayTrustStore(path.join(root, 'office-trust.json'), protocol);
  const client = new RemoteGatewayClient({
    WebSocketImpl: Socket, identityStore, protocol, trustStore,
    logger: { warn() {} },
  });
  let running;
  try {
    client.configure({ relayUrl: 'wss://relay.test' });
    await client.start();
    const socket = Socket.instances[0];
    socket.open();
    socket.receive({ type: 'client.ready', clientId });
    socket.receive({
      type: 'gateway.list.result',
      gateways: [{ gatewayId: officeId, online: true, publicKeyPem: office.publicKeyPem }],
    });

    assert.throws(() => client.command(officeId, 'attendance.export.page', 7, {}, 2000),
      (error) => error.code === 'OFFICE_KEY_NOT_VERIFIED');
    assert.equal(client.getStatus().office_keys[officeId].verified, false);
    const fingerprint = protocol.publicKeyFingerprint(office.publicKeyPem);
    assert.equal(client.trustOffice(officeId, fingerprint).fingerprint, fingerprint);
    assert.equal(client.getStatus().office_keys[officeId].verified, true);

    function issueResponse({ result, signedResult = result, privateKeyPem = office.privateKeyPem,
      signedClientId = clientId, signedDeviceId = 7, signedAction = 'attendance.export.page' }) {
      running = client.command(officeId, 'attendance.export.page', 7, {}, 2000);
      const request = socket.sent.filter((m) => m.type === 'command.request').at(-1);
      const officeProof = protocol.createSignedEnvelope({
        type: 'command.response', actorId: officeId, gatewayId: officeId,
        requestId: request.requestId, action: signedAction,
        payload: {
          clientId: signedClientId, deviceId: signedDeviceId,
          ok: true, result: signedResult,
        },
        privateKeyPem,
      });
      socket.receive({
        type: 'command.result', requestId: request.requestId,
        ok: true, result, officeProof,
      });
      return running;
    }
    assert.deepEqual(await issueResponse({ result: { signed: true } }), { signed: true });

    running = client.command(officeId, 'attendance.export.open', 7, {}, 2000);
    const unsignedRequest = socket.sent.filter((m) => m.type === 'command.request').at(-1);
    socket.receive({
      type: 'command.result', requestId: unsignedRequest.requestId,
      ok: true, result: { forged: true },
    });
    await assert.rejects(running,
      (error) => error.code === 'OFFICE_RESULT_SIGNATURE_INVALID');
    await assert.rejects(issueResponse({ result: { value: 'tampered' }, signedResult: { value: 'original' } }),
      (error) => error.code === 'OFFICE_RESULT_SIGNATURE_INVALID');
    await assert.rejects(issueResponse({ result: { value: 'attacker' }, privateKeyPem: impostor.privateKeyPem }),
      (error) => error.code === 'OFFICE_RESULT_SIGNATURE_INVALID');
    await assert.rejects(issueResponse({ result: { value: 'wrong device' }, signedDeviceId: 8 }),
      (error) => error.code === 'OFFICE_RESULT_SIGNATURE_INVALID');
    await assert.rejects(issueResponse({ result: { value: 'wrong client' }, signedClientId: officeId }),
      (error) => error.code === 'OFFICE_RESULT_SIGNATURE_INVALID');

    socket.receive({
      type: 'gateway.list.result',
      gateways: [{ gatewayId: officeId, online: true, publicKeyPem: impostor.publicKeyPem }],
    });
    assert.equal(client.getStatus().office_keys[officeId].verified, false);
    assert.throws(() => client.command(officeId, 'attendance.export.page', 7, {}, 2000),
      (error) => error.code === 'OFFICE_KEY_CHANGED');
  } finally {
    await client.stop();
    await running?.catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
  }
});
