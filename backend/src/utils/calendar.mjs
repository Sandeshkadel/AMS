// Shared civil-date calendar for the backend and Vite frontend.
// Original compressed table ported from bikram-sambat-js (Puncoz Nepal).
// Historical/provisional rows retain the legacy table, not a new accuracy claim.
// Verified 2082/2083 corrections: see docs/CALENDAR_CONSISTENCY_2026-11-24.md.
// All month lengths, conversion directions and ranges use one contiguous index.
export const BS_MIN_YEAR = 1970;
export const BS_MAX_YEAR = 2100;

// Each BS month can contain either of two lengths depending on the year. The
// per-year sequence is encoded in MONTH_REFERENCES below.
const BS_MONTH_TOTAL_DAYS = [
  [30, 31],
  [31, 32],
  [31, 32],
  [31, 32],
  [31, 32],
  [30, 31],
  [29, 30],
  [29, 30],
  [29, 30],
  [29, 30],
  [29, 30],
  [30, 31],
];

// Run-length encoded month-length pattern per BS month (index 0-11).
const MONTH_REFERENCES = [
  [0, 1, 1, 22, 1, 3, 1, 1, 1, 3, 1, 22, 1, 3, 1, 3, 1, 22, 1, 3, 1, 19, 1, 3, 1, 1, 3, 1, 2, 2, 1, 3, 1],
  [1, 2, 2, 2, 2, 2, 2, 1, 3, 1, 3, 1, 2, 2, 2, 3, 2, 2, 2, 1, 3, 1, 3, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 3, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 3, 1, 2, 2, 2, 2, 2, 1, 1, 1, 2, 2, 2, 2, 2, 1, 3, 1, 1, 2],
  [0, 1, 2, 1, 3, 1, 3, 1, 2, 2, 2, 2, 2, 2, 2, 2, 3, 2, 2, 2, 2, 2, 2, 2, 2, 1, 3, 1, 3, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 3, 1, 3, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 3, 1, 3, 1, 1, 1, 1, 2, 2, 2, 2, 2, 1, 3, 1, 1, 2],
  [1, 2, 1, 3, 1, 3, 1, 3, 1, 3, 1, 3, 1, 3, 1, 3, 1, 3, 1, 3, 1, 3, 1, 3, 1, 3, 1, 3, 1, 2, 2, 2, 1, 3, 1, 3, 1, 3, 1, 3, 1, 3, 1, 2, 2, 2, 1, 3, 1, 3, 1, 3, 1, 3, 1, 3, 1, 3, 2, 2, 1, 3, 1, 2, 2, 2, 1, 2],
  [59, 1, 26, 1, 28, 1, 2, 1, 12],
  [0, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 3, 1, 3, 1, 3, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 3, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 3, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 5, 1, 1, 2, 2, 1, 3, 1, 2, 1, 2],
  [0, 12, 1, 3, 1, 3, 1, 5, 1, 11, 1, 3, 1, 3, 1, 18, 1, 3, 1, 3, 1, 18, 1, 3, 1, 3, 1, 27, 1, 2],
  [1, 2, 2, 2, 2, 1, 2, 2, 2, 2, 2, 2, 2, 3, 1, 3, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 2, 2, 2, 15, 2, 4],
  [0, 1, 2, 2, 2, 2, 1, 3, 1, 3, 1, 3, 1, 2, 2, 2, 3, 2, 2, 2, 1, 3, 1, 3, 1, 3, 1, 2, 2, 2, 2, 2, 2, 2, 1, 3, 1, 3, 1, 3, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 3, 1, 3, 1, 2, 2, 2, 15, 2, 4],
  [1, 1, 3, 1, 3, 1, 14, 1, 3, 1, 1, 1, 3, 1, 14, 1, 3, 1, 3, 1, 3, 1, 18, 1, 3, 1, 3, 1, 3, 1, 14, 1, 3, 15, 1, 2, 1, 1],
  [0, 1, 1, 3, 1, 3, 1, 10, 1, 3, 1, 3, 1, 1, 1, 3, 1, 3, 1, 10, 1, 3, 1, 3, 1, 3, 1, 3, 1, 14, 1, 3, 1, 3, 1, 3, 1, 3, 1, 10, 1, 20, 1, 1, 1],
  [1, 2, 2, 1, 3, 1, 3, 1, 3, 1, 2, 2, 2, 2, 2, 3, 2, 2, 2, 2, 2, 1, 3, 1, 3, 1, 3, 1, 2, 2, 2, 2, 2, 2, 2, 1, 3, 1, 3, 1, 3, 1, 3, 1, 2, 2, 2, 2, 2, 2, 2, 1, 3, 1, 3, 1, 20, 3],
];

export const BS_MONTH_NAMES = ['Baisakh', 'Jestha', 'Ashadh', 'Shrawan', 'Bhadra', 'Ashwin', 'Kartik', 'Mangsir', 'Poush', 'Magh', 'Falgun', 'Chaitra'];


