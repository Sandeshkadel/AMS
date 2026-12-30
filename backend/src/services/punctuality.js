// Punctuality classification for a single employee-day, derived purely from
// the first regular check-in, the last regular check-out and the employee's
// effective shift. Pure functions with no DB access — unit-testable.
//
// Check-in buckets compare against the shift start:
//   early    → before shift start
//   on_time  → shift start .. shift start + late threshold
//   late     → after shift start + late threshold
// Check-out buckets use the same threshold as a symmetric tolerance around the
// shift end:
//   early    → before shift end - late threshold
//   on_time  → shift end - late threshold .. shift end + late threshold
//   late     → after shift end + late threshold
//
// diff_minutes is signed: positive = early, negative = late.

const MATRIX = {
  'early|on_time': { key: 'early_bird', label: 'Early Bird', tone: 'good' },
  'early|early': { key: 'early_leaver', label: 'Early Leaver', tone: 'warn' },
  'early|late': { key: 'turtle', label: 'Turtle', tone: 'warn' },
  'on_time|on_time': { key: 'on_time', label: 'On Time', tone: 'good' },
  'on_time|early': { key: 'early_leaver', label: 'Early Leaver', tone: 'warn' },
  'on_time|late': { key: 'extended_day', label: 'Extended Day', tone: 'info' },
  'late|on_time': { key: 'late', label: 'Late', tone: 'bad' },
  'late|late': { key: 'late', label: 'Late', tone: 'bad' },
  'late|early': { key: 'late_early_leave', label: 'Late & Early Leave', tone: 'bad' },
};

function toMinutes(date) {
  return date.getHours() * 60 + date.getMinutes();
}

function parseTime(str) {
  if (!str || typeof str !== 'string') return null;
  const [h, m] = str.split(':').map(Number);
  if (!Number.isInteger(h) || !Number.isInteger(m)) return null;
  return h * 60 + m;
}

function bucketCheckIn(inMin, shiftStartMin, threshold) {
  if (inMin < shiftStartMin) return 'early';
  if (inMin <= shiftStartMin + threshold) return 'on_time';
  return 'late';
}

function bucketCheckOut(outMin, shiftEndMin, threshold) {
  if (outMin < shiftEndMin - threshold) return 'early';
  if (outMin <= shiftEndMin + threshold) return 'on_time';
  return 'late';
}

function classifyPunctuality({ firstCheckIn, lastCheckOut, shiftStart, shiftEnd, lateThresholdMinutes }) {
  const threshold = Number.isFinite(parseInt(lateThresholdMinutes, 10)) ? parseInt(lateThresholdMinutes, 10) : 15;
  const shiftStartMin = parseTime(shiftStart);
  const shiftEndMin = parseTime(shiftEnd);

  if (shiftStartMin == null || shiftEndMin == null) return null;
  if (!firstCheckIn && !lastCheckOut) return null;

  const inBucket = firstCheckIn ? bucketCheckIn(toMinutes(firstCheckIn), shiftStartMin, threshold) : null;
  const outBucket = lastCheckOut ? bucketCheckOut(toMinutes(lastCheckOut), shiftEndMin, threshold) : null;

  const common = {
    shift_start: shiftStart,
    shift_end: shiftEnd,
    late_threshold_minutes: threshold,
  };

  if (inBucket && !outBucket) {
    return {
      ...common,
      key: 'no_check_out',
      label: 'No Check-out',
      tone: 'warn',
      check_in: { bucket: inBucket, diff_minutes: shiftStartMin - toMinutes(firstCheckIn) },
      check_out: null,
    };
  }

  if (!inBucket && outBucket) {
    return {
      ...common,
      key: 'no_check_in',
      label: 'No Check-in',
      tone: 'warn',
      check_in: null,
      check_out: { bucket: outBucket, diff_minutes: shiftEndMin - toMinutes(lastCheckOut) },
    };
  }

  const entry = MATRIX[`${inBucket}|${outBucket}`];
  return {
    ...common,
    ...entry,
    check_in: { bucket: inBucket, diff_minutes: shiftStartMin - toMinutes(firstCheckIn) },
    check_out: { bucket: outBucket, diff_minutes: shiftEndMin - toMinutes(lastCheckOut) },
  };
}

module.exports = { classifyPunctuality };
