// Day-status corrections let HR override an employee's daily attendance
// outcome without touching raw punch records. The system is attendance-driven:
// no attendance on a working day means Absent, and HR corrects the rare cases
// where that would be wrong (forgot to punch, official duty, WFH, training,
// business trip, half day, or an explicit absent/leave day).
//
// A correction takes precedence over the raw punch record when classifying a
// day:
//   - present-like  -> the day is NOT absent (counts toward present)
//   - away-like     -> the day IS away (counts toward unpaid leave)
// Special statuses (official duty / WFH / training / business trip / half day)
// are present-like but shown separately in reports.

const PRESENT_LIKE = new Set([
  'present',
  'half_day',
  'official_duty',
  'work_from_home',
  'training',
  'business_trip',
]);

const AWAY_LIKE = new Set(['absent', 'leave']);

const SPECIAL = new Set([
  'official_duty',
  'work_from_home',
  'training',
  'business_trip',
]);

function isPresentLike(status) {
  return PRESENT_LIKE.has(status);
}

function isAwayLike(status) {
  return AWAY_LIKE.has(status);
}

function isSpecial(status) {
  return SPECIAL.has(status);
}

const STATUS_OPTIONS = [
  { value: 'present', label: 'Present' },
  { value: 'absent', label: 'Absent' },
  { value: 'half_day', label: 'Half Day' },
  { value: 'official_duty', label: 'Official Duty' },
  { value: 'work_from_home', label: 'Work From Home' },
  { value: 'training', label: 'Training' },
  { value: 'business_trip', label: 'Business Trip' },
  { value: 'leave', label: 'Leave' },
];

const STATUS_LABELS = Object.fromEntries(STATUS_OPTIONS.map(o => [o.value, o.label]));

// Classify one employee-day into a report category. Precedence:
//   correction > sandwiched block > holiday > weekend > attendance > absence
// Returns one of:
//   'present' | 'late' | 'half_day' | 'special' (OD/WFH/training/trip) |
//   'unpaid' (absence / corrected away / historical leave) |
//   'sandwich' (non-working block converted to unpaid) |
//   'holiday_paid' | 'weekend' | 'not_joined'
function classifyDay({
  isWeekendDay = false,
  isHoliday = false,
  isSandwich = false,
  hasAttendance = false,
  isLate = false,
  correction = null,
  onManualLeave = false,
} = {}) {
  if (correction) {
    if (correction === 'absent' || correction === 'leave') return 'unpaid';
    if (correction === 'half_day') return 'half_day';
    if (isSpecial(correction)) return 'special';
    return 'present';
  }
  if (isSandwich) return 'sandwich';
  if (isHoliday) return 'holiday_paid';
  if (isWeekendDay) return 'weekend';
  if (hasAttendance) return isLate ? 'late' : 'present';
  if (onManualLeave) return 'unpaid';
  return 'unpaid';
}

// Present-like report categories that count as a day worked (for the
// attendance rate and the "present" total).
const WORKED_CATEGORIES = new Set(['present', 'late', 'half_day', 'special']);

module.exports = {
  PRESENT_LIKE,
  AWAY_LIKE,
  SPECIAL,
  isPresentLike,
  isAwayLike,
  isSpecial,
  STATUS_OPTIONS,
  STATUS_LABELS,
  classifyDay,
  WORKED_CATEGORIES,
};
