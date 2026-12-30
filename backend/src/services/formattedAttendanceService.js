const { getDb } = require('../config/database');
const changeRepository = require('../repositories/attendanceChangeRepository');
const { getCachedSettings, todayInTimezone, getDuplicatePunchGapMs } = require('./settings');
const { assessRegularPunches } = require('./attendanceEvidence');
const { calculateDailyWorkingSummary } = require('./punchSession');
const { calculateWorkday, formatMinutes } = require('./workdayCalculator');
const { formatAllPunchesText } = require('./exportFormatter');
const { adToBs, weekdayName, addDays } = require('../utils/bikramSambat');
const { daySpan } = require('./pagination');

const SLOT_DEFS = [
  ['check_in', 'check_in'],
  ['out1', 'check_out'],
  ['in2', 'check_in'],
  ['out2', 'check_out'],
];

function db() {
  return getDb();
}

function timeMinutes(value) {
  const match = String(value || '').match(/[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;
  return hour * 60 + minute;
}

function timeLabel(value) {
  const match = String(value || '').match(/[ T](\d{2}):(\d{2})/);
  return match ? `${match[1]}:${match[2]}` : null;
}

function fmtDuration(minutes) {
  if (minutes == null) return null;
  const rounded = Math.round(Number(minutes) || 0);
  const sign = rounded < 0 ? '-' : '';
  const absolute = Math.abs(rounded);
  const hours = Math.floor(absolute / 60);
  const mins = absolute % 60;
  return `${sign}${hours}h ${String(mins).padStart(2, '0')}m`;
}

function parseClock(value) {
  const match = String(value || '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return hour * 60 + minute;
}

function verificationLabel(record) {
  const source = String(record.source || '').toLowerCase();
  if (source === 'manual') return 'Manual';
  if (source === 'override') return 'Corrected';
  if (source === 'import') return 'Import';

  const verify = String(record.verify_mode || '').toLowerCase();
  if (verify.includes('card') || verify === '2') return 'Card';
  if (verify.includes('finger') || verify.includes('fp') || verify === '1') return 'Fingerprint';
  if (verify.includes('face')) return 'Face';
  if (verify.includes('password') || verify.includes('pin')) return 'Password';
  return 'Device';
}

function punchOption(record) {
  const time = timeLabel(record.check_time);
  return {
    id: Number(record.id),
    time,
    check_type: record.check_type,
    source: record.source || 'device',
    verification_type: verificationLabel(record),
    notes: record.notes || '',
    label: `${time || '—'} · ${verificationLabel(record)}`,
  };
}

function minutesBetween(left, right) {
  const a = timeMinutes(left);
  const b = timeMinutes(right);
  if (a == null || b == null) return null;
  return b - a;
}

function cleanPunches(records, correctionWindowMinutes = 10) {
  const sorted = [...records].sort((a, b) => String(a.check_time).localeCompare(String(b.check_time)));
  const slots = { check_in: null, out1: null, in2: null, out2: null };
  const exceptions = [];
  let index = 0;

  for (const [slot, expectedType] of SLOT_DEFS) {
    if (index >= sorted.length) continue;

    const punch = sorted[index];
    if (punch.check_type === expectedType) {
      const chosen = punch;
      index += 1;
      while (index < sorted.length && sorted[index].check_type === expectedType) {
        const gap = minutesBetween(chosen.check_time, sorted[index].check_time);
        if (gap != null && gap >= 0 && gap <= correctionWindowMinutes) {
          exceptions.push({
            timestamp: sorted[index].check_time,
            type: sorted[index].check_type,
            device_raw_state: sorted[index].device_raw_state ?? null,
            source: sorted[index].source || null,
            reason: `Repeated ${sorted[index].check_type} for ${slot} (within ${correctionWindowMinutes}min)`,
            slot,
          });
          index += 1;
        } else {
          break;
        }
      }
      slots[slot] = chosen;
      continue;
    }

    const mispress = punch;
    index += 1;
    let found = false;
    for (let searchIndex = index; searchIndex < sorted.length; searchIndex += 1) {
      const candidate = sorted[searchIndex];
      const gap = minutesBetween(mispress.check_time, candidate.check_time);
      if (gap == null || gap < 0 || gap > correctionWindowMinutes) break;
      if (candidate.check_type === expectedType) {
        exceptions.push({
          timestamp: mispress.check_time,
          type: mispress.check_type,
          device_raw_state: mispress.device_raw_state ?? null,
          source: mispress.source || null,
          reason: `Unexpected ${mispress.check_type} where ${expectedType} was expected at ${slot}; a ${candidate.check_type} punch followed within ${correctionWindowMinutes}min. Review device punch status.`,
          slot,
        });
        slots[slot] = candidate;
        index = searchIndex + 1;
        found = true;
        break;
      }
    }

    if (!found) {
      exceptions.push({
        timestamp: mispress.check_time,
        type: mispress.check_type,
        device_raw_state: mispress.device_raw_state ?? null,
        source: mispress.source || null,
        reason: `Stored ${mispress.check_type} where ${expectedType} was expected at ${slot}; no ${expectedType} followed within ${correctionWindowMinutes}min. Check the K40 status before correcting the record.`,
        slot,
      });
    }
  }

  while (index < sorted.length) {
    const remaining = sorted[index];
    exceptions.push({
      timestamp: remaining.check_time,
      type: remaining.check_type,
      device_raw_state: remaining.device_raw_state ?? null,
      source: remaining.source || null,
      reason: 'Extra punch after all 4 slots filled',
      slot: 'overflow',
    });
    index += 1;
  }

  return { slots, exceptions };
}

function coerceSelection(value) {
  if (value == null || value === '' || value === '__auto__' || value === 'auto' || String(value) === '-1') return -1;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < -1) {
    throw Object.assign(new Error('Attendance slot selection must be Auto, 0, or a valid record id.'), { statusCode: 400 });
  }
  return parsed;
}

function calculateDiffs({ checkIn, out1, in2, out2, shiftStart, shiftEnd, standardLunchMinutes }) {
  const values = [checkIn, out1, in2, out2];
  if (values.some((value) => !value)) return null;

  const standardIn = parseClock(shiftStart);
  const standardOut = parseClock(shiftEnd);
  const actualIn = timeMinutes(checkIn);
  const actualOut1 = timeMinutes(out1);
  const actualIn2 = timeMinutes(in2);
  const actualOut2 = timeMinutes(out2);
  if ([standardIn, standardOut, actualIn, actualOut1, actualIn2, actualOut2].some((value) => value == null)) {
    return null;
  }

  const lunchMinutes = Math.max(0, Number(standardLunchMinutes) || 0);

  const d1 = actualIn > standardIn ? -(actualIn - standardIn) : 0;
  const eCheckIn = actualIn < standardIn ? standardIn - actualIn : 0;

  const actualLunch = actualIn2 - actualOut1;
  const d2 = actualLunch > lunchMinutes ? -(actualLunch - lunchMinutes) : 0;
  const eLunch = actualLunch < lunchMinutes ? lunchMinutes - actualLunch : 0;

  const d3 = actualOut2 < standardOut ? -(standardOut - actualOut2) : 0;
  const eCheckout = actualOut2 > standardOut ? actualOut2 - standardOut : 0;

  const e = eCheckIn + eLunch + eCheckout;
  const totalDiff = d1 + d2 + d3;
  const standardTotal = Math.max(0, standardOut - standardIn);
  const standardWork = Math.max(0, standardTotal - lunchMinutes);
  const workingExclLunch = Math.max(0, standardWork + totalDiff);
  const workingInclLunch = workingExclLunch + lunchMinutes;

  return {
    d1_min: d1,
    d2_min: d2,
    d3_min: d3,
    e_min: e,
    total_diff_min: totalDiff,
    working_hour_excl_min: workingExclLunch,
    working_hour_incl_min: workingInclLunch,
    d1: fmtDuration(d1),
    d2: fmtDuration(d2),
    d3: fmtDuration(d3),
    e: fmtDuration(e),
    total_diff: fmtDuration(totalDiff),
    working_hour_excl: fmtDuration(workingExclLunch),
    working_hour_incl: fmtDuration(workingInclLunch),
  };
}

function halfDayCalc(start, end, shiftStart, shiftEnd, standardLunchMinutes) {
  const standardIn = parseClock(shiftStart);
  const standardOut = parseClock(shiftEnd);
  const actualStart = timeMinutes(start);
  const actualEnd = timeMinutes(end);
  if ([standardIn, standardOut, actualStart, actualEnd].some((value) => value == null)) return emptyCalc();

  const lunchMinutes = Math.max(0, Number(standardLunchMinutes) || 0);
  const standardWork = Math.max(0, standardOut - standardIn - lunchMinutes);
  const expectedHalf = Math.round(standardWork / 2);
  const actual = Math.max(0, actualEnd - actualStart);
  const diff = actual - expectedHalf;
  const e = Math.max(0, diff);

  return {
    d1_min: 0,
    d2_min: 0,
    d3_min: 0,
    e_min: e,
    total_diff_min: diff,
    working_hour_excl_min: actual,
    working_hour_incl_min: actual,
    d1: null,
    d2: null,
    d3: null,
    e: fmtDuration(e),
    total_diff: fmtDuration(diff),
    working_hour_excl: fmtDuration(actual),
    working_hour_incl: fmtDuration(actual),
  };
}

function emptyCalc() {
  return {
    d1_min: 0,
    d2_min: 0,
    d3_min: 0,
    e_min: 0,
    total_diff_min: 0,
    working_hour_excl_min: 0,
    working_hour_incl_min: 0,
    d1: null,
    d2: null,
    d3: null,
    e: null,
    total_diff: null,
    working_hour_excl: null,
    working_hour_incl: null,
  };
}

function selectionRows(employeeIds, from, to) {
  if (!employeeIds.length) return new Map();
  const placeholders = employeeIds.map(() => '?').join(',');
  const rows = db().prepare(
    `SELECT *
       FROM attendance_slot_selections
      WHERE employee_id IN (${placeholders})
        AND date >= ?
        AND date <= ?`
  ).all(...employeeIds, from, to);
  return new Map(rows.map((row) => [`${Number(row.employee_id)}|${row.date}`, row]));
}

function fetchAttendanceRecords({ from, to, employeeId, departmentId }) {
  let sql = `
    SELECT ar.*,
           e.employee_id AS emp_code,
           e.first_name || ' ' || e.last_name AS emp_name,
           e.department_id,
           e.shift_start,
           e.shift_end,
           e.grace_period_minutes,
           e.late_threshold_minutes,
           e.working_hours_full_day,
           e.working_hours_half_day,
           d.name AS department_name,
           (
             SELECT rde.verify_mode
               FROM raw_device_events rde
              WHERE rde.attendance_record_id = ar.id
              ORDER BY rde.id DESC
              LIMIT 1
           ) AS verify_mode,
           (
             SELECT rde.raw_state
               FROM raw_device_events rde
              WHERE rde.attendance_record_id = ar.id
              ORDER BY rde.id DESC
              LIMIT 1
           ) AS device_raw_state
      FROM attendance_records ar
      JOIN employees e ON e.id = ar.employee_id
      LEFT JOIN departments d ON d.id = e.department_id
     WHERE ar.check_time >= ?
       AND ar.check_time < ?
       AND ar.is_overtime = 0
  `;
  const params = [`${from} 00:00:00`, `${addDays(to, 1)} 00:00:00`];
  if (employeeId) {
    sql += ' AND ar.employee_id = ?';
    params.push(employeeId);
  }
  if (departmentId) {
    sql += ' AND e.department_id = ?';
    params.push(departmentId);
  }
  sql += ' ORDER BY ar.check_time ASC, ar.id ASC';
  return db().prepare(sql).all(...params);
}

// Validate the resolved slots (including Auto), not merely the submitted IDs.
function validateResolvedSlots(selectedRecords) {
  const errors = [];
  const seen = new Set();
  let previous = null;
  for (const [slot] of SLOT_DEFS) {
    const record = selectedRecords[slot];
    if (!record) continue;
    const id = Number(record.id);
    const timestamp = String(record.check_time || '').replace('T', ' ');
    const validTime = /^\d{4}-\d{2}-\d{2} (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(timestamp);
    let reason = null;
    if (seen.has(id)) reason = 'A punch cannot be reused in multiple attendance slots.';
    else if (!validTime) reason = 'Selected punch has an invalid timestamp.';
    else if (previous !== null && timestamp <= previous) reason = 'Selected punches must be in strictly increasing chronological order.';
    if (reason) errors.push({ timestamp: record.check_time, type: 'selection', reason, slot });
    seen.add(id);
    if (validTime) previous = timestamp;
  }
  return errors;
}

function buildFormattedRecord(records, selection, settings, dayStatus = null, businessToday = null) {
  if (!records.length) return null;
  const first = records[0];
  const date = String(first.check_time).slice(0, 10);
  const standardCheckIn = first.shift_start || settings.shift_start || settings.formatted_standard_check_in || '10:00';
  const standardCheckOut = first.shift_end || settings.shift_end || settings.formatted_standard_check_out || '18:00';
  const standardLunch = Math.max(0, Number(settings.standard_lunch_minutes || 30));
  const manualDayType = dayStatus && dayStatus.status ? String(dayStatus.status) : null;

  const workday = calculateWorkday(records, {
    date,
    businessDate: businessToday || todayInTimezone(settings.timezone),
    timezone: settings.timezone || 'Asia/Kathmandu',
    shiftStart: standardCheckIn,
    shiftEnd: standardCheckOut,
    halfDayStart: settings.half_day_start_time || '14:00',
    halfDayCutoff: settings.half_day_cutoff_time || '13:00',
    fullDayMinutes: Math.round((Number(first.working_hours_full_day) || Number(settings.working_hours_full_day) || 7.5) * 60),
    halfDayMinutes: Math.round((Number(first.working_hours_half_day) || Number(settings.working_hours_half_day) || 3.75) * 60),
    doublePressWindowSeconds: Math.max(0, Number(settings.double_press_window_minutes ?? 2)) * 60,
    lunchAllowanceMinutes: standardLunch,
    halfDayLunchAllowanceMinutes: Math.max(0, Number(settings.half_day_lunch_allowance_minutes ?? 15)),
    automaticHalfDayEnabled: settings.automatic_half_day_enabled !== 'false',
    manualDayType,
  });

  const punches = records.map((record, index) => {
    const time = timeLabel(record.check_time);
    const type = record.check_type === 'check_in' ? 'IN' : 'OUT';
    const displayTimeCapped = record.check_type === 'check_out' &&
      timeMinutes(record.check_time) > timeMinutes(date + ' ' + standardCheckOut);
    return {
      id: Number(record.id),
      check_time: record.check_time,
      time,
      check_type: record.check_type,
      display_time: displayTimeCapped ? timeLabel(date + ' ' + standardCheckOut) : time,
      display_time_capped: displayTimeCapped,
      source: record.source || 'device',
      notes: record.notes || '',
      verification_type: verificationLabel(record),
      device_raw_state: record.device_raw_state == null ? null : record.device_raw_state,
      ignored: Boolean(workday.events?.find((event) => Number(event.id) === Number(record.id))?.ignored),
      ignored_reason: workday.events?.find((event) => Number(event.id) === Number(record.id))?.ignored_reason || null,
      sequence: index + 1,
      label: (time || '—') + ' · ' + type,
    };
  });

  // Keep legacy display fields for old consumers only. All calculations use
  // the unlimited punch list and the canonical workday result above.
  const firstIn = punches.find((punch) => punch.check_type === 'check_in');
  const firstOutAfterIn = firstIn
    ? punches.find((punch) => punch.check_type === 'check_out' && punch.check_time > firstIn.check_time)
    : null;
  const secondIn = firstOutAfterIn
    ? punches.find((punch) => punch.check_type === 'check_in' && punch.check_time > firstOutAfterIn.check_time)
    : null;
  const secondOut = secondIn
    ? punches.find((punch) => punch.check_type === 'check_out' && punch.check_time > secondIn.check_time)
    : null;

  const incomplete = workday.state !== 'ok';
  const counted = Boolean(workday.counted && !incomplete);
  const workMinutes = counted ? Number(workday.workedMinutes || 0) : null;
  const requiredMinutes = counted ? Number(workday.requiredMinutes || 0) : null;
  const differenceMinutes = counted ? Number(workday.differenceMinutes || 0) : null;
  const lateMinutes = counted ? Number(workday.lateMinutes || 0) : 0;
  const excessAwayMinutes = counted ? Number(workday.excessAwayMinutes || 0) : 0;
  const earlyMinutes = counted ? Number(workday.earlyMinutes || 0) : 0;
  const freeLunchMinutes = counted ? Number(workday.freeLunchMinutes || 0) : 0;

  const calc = counted ? {
    d1_min: -lateMinutes,
    d2_min: -excessAwayMinutes,
    d3_min: -earlyMinutes,
    e_min: 0,
    total_diff_min: differenceMinutes,
    working_hour_excl_min: workMinutes,
    working_hour_incl_min: workMinutes + freeLunchMinutes,
    d1: formatMinutes(-lateMinutes),
    d2: formatMinutes(-excessAwayMinutes),
    d3: formatMinutes(-earlyMinutes),
    e: '0h 00m',
    total_diff: formatMinutes(differenceMinutes),
    working_hour_excl: formatMinutes(workMinutes),
    working_hour_incl: formatMinutes(workMinutes + freeLunchMinutes),
  } : emptyCalc();

  const calendar = calendarFields(date);
  const exceptions = (workday.errors || []).map((reason) => {
    const timeMatch = String(reason).match(/at (\d{2}:\d{2})/);
    const relatedPunch = timeMatch
      ? records.find((record) => timeLabel(record.check_time) === timeMatch[1])
      : null;
    return {
      timestamp: relatedPunch?.check_time || null,
      type: relatedPunch?.check_type || 'validation',
      reason,
      slot: null,
      employee_id: Number(first.employee_id),
      emp_code: first.emp_code,
      employee_name: first.emp_name,
      date,
      date_bs: calendar.date_bs,
      device_raw_state: relatedPunch?.device_raw_state ?? null,
      punch_id: relatedPunch ? Number(relatedPunch.id) : null,
    };
  });

  const dayType = workday.dayType || 'full_day';
  const attendanceFraction = !counted ? 0 : dayType === 'half_day' ? 0.5 : 1;
  const sessionPairs = (workday.sessions || []).map((session, index) => ({
    session: index + 1,
    in_time: session.in_time,
    out_time: session.out_time,
    duration_seconds: Number(session.durationMinutes || 0) * 60,
    status: 'complete',
    credited_minutes: Number(session.creditedMinutes || 0),
  }));

  return {
    employee_id: Number(first.employee_id),
    emp_code: first.emp_code,
    employee_name: first.emp_name,
    department_name: first.department_name || '',
    date,
    date_bs: calendar.date_bs,
    day: calendar.day,
    shift_start: standardCheckIn,
    shift_end: standardCheckOut,
    standard_lunch_minutes: standardLunch,
    regular_evidence: assessRegularPunches(
      records.filter((record) => !workday.events?.find((event) => Number(event.id) === Number(record.id))?.ignored),
      { date, minGapMs: 0 }
    ),
    check_in: firstIn ? firstIn.time : null,
    out1: firstOutAfterIn ? firstOutAfterIn.time : null,
    in2: secondIn ? secondIn.time : null,
    out2: secondOut ? secondOut.time : null,
    incomplete,
    attendance_fraction: attendanceFraction,
    attendance_mode: dayType,
    day_status_correction: manualDayType,
    day_status_note: dayStatus && dayStatus.note ? dayStatus.note : null,
    mapping_errors: [],
    selection_manual: Boolean(manualDayType),
    selection_values: {},
    selected_slots: {},
    auto_selected_slots: {},
    punch_options: {
      in: punches.filter((punch) => punch.check_type === 'check_in').map((punch) => ({
        id: punch.id, time: punch.time, check_type: punch.check_type, source: punch.source,
        verification_type: punch.verification_type, notes: punch.notes, label: punch.label,
      })),
      out: punches.filter((punch) => punch.check_type === 'check_out').map((punch) => ({
        id: punch.id, time: punch.time, check_type: punch.check_type, source: punch.source,
        verification_type: punch.verification_type, notes: punch.notes, label: punch.label,
      })),
    },
    punches,
    punch_count: punches.length,
    overflow_punches: [],
    session_pairs: sessionPairs,
    calculated_work_seconds: counted ? workMinutes * 60 : null,
    hours_mode: 'canonical_workday',
    anomalies: exceptions.map((item) => ({ code: 'sequence_validation', label: item.reason })),
    workday: Object.assign({}, workday, {
      sessions: sessionPairs,
      workedLabel: workMinutes == null ? null : formatMinutes(workMinutes),
      requiredLabel: requiredMinutes == null ? null : formatMinutes(requiredMinutes),
      differenceLabel: differenceMinutes == null ? null : formatMinutes(differenceMinutes),
      lateLabel: formatMinutes(-lateMinutes),
      earlyLabel: formatMinutes(-earlyMinutes),
      breakPenaltyLabel: formatMinutes(-excessAwayMinutes),
    }),
    d1: calc.d1,
    d2: calc.d2,
    d3: calc.d3,
    e: calc.e,
    working_hour_excl: calc.working_hour_excl,
    working_hour_incl: calc.working_hour_incl,
    total_diff: calc.total_diff,
    _d1_min: calc.d1_min,
    _d2_min: calc.d2_min,
    _d3_min: calc.d3_min,
    _e_min: calc.e_min,
    _working_hour_excl_min: calc.working_hour_excl_min,
    _working_hour_incl_min: calc.working_hour_incl_min,
    _total_diff_min: calc.total_diff_min,
    all_punches: punches.map((punch) => ({
      id: punch.id,
      check_time: punch.check_time,
      check_type: punch.check_type,
      is_overtime: 0,
      device_raw_state: punch.device_raw_state,
      source: punch.source,
      notes: punch.notes,
    })),
    exceptions,
  };
}

const FORMATTED_EXPORT_HEADERS = [
  'Employee',
  'Employee ID',
  'Department',
  'Date (AD)',
  'Date (BS)',
  'Day',
  'Status',
  'Worked',
  'Required',
  'Difference',
  'Late Arrival',
  'Break Beyond Free Lunch',
  'Early Leaving',
  'Free Lunch Used',
  'Punch Count',
  'All Punches',
];
function formatAdDisplay(date) {
  const match = String(date || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : String(date || '');
}

function calendarFields(date) {
  return { date_bs: adToBs(date).replace(/-/g, '/'), day: weekdayName(date) };
}

function projectFormattedAttendanceRow(record) {
  const dates = calendarFields(record.date);
  const workday = record.workday || {};
  return {
    'Employee': record.employee_name || '',
    'Employee ID': record.emp_code || '',
    'Department': record.department_name || '',
    'Date (AD)': formatAdDisplay(record.date),
    'Date (BS)': dates.date_bs,
    'Day': dates.day,
    'Status': record.selection_note || '',
    'Worked': workday.workedLabel || '—',
    'Required': workday.requiredLabel || '—',
    'Difference': workday.differenceLabel || '—',
    'Late Arrival': workday.lateMinutes == null ? '—' : fmtDuration(-Number(workday.lateMinutes)),
    'Break Beyond Free Lunch': workday.excessAwayMinutes == null ? '—' : fmtDuration(-Number(workday.excessAwayMinutes)),
    'Early Leaving': workday.earlyMinutes == null ? '—' : fmtDuration(-Number(workday.earlyMinutes)),
    'Free Lunch Used': workday.freeLunchMinutes == null ? '—' : fmtDuration(Number(workday.freeLunchMinutes)),
    'Punch Count': Number(record.punch_count || 0),
    'All Punches': formatAllPunchesText(record.all_punches || []),
  };
}

function computeTotals(records) {
  const complete = records.filter((record) => !record.incomplete);
  const sum = (key) => complete.reduce((total, record) => total + Number(record[key] || 0), 0);
  return {
    complete_records: complete.length,
    incomplete_records: records.length - complete.length,
    attendance_fraction: complete.reduce((total, record) => total + Number(record.attendance_fraction || 0), 0),
    d1: fmtDuration(sum('_d1_min')),
    d2: fmtDuration(sum('_d2_min')),
    d3: fmtDuration(sum('_d3_min')),
    e: fmtDuration(sum('_e_min')),
    working_hour_excl: fmtDuration(sum('_working_hour_excl_min')),
    working_hour_incl: fmtDuration(sum('_working_hour_incl_min')),
    total_diff: fmtDuration(sum('_total_diff_min')),
    _d1_min: sum('_d1_min'),
    _d2_min: sum('_d2_min'),
    _d3_min: sum('_d3_min'),
    _e_min: sum('_e_min'),
    _working_hour_excl_min: sum('_working_hour_excl_min'),
    _working_hour_incl_min: sum('_working_hour_incl_min'),
    _total_diff_min: sum('_total_diff_min'),
  };
}

function sortFormattedRecords(records, { field = 'employee', direction = 'asc' } = {}) {
  const allowed = new Set([
    'employee', 'date', 'date_bs', 'day', 'check_in', 'out1', 'in2', 'out2',
    'd1', 'd2', 'd3', 'e', 'working_hour_excl', 'working_hour_incl', 'total_diff',
  ]);
  const sortField = allowed.has(field) ? field : 'employee';
  const sign = direction === 'desc' ? -1 : 1;

  const valueFor = (record) => {
    if (sortField === 'employee') return String(record.employee_name || '').toLowerCase();
    if (sortField === 'date') return record.date || '';
    if (sortField === 'date_bs') return String(record.date_bs || '').replace(/\//g, '');
    if (['check_in', 'out1', 'in2', 'out2'].includes(sortField)) {
      return parseClock(record[sortField]) ?? Number.MAX_SAFE_INTEGER;
    }
    if (sortField === 'day') return record.day || '';
    const minuteKey = `_${sortField}_min`;
    return Number(record[minuteKey] || 0);
  };

  return [...records].sort((left, right) => {
    const a = valueFor(left);
    const b = valueFor(right);
    let result;
    if (typeof a === 'number' && typeof b === 'number') result = a - b;
    else result = String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });

    if (result === 0 && sortField !== 'employee') {
      result = String(left.employee_name || '').localeCompare(String(right.employee_name || ''), undefined, {
        numeric: true,
        sensitivity: 'base',
      });
    }
    if (result === 0 && sortField !== 'date') {
      result = String(left.date || '').localeCompare(String(right.date || ''));
    }
    if (result === 0) result = Number(left.employee_id) - Number(right.employee_id);
    return result * sign;
  });
}

function validateFormattedRange(from, to) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(from || '')) || !/^\d{4}-\d{2}-\d{2}$/.test(String(to || ''))) {
    return { valid: false, error: 'A valid from/to date range is required.' };
  }
  if (from > to) return { valid: false, error: 'The start date must be on or before the end date.' };
  const days = daySpan(from, to);
  if (!Number.isFinite(days) || days < 1) {
    return { valid: false, error: 'A valid from/to date range is required.' };
  }
  if (days > 93) {
    return { valid: false, error: 'Formatted attendance supports a maximum range of 93 days at a time.' };
  }
  return { valid: true };
}

