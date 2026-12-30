const test = require('node:test');
const assert = require('node:assert/strict');
const { duplicateWindowStart, findNearDuplicate } = require('../src/gateway/attendanceDuplicatePolicy');

test('duplicate interval uses SQLite wall-clock time and handles day rollover', () => {
  assert.equal(duplicateWindowStart('2026-10-12 09:00:00', 3 * 60 * 1000),
    '2026-10-12 08:57:00');
  assert.equal(duplicateWindowStart('2026-10-12 00:01:00', 3 * 60 * 1000),
    '2026-10-11 23:58:00');
  assert.equal(duplicateWindowStart('2026-10-12 09:00:00', 0), null);
});

test('invalid dates or unsafe duplicate gaps are rejected rather than imported', () => {
  assert.throws(() => duplicateWindowStart('2026-02-30 09:00:00', 60_000),
    (error) => error.code === 'INVALID_ATTENDANCE_TIME');
  assert.throws(() => duplicateWindowStart('2026-10-12 09:00:00', -1000),
    (error) => error.code === 'INVALID_DUPLICATE_INTERVAL');
  assert.throws(() => duplicateWindowStart('2026-10-12 09:00:00', Number.MAX_SAFE_INTEGER),
    (error) => error.code === 'INVALID_DUPLICATE_INTERVAL');
});

test('near-duplicate query only looks backward at same employee and punch type', () => {
  let args;
  const db = { prepare(sql) {
    assert.match(sql, /employee_id = \?/);
    assert.match(sql, /check_type = \?/);
    return { get(...values) { args = values; return { id: 101 }; } };
  }};
  assert.deepEqual(findNearDuplicate(db, {
    employeeId: 3, checkTime: '2026-10-12 09:00:00',
    checkType: 'check_in', gapMs: 120_000,
  }), { id: 101 });
  assert.deepEqual(args, [3, '2026-10-12 08:58:00', '2026-10-12 09:00:00', 'check_in']);
  assert.equal(findNearDuplicate(db, {
    employeeId: 3, checkTime: '2026-10-12 09:00:00',
    checkType: 'check_out', gapMs: 0,
  }), null);
});
