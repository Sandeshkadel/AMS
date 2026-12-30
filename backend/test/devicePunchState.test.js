const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mapZkState, validateDevicePunchType } = require('../src/services/device/punchState');

test('K40 checkout and break-out map to check_out, not check_in', () => {
  for (const [state, expectedType, expectedOT] of [
    [0, 'check_in', 0],
    [1, 'check_out', 0],
    [2, 'check_out', 0],
    [3, 'check_in', 0],
    [4, 'check_in', 1],
    [5, 'check_out', 1],
  ]) {
    const interpreted = mapZkState(state);
    assert.equal(interpreted.checkType, expectedType);
    assert.equal(interpreted.isOvertime, expectedOT);
    assert.equal(mapZkState(String(state)).checkType, expectedType);
    assert.equal(validateDevicePunchType({
      inOutMode: state, checkType: expectedType, isOvertime: expectedOT,
    }).valid, true);
  }
});

test('a connector/bridge that says check_in for raw K40 checkout must be rejected', () => {
  const mismatch = validateDevicePunchType({
    inOutMode: 1, checkType: 'check_in', isOvertime: 0,
  });
  assert.deepEqual(mismatch, {
    hasRawState: true, valid: false, rawState: 1,
    expectedType: 'check_out', expectedOvertime: 0,
    actualType: 'check_in', actualOvertime: 0,
  });
  assert.equal(validateDevicePunchType({
    inOutMode: 0, checkType: 'check_out', isOvertime: 0,
  }).valid, false);
  assert.equal(validateDevicePunchType({
    inOutMode: 5, checkType: 'check_out', isOvertime: 0,
  }).valid, false, 'Overtime status must not be silently erased');
});

test('malformed raw device status cannot be treated as a valid check in/out', () => {
  for (const value of [undefined, null, '', '1abc', 6, -1, '99', {}, 1.5]) {
    assert.equal(mapZkState(value).checkType, null);
  }
  assert.equal(validateDevicePunchType({ state: '1abc', checkType: 'check_out' }).valid, false);
  // Old bridge events without raw state may still carry a known type.
  assert.equal(validateDevicePunchType({ checkType: 'check_out' }).valid, true);
  assert.equal(validateDevicePunchType({ checkType: 'unknown' }).valid, false);
});

test('both manual K40 pull and realtime events decode status using same mapping', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/services/device/zkteco.js'), 'utf8');
  assert.match(source, /const \{ mapZkState \} = require\('\.\/punchState'\)/);
  assert.match(source, /mapZkState\(r\.state\)/);
  assert.match(source, /mapZkState\(data\.state\)/);
  const ingest = fs.readFileSync(path.join(__dirname, '../src/services/device/syncService.js'), 'utf8');
  assert.match(ingest, /validateDevicePunchType\(record\)/);
  assert.match(ingest, /No attendance was created from this inconsistent record/);
});
