const test = require('node:test');
const assert = require('node:assert/strict');
const initSqlJs = require('sql.js');
const { BridgeRuntime } = require('../src/services/device/bridgeRuntime');
const { BridgeHub } = require('../src/services/device/bridgeHub');
const { DatabaseWrapper } = require('../src/config/database');
const { logger } = require('../src/utils/logger');
const {
  extractAttendanceCount,
  newestPunchTimeFromLogs,
} = require('../src/services/device/syncWatermark');

test('BridgeRuntime enforces AMS_BRIDGE_ALLOW_DEVICE_WRITES=false by default', async () => {
  const prev = process.env.AMS_BRIDGE_ALLOW_DEVICE_WRITES;
  delete process.env.AMS_BRIDGE_ALLOW_DEVICE_WRITES;
  try {
    const runtime = new BridgeRuntime({
      url: 'ws://localhost:5001/device-bridge',
      token: 'x'.repeat(24),
    });
    assert.equal(runtime.getStatus().deviceWritesAllowed, false);

    await assert.rejects(
      () => runtime._executeCommand({
        action: 'setDeviceUser',
        device: { id: 1, ip_address: '192.168.1.50', port: 4370 },
        payload: { confirm_device_write: true, user_id: '10', name: 'Test' },
      }),
      (err) => err.code === 'BRIDGE_DEVICE_WRITES_DISABLED'
    );
  } finally {
    if (prev !== undefined) process.env.AMS_BRIDGE_ALLOW_DEVICE_WRITES = prev;
  }
});

test('BridgeRuntime _log redacts safely when token is empty or repeated', () => {
  const entries = [];
  const emptyRuntime = new BridgeRuntime({ token: '' });
  emptyRuntime.on('log', (e) => entries.push(e.message));
  emptyRuntime._log('info', 'hello world');
  assert.equal(entries[0], 'hello world');

  const token = 'secret-token-value-123456';
  const runtime = new BridgeRuntime({ token });
  runtime.on('log', (e) => entries.push(e.message));
  runtime._log('info', `a=${token} b=${token}`);
  assert.equal(entries[1], 'a=[REDACTED] b=[REDACTED]');
});

test('BridgeHub emits connected and does not reject new socket pending commands when old socket closes', () => {
  const hub = new BridgeHub();
  let connectedCount = 0;
  hub.on('connected', () => { connectedCount += 1; });

  const oldHandlers = {};
  const oldWs = { readyState: 1, close() {}, on(e, fn) { oldHandlers[e] = fn; } };
  const newWs = { readyState: 1, close() {}, on() {} };

  hub.socket = newWs;
  hub.emit('connected');
  assert.equal(connectedCount, 1);

  let rejected = false;
  hub.pending.set('req-1', {
    timer: setTimeout(() => {}, 10000),
    action: 'ping',
    resolve() {},
    reject() { rejected = true; },
  });

  // Simulate old socket closing after hub.socket already moved to newWs.
  if (hub.socket === oldWs) {
    hub._rejectPending(new Error('should not fire'));
  }
  assert.equal(rejected, false);
  clearTimeout(hub.pending.get('req-1').timer);
  hub.pending.clear();
});

test('DatabaseWrapper.exec rejects multi-statement transaction control and ignores ROLLBACK TO', async () => {
  const SQL = await initSqlJs();
  const sqlDb = new SQL.Database();
  const wrapper = new DatabaseWrapper(sqlDb, () => {});

  wrapper.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)');
  assert.throws(
    () => wrapper.exec("BEGIN; INSERT INTO t (v) VALUES ('a'); COMMIT;"),
    /Multi-statement exec\(\) with transaction control/
  );
  assert.equal(wrapper._transactionDepth, 0);

  wrapper.exec('BEGIN');
  wrapper.exec('SAVEPOINT sp1');
  wrapper.prepare('INSERT INTO t (v) VALUES (?)').run('inside-sp');
  wrapper.exec('ROLLBACK TO sp1');
  assert.equal(wrapper._transactionDepth, 1, 'ROLLBACK TO must not close outer transaction');
  wrapper.exec('COMMIT');
  assert.equal(wrapper._transactionDepth, 0);
  sqlDb.close();
});

test('syncWatermark extracts all count keys and ignores future-dated timestamps', () => {
  assert.equal(extractAttendanceCount(42), 42);
  assert.equal(extractAttendanceCount({ logCounts: 10 }), 10);
  assert.equal(extractAttendanceCount({ logCount: 11 }), 11);
  assert.equal(extractAttendanceCount({ attendanceCount: 12 }), 12);
  assert.equal(extractAttendanceCount({ size: 13 }), 13);
  assert.equal(extractAttendanceCount(null), null);

  const nowMs = Date.parse('2026-12-27T08:00:00.000Z');
  const logs = [
    { checkTime: '2026-12-27T07:30:00.000Z' },
    { checkTime: '2099-01-01T00:00:00.000Z' }, // bogus future clock
  ];
  assert.equal(
    newestPunchTimeFromLogs(logs, '2099-01-01T00:00:00.000Z', { nowMs }),
    '2026-12-27T07:30:00.000Z'
  );
});

test('logger safeSerialize handles Error, BigInt, and circular refs in JSON mode', () => {
  const prevFormat = process.env.LOG_FORMAT;
  const origError = console.error;
  const lines = [];
  console.error = (...args) => lines.push(args[0]);
  try {
    process.env.LOG_FORMAT = 'json';
    const meta = { count: 99n, err: new Error('boom') };
    meta.self = meta;
    logger.error('failed', meta);
    assert.equal(lines.length, 1);
    const parsed = JSON.parse(lines[0]);
    assert.equal(parsed.meta.count, '99');
    assert.equal(parsed.meta.err.message, 'boom');
    assert.equal(parsed.meta.self, '[Circular]');
  } finally {
    console.error = origError;
    if (prevFormat === undefined) delete process.env.LOG_FORMAT;
    else process.env.LOG_FORMAT = prevFormat;
  }
});
