const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { DEFAULT_SETTINGS, SETTINGS_META, SETTINGS_GROUPS } = require('../src/services/settings');
const { calculateDiffs, cleanPunches } = require('../src/services/formattedAttendanceService');

const keys = [
  'formatted_standard_check_in',
  'formatted_standard_check_out',
  'standard_lunch_minutes',
  'formatted_correction_window_minutes',
];

test('all functional formatted-table settings are exposed in dedicated global Settings section', () => {
  assert.ok(SETTINGS_GROUPS.some((group) => group.id === 'formatted_attendance'));
  for (const key of keys) {
    assert.equal(SETTINGS_META[key]?.group, 'formatted_attendance', key);
    assert.ok(Object.hasOwn(DEFAULT_SETTINGS, key), `Must preserve persisted key ${key}`);
  }
});

test('changing standard in/out and lunch inputs changes actual formatted attendance calculations', () => {
  const times = {
    checkIn: '2026-10-12 10:20:00',
    out1: '2026-10-12 14:00:00',
    in2: '2026-10-12 14:45:00',
    out2: '2026-10-12 17:50:00',
  };
  const standard = calculateDiffs({
    ...times, shiftStart: '10:00', shiftEnd: '18:00', standardLunchMinutes: 30,
  });
  assert.equal(standard.d1, '-0h 20m');
  assert.equal(standard.d2, '-0h 15m');
  assert.equal(standard.d3, '-0h 10m');
  const changed = calculateDiffs({
    ...times, shiftStart: '10:30', shiftEnd: '17:30', standardLunchMinutes: 45,
  });
  assert.equal(changed.d1, '0h 00m');
  assert.equal(changed.d2, '0h 00m');
  assert.equal(changed.d3, '0h 00m');
  assert.notEqual(standard.working_hour_excl, changed.working_hour_excl);
});

test('correction window changes which nearby repeated punches are considered anomalies', () => {
  const records = [
    { check_time: '2026-10-12 10:00:00', check_type: 'check_in' },
    { check_time: '2026-10-12 10:06:00', check_type: 'check_in' },
    { check_time: '2026-10-12 14:00:00', check_type: 'check_out' },
  ];
  const within10 = cleanPunches(records, 10);
  const within5 = cleanPunches(records, 5);
  assert.equal(within10.exceptions.some((item) => item.reason.includes('Repeated')), true);
  assert.equal(within5.exceptions.some((item) => item.reason.includes('Repeated')), false);
});

test('formatted attendance still loads saved settings through getCachedSettings', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/services/formattedAttendanceService.js'), 'utf8');
  assert.match(source, /const settings = getCachedSettings\(\)/);
  for (const key of keys) assert.ok(source.includes(`settings.${key}`), key);
});
