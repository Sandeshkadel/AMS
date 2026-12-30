const assert = require('node:assert/strict');
const { test } = require('node:test');
const { CloudRelayManager } = require('../src/gateway/cloudRelayManager');

test('cloud relay binds only to loopback, uses persistent store and stops', async () => {
  let started = 0;
  let stopped = 0;
  let received;
  class FakeRelay {
    constructor(opts) { received = opts; }
    async start() { started++; }
    async stop() { stopped++; }
  }
  const manager = new CloudRelayManager({
    RelayServerImpl: FakeRelay, relayStorePath: 'test-store.json',
    approvedGatewayIdentity: { installationId: 'inst_testgateway', publicKeyPem: 'test-key' },
  });
  await manager.start();
  await manager.start();
  assert.equal(started, 1);
  assert.equal(received.host, '127.0.0.1');
  assert.equal(received.port, 8787);
  assert.equal(received.storePath, 'test-store.json');
  assert.equal(received.approvedGatewayIdentity.installationId, 'inst_testgateway');
  assert.equal(manager.getStatus().running, true);
  await manager.stop();
  assert.equal(stopped, 1);
  assert.equal(manager.getStatus().state, 'stopped');
});

test('cloud relay fails closed when listener cannot start', async () => {
  class FailingRelay {
    async start() { throw new Error('port busy'); }
    async stop() {}
  }
  const manager = new CloudRelayManager({
    RelayServerImpl: FailingRelay, relayStorePath: 'test-store.json',
    approvedGatewayIdentity: { installationId: 'inst_testgateway', publicKeyPem: 'test-key' },
  });
  await assert.rejects(manager.start(), /port busy/);
  assert.equal(manager.getStatus().running, false);
  assert.equal(manager.getStatus().state, 'error');
});
