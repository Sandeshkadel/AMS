const { getDb } = require('../config/database');
const attendanceRepository = require('../repositories/attendanceRepository');
const {
  getCachedSettings,
  getEmployeeShift,
  getDuplicatePunchGapMs,
  isWeekend,
  todayInTimezone,
} = require('./settings');
const { classifyPunctuality } = require('./punctuality');
const { pairPunchSessions, normalizePunchSequence } = require('./punchSession');
const { isHolidayDate } = require('./holidayCalendar');
const { assessRegularPunches, regularRecordsFromDailyRow } = require('./attendanceEvidence');
const { calculateWorkday } = require('./workdayCalculator');

function db() {
  return getDb();
}

function employeeJoinStr(row) {
  return String(row.hire_date || row.created_at || '').slice(0, 10) || null;
}

function parseCsvDates(value) {
  if (!value || typeof value !== 'string') return [];
  return value
    .split(',')
    .map((item) => new Date(item.trim()))
    .filter((date) => !Number.isNaN(date.getTime()));
}

function toTimeStr(value) {
  const str = String(value || '');
  return str.split(' ')[1] || str.split('T')[1]?.slice(0, 8) || '';
}

function timeStringToDate(timeStr) {
  if (!timeStr) return null;
  const [hour, minute, second = 0] = String(timeStr).split(':').map(Number);
  if (![hour, minute, second].every(Number.isFinite)) return null;
  return new Date(2000, 0, 1, hour, minute, second, 0);
}

function sumSessionHours(sessions = []) {
  let total = 0;
  for (const session of sessions) {
    if (!session?.in || !session?.out) continue;
    const hours = (session.out.getTime() - session.in.getTime()) / 3600000;
    if (hours > 0) total += hours;
  }
  return total;
}

const STATUS_FLAGS = {
  present: 1,
  half_day: 2,
  official_duty: 3,
  work_from_home: 4,
  training: 5,
  business_trip: 6,
  absent: 7,
  leave: 8,
};

function buildAbsentReasonForDate(settings, isWeekendDay, isHolidayDay) {
  if (isHolidayDay) return 'holiday';
  if (isWeekendDay) return 'weekend';
  if (settings.require_check_out === 'true') return 'missing_check_out';
  return 'absent';
}

