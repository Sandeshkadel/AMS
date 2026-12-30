const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { RelayServer } = require('../src/server');

function identity(marker) {
  const { publicKey } = crypto.generateKeyPairSync('ed25519');
  return {
    installationId: 'inst_' + marker.repeat(24),
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }),
  };
}

test('cloud relay provisions exactly one office gateway identity before starting', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-approved-gateway-'));
  const storePath = path.join(root, 'relay-store.json');
  try {
    const approved = identity('a');
    const relay = new RelayServer({ storePath, approvedGatewayIdentity: approved });
    assert.equal(relay.requirePreProvisionedGateway, true);
    assert.equal(relay.store.publicKey('gateway', approved.installationId), approved.publicKeyPem);
    assert.throws(
      () => new RelayServer({ storePath, approvedGatewayIdentity: identity('b') }),
      /different office gateway/
    );
    const restored = new RelayServer({ storePath, approvedGatewayIdentity: approved });
    assert.equal(restored.store.publicKey('gateway', approved.installationId), approved.publicKeyPem);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
