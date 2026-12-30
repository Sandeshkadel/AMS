const test = require('node:test');
const assert = require('node:assert/strict');

const bridgeHubModule = require('../src/services/device/bridgeHub');
const { BridgeHub } = bridgeHubModule;

test('bridge hub records desktop identity without trusting unbounded values', () => {
  const hub = new BridgeHub();
  hub._handleMessage(JSON.stringify({
    type: 'hello',
    protocolVersion: 1,
    appVersion: '0.1.0',
    machineName: 'OFFICE-PC',
    platform: 'win32',
  }));

  const status = hub.getStatus();
  assert.equal(status.bridge.protocol_version, 1);
  assert.equal(status.bridge.app_version, '0.1.0');
  assert.equal(status.bridge.machine_name, 'OFFICE-PC');
  assert.equal(status.bridge.platform, 'win32');
});

test('bridge hub leaves protocol version unknown when hello omits it', () => {
  const hub = new BridgeHub();
  hub._handleMessage(JSON.stringify({
    type: 'hello',
    appVersion: '0.1.0',
  }));

  assert.equal(hub.getStatus().bridge.protocol_version, null);
});

test('bridge hub status exposes connection lifecycle separately from device state', () => {
  const hub = new BridgeHub();
  const status = hub.getStatus();

  assert.equal(status.connected, false);
  assert.equal(status.transport, 'websocket');
  assert.equal(status.path, '/device-bridge');
  assert.equal(status.connected_at, null);
  assert.equal(status.last_seen_at, null);
});