// An open business day is not an attendance exception. The actual punch
// completeness remains unchanged for totals and later reconciliation.
function classifyFormattedReview(record, businessToday) {
  const state = record.workday?.state;
  if (state === 'needs_fix' || (!state && record.incomplete && record.date < businessToday)) {
    return { ...record, needs_review: true, in_progress: false, upcoming: false, selection_note: 'Needs fix' };
  }
  if (state === 'in_progress' || (!state && record.incomplete && record.date === businessToday)) {
    return { ...record, needs_review: false, in_progress: true, upcoming: false, selection_note: 'In progress' };
  }
  if (state === 'upcoming' || record.date > businessToday) {
    return { ...record, needs_review: false, in_progress: false, upcoming: true, selection_note: 'Upcoming' };
  }
  return { ...record, needs_review: false, in_progress: false, upcoming: false };
}

function getFormattedAttendance({ from, to, employeeId, departmentId, sortBy, sortDir } = {}) {
  const range = validateFormattedRange(from, to);
  if (!range.valid) throw Object.assign(new Error(range.error), { statusCode: 400 });

  const records = fetchAttendanceRecords({ from, to, employeeId, departmentId });
  const byDay = new Map();
  for (const record of records) {
    const date = String(record.check_time).slice(0, 10);
    const key = `${Number(record.employee_id)}|${date}`;
    const list = byDay.get(key) || [];
    list.push(record);
    byDay.set(key, list);
  }

  const settings = getCachedSettings();
  const businessToday = todayInTimezone(settings.timezone);
  const dayStatusRows = db().prepare(
    'SELECT employee_id, date, status, note FROM attendance_day_status WHERE date >= ? AND date <= ?'
  ).all(from, to);
  const dayStatusByEmployeeDate = new Map(dayStatusRows.map((item) => [
    String(Number(item.employee_id)) + '|' + item.date, item,
  ]));
  const formatted = [];
  const exceptions = [];

  for (const [key, dayRecords] of byDay.entries()) {
    const row = buildFormattedRecord(dayRecords, null, settings, dayStatusByEmployeeDate.get(key), businessToday);
    if (!row) continue;
    formatted.push(classifyFormattedReview(row, businessToday));
    exceptions.push(...row.exceptions);
  }

  const sorted = sortFormattedRecords(formatted, { field: sortBy, direction: sortDir });
  const totals = computeTotals(sorted);
  const complete = sorted.filter((record) => !record.incomplete).length;
  const manual = sorted.filter((record) => record.selection_manual).length;
  const halfDays = sorted.filter((record) => String(record.attendance_mode).startsWith('half_day')).length;
  const reviewCount = sorted.filter((record) => record.needs_review).length;
  const inProgressCount = sorted.filter((record) => record.in_progress).length;
  const upcomingCount = sorted.filter((record) => record.upcoming).length;

  return {
    records: sorted,
    total_row: totals,
    exceptions,
    settings: {
      standard_check_in: settings.shift_start || settings.formatted_standard_check_in || '10:00',
      standard_check_out: settings.shift_end || settings.formatted_standard_check_out || '18:00',
      standard_lunch_minutes: Number(settings.standard_lunch_minutes || 30),
      correction_window_minutes: Number(settings.formatted_correction_window_minutes || 10),
    },
    summary: {
      total_records: sorted.length,
      complete_records: complete,
      incomplete_records: sorted.length - complete,
      needs_review_records: reviewCount,
      in_progress_records: inProgressCount,
      upcoming_records: upcomingCount,
      half_days: halfDays,
      manual_records: manual,
      total_employees: new Set(sorted.map((record) => record.employee_id)).size,
      date_range: {
        from,
        to,
      },
    },
  };
}

