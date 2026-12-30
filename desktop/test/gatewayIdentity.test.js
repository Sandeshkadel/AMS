const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { InstallationIdentityStore } = require('../src/gateway/identityStore');
const { GatewayConfigStore, sanitizeRelayUrl } = require('../src/gateway/configStore');

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ams-gateway-identity-'));
}

const protect = (value) => Buffer.from('protected:' + value, 'utf8');
const unprotect = (buffer) => String(buffer).replace(/^protected:/, '');

test('installation identity persists one public identity and protected private key', () => {
  const root = tempRoot();
  try {
    const filePath = path.join(root, 'identity.json');
    const first = new InstallationIdentityStore({ filePath, protect, unprotect });
    const publicOne = first.publicIdentity();
    const privateOne = first.privateKeyPem();

    const stored = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    assert.match(publicOne.installationId, /^inst_/);
    assert.match(publicOne.publicKeyPem, /BEGIN PUBLIC KEY/);
    assert.match(privateOne, /BEGIN PRIVATE KEY/);
    assert.equal(JSON.stringify(stored).includes('BEGIN PRIVATE KEY'), false);

    const second = new InstallationIdentityStore({ filePath, protect, unprotect });
    assert.deepEqual(second.publicIdentity(), publicOne);
    assert.equal(second.privateKeyPem(), privateOne);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('gateway config requires WSS except localhost development', () => {
  assert.equal(sanitizeRelayUrl('wss://relay.example.com/device'), 'wss://relay.example.com/device');
  assert.equal(sanitizeRelayUrl('ws://127.0.0.1:8787'), 'ws://127.0.0.1:8787');
  assert.throws(() => sanitizeRelayUrl('ws://relay.example.com'), /must use wss/i);

  const root = tempRoot();
  try {
    const store = new GatewayConfigStore(path.join(root, 'gateway.json'));
    const saved = store.write({
      gateway_enabled: true,
      relay_url: 'wss://relay.example.com/device',
      cloud_relay_enabled: true,
      cloud_relay_url: 'wss://relay.example.com/device',
    });
    assert.deepEqual(store.read(), saved);
    assert.equal(saved.cloud_relay_enabled, true);
    assert.equal(saved.cloud_relay_url, 'wss://relay.example.com/device');
    assert.equal(Object.hasOwn(saved, 'private_relay_enabled'), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
