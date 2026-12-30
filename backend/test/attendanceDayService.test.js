const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseCsvDates,
  timeStringToDate,
  sumSessionHours,
} = require('../src/services/attendanceDayService');

test('attendance day service parses comma-separated punch timestamps safely', () => {
  const dates = parseCsvDates('2026-10-07 09:00:00, 2026-10-07 13:00:00, invalid');
  assert.equal(dates.length, 2);
  assert.equal(dates[0] instanceof Date, true);
});

test('attendance day service converts a time string to a stable clock date', () => {
  const value = timeStringToDate('09:15:30');
  assert.equal(value.getHours(), 9);
  assert.equal(value.getMinutes(), 15);
  assert.equal(value.getSeconds(), 30);
});

test('attendance day service sums only complete positive sessions', () => {
  const sessions = [
    { in: new Date(2026, 0, 1, 9, 0), out: new Date(2026, 0, 1, 12, 0) },
    { in: new Date(2026, 0, 1, 13, 0), out: new Date(2026, 0, 1, 17, 30) },
    { in: new Date(2026, 0, 1, 18, 0), out: null },
  ];
  assert.equal(sumSessionHours(sessions), 7.5);
});
