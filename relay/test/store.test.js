const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { RelayStore } = require('../src/store');

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ams-relay-store-test-'));
}

test('relay store persists registered identities and authorizations across reloads', () => {
  const root = tempRoot();
  const storePath = path.join(root, 'relay-store.json');

  try {
    const first = new RelayStore(storePath);
    first.registerIdentity('gateway', 'gateway-1', 'gateway-public-key');
    first.registerIdentity('client', 'client-1', 'client-public-key');
    first.authorize('gateway-1', 'client-1');

    const reloaded = new RelayStore(storePath);
    assert.equal(reloaded.publicKey('gateway', 'gateway-1'), 'gateway-public-key');
    assert.equal(reloaded.publicKey('client', 'client-1'), 'client-public-key');
    assert.equal(reloaded.isAuthorized('gateway-1', 'client-1'), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('relay store fails closed when existing persistent state is corrupt', () => {
  const root = tempRoot();
  const storePath = path.join(root, 'relay-store.json');

  try {
    fs.writeFileSync(storePath, '{not-valid-json', 'utf8');
    assert.throws(
      () => new RelayStore(storePath),
      (error) => error.code === 'RELAY_STORE_INVALID'
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('relay store rejects an invalid persisted schema', () => {
  const root = tempRoot();
  const storePath = path.join(root, 'relay-store.json');

  try {
    fs.writeFileSync(storePath, JSON.stringify({
      version: 1,
      gateways: [],
      clients: {},
      authorizations: {},
    }), 'utf8');
    assert.throws(
      () => new RelayStore(storePath),
      (error) => error.code === 'RELAY_STORE_INVALID'
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('relay store rejects authorization relationships with missing identities', () => {
  const root = tempRoot();
  const storePath = path.join(root, 'relay-store.json');

  try {
    fs.writeFileSync(storePath, JSON.stringify({
      version: 1,
      gateways: {
        'gateway-1': { public_key_pem: 'gateway-public-key' },
      },
      clients: {},
      authorizations: {
        'gateway-1': ['missing-client'],
      },
    }), 'utf8');
    assert.throws(
      () => new RelayStore(storePath),
      (error) => error.code === 'RELAY_STORE_INVALID'
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('persistent relay identity and grants are owner-only after repeated writes', () => {
  const root = tempRoot();
  const storePath = path.join(root, 'relay-store.json');
  try {
    const store = new RelayStore(storePath);
    store.registerIdentity('gateway', 'gateway-1', 'gateway-public-key');
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(storePath).mode & 0o777, 0o600);
    }
    store.registerIdentity('client', 'client-1', 'client-public-key');
    store.authorize('gateway-1', 'client-1');
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(storePath).mode & 0o777, 0o600);
    }
    assert.equal(fs.existsSync(storePath + '.tmp'), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
