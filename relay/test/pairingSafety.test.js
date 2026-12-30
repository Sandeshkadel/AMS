const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { RelayServer } = require('../src/server');

function withRelay(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-pairing-safety-'));
  try {
    const relay = new RelayServer({ storePath: path.join(root, 'relay.json') });
    fn(relay);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('new office pairing invitation invalidates the previous invitation', () => withRelay((relay) => {
  const first = relay._newPairingCode('inst_office');
  assert.equal(relay.pairingCodes.has(first.code), true);
  const second = relay._newPairingCode('inst_office');
  assert.notEqual(second.code, first.code);
  assert.equal(relay.pairingCodes.has(first.code), false);
  assert.equal(relay.pairingCodes.has(second.code), true);
}));

test('pairing invitations are globally bounded and expired invitations are pruned', () => withRelay((relay) => {
  for (let i = 0; i < 3; i++) relay._newPairingCode('office_' + i);
  assert.throws(() => relay._newPairingCode('office_extra'), (error) => error.code === 'PAIRING_CAPACITY_REACHED');
  for (const invitation of relay.pairingCodes.values()) invitation.expiresAt = Date.now() - 1;
  const replacement = relay._newPairingCode('office_extra');
  assert.equal(relay.pairingCodes.size, 1);
  assert.ok(relay.pairingCodes.has(replacement.code));
}));

test('failed attempts accumulate across rotating client identities', () => withRelay((relay) => {
  for (let i = 0; i < 40; i++) relay._recordPairingFailure('new_identity_' + i);
  assert.equal(relay.globalPairingFailures.length, 40);
  assert.equal(relay.pairingFailures.size, 40);
  relay.globalPairingFailures = [Date.now() - 11 * 60 * 1000];
  relay._recordPairingFailure('fresh');
  assert.equal(relay.globalPairingFailures.length, 1);
}));
