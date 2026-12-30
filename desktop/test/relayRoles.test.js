const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { relayRoles } = require('../src/gateway/relayRoles');

test('office hosted WSS uses Gateway role only, never a client with same identity', () => {
  assert.deepEqual({ ...relayRoles({
    gateway_enabled: true, cloud_relay_enabled: false,
    relay_url: 'wss://relay.example.com',
  }) }, {
    office: true, remote: false,
    officeRelayUrl: 'wss://relay.example.com',
    remoteRelayUrl: '',
  });
});

test('remote Windows Desktop uses client role only; no configured URL disables both', () => {
  assert.deepEqual({ ...relayRoles({
    gateway_enabled: false, relay_url: 'wss://relay.example.com',
  }) }, {
    office: false, remote: true,
    officeRelayUrl: '',
    remoteRelayUrl: 'wss://relay.example.com',
  });
  assert.equal(relayRoles({ gateway_enabled: true }).office, false);
  assert.equal(relayRoles({}).remote, false);
});

test('critical hosted sharing and pairing IPC mutations require signed-in trusted Desktop session', () => {
  const main = fs.readFileSync(path.resolve(__dirname, '../src/main.js'), 'utf8');
  const handlers = [
    'ams:gateway-config', 'ams:cloud-relay-start', 'ams:cloud-relay-stop',
    'ams:pairing-decision', 'ams:gateway-clients', 'ams:gateway-revoke',
    'ams:gateway-pairing', 'ams:remote-pair',
  ];
  for (const name of handlers) {
    const begin = main.indexOf(`ipcMain.handle('${name}'`);
    assert.notEqual(begin, -1, `Missing ${name}`);
    const next = main.indexOf('ipcMain.handle(', begin + 15);
    const handler = main.slice(begin, next < 0 ? undefined : next);
    assert.match(handler, /requireAttendanceUser\(event\)/,
      `${name} must reject unauthenticated or untrusted renderer access`);
  }
});
