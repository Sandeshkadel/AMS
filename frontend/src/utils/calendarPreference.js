import { adToBs, bsMonthRange } from './bikramSambat.js';

export const CALENDAR_PREFERENCE_KEY = 'ams.calendar.display.v1';
export const validCalendar = value => value === 'AD' || value === 'BS';
export function readCalendarPreference(storage) {
  try {
    const value = storage.getItem(CALENDAR_PREFERENCE_KEY);
    return validCalendar(value) ? value : null;
  } catch { return null; }
}
export function writeCalendarPreference(storage, value) {
  try {
    if (validCalendar(value)) storage.setItem(CALENDAR_PREFERENCE_KEY, value);
    else storage.removeItem(CALENDAR_PREFERENCE_KEY);
  } catch { /* Display preference still works in memory. */ }
}
export function resolveCalendar(preference, organizationDefault) {
  return validCalendar(preference) ? preference : organizationDefault === 'BS' ? 'BS' : 'AD';
}

const pad = n => String(n).padStart(2, '0');
export function calendarMonthOf(ad, system) {
  // Validate civil input using the existing shared converter. No Date parsing
  // of a bare YYYY-MM-DD string in the browser's local timezone.
  const bs = adToBs(ad);
  const [year, month] = (system === 'BS' ? bs : ad).split('-').map(Number);
  return { year, month };
}
export function calendarMonthRange(year, month, system) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) throw new RangeError('Invalid month');
  if (system === 'BS') {
    const range = bsMonthRange(year, month);
    return { from: range.startAd, to: range.endAd };
  }
  const end = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { from: year + '-' + pad(month) + '-01', to: year + '-' + pad(month) + '-' + pad(end) };
}
export function fullMonthContaining(ad, system) {
  const { year, month } = calendarMonthOf(ad, system);
  return calendarMonthRange(year, month, system);
}
export function safeFullMonth(ad, system) {
  try { return fullMonthContaining(ad, system); } catch { return null; }
}
