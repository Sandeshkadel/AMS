'use strict';

const { safeExcelCell } = require('../excelExport');
const { getEmployeeShift, isBs } = require('../settings');
const { adToBs } = require('../../utils/bikramSambat');
const { STATUS_LABELS } = require('../dayStatus');
const { dateToStr, computeTotalHours } = require('./reportRangeHelpers');

function fmtTime(dt) {
  if (!dt) return '---';
  return new Date(dt).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true });
}

function fmtDate(d) {
  if (!d) return '';
  const dt = dateToStr(d);
  if (!dt) return '';
  return new Date(dt + 'T00:00:00').toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

function fmtDateTime(dt) {
  if (!dt) return '---';
  const d = new Date(dt);
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }) +
    ' ' + d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true });
}

// Date-only export cell. In BS mode the Gregorian date is shown as its Bikram
// Sambat equivalent (YYYY-MM-DD); otherwise the en-US short form is kept.
function exportDate(dt, settings) {
  const ds = dateToStr(dt);
  if (!ds) return '';
  if (isBs(settings)) return adToBs(ds);
  return fmtDate(ds);
}

function exportDateTime(dt, settings) {
  if (!dt) return '---';
  const d = new Date(dt);
  const time = d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true });
  if (isBs(settings)) return `${adToBs(dateToStr(d))} ${time}`;
  return fmtDateTime(dt);
}

function getStatusForDay(r, globalSettings, leaveDates, sessions, correction) {
  const shift = getEmployeeShift(r, globalSettings);
  const [shiftHour, shiftMin] = shift.shift_start.split(':').map(Number);
  const lateThreshold = shift.late_threshold_minutes;

  let status = 'Present';
  let totalHours = null;
  let isLate = false;

  if (correction) {
    // A day-status correction is the source of truth for the day's outcome.
    status = STATUS_LABELS[correction] || 'Present';
    return { status, totalHours, isLate };
  }

  if (r.first_check_in) {
    const checkInHour = new Date(r.first_check_in).getHours();
    const checkInMin = new Date(r.first_check_in).getMinutes();
    const lateMin = shiftMin + lateThreshold;
    isLate = checkInHour > shiftHour || (checkInHour === shiftHour && checkInMin > lateMin);

    const maxHours = shift.working_hours_full_day * 1.5;

    if (sessions && sessions.length > 0) {
      totalHours = computeTotalHours(sessions, maxHours);
      const lastClosed = sessions[sessions.length - 1].out != null;
      if (!lastClosed) status = 'Partial';
    } else if (r.last_check_out) {
      const diffMs = new Date(r.last_check_out) - new Date(r.first_check_in);
      const diffHours = diffMs / (1000 * 60 * 60);
      totalHours = diffHours >= 0 && diffHours <= maxHours
        ? Math.round(diffHours * 100) / 100
        : Math.min(Math.max(diffHours, 0), maxHours);
    }

    if (isLate && status !== 'Partial') status = 'Late';
    if (!r.last_check_out && (!sessions || sessions.length === 0 || sessions[sessions.length - 1].out == null)) status = 'Partial';
  } else {
    const rd = dateToStr(r.record_date);
    const leaveKey = `${r.employee_id}|${rd}`;
    if (leaveDates && leaveDates[leaveKey]) status = 'Leave';
    else status = 'Absent';
  }

  return { status, totalHours, isLate };
}

function addStyleHeader(ws, headers, rowNum) {
  const row = ws.getRow(rowNum);
  headers.forEach((h, i) => {
    const cell = row.getCell(i + 1);
    cell.value = h;
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11, name: 'Calibri' };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2F5496' } };
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFB4C6E7' } },
      bottom: { style: 'thin', color: { argb: 'FFB4C6E7' } },
      left: { style: 'thin', color: { argb: 'FFB4C6E7' } },
      right: { style: 'thin', color: { argb: 'FFB4C6E7' } },
    };
  });
  row.height = 22;
}

function addDataRow(ws, rowNum, data, colWidths) {
  const row = ws.getRow(rowNum);
  data.forEach((val, i) => {
    const cell = row.getCell(i + 1);
    cell.value = safeExcelCell(val);
    cell.font = { size: 10, name: 'Calibri' };
    cell.alignment = { vertical: 'middle', horizontal: typeof val === 'number' ? 'right' : 'left', wrapText: true };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFD9E2F3' } },
      bottom: { style: 'thin', color: { argb: 'FFD9E2F3' } },
      left: { style: 'thin', color: { argb: 'FFD9E2F3' } },
      right: { style: 'thin', color: { argb: 'FFD9E2F3' } },
    };
  });
  if (rowNum % 2 === 0) {
    data.forEach((_, i) => {
      const cell = row.getCell(i + 1);
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF2F7FB' } };
    });
  }
}

function setColWidths(ws, widths) {
  widths.forEach((w, i) => {
    ws.getColumn(i + 1).width = w;
  });
}

module.exports = {
  fmtTime,
  fmtDate,
  fmtDateTime,
  exportDate,
  exportDateTime,
  getStatusForDay,
  addStyleHeader,
  addDataRow,
  setColWidths,
};