async function buildDaySummary(targetDate, department_id) {
  const globalSettings = getCachedSettings();
  const rows = attendanceRepository.dailySummary({ date: targetDate, department_id });
  const allDayPunches = attendanceRepository.list({ date: targetDate, department_id })
    .filter((record) => !Number(record.is_overtime));
  const punchesByEmployee = new Map();
  for (const punch of allDayPunches) {
    const key = Number(punch.employee_id);
    const list = punchesByEmployee.get(key) || [];
    list.push(punch);
    punchesByEmployee.set(key, list);
  }
  const businessToday = todayInTimezone(globalSettings.timezone);

  const isHoliday = isHolidayDate(targetDate);
  const isWeekendDay = isWeekend(globalSettings, new Date(targetDate + 'T00:00:00').getDay());

  const dayStatusRows = db()
    .prepare('SELECT employee_id, status, note FROM attendance_day_status WHERE date = ?')
    .all(targetDate);
  const dayStatusByEmp = new Map(dayStatusRows.map((row) => [row.employee_id, row]));

  const summary = rows.map((rawRow) => {
    const manualStatus = dayStatusByEmp.get(rawRow.employee_id);
    const correctionStatus = manualStatus ? manualStatus.status : null;
    const shift = getEmployeeShift(rawRow, globalSettings);
    const minGapMs = getDuplicatePunchGapMs(globalSettings);
    const row = {
      ...rawRow,
      // Preserve the documented correction contract for period classification.
      day_status_correction: correctionStatus,
      day_status_note: manualStatus?.note || null,
      expected_half_day_hours: shift.working_hours_half_day || parseFloat(globalSettings.working_hours_half_day) || 3.75,
      // Compute before absence/holiday branches hide incomplete raw punches.
      regular_evidence: assessRegularPunches(regularRecordsFromDailyRow(rawRow), { date: targetDate, minGapMs }),
    };
    const joinStr = employeeJoinStr(row);
    if (joinStr && targetDate < joinStr) {
      return {
        ...row,
        check_ins: null,
        check_outs: null,
        ot_check_ins: null,
        ot_check_outs: null,
        sessions: null,
        ot_sessions: null,
        regular_hours: null,
        ot_hours: null,
        working_hours: null,
        status: 'not_joined',
        is_late: false,
      };
    }

    const hasAnyRegularPunch = Boolean(row.first_check_in || row.first_check_out || row.check_ins || row.check_outs);
    const hasCheckedIn = !!row.first_check_in;
    const isAbsent = !hasAnyRegularPunch && !manualStatus;

    if (isAbsent && isHoliday) {
      return {
        ...row,
        check_ins: null,
        check_outs: null,
        ot_check_ins: null,
        ot_check_outs: null,
        sessions: [],
        ot_sessions: [],
        regular_hours: 0,
        ot_hours: 0,
        working_hours: 0,
        status: 'holiday',
        is_absent: false,
        is_late: false,
      };
    }

    if (isAbsent && isWeekendDay) {
      return {
        ...row,
        check_ins: null,
        check_outs: null,
        ot_check_ins: null,
        ot_check_outs: null,
        sessions: [],
        ot_sessions: [],
        regular_hours: 0,
        ot_hours: 0,
        working_hours: 0,
        status: 'weekend',
        is_absent: false,
        is_late: false,
      };
    }

    if (isAbsent && !isHoliday && !isWeekendDay) {
      if (targetDate === businessToday) {
        const workday = calculateWorkday([], {
          date: targetDate,
          businessDate: businessToday,
          timezone: globalSettings.timezone || 'Asia/Kathmandu',
          shiftStart: shift.shift_start || '10:00',
          shiftEnd: shift.shift_end || '18:00',
          halfDayStart: globalSettings.half_day_start_time || '14:00',
          halfDayCutoff: globalSettings.half_day_cutoff_time || '13:00',
          fullDayMinutes: Math.round((Number(shift.working_hours_full_day) || 7.5) * 60),
          halfDayMinutes: Math.round((Number(shift.working_hours_half_day) || 3.75) * 60),
          lunchAllowanceMinutes: Math.max(0, Number(globalSettings.standard_lunch_minutes || 30)),
          halfDayLunchAllowanceMinutes: Math.max(0, Number(globalSettings.half_day_lunch_allowance_minutes ?? 15)),
          automaticHalfDayEnabled: globalSettings.automatic_half_day_enabled !== 'false',
        });
        return {
          ...row,
          check_ins: null,
          check_outs: null,
          sessions: [],
          ot_sessions: [],
          regular_hours: 0,
          ot_hours: 0,
          working_hours: 0,
          workday,
          is_absent: false,
          attendance_in_progress: true,
          attendance_needs_fix: false,
          status: 'in_progress',
          is_late: false,
          working_minutes: 0,
          required_minutes: 0,
          difference_minutes: 0,
        };
      }
      return {
        ...row,
        check_ins: null,
        check_outs: null,
        sessions: null,
        ot_sessions: null,
        regular_hours: 0,
        ot_hours: 0,
        working_hours: 0,
        is_absent: true,
        absent_reason: buildAbsentReasonForDate(globalSettings, false, false),
        status: 'absent',
        is_late: false,
      };
    }

    const regularPunches = punchesByEmployee.get(Number(row.employee_id)) || [];
    const workday = calculateWorkday(regularPunches, {
      date: targetDate,
      businessDate: businessToday,
      timezone: globalSettings.timezone || 'Asia/Kathmandu',
      shiftStart: shift.shift_start || '10:00',
      shiftEnd: shift.shift_end || '18:00',
      halfDayStart: globalSettings.half_day_start_time || '14:00',
      halfDayCutoff: globalSettings.half_day_cutoff_time || '13:00',
      fullDayMinutes: Math.round((Number(shift.working_hours_full_day) || 7.5) * 60),
      halfDayMinutes: Math.round((Number(shift.working_hours_half_day) || 3.75) * 60),
      lunchAllowanceMinutes: Math.max(0, Number(globalSettings.standard_lunch_minutes || 30)),
      halfDayLunchAllowanceMinutes: Math.max(0, Number(globalSettings.half_day_lunch_allowance_minutes ?? 15)),
      automaticHalfDayEnabled: globalSettings.automatic_half_day_enabled !== 'false',
      doublePressWindowSeconds: Math.max(0, Number(globalSettings.double_press_window_minutes ?? 2)) * 60,
      manualDayType: correctionStatus,
    });

    const normalizedOvertime = normalizePunchSequence({
      checkIns: [],
      checkOuts: [],
      otCheckIns: parseCsvDates(row.ot_check_ins),
      otCheckOuts: parseCsvDates(row.ot_check_outs),
      minGapMs: 0,
      shiftEnd: shift.shift_end,
    });
    const otSessions = pairPunchSessions(normalizedOvertime.otCheckIns, normalizedOvertime.otCheckOuts, 0);
    const totalOtHours = sumSessionHours(otSessions);
    const validForTotals = workday.state === 'ok' && workday.counted;
    const totalRegularHours = validForTotals ? Number(workday.workedMinutes || 0) / 60 : 0;
    const sessions = (workday.sessions || []).map((session) => ({
      in: session.in_time ? new Date(targetDate + 'T' + session.in_time + ':00') : null,
      out: session.out_time ? new Date(targetDate + 'T' + session.out_time + ':00') : null,
    }));

    const firstCheckInStr = row.first_check_in ? toTimeStr(row.first_check_in) : null;
    const lastCheckOutStr = row.last_check_out ? toTimeStr(row.last_check_out) : null;
    const punctuality =
      firstCheckInStr || lastCheckOutStr
        ? classifyPunctuality({
            firstCheckIn: timeStringToDate(firstCheckInStr),
            lastCheckOut: timeStringToDate(lastCheckOutStr),
            shiftStart: shift.shift_start,
            shiftEnd: shift.shift_end,
            lateThresholdMinutes: 0,
          })
        : null;

    const isLate = Number(workday.lateMinutes || 0) > 0;
    const lateByMinutes = isLate ? Number(workday.lateMinutes) : 0;
    const finalStatus = workday.state === 'needs_fix'
      ? 'needs_fix'
      : workday.state === 'in_progress'
        ? 'in_progress'
        : workday.status === 'Half day'
          ? 'half_day'
          : (correctionStatus || (workday.status === 'OK' ? 'present' : workday.status));

    return {
      ...row,
      sessions,
      ot_sessions: otSessions,
      repairs: [],
      workday,
      regular_evidence: assessRegularPunches(
        regularPunches.filter((record) => !workday.events?.find((event) => Number(event.id) === Number(record.id))?.ignored),
        { date: targetDate, minGapMs: 0 }
      ),
      regular_hours: Math.round(totalRegularHours * 100) / 100,
      ot_hours: Math.round(totalOtHours * 100) / 100,
      working_hours: Math.round(totalRegularHours * 100) / 100,
      status: finalStatus,
      is_late: isLate,
      late_by_minutes: lateByMinutes,
      punctuality,
      attendance_needs_fix: workday.state === 'needs_fix',
      attendance_in_progress: workday.state === 'in_progress',
      working_minutes: validForTotals ? workday.workedMinutes : 0,
      required_minutes: validForTotals ? workday.requiredMinutes : 0,
      difference_minutes: validForTotals ? workday.differenceMinutes : 0,
    };
  });

  return {
    summary,
    is_weekend: isWeekendDay,
    is_holiday: isHoliday,
  };
}

module.exports = {
  buildDaySummary,
  parseCsvDates,
  timeStringToDate,
  sumSessionHours,
};