function releaseAttendanceRecordSelection(recordId, actor = null) {
  const id = Number(recordId);
  if (!Number.isSafeInteger(id) || id <= 0) return 0;

  const rows = db().prepare(
    `SELECT * FROM attendance_slot_selections
      WHERE check_in_record_id = ?
         OR out1_record_id = ?
         OR in2_record_id = ?
         OR out2_record_id = ?`
  ).all(id, id, id, id);

  let changed = 0;
  for (const row of rows) {
    const next = {
      check_in: Number(row.check_in_record_id) === id ? -1 : Number(row.check_in_record_id),
      out1: Number(row.out1_record_id) === id ? -1 : Number(row.out1_record_id),
      in2: Number(row.in2_record_id) === id ? -1 : Number(row.in2_record_id),
      out2: Number(row.out2_record_id) === id ? -1 : Number(row.out2_record_id),
    };

    if (SLOT_DEFS.every(([slot]) => next[slot] === -1)) {
      db().prepare('DELETE FROM attendance_slot_selections WHERE id = ?').run(row.id);
    } else {
      db().prepare(
        `UPDATE attendance_slot_selections
            SET check_in_record_id = ?,
                out1_record_id = ?,
                in2_record_id = ?,
                out2_record_id = ?,
                updated_at = datetime('now')
          WHERE id = ?`
      ).run(next.check_in, next.out1, next.in2, next.out2, row.id);
    }
    const after = db().prepare('SELECT * FROM attendance_slot_selections WHERE id = ?').get(row.id) || null;
    changeRepository.appendEvent({
      entityType: 'slot_selection', entityKey: `slot:${row.employee_id}:${row.date}`,
      employeeId: row.employee_id, action: 'reset',
      reason: 'Referenced punch changed; affected slots returned to automatic mapping.',
      before: row, after, metadata: { source: 'automatic', affected_record_id: id }, actor,
    });
    changed += 1;
  }

  return changed;
}

