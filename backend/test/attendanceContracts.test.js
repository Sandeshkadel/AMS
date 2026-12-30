const test = require('node:test');
const assert = require('node:assert/strict');
const {
  isStrictDate,
  normalizeBulkMarkPayload,
  normalizeBulkDeletePayload,
  normalizeOverrideReason,
} = require('../src/services/attendanceContracts');

test('strict attendance dates reject impossible calendar dates', () => {
  assert.equal(isStrictDate('2026-10-07'), true);
  assert.equal(isStrictDate('2026-02-30'), false);
  assert.equal(isStrictDate('10/07/2026'), false);
});

test('bulk mark accepts UI check-in and check-out times', () => {
  const result = normalizeBulkMarkPayload({
    employee_ids: [3, '3', '7'],
    date: '2026-10-07',
    check_in_time: '09:05',
    check_out_time: '17:30',
    notes: 'HR correction',
    is_overtime: false,
  });

  assert.equal(result.valid, true);
  assert.deepEqual(result.value.employee_ids, [3, 7]);
  assert.deepEqual(result.value.entries, [
    { check_type: 'check_in', check_time: '2026-10-07 09:05:00', is_overtime: 0 },
    { check_type: 'check_out', check_time: '2026-10-07 17:30:00', is_overtime: 0 },
  ]);
});

test('bulk mark keeps legacy check_type behavior for compatibility', () => {
  const result = normalizeBulkMarkPayload({
    employee_ids: [2],
    date: '2026-10-07',
    check_type: 'check_out',
  });

  assert.equal(result.valid, true);
  assert.deepEqual(result.value.entries, [
    { check_type: 'check_out', check_time: '2026-10-07 17:00:00', is_overtime: 0 },
  ]);
});

test('bulk mark rejects malformed times and empty employees', () => {
  assert.equal(normalizeBulkMarkPayload({ employee_ids: [], date: '2026-10-07', check_in_time: '09:00' }).valid, false);
  assert.equal(normalizeBulkMarkPayload({ employee_ids: [1], date: '2026-10-07', check_in_time: '29:00' }).valid, false);
});

test('bulk delete accepts exact record ids used by the UI', () => {
  const result = normalizeBulkDeletePayload({ ids: [10, '11', 10], override_reason: 'Duplicate punches' });
  assert.equal(result.valid, true);
  assert.deepEqual(result.value, {
    mode: 'ids',
    ids: [10, 11],
    override_reason: 'Duplicate punches',
  });
});

test('bulk delete retains legacy employee/date-range behavior', () => {
  const result = normalizeBulkDeletePayload({
    employee_ids: [4, 5],
    from: '2026-10-01',
    to: '2026-10-07',
  });
  assert.equal(result.valid, true);
  assert.equal(result.value.mode, 'range');
  assert.deepEqual(result.value.employee_ids, [4, 5]);
});

test('attendance override reason is required and bounded', () => {
  assert.equal(normalizeOverrideReason('   ').valid, false);
  assert.equal(normalizeOverrideReason('x'.repeat(501)).valid, false);
  const result = normalizeOverrideReason('  Correcting an HR entry  ');
  assert.equal(result.valid, true);
  assert.equal(result.value, 'Correcting an HR entry');
});
