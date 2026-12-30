const test = require('node:test');
const assert = require('node:assert/strict');
const {
  shouldSkipFullPull,
  filterLogsByWatermark,
} = require('../src/services/device/syncWatermark');

test('shouldSkipFullPull skips only when counts match and forceFull is false', () => {
  assert.deepEqual(
    shouldSkipFullPull({ remoteSize: 500, lastLogCount: 500, forceFull: false }),
    { skip: true, reason: 'no_new_logs', bufferResetDetected: false, remoteSize: 500 }
  );

  const forced = shouldSkipFullPull({ remoteSize: 500, lastLogCount: 500, forceFull: true });
  assert.equal(forced.skip, false);
  assert.equal(forced.reason, 'force_full');

  const first = shouldSkipFullPull({ remoteSize: 500, lastLogCount: null });
  assert.equal(first.skip, false);
  assert.equal(first.reason, 'no_previous_sync');

  const unavailable = shouldSkipFullPull({ remoteSize: null, lastLogCount: 500 });
  assert.equal(unavailable.skip, false);
  assert.equal(unavailable.reason, 'remote_size_unavailable');

  const grew = shouldSkipFullPull({ remoteSize: 512, lastLogCount: 500 });
  assert.equal(grew.skip, false);
  assert.equal(grew.reason, 'new_logs_available');

  const reset = shouldSkipFullPull({ remoteSize: 10, lastLogCount: 500 });
  assert.equal(reset.skip, false);
  assert.equal(reset.reason, 'buffer_reset_detected');
  assert.equal(reset.bufferResetDetected, true);
});

test('filterLogsByWatermark keeps overlap window and unparseable records while dropping old logs', () => {
  const logs = [
    { enrollId: '1', checkTime: '2026-12-24T08:00:00.000Z' }, // old -> drop
    { enrollId: '2', checkTime: '2026-12-24T08:56:00.000Z' }, // inside 5m overlap -> keep
    { enrollId: '3', checkTime: '2026-12-24T09:05:00.000Z' }, // new -> keep
    { enrollId: '4', checkTime: 'not-a-date' },               // unparseable -> keep safely
  ];

  const result = filterLogsByWatermark(logs, '2026-12-24T09:00:00.000Z');
  assert.equal(result.applied, true);
  assert.equal(result.skippedCount, 1);
  assert.deepEqual(
    result.candidates.map((r) => r.enrollId),
    ['2', '3', '4']
  );
  assert.equal(result.newestPunchTime, '2026-12-24T09:05:00.000Z');

  const full = filterLogsByWatermark(logs, '2026-12-24T09:00:00.000Z', { forceFull: true });
  assert.equal(full.applied, false);
  assert.equal(full.candidates.length, 4);
  assert.equal(full.skippedCount, 0);
});
