const test = require('node:test');
const assert = require('node:assert/strict');
const ZKTecoAdapter = require('../src/services/device/connectors/zktecoAdapter');
const { managedConnectionTestResult } = require('../src/services/device/deviceDiagnostics');

test('ZKTeco device information uses a dedicated sequential command session', async () => {
  const adapter = new ZKTecoAdapter({
    id: 1,
    ip_address: '192.168.1.72',
    port: 4370,
    model: 'ZKTeco K40 Pro',
  });
  const methods = [
    'getInfo',
    'getDeviceVersion',
    'getDeviceName',
    'getPlatform',
    'getOS',
    'getTime',
    'getVendor',
    'getMacAddress',
  ];
  const called = [];
  let activeCalls = 0;
  let maxConcurrentCalls = 0;
  let connectCount = 0;
  let disconnectCount = 0;

  const zk = Object.fromEntries(methods.map((method) => [method, async () => {
    called.push(method);
    activeCalls += 1;
    maxConcurrentCalls = Math.max(maxConcurrentCalls, activeCalls);
    await new Promise((resolve) => setTimeout(resolve, 1));
    activeCalls -= 1;
    return method === 'getInfo' ? { logCounts: 42 } : method;
  }]));

  adapter.connected = true;
  adapter._device = {
    zk: Object.fromEntries(methods.map((method) => [method, async () => {
      throw new Error('persistent realtime socket must not receive command ' + method);
    }])),
  };
  adapter._createCommandDevice = () => ({
    zk,
    connect: async () => { connectCount += 1; },
    disconnect: async () => { disconnectCount += 1; },
  });

  const info = await adapter.getDeviceInfo();

  assert.deepEqual(called, methods);
  assert.equal(maxConcurrentCalls, 1);
  assert.equal(connectCount, 1);
  assert.equal(disconnectCount, 1);
  assert.equal(info.version, 'getDeviceVersion');
  assert.equal(info.device_name, 'getDeviceName');
  assert.equal(info.attendance_size, 42);
  assert.equal(info.mac_address, 'getMacAddress');
});

test('ZKTeco command sessions are serialized per adapter', async () => {
  const adapter = new ZKTecoAdapter({
    id: 1,
    ip_address: '192.168.1.72',
    port: 4370,
    model: 'ZKTeco K40 Pro',
  });
  adapter.connected = true;

  let activeSessions = 0;
  let maxActiveSessions = 0;
  let created = 0;

  adapter._createCommandDevice = () => {
    const sequence = ++created;
    return {
      connect: async () => {
        activeSessions += 1;
        maxActiveSessions = Math.max(maxActiveSessions, activeSessions);
      },
      disconnect: async () => {
        activeSessions -= 1;
      },
      zk: {
        getUsers: async () => {
          await new Promise((resolve) => setTimeout(resolve, 5));
          return { data: [{ uid: sequence, userId: String(sequence), name: 'User ' + sequence }] };
        },
      },
    };
  };

  const [first, second] = await Promise.all([
    adapter.getDeviceUsers(),
    adapter.getDeviceUsers(),
  ]);

  assert.equal(maxActiveSessions, 1);
  assert.equal(created, 2);
  assert.equal(first.data[0].userId, '1');
  assert.equal(second.data[0].userId, '2');
});


test('saved device test reuses an already healthy managed connection', () => {
  const lastPingAt = new Date('2026-10-07T10:00:00Z');
  const result = managedConnectionTestResult({
    online: true,
    status: 'connected',
    lastPingAt,
  });

  assert.deepEqual(result, {
    reachable: true,
    handshake: true,
    reused_connection: true,
    connection_status: 'connected',
    last_ping_at: lastPingAt,
    latency_ms: null,
  });
});

test('saved device test falls back to a fresh handshake when not connected', () => {
  assert.equal(
    managedConnectionTestResult({
      online: false,
      status: 'disconnected',
      lastPingAt: null,
    }),
    null
  );
});
