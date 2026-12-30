const test = require('node:test');
const assert = require('node:assert/strict');
const { assertMatchingTimezone, validateTimezone } = require('../src/gateway/attendanceTimezone');

test('signed office and local AMS timezone must agree before importing local wall-clock punches', () => {
  assert.equal(assertMatchingTimezone('Asia/Kathmandu', 'Asia/Kathmandu'), 'Asia/Kathmandu');
  assert.equal(assertMatchingTimezone('UTC', 'UTC'), 'UTC');
  assert.throws(() => assertMatchingTimezone('UTC', 'Asia/Kathmandu'),
    (error) => error.code === 'ATTENDANCE_TIMEZONE_MISMATCH');
  assert.throws(() => assertMatchingTimezone('Asia/Kolkata', 'Asia/Kathmandu'),
    (error) => error.code === 'ATTENDANCE_TIMEZONE_MISMATCH');
});

test('missing or invalid timezone does not silently fallback to a system default', () => {
  for (const invalid of [undefined, '', 'Unknown/Region', 'Asia/Kathmandu; DROP TABLE employees']) {
    assert.throws(() => validateTimezone(invalid, true),
      (error) => error.code === 'TRANSFER_INVALID_TIMEZONE');
    assert.throws(() => validateTimezone(invalid, false),
      (error) => error.code === 'INVALID_LOCAL_TIMEZONE');
  }
});
