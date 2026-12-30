const { getDb } = require('../config/database');
const attendanceRepository = require('../repositories/attendanceRepository');
const employeeRepository = require('../repositories/employeeRepository');
const { buildDaySummary } = require('./attendanceDayService');
const { getCachedSettings, getSandwichPolicy, todayInTimezone } = require('./settings');
const { classifyDay, STATUS_LABELS } = require('./dayStatus');
const { historicalReviewReasons } = require('./attendanceEvidence');
const { addDays, toDateKey } = require('./sandwichPolicy');
const { holidayDatesInRange } = require('./holidayCalendar');
const { daySpan } = require('./pagination');

function db() {
  return getDb();
}

function employeeJoinStr(row) {
  return String(row?.hire_date || row?.created_at || '').slice(0, 10) || null;
}

function countCsv(value) {
  if (!value || typeof value !== 'string') return 0;
  return value.split(',').map((item) => item.trim()).filter(Boolean).length;
}

function roundHours(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function sessionTimes(sessions = []) {
  const complete = (sessions || []).filter((session) => session?.in);
  return {
    first_in: complete[0]?.in || null,
    first_out: complete[0]?.out || null,
    second_in: complete[1]?.in || null,
    second_out: complete[1]?.out || null,
  };
}

function categoryStatusLabel(category, row, onManualLeave, isCurrentInProgress) {
  if (isCurrentInProgress) return 'In progress';
  if (category === 'needs_fix') return 'Needs fix';
  if (row?.day_status_correction) {
    return STATUS_LABELS[row.day_status_correction] || row.day_status_correction;
  }
  if (category === 'sandwich') return 'Sandwich Unpaid';
  if (category === 'holiday_paid') return 'Holiday (Paid)';
  if (category === 'weekend') return 'Weekend';
  if (category === 'late') return 'Late';
  if (category === 'half_day') return 'Half Day';
  if (category === 'special') return STATUS_LABELS[row?.status] || 'Official Duty';
  if (category === 'unpaid') return onManualLeave ? 'Leave' : 'Unpaid Leave (Absence)';
  if (category === 'not_joined') return 'Not Joined';
  return 'Present';
}

function makeEmployeeAggregate(employee) {
  return {
    employee_id: Number(employee.id),
    emp_code: employee.employee_id,
    emp_name: String((employee.first_name || '') + ' ' + (employee.last_name || '')).trim(),
    department_name: employee.department_name || null,
    designation: employee.designation || null,
    working_days: 0,
    days_present: 0,
    late_count: 0,
    leaves_taken: 0,
    sandwich_unpaid_days: 0,
    unpaid_leave_days: 0,
    total_absent_days: 0,
    deduction_days: 0,
    absent_days: 0,
    holiday_days: 0,
    od_wfh_days: 0,
    half_day_days: 0,
    review_days: 0,
    needs_fix_days: 0,
    valid_attendance_days: 0,
    required_minutes: 0,
    worked_minutes: 0,
    difference_minutes: 0,
    regular_hours: 0,
    ot_hours: 0,
    total_hours: 0,
    late_hours: 0,
    owed_hours: 0,
    total_check_ins: 0,
    total_check_outs: 0,
    attendance_rate: 0,
  };
}

async function buildAttendancePeriod({ startDate, endDate, department_id } = {}) {
  const settings = getCachedSettings();
  const sandwichPolicy = getSandwichPolicy(settings);
  const today = todayInTimezone(settings.timezone);
  const periodEnd = endDate < today ? endDate : today;
  const requestedDays = startDate && endDate ? daySpan(startDate, endDate) : 0;
  const coverage = { requested_days: Math.max(0, requestedDays || 0), through: null, future_days: Math.max(0, requestedDays || 0), weekend_only_days: 0, missing_regular_employee_days: 0, days: [] };

  if (!startDate || !endDate || periodEnd < startDate) {
    return {
      start_date: startDate,
      end_date: endDate,
      period_end: periodEnd,
      days_in_period: 0,
      coverage,
      total_working_days: 0,
      holiday_count: 0,
      sandwich: sandwichPolicy,
      summary: [],
      daily_breakdown: [],
      raw_punch_log: [],
    };
  }

  const employees = employeeRepository.list({ department_id, is_active: 1 })
    .sort((a, b) => String(a.employee_id).localeCompare(String(b.employee_id)));
  const aggregates = new Map(
    employees.map((employee) => [Number(employee.id), makeEmployeeAggregate(employee)])
  );

  const holidaySet = holidayDatesInRange(startDate, periodEnd);

  const leaveRows = db().prepare(
    'SELECT employee_id, start_date, end_date, status, is_sandwich, auto_generated ' +
    'FROM leave_requests WHERE start_date <= ? AND end_date >= ?'
  ).all(periodEnd, startDate);

  const sandwichDates = new Map();
  const manualLeaveDates = new Map();
  for (const leave of leaveRows) {
    const target = leave.is_sandwich
      ? sandwichDates
      : (leave.auto_generated === 0 && leave.status === 'approved' ? manualLeaveDates : null);
    if (!target) continue;

    const employeeId = Number(leave.employee_id);
    if (!target.has(employeeId)) target.set(employeeId, new Set());
    const set = target.get(employeeId);

    for (
      let day = toDateKey(leave.start_date);
      day <= toDateKey(leave.end_date);
      day = addDays(day, 1)
    ) {
      if (day >= startDate && day <= periodEnd) set.add(day);
    }
  }

  const dailyBreakdown = [];
  const repairByKey = new Map();
  let daysInPeriod = 0;
  let totalWorkingDays = 0;

  for (let day = startDate; day <= periodEnd; day = addDays(day, 1)) {
    daysInPeriod += 1;

    const dayResult = await buildDaySummary(day, department_id);
    const dayRows = dayResult.summary;
    const isWeekendDay = dayResult.is_weekend;
    const isHolidayDay = dayResult.is_holiday;

    if (!isWeekendDay && !isHolidayDay) totalWorkingDays += 1;
    if (isWeekendDay && !isHolidayDay) coverage.weekend_only_days += 1;
    const dayCoverage = {
      date: day, kind: isHolidayDay ? 'holiday' : isWeekendDay ? 'weekend' : 'working',
      is_today: day === today, eligible_employees: 0, with_regular_punches: 0,
      without_regular_explained: 0, without_regular_unexplained: 0, unavailable: 0,
    };
    coverage.days.push(dayCoverage);
    const rowByEmployee = new Map(dayRows.map((row) => [Number(row.employee_id), row]));

    for (const employee of employees) {
      const employeeId = Number(employee.id);
      const aggregate = aggregates.get(employeeId);
      const joinDate = employeeJoinStr(employee);

      if (joinDate && day < joinDate) {
        dailyBreakdown.push({
          date: day,
          employee_id: employeeId,
          emp_code: employee.employee_id,
          emp_name: String((employee.first_name || '') + ' ' + (employee.last_name || '')).trim(),
          department_name: employee.department_name || null,
          designation: employee.designation || null,
          category: 'not_joined',
          status_label: 'Not Joined',
          is_weekend: isWeekendDay,
          is_holiday: isHolidayDay,
          row: null,
        });
        continue;
      }

      dayCoverage.eligible_employees += 1;
      const row = rowByEmployee.get(employeeId) || null;
      if (!row) { dayCoverage.unavailable += 1; continue; }

      for (const repair of row.repairs || []) {
        repairByKey.set(
          String(employeeId) + '|' + String(repair.time.getTime()),
          { treated: repair.treated, reason: repair.reason }
        );
      }

      const onSandwich = sandwichDates.get(employeeId)?.has(day) || false;
      const onManualLeave = manualLeaveDates.get(employeeId)?.has(day) || false;
      // Coverage is evidence, not a second payroll classifier. No punches
      // on a non-working day or today are not a missing-punch warning.
      if (!row.regular_evidence) dayCoverage.unavailable += 1;
      else if (row.regular_evidence.punch_count > 0) dayCoverage.with_regular_punches += 1;
      else if (row.day_status_correction || onManualLeave) dayCoverage.without_regular_explained += 1;
      else {
        dayCoverage.without_regular_unexplained += 1;
        if (dayCoverage.kind === 'working' && !dayCoverage.is_today) coverage.missing_regular_employee_days += 1;
      }
      const hasAttendance = !!row.first_check_in;
      // The current business date is always provisional and is excluded from
      // period totals, even when its latest physical punch is OUT.
      const currentInProgress = day === today && !isWeekendDay && !isHolidayDay;

      let category = 'unpaid';
      if (!currentInProgress) {
        category = row.workday?.state === 'needs_fix'
          ? 'needs_fix'
          : classifyDay({
              isWeekendDay,
              isHoliday: isHolidayDay,
              isSandwich: onSandwich,
              hasAttendance,
              isLate: !!row.is_late,
              correction: row.day_status_correction || null,
              onManualLeave,
            });
      }

      const reviewReasons = historicalReviewReasons({ row, category, day, today, onManualLeave });
      if (reviewReasons.length || category === 'needs_fix') aggregate.review_days += 1;
      if (category === 'needs_fix') aggregate.needs_fix_days += 1;

      if (!isWeekendDay && !isHolidayDay) aggregate.working_days += 1;

      if (!currentInProgress) {
        if (['present', 'late', 'half_day', 'special'].includes(category)) {
          aggregate.days_present += 1;
        }
        if (category === 'late') {
          aggregate.late_count += 1;
          aggregate.late_hours += (Number(row.late_by_minutes) || 0) / 60;
        }
        if (category === 'half_day') aggregate.half_day_days += 1;
        if (category === 'special') aggregate.od_wfh_days += 1;
        if (category === 'holiday_paid') aggregate.holiday_days += 1;
        if (category === 'unpaid') {
          aggregate.leaves_taken += 1;
          aggregate.absent_days += 1;
        }
        if (category === 'sandwich') aggregate.sandwich_unpaid_days += 1;
      }

      // Use the canonical workday calculator for monthly hours too. The
      // legacy daily aggregate may use a different pairing policy and must
      // not override the attendance timeline's credited minutes.
      // The current business day is provisional and contributes neither
      // regular hours, overtime totals nor punch-count totals.
      if (!currentInProgress) {
        if (row.workday?.state === 'ok' && row.workday?.counted) {
          const requiredMinutes = Number(row.workday.requiredMinutes || 0);
          const workedMinutes = Number(row.workday.workedMinutes || 0);
          aggregate.valid_attendance_days += 1;
          aggregate.required_minutes += requiredMinutes;
          aggregate.worked_minutes += workedMinutes;
          aggregate.difference_minutes += Number(row.workday.differenceMinutes || 0);
          aggregate.regular_hours += workedMinutes / 60;
        }
        aggregate.ot_hours += Number(row.ot_hours) || 0;
        aggregate.total_check_ins += countCsv(row.check_ins) + countCsv(row.ot_check_ins);
        aggregate.total_check_outs += countCsv(row.check_outs) + countCsv(row.ot_check_outs);
      }

      dailyBreakdown.push({
        date: day,
        employee_id: employeeId,
        emp_code: row.emp_code,
        emp_name: row.emp_name,
        department_name: row.department_name || null,
        designation: row.designation || null,
        category: currentInProgress ? 'in_progress' : category,
        status_label: categoryStatusLabel(category, row, onManualLeave, currentInProgress),
        is_weekend: isWeekendDay,
        is_holiday: isHolidayDay,
        on_sandwich: onSandwich,
        on_manual_leave: onManualLeave,
        review_reasons: reviewReasons,
        row,
      });
    }
  }

  const rawRecords = attendanceRepository.list({
    from: startDate,
    to: periodEnd,
    department_id,
  }).sort((a, b) => String(a.check_time).localeCompare(String(b.check_time)));

  const rawPunchLog = rawRecords.map((record) => {
    const time = new Date(record.check_time);
    const repair = repairByKey.get(
      String(Number(record.employee_id)) + '|' + String(time.getTime())
    ) || null;

    return {
      date: toDateKey(record.check_time),
      employee_id: Number(record.employee_id),
      emp_code: record.emp_code,
      emp_name: record.emp_name,
      department_name: record.department_name || '',
      punch_time: record.check_time,
      check_type: record.check_type,
      is_overtime: !!record.is_overtime,
      source: record.source || 'device',
      device_id: record.device_id || null,
      device_ip: record.device_ip || '',
      device_model: record.device_model || '',
      device_serial: record.device_serial || record.device_sn || '',
      notes: record.notes || '',
      fixed: repair?.treated || null,
      fixed_reason: repair?.reason || null,
    };
  });

  const summary = Array.from(aggregates.values()).map((aggregate) => {
    aggregate.regular_hours = roundHours(aggregate.regular_hours);
    aggregate.ot_hours = roundHours(aggregate.ot_hours);
    aggregate.total_hours = roundHours(aggregate.regular_hours + aggregate.ot_hours);
    aggregate.late_hours = roundHours(aggregate.late_hours);
    aggregate.required_working_hours = roundHours(aggregate.required_minutes / 60);
    aggregate.worked_minutes = Math.round(aggregate.worked_minutes);
    aggregate.worked_hours = roundHours(aggregate.worked_minutes / 60);
    aggregate.difference_minutes = Math.round(aggregate.difference_minutes);
    aggregate.total_difference_hours = roundHours(aggregate.difference_minutes / 60);
    aggregate.hours_short = roundHours(Math.max(0, -aggregate.difference_minutes) / 60);
    aggregate.owed_hours = aggregate.hours_short;
    aggregate.unpaid_leave_days = aggregate.leaves_taken;
    aggregate.total_absent_days = aggregate.leaves_taken + aggregate.sandwich_unpaid_days;
    aggregate.deduction_days = aggregate.total_absent_days;
    aggregate.attendance_rate = aggregate.working_days > 0
      ? Math.min(Math.round((aggregate.days_present / aggregate.working_days) * 10000) / 100, 100)
      : 0;
    return aggregate;
  });

  return {
    start_date: startDate,
    end_date: endDate,
    period_end: periodEnd,
    days_in_period: daysInPeriod,
    coverage: { ...coverage, through: periodEnd, future_days: Math.max(0, coverage.requested_days - daysInPeriod) },
    total_working_days: totalWorkingDays,
    holiday_count: holidaySet.size,
    sandwich: sandwichPolicy,
    summary,
    daily_breakdown: dailyBreakdown,
    raw_punch_log: rawPunchLog,
  };
}

module.exports = {
  buildAttendancePeriod,
  countCsv,
  categoryStatusLabel,
  sessionTimes,
};
