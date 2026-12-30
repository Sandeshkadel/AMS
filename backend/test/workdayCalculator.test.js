const test = require('node:test');
const assert = require('node:assert/strict');
const { calculateWorkday } = require('../src/services/workdayCalculator');

const date = '2026-12-29';
const options = { date, businessDate: '2026-12-30', shiftStart: '10:00', shiftEnd: '18:00' };
function punches(times, punchDate = date) {
  return times.map(([time, check_type, raw]) => ({
    check_time: punchDate + ' ' + (String(time).length === 5 ? time + ':00' : time),
    check_type,
    ...(raw === undefined ? {} : { device_raw_state: raw }),
  }));
}
const IN = 'check_in';
const OUT = 'check_out';

test('credits a normal day with one 30-minute lunch', () => {
  const result = calculateWorkday(punches([['10:00', IN], ['13:00', OUT], ['13:30', IN], ['18:00', OUT]]), options);
  assert.equal(result.state, 'ok');
  assert.equal(result.requiredMinutes, 450);
  assert.equal(result.workedMinutes, 450);
  assert.equal(result.differenceMinutes, 0);
  assert.equal(result.lunchBreakMinutes, 30);
});

test('supports unlimited punches and deducts only breaks beyond the lunch allowance', () => {
  const result = calculateWorkday(punches([
    ['10:00', IN], ['11:00', OUT], ['11:07', IN], ['13:00', OUT], ['13:30', IN],
    ['15:00', OUT], ['15:10', IN], ['16:30', OUT], ['16:36', IN], ['18:00', OUT],
  ]), options);
  assert.equal(result.events.length, 10);
  assert.equal(result.totalAwayMinutes, 53);
  assert.equal(result.lunchBreakMinutes, 30);
  assert.equal(result.excessAwayMinutes, 23);
  assert.equal(result.workedMinutes, 427);
  assert.equal(result.differenceMinutes, -23);
});

test('a 45-minute lunch creates a 15-minute shortfall', () => {
  const result = calculateWorkday(punches([['10:00', IN], ['13:00', OUT], ['13:45', IN], ['18:00', OUT]]), options);
  assert.equal(result.workedMinutes, 435);
  assert.equal(result.differenceMinutes, -15);
});

test('a 20-minute lunch does not create extra credit', () => {
  const result = calculateWorkday(punches([['10:00', IN], ['13:00', OUT], ['13:20', IN], ['18:00', OUT]]), options);
  assert.equal(result.workedMinutes, 450);
  assert.equal(result.differenceMinutes, 0);
});

test('arrival at 14:00 is an automatic half day measured from 14:00', () => {
  const result = calculateWorkday(punches([['14:00', IN], ['18:00', OUT]]), {
    ...options, halfDayCutoff: '13:00', halfDayStart: '14:00', halfDayMinutes: 225,
  });
  assert.equal(result.dayType, 'half_day');
  assert.equal(result.requiredMinutes, 225);
  assert.equal(result.workedMinutes, 225);
  assert.equal(result.differenceMinutes, 0);
});

test('a half-day arrival before 14:00 starts credit at 14:00', () => {
  const result = calculateWorkday(punches([['13:30', IN], ['18:00', OUT]]), options);
  assert.equal(result.dayType, 'half_day');
  assert.equal(result.workedMinutes, 225);
  assert.equal(result.differenceMinutes, 0);
});

test('a late half-day arrival is deducted from the 14:00 start', () => {
  const result = calculateWorkday(punches([['14:10', IN], ['18:00', OUT]]), options);
  assert.equal(result.dayType, 'half_day');
  assert.equal(result.workedMinutes, 215);
  assert.equal(result.differenceMinutes, -10);
});

test('checkout at 17:59 is one minute short', () => {
  const result = calculateWorkday(punches([['10:00', IN], ['17:59', OUT]]), options);
  assert.equal(result.workedMinutes, 449);
  assert.equal(result.differenceMinutes, -1);
});

test('checkout after 18:00 is shown but not credited as overtime', () => {
  const result = calculateWorkday(punches([['10:00', IN], ['13:00', OUT], ['13:30', IN], ['19:30', OUT]]), options);
  assert.equal(result.events[3].time, '19:30');
  assert.equal(result.workedMinutes, 450);
  assert.equal(result.differenceMinutes, 0);
});

test('arrival after 18:00 receives no work credit and does not trigger an automatic half day', () => {
  const result = calculateWorkday(punches([['18:30', IN], ['19:00', OUT]]), options);
  assert.equal(result.dayType, 'full_day');
  assert.equal(result.workedMinutes, 0);
  assert.equal(result.differenceMinutes, -450);
});

test('rejects a repeated IN instead of guessing how to repair it', () => {
  const result = calculateWorkday(punches([['10:00', IN], ['10:03', IN], ['18:00', OUT]]), options);
  assert.equal(result.state, 'needs_fix');
  assert.ok(result.errors.some((error) => error.includes('repeated IN')));
  assert.equal(result.workedMinutes, null);
});

