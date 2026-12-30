const test = require('node:test');
const assert = require('node:assert/strict');

const connectionManager = require('../src/services/device/connectionManager');
const syncService = require('../src/services/device/syncService');

test('connection manager publishes lifecycle events to local Desktop subscribers', () => {
  const received = [];
  const unsubscribe = connectionManager.subscribeEvents((event, data) => {
    received.push({ event, data });
  });

  connectionManager.emitEvent('device:status', { deviceId: 9, status: 'connected' });
  unsubscribe();
  connectionManager.emitEvent('device:status', { deviceId: 9, status: 'offline' });

  assert.deepEqual(received, [{
    event: 'device:status',
    data: { deviceId: 9, status: 'connected' },
  }]);
});

test('sync service publishes attendance events to local Desktop subscribers', () => {
  const received = [];
  const unsubscribe = syncService.subscribeEvents((event, data) => {
    received.push({ event, data });
  });

  syncService.emitEvent('attendance:new', { record: { id: 42 } });
  unsubscribe();
  syncService.emitEvent('attendance:new', { record: { id: 43 } });

  assert.deepEqual(received, [{
    event: 'attendance:new',
    data: { record: { id: 42 } },
  }]);
});
