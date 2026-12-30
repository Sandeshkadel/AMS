const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyPunctuality } = require('../src/services/punctuality');

function at(hour, minute) {
  return new Date(2026, 0, 1, hour, minute, 0, 0);
}

test('punctuality classifies an early arrival with on-time checkout', () => {
  const result = classifyPunctuality({
    firstCheckIn: at(8, 45),
    lastCheckOut: at(17, 0),
    shiftStart: '09:00',
    shiftEnd: '17:00',
    lateThresholdMinutes: 15,
  });

  assert.equal(result.key, 'early_bird');
  assert.equal(result.check_in.bucket, 'early');
  assert.equal(result.check_in.diff_minutes, 15);
  assert.equal(result.check_out.bucket, 'on_time');
});

test('punctuality classifies check-in after the configured threshold as late', () => {
  const result = classifyPunctuality({
    firstCheckIn: at(9, 16),
    lastCheckOut: at(17, 0),
    shiftStart: '09:00',
    shiftEnd: '17:00',
    lateThresholdMinutes: 15,
  });

  assert.equal(result.key, 'late');
  assert.equal(result.check_in.bucket, 'late');
  assert.equal(result.check_in.diff_minutes, -16);
});

test('punctuality preserves a useful profile when checkout is missing', () => {
  const result = classifyPunctuality({
    firstCheckIn: at(9, 5),
    lastCheckOut: null,
    shiftStart: '09:00',
    shiftEnd: '17:00',
    lateThresholdMinutes: 15,
  });

  assert.equal(result.key, 'no_check_out');
  assert.equal(result.check_in.bucket, 'on_time');
  assert.equal(result.check_out, null);
});
