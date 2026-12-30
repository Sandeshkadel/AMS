'use strict';

const attendanceRepository = require('../repositories/attendanceRepository');
const { getCachedSettings } = require('./settings');
const { validatePunchSequence } = require('./punchSequenceValidator');
const { sendAttendanceIssueAlert } = require('./smtpService');

const sentAlerts = new Map();
const ALERTABLE_ISSUES = new Set([
  'first_must_be_in',
  'must_alternate',
  'duplicate_time',
  'future_punch',
  'future_date',
  'invalid_time',
  'missing_final_out',
  'wrong_date',
  'unsupported_type',
]);

async function notifyInvalidPunchSequence(employeeId, date) {
  const settings = getCachedSettings();
  const rows = attendanceRepository.list({ employee_id: employeeId, date })
    .filter((record) => !Number(record.is_overtime));
  if (!rows.length) return { skipped: true };
  const validation = validatePunchSequence(rows, {
    date,
    timezone: settings.timezone || 'Asia/Kathmandu',
    doublePressWindowSeconds: Math.max(0, Number(settings.double_press_window_minutes ?? 2)) * 60,
  });
  const issues = validation.issues.filter((issue) => ALERTABLE_ISSUES.has(issue.code));
  if (!issues.length) return { skipped: true };

  const signature = [
    Number(employeeId),
    date,
    ...issues.map((issue) => issue.key).sort(),
  ].join('|');
  const now = Date.now();
  for (const [key, sentAt] of sentAlerts.entries()) {
    if (now - sentAt > 24 * 60 * 60 * 1000) sentAlerts.delete(key);
  }
  if (sentAlerts.has(signature)) return { skipped: true, duplicateAlert: true };
  try {
    const result = await sendAttendanceIssueAlert({
      employeeName: rows[0].emp_name,
      employeeCode: rows[0].emp_code,
      date,
      issues,
      punches: rows,
    });
    if (result?.skipped) return { skipped: true };
    sentAlerts.set(signature, now);
    return { sent: true, issues };
  } catch (error) {
    sentAlerts.delete(signature);
    throw error;
  }
}

module.exports = { notifyInvalidPunchSequence };
