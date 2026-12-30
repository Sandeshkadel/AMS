const test = require('node:test');
const assert = require('node:assert/strict');
const { calculateDailyWorkingSummary } = require('../src/services/punchSession');
const { formatAllPunchesText, buildExportSessionColumns } = require('../src/services/exportFormatter');
const {
  FORMATTED_EXPORT_HEADERS,
  projectFormattedAttendanceRow,
} = require('../src/services/formattedAttendanceService');

test('calculateDailyWorkingSummary handles 6-punch days in both hours modes', () => {
  const records = [
    { id: 1, check_time: '2026-12-28 09:00:00', check_type: 'check_in', is_overtime: 0 },
    { id: 2, check_time: '2026-12-28 12:00:00', check_type: 'check_out', is_overtime: 0 },
    { id: 3, check_time: '2026-12-28 13:00:00', check_type: 'check_in', is_overtime: 0 },
    { id: 4, check_time: '2026-12-28 15:00:00', check_type: 'check_out', is_overtime: 0 },
    { id: 5, check_time: '2026-12-28 15:30:00', check_type: 'check_in', is_overtime: 0 },
    { id: 6, check_time: '2026-12-28 18:00:00', check_type: 'check_out', is_overtime: 0 },
  ];

  const paired = calculateDailyWorkingSummary(records, { mode: 'every_valid_pair' });
  assert.equal(paired.punch_count, 6);
  assert.equal(paired.overflow_punches.length, 2);
  assert.equal(paired.session_pairs.length, 3);
  // 3h + 2h + 2.5h = 7.5h = 27000s
  assert.equal(paired.calculated_work_seconds, 27000);
  assert.ok(paired.anomalies.some((a) => a.code === 'extra_punches'));

  const span = calculateDailyWorkingSummary(records, { mode: 'first_in_last_out' });
  // 09:00 -> 18:00 = 9h = 32400s
  assert.equal(span.calculated_work_seconds, 32400);
});

test('calculateDailyWorkingSummary flags odd punch count as missing_out', () => {
  const records = [
    { id: 1, check_time: '2026-12-28 09:00:00', check_type: 'check_in', is_overtime: 0 },
    { id: 2, check_time: '2026-12-28 12:00:00', check_type: 'check_out', is_overtime: 0 },
    { id: 3, check_time: '2026-12-28 13:00:00', check_type: 'check_in', is_overtime: 0 },
  ];
  const result = calculateDailyWorkingSummary(records, { mode: 'every_valid_pair' });
  assert.ok(result.anomalies.some((a) => a.code === 'missing_out'));
  assert.equal(result.calculated_work_seconds, 3 * 3600);
});

test('Excel export headers and projection include Punch Count and All Punches for 6-punch days', () => {
  const allPunches = [
    { id: 1, check_time: '2026-12-28 09:00:00', check_type: 'check_in', is_overtime: 0 },
    { id: 2, check_time: '2026-12-28 12:00:00', check_type: 'check_out', is_overtime: 0 },
    { id: 3, check_time: '2026-12-28 13:00:00', check_type: 'check_in', is_overtime: 0 },
    { id: 4, check_time: '2026-12-28 15:00:00', check_type: 'check_out', is_overtime: 0 },
    { id: 5, check_time: '2026-12-28 15:30:00', check_type: 'check_in', is_overtime: 0 },
    { id: 6, check_time: '2026-12-28 18:00:00', check_type: 'check_out', is_overtime: 0 },
  ];

  assert.ok(FORMATTED_EXPORT_HEADERS.includes('Punch Count'));
  assert.ok(FORMATTED_EXPORT_HEADERS.includes('All Punches'));

  const projected = projectFormattedAttendanceRow({
    date: '2026-12-28',
    punch_count: 6,
    all_punches: allPunches,
  });
  assert.equal(projected['Punch Count'], 6);
  assert.equal(
    projected['All Punches'],
    '09:00:00 IN | 12:00:00 OUT | 13:00:00 IN | 15:00:00 OUT | 15:30:00 IN | 18:00:00 OUT'
  );
  assert.equal(formatAllPunchesText(allPunches), projected['All Punches']);

  const dynamicCols = buildExportSessionColumns({ maxSessions: 6 });
  assert.ok(dynamicCols.headers.includes('Session 6 Check In'));
});