function saveFormattedSelection({ employeeId, date, values, expectedValues, actor = null }) {
  const range = validateFormattedRange(date, date);
  if (!range.valid) throw Object.assign(new Error(range.error), { statusCode: 400 });
  const employee = db().prepare('SELECT id FROM employees WHERE id = ?').get(employeeId);
  if (!employee) throw Object.assign(new Error('Employee not found.'), { statusCode: 404 });

  const dayRecords = fetchAttendanceRecords({ from: date, to: date, employeeId });
  if (!dayRecords.length) throw Object.assign(new Error('No attendance punches exist for this employee/date yet.'), { statusCode: 400 });
  const before = db().prepare('SELECT * FROM attendance_slot_selections WHERE employee_id = ? AND date = ?').get(employeeId, date) || null;
  const beforeValues = before ? {
    check_in: Number(before.check_in_record_id),
    out1: Number(before.out1_record_id),
    in2: Number(before.in2_record_id),
    out2: Number(before.out2_record_id),
  } : { check_in: -1, out1: -1, in2: -1, out2: -1 };
  // Compare the client's last observed mapping, not second-resolution updated_at.
  // This is synchronous with validation and the subsequent SQL transaction.
  // Older API clients may omit the precondition for compatibility.
  if (expectedValues !== undefined) {
    if (!expectedValues || typeof expectedValues !== 'object' || Array.isArray(expectedValues) ||
        SLOT_DEFS.some(([slot]) => !Number.isSafeInteger(expectedValues[slot]) || expectedValues[slot] < -1)) {
      throw Object.assign(new Error('A valid expected selection snapshot is required.'), { statusCode: 400 });
    }
    if (SLOT_DEFS.some(([slot]) => expectedValues[slot] !== beforeValues[slot])) {
      throw Object.assign(new Error('Attendance mapping changed in another session. The latest mapping must be reviewed before editing again.'), { statusCode: 409, code: 'ATTENDANCE_MAPPING_CONFLICT' });
    }
  }
  const byId = new Map(dayRecords.map((record) => [Number(record.id), record]));
  const normalized = {};

  for (const [slot, expectedType] of SLOT_DEFS) {
    const value = coerceSelection(values?.[slot]);
    if (value > 0) {
      const record = byId.get(value);
      if (!record) throw Object.assign(new Error(`Attendance record #${value} is not on ${date}.`), { statusCode: 400 });
      if (record.check_type !== expectedType) {
        throw Object.assign(new Error(`Attendance record #${value} cannot be used for ${slot}.`), { statusCode: 400 });
      }
    }
    normalized[slot] = value;
  }

  const candidate = Object.fromEntries(SLOT_DEFS.map(([slot]) => [slot + '_record_id', normalized[slot]]));
  const preview = buildFormattedRecord(dayRecords, candidate, getCachedSettings());
  // Permit a complete reset to Auto even if the underlying device punches
  // themselves need review. Never block recovery from an invalid saved mapping.
  if (!SLOT_DEFS.every(([slot]) => normalized[slot] === -1) && preview.mapping_errors.length) {
    throw Object.assign(new Error(preview.mapping_errors[0]), { statusCode: 400 });
  }

  const changed = SLOT_DEFS.some(([slot]) => beforeValues[slot] !== normalized[slot]);
  if (changed) {
    db().exec('BEGIN');
    try {
      if (SLOT_DEFS.every(([slot]) => normalized[slot] === -1)) {
        db().prepare('DELETE FROM attendance_slot_selections WHERE employee_id = ? AND date = ?').run(employeeId, date);
      } else {
        db().prepare(`
          INSERT INTO attendance_slot_selections (
            employee_id, date, check_in_record_id, out1_record_id, in2_record_id, out2_record_id, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
          ON CONFLICT(employee_id, date) DO UPDATE SET
            check_in_record_id = excluded.check_in_record_id,
            out1_record_id = excluded.out1_record_id,
            in2_record_id = excluded.in2_record_id,
            out2_record_id = excluded.out2_record_id,
            updated_at = datetime('now')
        `).run(
          employeeId,
          date,
          normalized.check_in,
          normalized.out1,
          normalized.in2,
          normalized.out2
        );
      }

      const after = db().prepare('SELECT * FROM attendance_slot_selections WHERE employee_id = ? AND date = ?').get(employeeId, date) || null;
      changeRepository.appendEvent({
        entityType: 'slot_selection', entityKey: `slot:${employeeId}:${date}`,
        employeeId, action: !before ? 'set' : (after ? 'update' : 'clear'),
        reason: 'Operator changed formatted attendance slot mapping.',
        before, after, metadata: { source: 'formatted-attendance' }, actor,
      });
      db().exec('COMMIT');
    } catch (error) {
      try { db().exec('ROLLBACK'); } catch (_) {}
      throw error;
    }
  }

  const payload = getFormattedAttendance({ from: date, to: date, employeeId });
  return payload.records[0] || null;
}

module.exports = {
  SLOT_DEFS,
  buildFormattedRecord,
  fmtDuration,
  cleanPunches,
  calculateDiffs,
  halfDayCalc,
  computeTotals,
  FORMATTED_EXPORT_HEADERS,
  projectFormattedAttendanceRow,
  sortFormattedRecords,
  classifyFormattedReview,
  validateFormattedRange,
  getFormattedAttendance,
  saveFormattedSelection,
  releaseAttendanceRecordSelection,
};
