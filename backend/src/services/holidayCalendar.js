const { getDb } = require('../config/database');

function db() {
  return getDb();
}

function toDateKey(value) {
  if (value == null || value === '') return null;
  return String(value).slice(0, 10);
}

function isValidDateKey(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return false;
  const [year, month, day] = String(value).split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function holidayRowsForDate(dateValue) {
  const date = toDateKey(dateValue);
  if (!isValidDateKey(date)) return [];
  const monthDay = date.slice(5);
  return db().prepare(
    `SELECT *
       FROM holidays
      WHERE date = ?
         OR (is_recurring = 1 AND substr(date, 6, 5) = ?)
      ORDER BY date, id`
  ).all(date, monthDay);
}

function isHolidayDate(dateValue) {
  return holidayRowsForDate(dateValue).length > 0;
}

function holidayDatesInRange(startValue, endValue) {
  const start = toDateKey(startValue);
  const end = toDateKey(endValue);
  const dates = new Set();
  if (!isValidDateKey(start) || !isValidDateKey(end) || start > end) return dates;

  const exactRows = db().prepare(
    'SELECT date FROM holidays WHERE date >= ? AND date <= ?'
  ).all(start, end);
  for (const row of exactRows) {
    const date = toDateKey(row.date);
    if (date) dates.add(date);
  }

  const recurringRows = db().prepare(
    'SELECT date FROM holidays WHERE is_recurring = 1'
  ).all();

  const startYear = Number(start.slice(0, 4));
  const endYear = Number(end.slice(0, 4));
  for (const row of recurringRows) {
    const source = toDateKey(row.date);
    if (!source) continue;
    const monthDay = source.slice(5);
    for (let year = startYear; year <= endYear; year += 1) {
      const candidate = `${year}-${monthDay}`;
      if (candidate >= start && candidate <= end && isValidDateKey(candidate)) {
        dates.add(candidate);
      }
    }
  }

  return dates;
}

module.exports = {
  toDateKey,
  isValidDateKey,
  holidayRowsForDate,
  isHolidayDate,
  holidayDatesInRange,
};