test('a past day ending in IN needs fixing while today remains in progress', () => {
  const records = punches([['10:00', IN]]);
  const past = calculateWorkday(records, options);
  const today = calculateWorkday(records.map((p) => ({ ...p, check_time: '2026-12-30 10:00:00' })), {
    ...options, date: '2026-12-30', businessDate: '2026-12-30', currentSeconds: 12 * 3600,
  });
  assert.equal(past.state, 'needs_fix');
  assert.equal(today.state, 'in_progress');
});

test('keeps minute truncation but rejects exact same-second duplicate timestamps', () => {
  const withinMinute = calculateWorkday(punches([['10:00:10', IN], ['10:00:59', OUT]]), options);
  assert.equal(withinMinute.state, 'ok');
  assert.equal(withinMinute.sessions[0].durationMinutes, 0);
  const duplicate = calculateWorkday(punches([['10:00:30', IN], ['10:00:30', OUT]]), options);
  assert.equal(duplicate.state, 'needs_fix');
  assert.ok(duplicate.errors.some((error) => error.includes('same timestamp')));
});

test('supports device-marked lunch breaks even outside the default lunch window', () => {
  const result = calculateWorkday(punches([['10:00', IN], ['11:00', OUT, 2], ['11:30', IN, 3], ['18:00', OUT]]), options);
  assert.equal(result.lunchBreakMinutes, 30);
  assert.equal(result.workedMinutes, 450);
});

test('keeps unmarked breaks outside the lunch window fully unpaid', () => {
  const result = calculateWorkday(punches([['10:00', IN], ['11:00', OUT], ['11:10', IN], ['18:00', OUT]]), options);
  assert.equal(result.lunchBreakMinutes, 0);
  assert.equal(result.workedMinutes, 440);
});

test('keeps broken days out of totals while retaining clear provisional sessions', () => {
  const result = calculateWorkday(punches([['10:00', IN], ['11:00', OUT], ['11:10', IN], ['11:15', IN], ['18:00', OUT]]), options);
  assert.equal(result.state, 'needs_fix');
  assert.equal(result.workedMinutes, null);
  assert.equal(result.sessions.length, 1);
});


test('ignores but displays an immediate same-button double press within two minutes', () => {
  const result = calculateWorkday(punches([
    ['10:00', IN], ['10:01', IN], ['13:00', OUT], ['13:30', IN], ['18:00', OUT],
  ]), { ...options, doublePressWindowSeconds: 120 });
  assert.equal(result.state, 'ok');
  assert.equal(result.events.length, 5);
  assert.equal(result.events[1].ignored, true);
  assert.equal(result.workedMinutes, 450);
});

test('does not hide a repeated same-button punch after the double-press window', () => {
  const result = calculateWorkday(punches([
    ['10:00', IN], ['10:03', IN], ['18:00', OUT],
  ]), { ...options, doublePressWindowSeconds: 120 });
  assert.equal(result.state, 'needs_fix');
  assert.ok(result.errors.some((error) => error.includes('repeated IN')));
});

test('HR-approved absence and leave days do not require biometric punches', () => {
  const absent = calculateWorkday([], { ...options, manualDayType: 'absent' });
  const leave = calculateWorkday([], { ...options, manualDayType: 'leave' });
  assert.equal(absent.state, 'ok');
  assert.equal(absent.counted, false);
  assert.equal(absent.requiredMinutes, 0);
  assert.equal(leave.status, 'Leave');
  assert.equal(leave.counted, false);
});

test('official duty without physical punches receives a full-day credit', () => {
  const result = calculateWorkday([], { ...options, manualDayType: 'official_duty' });
  assert.equal(result.state, 'ok');
  assert.equal(result.requiredMinutes, 450);
  assert.equal(result.workedMinutes, 450);
  assert.equal(result.differenceMinutes, 0);
  assert.equal(result.counted, true);
});

test('HR half-day without punches is counted as a full half-day shortfall', () => {
  const result = calculateWorkday([], { ...options, manualDayType: 'half_day' });
  assert.equal(result.requiredMinutes, 225);
  assert.equal(result.workedMinutes, 0);
  assert.equal(result.differenceMinutes, -225);
  assert.equal(result.counted, true);
});

test('a completed current-day sequence remains provisional and is excluded from totals', () => {
  const result = calculateWorkday(punches([
    ['10:00', IN], ['18:00', OUT],
  ], '2026-12-30'), {
    ...options,
    date: '2026-12-30',
    businessDate: '2026-12-30',
    currentSeconds: 19 * 3600,
  });
  assert.equal(result.state, 'in_progress');
  assert.equal(result.workedMinutes, 450);
  assert.equal(result.counted, false);
});
