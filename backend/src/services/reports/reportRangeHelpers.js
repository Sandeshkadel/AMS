'use strict';

const { getDb } = require('../../config/database');
const { isWeekend, isBs, todayInTimezone } = require('../settings');
const { pairPunchSessions } = require('../punchSession');
const { adToBs, bsMonthRange, bsMonthName } = require('../../utils/bikramSambat');
const { daySpan } = require('../pagination');

function db() { return getDb(); }

// Resolve the inclusive AD date range for a requested year/month, honoring the
// organization's date system. In BS mode, year/month are treated as Bikram
// Sambat year/month and converted to the covering AD range.
function resolveMonthRange(settings, year, month) {
  const bs = isBs(settings);
  const today = todayInTimezone(settings.timezone);
  const [todayYear, todayMonth] = today.split('-').map(Number);

  if (bs) {
    const defaultBs = adToBs(today);
    const bsY = parseInt(year, 10) || parseInt((defaultBs || '').split('-')[0], 10) || 2081;
    const bsM = parseInt(month, 10) || parseInt((defaultBs || '').split('-')[1], 10) || 1;
    const r = bsMonthRange(bsY, bsM);
    return {
      startDate: r.startAd,
      endDate: r.endAd,
      nextMonth: r.nextMonthStartAd,
      daysInMonth: r.days,
      displayYear: bsY,
      displayMonth: bsM,
      monthLabel: bsMonthName(bsM),
      isBs: true,
    };
  }

  const adY = parseInt(year, 10) || todayYear;
  const adM = parseInt(month, 10) || todayMonth;
  const startDate = `${adY}-${String(adM).padStart(2, '0')}-01`;
  const daysInMonth = new Date(adY, adM, 0).getDate();
  const endDate = `${adY}-${String(adM).padStart(2, '0')}-${String(daysInMonth).padStart(2, '0')}`;
  const nextMonth = `${adM === 12 ? adY + 1 : adY}-${String(adM === 12 ? 1 : adM + 1).padStart(2, '0')}-01`;
  return {
    startDate,
    endDate,
    nextMonth,
    daysInMonth,
    displayYear: adY,
    displayMonth: adM,
    monthLabel: undefined,
    isBs: false,
  };
}

function dateToStr(d) {
  if (!d) return '';
  if (typeof d === 'string') return d.split('T')[0].split(' ')[0];
  if (d instanceof Date) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }
  return String(d);
}

function nextDay(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d + 1);
  return dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
}

function maxReportDays() {
  const configured = Number.parseInt(process.env.REPORT_MAX_RANGE_DAYS || '366', 10);
  return Number.isFinite(configured) ? Math.min(Math.max(configured, 31), 3660) : 366;
}

function maxReportRows() {
  const configured = Number.parseInt(process.env.REPORT_MAX_ROWS || '100000', 10);
  return Number.isFinite(configured) ? Math.min(Math.max(configured, 1000), 1000000) : 100000;
}

function validateReportVolume(startDate, endDate, { department_id, employee_id } = {}) {
  let sql = `
    SELECT COUNT(*) AS count
      FROM attendance_records ar
      JOIN employees e ON e.id = ar.employee_id
     WHERE ar.check_time >= ?
       AND ar.check_time < ?
  `;
  const params = [startDate + ' 00:00:00', nextDay(endDate) + ' 00:00:00'];
  if (department_id) {
    sql += ' AND e.department_id = ?';
    params.push(department_id);
  }
  if (employee_id) {
    sql += ' AND ar.employee_id = ?';
    params.push(employee_id);
  }

  const totalRows = Number(db().prepare(sql).get(...params)?.count || 0);
  const maxRows = maxReportRows();
  if (totalRows > maxRows) {
    return {
      valid: false,
      error: `Report contains ${totalRows} punch rows, above the ${maxRows}-row safety limit. Narrow the range or filters and retry.`,
      totalRows,
      maxRows,
    };
  }
  return { valid: true, totalRows, maxRows };
}

function validateReportRange(startDate, endDate) {
  const span = daySpan(startDate, endDate);
  if (span == null) return { valid: false, error: 'A valid report date range is required.' };
  const maxDays = maxReportDays();
  if (span > maxDays) {
    return {
      valid: false,
      error: `Report range is limited to ${maxDays} days. Narrow the range and retry.`,
      maxDays,
      span,
    };
  }
  return { valid: true, span, maxDays };
}

function resolveExportRange({ date, from, to, startDate, endDate } = {}) {
  const rawStart = startDate || from || date || null;
  const rawEnd = endDate || to || date || null;
  if (!rawStart || !rawEnd) return null;

  const dateOnly = /^\d{4}-\d{2}-\d{2}$/;
  const startIsDate = dateOnly.test(rawStart);
  const endIsDate = dateOnly.test(rawEnd);

  const start = startIsDate ? rawStart + ' 00:00:00' : rawStart;
  const endExclusive = endIsDate ? nextDay(rawEnd) + ' 00:00:00' : rawEnd;

  return {
    start,
    endExclusive,
    startDateKey: startIsDate ? rawStart : dateToStr(rawStart),
    endDateKey: endIsDate ? rawEnd : dateToStr(rawEnd),
  };
}

// Join date (hire_date, falling back to creation date) as an ISO date string.
function employeeJoinStr(empRow) {
  if (empRow.hire_date) {
    const s = dateToStr(empRow.hire_date);
    if (s) return s;
  }
  return empRow.created_at ? dateToStr(empRow.created_at) : null;
}

// Count non-weekend, non-holiday days between startStr and endStr (inclusive).
function countWorkingDays(startStr, endStr, settings, holidaySet) {
  let count = 0;
  for (let dt = new Date(startStr + 'T00:00:00'); dt <= new Date(endStr + 'T00:00:00'); dt.setDate(dt.getDate() + 1)) {
    if (isWeekend(settings, dt.getDay())) continue;
    if (holidaySet && holidaySet.has(dateToStr(dt))) continue;
    count++;
  }
  return count;
}

function formatDuration(seconds) {
  if (seconds == null || seconds < 0) return '';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return `${h}h ${m}m`;
}

function pairSessions(checkInTimes, checkOutTimes, minGapMs) {
  return pairPunchSessions(checkInTimes, checkOutTimes, minGapMs);
}

function computeTotalHours(sessions, maxHours) {
  let totalMs = 0;
  for (const s of sessions) {
    if (s.out) {
      const dur = s.out.getTime() - s.in.getTime();
      if (dur > 0) totalMs += dur;
    }
  }
  const hours = totalMs / (1000 * 60 * 60);
  if (maxHours != null && maxHours > 0 && hours > maxHours) return Math.round(maxHours * 100) / 100;
  return Math.round(hours * 100) / 100;
}

module.exports = {
  resolveMonthRange,
  dateToStr,
  nextDay,
  maxReportDays,
  maxReportRows,
  validateReportVolume,
  validateReportRange,
  resolveExportRange,
  employeeJoinStr,
  countWorkingDays,
  formatDuration,
  pairSessions,
  computeTotalHours,
};
