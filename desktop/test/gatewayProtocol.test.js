const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const protocol = require('../../shared/gatewayProtocol');

function keyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return {
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
}

test('gateway protocol signs and verifies canonical messages', () => {
  const keys = keyPair();
  const message = protocol.createSignedEnvelope({
    type: 'command.request',
    actorId: 'inst_abcdefghijklmnopqrstuvwx',
    gatewayId: 'inst_gatewayabcdefghijklmnop',
    requestId: 'request-1',
    action: 'device.status',
    payload: { deviceId: 4, payload: {} },
    privateKeyPem: keys.privateKeyPem,
  });

  assert.equal(protocol.verifyEnvelope(keys.publicKeyPem, message, message.signature), true);

  const tampered = { ...message, action: 'device.disconnect' };
  assert.equal(protocol.verifyEnvelope(keys.publicKeyPem, tampered, tampered.signature), false);
});

test('gateway protocol rejects stale messages and non-allowlisted actions', () => {
  assert.throws(
    () => protocol.assertFreshEnvelope({
      timestamp: Date.now() - (protocol.DEFAULT_MAX_AGE_MS + 1000),
      nonce: 'abcdefghijklmnopqrstuvwx',
    }),
    /expired/i
  );

  assert.throws(
    () => protocol.assertAllowedRemoteAction('os.exec'),
    (error) => error.code === 'REMOTE_ACTION_NOT_ALLOWED'
  );

  assert.equal(protocol.assertAllowedRemoteAction('devices.list'), 'devices.list');
  assert.equal(protocol.assertAllowedRemoteAction('attendance.pull'), 'attendance.pull');
});

test('remote command deadlines allow long K40 work to finish before the client gives up', () => {
  assert.equal(protocol.remoteCommandTimeoutMs('device.status'), 30_000);
  assert.equal(protocol.remoteCommandTimeoutMs('attendance.pull'), 300_000);
  assert.equal(protocol.remoteCommandTimeoutMs('users.list'), 60_000);
  assert.equal(protocol.remoteCommandTimeoutMs('users.sync'), 300_000);
  assert.equal(protocol.remoteClientTimeoutMs('attendance.pull'), 305_000);
});
