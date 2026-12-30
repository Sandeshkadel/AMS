const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

const { BridgeRuntime } = require('../src/services/device/bridgeRuntime');

class FakeSocket extends EventEmitter {
  static OPEN = 1;
  static instances = [];

  constructor(url, options) {
    super();
    this.url = url;
    this.options = options;
    this.readyState = 0;
    this.sent = [];
    FakeSocket.instances.push(this);
  }

  open() {
    this.readyState = FakeSocket.OPEN;
    this.emit('open');
  }

  send(payload) {
    this.sent.push(String(payload));
  }

  close() {
    this.readyState = 3;
    queueMicrotask(() => this.emit('close'));
  }
}

class FakeDevice {
  static instances = [];

  constructor(ip, port) {
    this.ip = ip;
    this.port = port;
    this.connected = false;
    this.realTimeActive = false;
    this.realTimeCallback = null;
    this.zk = {
      getTime: async () => '2026-10-08T12:00:00',
      getDeviceVersion: async () => 'fake-1.0',
      getDeviceName: async () => 'Fake K40',
      getInfo: async () => ({ logCount: 7 }),
      getUsers: async () => ({ data: [] }),
      setUser: async () => true,
      getPlatform: async () => 'fake-platform',
      getOS: async () => 'fake-os',
      getVendor: async () => 'ZKTeco',
      getMacAddress: async () => '00:00:00:00:00:00',
      restart: async () => true,
    };
    FakeDevice.instances.push(this);
  }

  async connect() {
    this.connected = true;
    return { sessionId: 123, ip: this.ip, port: this.port };
  }

  async disconnect() {
    this.connected = false;
    this.realTimeActive = false;
  }

  async ping() {
    if (!this.connected) throw new Error('Not connected');
    return true;
  }

  async getStatus() {
    return { connected: this.connected, ip: this.ip, port: this.port };
  }

  async pullAttendanceLogs() {
    return [];
  }

  async startRealTimeLogs(callback) {
    this.realTimeActive = true;
    this.realTimeCallback = callback;
  }

  stopRealTimeLogs() {
    this.realTimeActive = false;
    this.realTimeCallback = null;
  }
}

function resetFakes() {
  FakeSocket.instances.length = 0;
  FakeDevice.instances.length = 0;
}

function tick() {
  return new Promise((resolve) => setImmediate(resolve));
}

test('bridge runtime rejects an unsafe short key before opening a socket', async () => {
  resetFakes();
  const runtime = new BridgeRuntime({
    url: 'wss://ams.example.com/device-bridge',
    token: 'too-short',
    WebSocketImpl: FakeSocket,
    DeviceClass: FakeDevice,
  });

  await assert.rejects(runtime.start(), /at least 24 characters/i);
  assert.equal(FakeSocket.instances.length, 0);
});

test('bridge runtime connects with bearer auth and exposes connected status', async () => {
  resetFakes();
  const token = '12345678901234567890123456789012';
  const runtime = new BridgeRuntime({
    url: 'wss://ams.example.com/device-bridge',
    token,
    WebSocketImpl: FakeSocket,
    DeviceClass: FakeDevice,
  });

  await runtime.start();
  assert.equal(FakeSocket.instances.length, 1);

  const socket = FakeSocket.instances[0];
  assert.equal(socket.url, 'wss://ams.example.com/device-bridge');
  assert.equal(socket.options.headers.Authorization, `Bearer ${token}`);

  socket.open();
  assert.equal(runtime.getStatus().connected, true);
  assert.equal(runtime.getStatus().state, 'connected');

  await runtime.stop();
});

test('bridge testConnection command uses the same device runtime and responds', async () => {
  resetFakes();
  const runtime = new BridgeRuntime({
    url: 'wss://ams.example.com/device-bridge',
    token: '12345678901234567890123456789012',
    WebSocketImpl: FakeSocket,
    DeviceClass: FakeDevice,
  });

  await runtime.start();
  const socket = FakeSocket.instances[0];
  socket.open();

  socket.emit('message', Buffer.from(JSON.stringify({
    type: 'command',
    requestId: 'req-1',
    action: 'testConnection',
    device: {
      id: 4,
      name: 'Reception K40',
      ip_address: '192.168.1.201',
      port: 4370,
    },
    payload: { timeout: 5000 },
  })));

  await tick();

  const messages = socket.sent.map((payload) => JSON.parse(payload));
  const response = messages.find((message) => message.type === 'response');
  assert.ok(response, 'expected a bridge command response');
  assert.equal(response.type, 'response');
  assert.equal(response.requestId, 'req-1');
  assert.equal(response.ok, true);
  assert.equal(response.result.reachable, true);
  assert.equal(response.result.device_name, 'Fake K40');
  assert.equal(FakeDevice.instances.at(-1).connected, false);

  await runtime.stop();
});

test('bridge runtime redacts bearer secrets from emitted logs', async () => {
  resetFakes();
  const token = '12345678901234567890123456789012';
  const runtime = new BridgeRuntime({
    url: 'wss://ams.example.com/device-bridge',
    token,
    WebSocketImpl: FakeSocket,
    DeviceClass: FakeDevice,
  });
  const logs = [];
  runtime.on('log', (entry) => logs.push(entry));

  await runtime.start();
  const socket = FakeSocket.instances[0];
  socket.emit('error', new Error(`request failed with Bearer ${token}`));

  assert.ok(logs.some((entry) => entry.message.includes('[REDACTED]')));
  assert.ok(logs.every((entry) => !entry.message.includes(token)));

  await runtime.stop();
});

test('bridge reconnect closes persistent local device sessions before replacing cloud socket', async () => {
  resetFakes();
  const runtime = new BridgeRuntime({
    url: 'wss://ams.example.com/device-bridge',
    token: '12345678901234567890123456789012',
    WebSocketImpl: FakeSocket,
    DeviceClass: FakeDevice,
  });

  await runtime.start();
  const firstSocket = FakeSocket.instances[0];
  firstSocket.open();

  firstSocket.emit('message', Buffer.from(JSON.stringify({
    type: 'command',
    requestId: 'req-connect',
    action: 'connect',
    device: {
      id: 8,
      name: 'Main Gate',
      ip_address: '192.168.1.202',
      port: 4370,
    },
    payload: {},
  })));

  await tick();
  assert.equal(runtime.getStatus().localDeviceSessions, 1);
  const persistentDevice = FakeDevice.instances.at(-1);
  assert.equal(persistentDevice.connected, true);

  await runtime.reconnect();

  assert.equal(persistentDevice.connected, false);
  assert.equal(runtime.getStatus().localDeviceSessions, 0);
  assert.equal(FakeSocket.instances.length, 2);

  await runtime.stop();
});
