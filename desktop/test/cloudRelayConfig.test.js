const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { GatewayConfigStore } = require('../src/gateway/configStore');

test('cloud relay settings persist independently from local attendance data', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-cloud-config-'));
  try {
    const store = new GatewayConfigStore(path.join(dir, 'gateway-config.json'));
    assert.equal(store.read().cloud_relay_enabled, false);
    store.write({ cloud_relay_enabled: true, cloud_relay_url: 'wss://office.example.com' });
    const restored = new GatewayConfigStore(path.join(dir, 'gateway-config.json')).read();
    assert.equal(restored.cloud_relay_enabled, true);
    assert.equal(restored.cloud_relay_url, 'wss://office.example.com');
    assert.equal(restored.gateway_enabled, false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('cloud relay configuration rejects insecure public WebSocket addresses', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-cloud-config-'));
  try {
    const store = new GatewayConfigStore(path.join(dir, 'gateway-config.json'));
    assert.throws(() => store.write({ cloud_relay_url: 'ws://public.example.com' }), /wss:\/\//);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
