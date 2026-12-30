const test = require('node:test');
const assert = require('node:assert/strict');
const {
  countCsv,
  categoryStatusLabel,
  sessionTimes,
} = require('../src/services/attendancePeriodService');

test('period service counts punch CSV values without empty entries', () => {
  assert.equal(countCsv('2026-10-07 09:00:00,2026-10-07 13:00:00'), 2);
  assert.equal(countCsv(''), 0);
  assert.equal(countCsv(null), 0);
});

test('period status labels preserve correction and non-working semantics', () => {
  assert.equal(
    categoryStatusLabel('special', { day_status_correction: 'work_from_home' }, false, false),
    'Work From Home'
  );
  assert.equal(categoryStatusLabel('sandwich', {}, false, false), 'Sandwich Unpaid');
  assert.equal(categoryStatusLabel('holiday_paid', {}, false, false), 'Holiday (Paid)');
  assert.equal(categoryStatusLabel('unpaid', {}, true, false), 'Leave');
  assert.equal(categoryStatusLabel('unpaid', {}, false, true), 'In progress');
});

test('period service exposes first and second regular session timestamps', () => {
  const firstIn = new Date(2026, 0, 1, 9, 0);
  const firstOut = new Date(2026, 0, 1, 12, 0);
  const secondIn = new Date(2026, 0, 1, 13, 0);
  const secondOut = new Date(2026, 0, 1, 17, 0);
  assert.deepEqual(
    sessionTimes([
      { in: firstIn, out: firstOut },
      { in: secondIn, out: secondOut },
    ]),
    {
      first_in: firstIn,
      first_out: firstOut,
      second_in: secondIn,
      second_out: secondOut,
    }
  );
});