function legacyMonthDays(bsYear, bsMonth) {
  const totalYears = bsYear + 1 - BS_MIN_YEAR;
  const monthData = MONTH_REFERENCES[bsMonth - 1];
  let yearCount = 0;
  for (let i = 0; i < monthData.length; i++) {
    if (monthData[i] === 0) continue;
    const index = i % 2;
    yearCount += monthData[i];
    if (totalYears <= yearCount) {
      const pair = BS_MONTH_TOTAL_DAYS[bsMonth - 1];
      if ((bsYear === 2085 && bsMonth === 5) || (bsYear === 2088 && bsMonth === 5)) return pair[index] - 2;
      if (bsYear === 2081 && bsMonth === 2) return pair[index + 1];
      if (bsYear === 2081 && bsMonth === 3) return pair[index - 1];
      if (bsYear === 2081 && bsMonth === 11) return pair[index] - 1;
      if (bsYear === 2081 && bsMonth === 12) return pair[index] + 1;
      return pair[index];
    }
  }
  return 0;
}


const VERIFIED_MONTH_LENGTHS = Object.freeze({
  2082: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
  2083: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
});

const DAY_MS = 86400000;
const FIRST_AD_DAY = Date.UTC(1913, 3, 13) / DAY_MS;
const MONTHS = [];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function daysInBsMonth(year, month) {
  if (!Number.isInteger(year) || !Number.isInteger(month) ||
      year < BS_MIN_YEAR || year > BS_MAX_YEAR || month < 1 || month > 12) return 0;
  return VERIFIED_MONTH_LENGTHS[year]?.[month - 1] ?? legacyMonthDays(year, month);
}

let cursor = FIRST_AD_DAY;
for (let year = BS_MIN_YEAR; year <= BS_MAX_YEAR; year++) {
  for (let month = 1; month <= 12; month++) {
    const days = daysInBsMonth(year, month);
    if (!Number.isInteger(days) || days < 29 || days > 32) {
      throw new Error('Invalid BS month-length table: ' + year + '-' + month);
    }
    MONTHS.push({ year, month, start: cursor, days });
    cursor += days;
  }
}
const END_AD_DAY = cursor;

const pad = (n) => String(n).padStart(2, '0');
const format = ({ year, month, day }) => `${year}-${pad(month)}-${pad(day)}`;

function split(input) {
  const match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(String(input));
  if (!match) throw new RangeError('Invalid calendar date: ' + input);
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
}

function adDay(input) {
  // Date objects retain the existing local-civil-date contract. Strings
  // represent civil dates (including the leading date of a stored timestamp).
  const parts = input instanceof Date
    ? { year: input.getFullYear(), month: input.getMonth() + 1, day: input.getDate() }
    : split(String(input).trim().split(/[T ]/)[0]);
  const d = new Date(0);
  d.setUTCFullYear(parts.year, parts.month - 1, parts.day);
  if (!Number.isFinite(d.getTime()) || d.getUTCFullYear() !== parts.year ||
      d.getUTCMonth() + 1 !== parts.month || d.getUTCDate() !== parts.day) {
    throw new RangeError('Invalid Gregorian date: ' + input);
  }
  return d.getTime() / DAY_MS;
}

function adKey(day) {
  const d = new Date(day * DAY_MS);
  return format({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() });
}

function monthEntry(year, month) {
  if (!daysInBsMonth(year, month)) throw new RangeError('Unsupported BS year/month: ' + year + '-' + month);
  return MONTHS[(year - BS_MIN_YEAR) * 12 + month - 1];
}

export function parseBsDate(input) {
  const parts = split(input);
  const days = daysInBsMonth(parts.year, parts.month);
  if (parts.day < 1 || parts.day > days) throw new RangeError('Invalid or unsupported BS date: ' + input);
  return parts;
}

export function bsToAd(input) {
  const { year, month, day } = parseBsDate(input);
  return adKey(monthEntry(year, month).start + day - 1);
}

export function adToBs(input) {
  const day = adDay(input);
  if (day < FIRST_AD_DAY || day >= END_AD_DAY) {
    throw new RangeError('Gregorian date outside supported BS calendar: ' + input);
  }
  // Find the actual month start, including both sides of New Year.
  let low = 0;
  let high = MONTHS.length - 1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    const entry = MONTHS[mid];
    if (day < entry.start) high = mid - 1;
    else if (day >= entry.start + entry.days) low = mid + 1;
    else return format({ year: entry.year, month: entry.month, day: day - entry.start + 1 });
  }
  throw new RangeError('Calendar index has no matching date');
}

export function addDays(input, delta) {
  if (!Number.isInteger(delta)) throw new RangeError('Day offset must be an integer');
  return adKey(adDay(input) + delta);
}

export function weekdayName(input) {
  return WEEKDAYS[new Date(adDay(input) * DAY_MS).getUTCDay()];
}

export function todayAd() {
  return adKey(adDay(new Date()));
}

export function bsToday() {
  return adToBs(todayAd());
}

export function bsMonthRange(year, month) {
  const entry = monthEntry(year, month);
  return {
    startAd: adKey(entry.start),
    endAd: adKey(entry.start + entry.days - 1),
    days: entry.days,
    nextMonthStartAd: adKey(entry.start + entry.days),
  };
}

export function bsMonthName(month) {
  return BS_MONTH_NAMES[month - 1] || '';
}
