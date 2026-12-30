const test = require('node:test');
const assert = require('node:assert/strict');
const { validatePunchSequence } = require('../src/services/punchSequenceValidator');

const date = '2026-12-29';
const now = { businessDate: '2026-12-30', currentSeconds: 20 * 3600, timezone: 'Asia/Kathmandu' };
const IN = 'check_in';
const OUT = 'check_out';
const punches = (items, day = date) => items.map(([time, check_type], index) => ({
  id: index + 1,
  check_time: day + ' ' + time + (time.length === 5 ? ':00' : ''),
  check_type,
  is_overtime: 0,
}));

test('accepts complete alternating IN and OUT punches', () => {
  const result = validatePunchSequence(punches([
    ['10:00', IN], ['11:00', OUT], ['11:10', IN], ['18:00', OUT],
  ]), { date, ...now, doublePressWindowSeconds: 120 });
  assert.equal(result.valid, true);
  assert.equal(result.accepted.length, 4);
});

test('requires first IN and rejects two consecutive same-type punches', () => {
  const firstOut = validatePunchSequence(punches([['10:00', OUT], ['18:00', IN]]), {
    date, ...now, doublePressWindowSeconds: 0,
  });
  assert.ok(firstOut.issues.some((issue) => issue.code === 'first_must_be_in'));
  assert.equal(firstOut.accepted.length, 2, 'OUT followed by IN alternates; only the first-OUT rule is violated.');
});

test('ignores an immediate repeated button press within two minutes', () => {
  const result = validatePunchSequence(punches([
    ['10:00', IN], ['10:01', IN], ['18:00', OUT],
  ]), { date, ...now, doublePressWindowSeconds: 120 });
  assert.equal(result.valid, true);
  assert.deepEqual(result.ignoredIds, [2]);
  assert.equal(result.accepted.length, 2);
});

test('does not hide the same button repeated after two minutes', () => {
  const result = validatePunchSequence(punches([
    ['10:00', IN], ['10:03', IN], ['18:00', OUT],
  ]), { date, ...now, doublePressWindowSeconds: 120 });
  assert.equal(result.valid, false);
  assert.ok(result.issues.some((issue) => issue.code === 'must_alternate'));
});

test('rejects duplicate timestamps and future punches', () => {
  const duplicate = validatePunchSequence(punches([
    ['10:00:00', IN], ['10:00:00', OUT],
  ]), { date, ...now, doublePressWindowSeconds: 0 });
  assert.ok(duplicate.issues.some((issue) => issue.code === 'duplicate_time'));

  const future = validatePunchSequence(punches([
    ['10:00', IN], ['18:00', OUT],
  ], '2026-12-31'), { date: '2026-12-31', ...now, doublePressWindowSeconds: 0 });
  assert.ok(future.issues.some((issue) => issue.code === 'future_date'));
});

test('requires final OUT for past completed days', () => {
  const result = validatePunchSequence(punches([['10:00', IN]]), {
    date, ...now, doublePressWindowSeconds: 0,
  });
  assert.ok(result.issues.some((issue) => issue.code === 'missing_final_out'));
});

test('preserves overtime records outside regular IN/OUT validation', () => {
  const result = validatePunchSequence([
    ...punches([['10:00', IN], ['18:00', OUT]]),
    { id: 3, check_time: date + ' 19:00:00', check_type: IN, is_overtime: 1 },
  ], { date, ...now, doublePressWindowSeconds: 0 });
  assert.equal(result.valid, true);
  assert.equal(result.accepted.length, 2);
});
