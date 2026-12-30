const { getDb } = require('../config/database');
const { ExcelJS, safeExcelCell, completePageMargins, requireExcelFormat, sendExcelWorkbook } = require('../services/excelExport');
function db() { return getDb(); }
const employeeRepository = require('../repositories/employeeRepository');
const { getCachedSettings, getShiftStartHour, getShiftStartMinute, isWeekend, getEmployeeShift, getPunchSessionPolicy, getDuplicatePunchGapMs, isBs, getSandwichPolicy, todayInTimezone } = require('../services/settings');
const { buildExportEventSummary, buildDisplayPunchColumns } = require('../services/exportFormatter');
const { pairPunchSessions, normalizePunchSequence } = require('../services/punchSession');
const { adToBs, bsMonthRange, bsMonthName, weekdayName } = require('../utils/bikramSambat');
const { classifyDay, STATUS_LABELS } = require('../services/dayStatus');
const { buildAttendancePeriod, sessionTimes } = require('../services/attendancePeriodService');
const { effectiveJoinDate } = require('../services/employeeEligibility');
const {
  getFormattedAttendance,
  FORMATTED_EXPORT_HEADERS,
  projectFormattedAttendanceRow,
} = require('../services/formattedAttendanceService');
const { daySpan } = require('../services/pagination');

const {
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
} = require('../services/reports/reportRangeHelpers');
const {
  fmtTime,
  fmtDate,
  fmtDateTime,
  exportDate,
  exportDateTime,
  getStatusForDay,
  addStyleHeader,
  addDataRow,
  setColWidths,
} = require('../services/reports/reportFormattingHelpers');

async function selfEmployeeId(req) {
  if (true !== 'employee') return null;
  const emp = await employeeRepository.findByUserId(null);
  return emp ? emp.id : -1;
}

async function getMonthlySummary(req, res) {
  try {
    const settings = getCachedSettings();
    const { year, month, department_id, startDate: qStart, endDate: qEnd } = req.query;

    let startDate;
    let endDate;
    let targetYear;
    let targetMonth;

    if ((qStart !== undefined || qEnd !== undefined) && (!qStart || !qEnd)) return res.status(400).json({ error: 'Select both startDate and endDate.' });
    if (qStart && qEnd) {
      startDate = qStart;
      endDate = qEnd;
      const parts = qStart.split('-').map(Number);
      targetYear = parts[0];
      targetMonth = parts[1];
    } else {
      const range = resolveMonthRange(settings, year, month);
      startDate = range.startDate;
      endDate = range.endDate;
      targetYear = range.displayYear;
      targetMonth = range.displayMonth;
    }

    const rangeCheck = validateReportRange(startDate, endDate);
    if (!rangeCheck.valid) return res.status(400).json({ error: rangeCheck.error });
    const volumeCheck = validateReportVolume(startDate, endDate, { department_id });
    if (!volumeCheck.valid) return res.status(413).json({ error: volumeCheck.error });

    const period = await buildAttendancePeriod({
      startDate,
      endDate,
      department_id,
    });

    res.json({
      year: targetYear,
      month: targetMonth,
      date_system: isBs(settings) ? 'BS' : 'AD',
      total_working_days: period.total_working_days,
      days_in_month: period.days_in_period,
      coverage: period.coverage,
      holiday_count: period.holiday_count,
      sandwich: {
        enabled: period.sandwich.enabled,
        max_block_days: period.sandwich.maxBlockDays,
        include_weekends: period.sandwich.includeWeekends,
        include_holidays: period.sandwich.includeHolidays,
        detect_absences: period.sandwich.detectAbsences,
      },
      summary: period.summary,
      review_details: period.daily_breakdown.filter(entry => entry.review_reasons?.length).map(entry => ({
        date: entry.date, employee_id: entry.employee_id, emp_code: entry.emp_code,
        emp_name: entry.emp_name, reasons: entry.review_reasons,
      })),
      raw_punch_log: period.raw_punch_log,
    });
  } catch (error) {
    console.error('Monthly summary error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}



function findAllPunchExportBounds({ employee_id, department_id } = {}) {
  let sql = `SELECT MIN(SUBSTR(ar.check_time, 1, 10)) AS min_date,
    MAX(SUBSTR(ar.check_time, 1, 10)) AS max_date
    FROM attendance_records ar
    JOIN employees e ON e.id = ar.employee_id WHERE 1 = 1`;
  const params = [];
  if (employee_id) { sql += ' AND ar.employee_id = ?'; params.push(employee_id); }
  if (department_id) { sql += ' AND e.department_id = ?'; params.push(department_id); }
  const bounds = db().prepare(sql).get(...params);
  return bounds?.min_date && bounds?.max_date
    ? { from: bounds.min_date, to: bounds.max_date } : null;
}

async function exportAttendance(req, res) {
  try {
    const { date, from, to, startDate, endDate, employee_id, department_id, format, data, all } = req.query;
    requireExcelFormat(format);
    const exportData = data === 'raw' ? 'raw' : data === 'organized' ? 'organized' : 'both';

    // "All dates" is a real visible Punch Details view, not an invalid
    // export state. Resolve its actual stored bounds server-side and apply
    // the same report size limits instead of silently truncating history.
    const allBounds = all === '1'
      ? findAllPunchExportBounds({ employee_id, department_id }) : null;
    if (all === '1' && !allBounds) {
      return res.status(404).json({ error: 'No attendance punches found to export.' });
    }
    const range = resolveExportRange(allBounds
      ? { startDate: allBounds.from, endDate: allBounds.to }
      : { date, from, to, startDate, endDate });
    if (!range) {
      return res.status(400).json({ error: 'Select a date range for attendance export.' });
    }
    const {
      start: effectiveStart,
      endExclusive: effectiveEnd,
      startDateKey: effectiveStartDate,
      endDateKey: effectiveEndDate,
    } = range;

    const rangeCheck = validateReportRange(effectiveStartDate, effectiveEndDate);
    if (!rangeCheck.valid) {
      return res.status(400).json({
        error: all === '1'
          ? `All dates spans ${effectiveStartDate} to ${effectiveEndDate}. ${rangeCheck.error} Select a custom date range to export older history in parts.`
          : rangeCheck.error,
      });
    }
    const volumeCheck = validateReportVolume(effectiveStartDate, effectiveEndDate, { department_id, employee_id });
    if (!volumeCheck.valid) return res.status(413).json({ error: volumeCheck.error });

    const globalSettings = getCachedSettings();

    // ── Fetch ALL raw records (same as the UI listAttendance endpoint) ──
    let rawQuery = `
      SELECT
        ar.check_time, ar.check_type, ar.is_overtime, ar.source,
        ar.device_id, ar.device_ip, ar.device_model, ar.device_serial, ar.device_sn, ar.notes,
        e.id AS employee_id,
        e.employee_id AS emp_code,
        e.first_name || ' ' || e.last_name AS emp_name,
        d.name AS department_name,
        e.designation,
        e.hire_date, e.created_at,
        e.shift_start, e.shift_end, e.late_threshold_minutes
      FROM attendance_records ar
      JOIN employees e ON ar.employee_id = e.id
      LEFT JOIN departments d ON e.department_id = d.id
      WHERE ar.check_time >= ? AND ar.check_time < ?
    `;
    const rawParams = [effectiveStart, effectiveEnd];
    const selfId = await selfEmployeeId(req);
    if (selfId) { rawQuery += ' AND ar.employee_id = ?'; rawParams.push(selfId); }
    else if (employee_id) { rawQuery += ' AND ar.employee_id = ?'; rawParams.push(employee_id); }
    if (department_id) { rawQuery += ' AND e.department_id = ?'; rawParams.push(department_id); }
    rawQuery += ' ORDER BY ar.check_time ASC, e.employee_id';

    const allRecords = db().prepare(rawQuery).all(...rawParams);

    // ── Group raw records by employee_id + date (local date from check_time) ──
    const groups = {};
    for (const rec of allRecords) {
      const d = new Date(rec.check_time);
      const dateKey = dateToStr(d);
      const joinDate = effectiveJoinDate(rec);
      // Raw exports preserve every stored punch. Organized summaries apply the
      // employee eligibility rule and therefore ignore pre-join evidence.
      if (joinDate && dateKey < joinDate) continue;
      const key = `${rec.employee_id}|${dateKey}`;
      if (!groups[key]) {
        groups[key] = {
          employee_id: rec.employee_id,
          emp_code: rec.emp_code,
          emp_name: rec.emp_name,
          department_name: rec.department_name,
          designation: rec.designation,
          shift_start: rec.shift_start,
          shift_end: rec.shift_end,
          late_threshold_minutes: rec.late_threshold_minutes,
          record_date: dateKey,
          check_ins: [],
          check_outs: [],
          ot_check_ins: [],
          ot_check_outs: [],
        };
      }
      const g = groups[key];
      // Preserve the latest shift info per employee
      if (rec.shift_start) g.shift_start = rec.shift_start;
      if (rec.shift_end) g.shift_end = rec.shift_end;
      if (rec.late_threshold_minutes != null) g.late_threshold_minutes = rec.late_threshold_minutes;
      // Bucket each punch under its real type from the DB. Re-inferring the type
      // by alternating the sorted time list (as before) shifts the pairing of
      // later sessions whenever a punch is doubled or missing, which is exactly
      // why the 2nd check-in/check-out times looked wrong or duplicated.
      const dt = new Date(rec.check_time);
      const isIn = rec.check_type === 'check_in';
      if (rec.is_overtime) {
        (isIn ? g.ot_check_ins : g.ot_check_outs).push(dt);
      } else {
        (isIn ? g.check_ins : g.check_outs).push(dt);
      }
    }

    const repairByKey = {};
    for (const g of Object.values(groups)) {
      // Repair mis-typed device punches (e.g. a second check-in where a check-
      // out was intended) and keep overtime out of office hours, the same way
      // as the attendance page and the monthly export so every surface shows
      // the same accurate punch placement.
      const normalized = normalizePunchSequence({
        checkIns: g.check_ins,
        checkOuts: g.check_outs,
        otCheckIns: g.ot_check_ins,
        otCheckOuts: g.ot_check_outs,
        minGapMs: getDuplicatePunchGapMs(globalSettings),
        shiftEnd: g.shift_end || globalSettings.shift_end,
      });
      g.check_ins = normalized.checkIns;
      g.check_outs = normalized.checkOuts;
      g.ot_check_ins = normalized.otCheckIns;
      g.ot_check_outs = normalized.otCheckOuts;
      for (const rep of normalized.repairs) {
        repairByKey[`${g.employee_id}|${rep.time.getTime()}`] = { treated: rep.treated, reason: rep.reason };
      }
    }

    // Fetch approved leave dates
    const leaves = db().prepare(
      `SELECT employee_id, start_date, end_date FROM leave_requests
       WHERE (is_sandwich = 1 OR (status = 'approved' AND auto_generated = 0))
         AND start_date <= ? AND end_date >= ?`
    ).all(
      effectiveEndDate,
      effectiveStartDate
    );
    const leaveDates = {};
    leaves.forEach(l => {
      const start = new Date(l.start_date);
      const end = new Date(l.end_date);
      for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
        leaveDates[`${l.employee_id}|${dateToStr(d)}`] = true;
      }
    });

    // Day-status corrections override raw punch classification
    const corrections = db().prepare(
      'SELECT employee_id, date, status FROM attendance_day_status WHERE date >= ? AND date <= ?'
    ).all(effectiveStartDate, effectiveEndDate);
    const correctionsByKey = {};
    corrections.forEach(c => { correctionsByKey[`${c.employee_id}|${dateToStr(c.date)}`] = c.status; });

    // ── Build summary data from groups (date-wise, with gaps between dates) ──
    const summaryData = [];
    const dateMap = {};
    for (const g of Object.values(groups)) {
      if (!dateMap[g.record_date]) dateMap[g.record_date] = [];
      dateMap[g.record_date].push(g);
    }
    const sortedDates = Object.keys(dateMap).sort();
    for (let di = 0; di < sortedDates.length; di++) {
      const dateStr = sortedDates[di];
      const dayGroups = dateMap[dateStr];
      dayGroups.sort((a, b) => (a.emp_code || '').localeCompare(b.emp_code || ''));

      for (const g of dayGroups) {
        let firstCheckIn = g.check_ins.length > 0 ? new Date(Math.min(...g.check_ins.map(t => t.getTime()))) : null;
        let lastCheckOut = g.check_outs.length > 0 ? new Date(Math.max(...g.check_outs.map(t => t.getTime()))) : null;
        let firstOTIn = g.ot_check_ins.length > 0 ? new Date(Math.min(...g.ot_check_ins.map(t => t.getTime()))) : null;
        let lastOTOut = g.ot_check_outs.length > 0 ? new Date(Math.max(...g.ot_check_outs.map(t => t.getTime()))) : null;

        const r = {
          record_date: g.record_date,
          employee_id: g.employee_id,
          emp_code: g.emp_code,
          emp_name: g.emp_name,
          department_name: g.department_name,
          designation: g.designation,
          shift_start: g.shift_start,
          shift_end: g.shift_end,
          late_threshold_minutes: g.late_threshold_minutes,
          first_check_in: firstCheckIn,
          last_check_out: lastCheckOut,
        };

        const sessions = pairSessions(g.check_ins, g.check_outs, getDuplicatePunchGapMs(globalSettings));
        const correction = correctionsByKey[`${g.employee_id}|${g.record_date}`] || null;
        const { status, totalHours, isLate } = getStatusForDay(r, globalSettings, leaveDates, sessions, correction);
        const displayPunches = buildDisplayPunchColumns({
          checkIns: g.check_ins,
          checkOuts: g.check_outs,
          otCheckIns: g.ot_check_ins,
          otCheckOuts: g.ot_check_outs,
        });

        const otSessions = pairSessions(g.ot_check_ins, g.ot_check_outs, getDuplicatePunchGapMs(globalSettings));
        const otHours = computeTotalHours(otSessions, null);
        const regHours = totalHours != null ? totalHours : 0;
        const combinedHours = regHours + otHours;

        summaryData.push({
          'Date': exportDate(dateStr, globalSettings),
          'Employee ID': g.emp_code,
          'Name': g.emp_name,
          'Department': g.department_name || '',
          'Designation': g.designation || '',
          'Shift Start': g.shift_start || globalSettings.shift_start || '09:00',
          'Shift End': g.shift_end || globalSettings.shift_end || '17:00',
          'Check In': fmtTime(displayPunches['Check In']),
          'Check Out': fmtTime(displayPunches['Check Out']),
          'Check In 2': fmtTime(displayPunches['Check In 2']),
          'Check Out 2': fmtTime(displayPunches['Check Out 2']),
          'OT Check In': fmtTime(displayPunches['OT Check In']),
          'OT Check Out': fmtTime(displayPunches['OT Check Out']),
          'Regular Hours': totalHours != null ? totalHours.toFixed(2) + 'h' : '---',
          'OT Hours': otHours > 0 ? otHours.toFixed(2) + 'h' : '0.00h',
          'Total Hours': combinedHours > 0 ? combinedHours.toFixed(2) + 'h' : (totalHours != null ? totalHours.toFixed(2) + 'h' : '---'),
          'Status': status,
          'Late': isLate ? 'Yes' : 'No',
        });
      }

    }

    // ── Build punch detail data from same records ──
    const punchDetailData = allRecords.map((rec) => {
      const time = new Date(rec.check_time);
      const fix = repairByKey[`${rec.employee_id}|${time.getTime()}`];
      return {
        'Date': exportDate(rec.check_time, globalSettings),
        'Employee ID': rec.emp_code,
        'Name': rec.emp_name,
        'Department': rec.department_name || '',
        'Designation': rec.designation || '',
        'Punch Time': exportDateTime(rec.check_time, globalSettings),
        'Type': rec.check_type === 'check_in' ? (rec.is_overtime ? 'Overtime In' : 'Check In') : (rec.is_overtime ? 'Overtime Out' : 'Check Out'),
        'Fixed': fix ? (fix.treated === 'excluded'
          ? `Excluded — not counted as overtime (was ${rec.is_overtime ? 'Overtime ' : ''}${rec.check_type === 'check_in' ? 'Check In' : 'Check Out'})`
          : fix.treated === 'review'
            ? `Review: ${fix.reason}; original Check In/Out type unchanged`
            : `Review: ${fix.reason || 'Unexpected punch state'}`) : '',
        'Source': rec.source || 'device',
        'Device ID': rec.device_id || '',
        'Device IP': rec.device_ip || '',
        'Device Model': rec.device_model || '',
        'Device Serial': rec.device_serial || rec.device_sn || '',
        'Notes': rec.notes || '',
      };
    });

    const fnDate = effectiveStartDate;
    const fnDateEnd = effectiveEndDate;

    // ── Excel Export ──
    const wb = new ExcelJS.Workbook();
    wb.creator = 'AMS';
    wb.created = new Date();

    const punchHeaders = ['Date', 'Employee ID', 'Name', 'Department', 'Designation', 'Punch Time', 'Type', 'Fixed', 'Source', 'Device ID', 'Device IP', 'Device Model', 'Device Serial', 'Notes'];
    const punchColWidths = [18, 13, 26, 20, 20, 20, 11, 42, 10, 10, 14, 16, 18, 20];

    if (exportData !== 'raw') {
      // ── Sheet 1: Daily Records ──
      const ws1 = wb.addWorksheet('Daily Records', {
        pageSetup: { orientation: 'landscape', fitToPage: true, margins: completePageMargins({ top: 0.5, right: 0.5, bottom: 0.5, left: 0.5 }) },
      });

      const summaryHeaders = ['Date', 'Employee ID', 'Name', 'Department', 'Designation', 'Shift Start', 'Shift End', 'Check In', 'Check Out', 'Check In 2', 'Check Out 2', 'OT Check In', 'OT Check Out', 'Regular Hours', 'OT Hours', 'Total Hours', 'Status', 'Late'];
      const summaryHeadersWithSessions = summaryHeaders;
      const summaryColWidths = [15, 13, 26, 20, 20, 12, 12, 14, 14, 14, 14, 14, 14, 12, 10, 12, 12, 8];

      addStyleHeader(ws1, summaryHeadersWithSessions, 1);
      setColWidths(ws1, summaryColWidths);

      let excelRow = 2;
      for (const row of summaryData) {
        if (row == null) { excelRow++; continue; }
        addDataRow(ws1, excelRow, summaryHeadersWithSessions.map(h => row[h]), summaryColWidths);
        excelRow++;
      }

      // Freeze header row
      ws1.views = [{ state: 'frozen', ySplit: 1 }];

      // Auto-filter
      ws1.autoFilter = {
        from: { row: 1, column: 1 },
        to: { row: 1, column: summaryHeadersWithSessions.length },
      };
    }

    if (exportData !== 'organized') {
      // ── Sheet 2: Punch Details (raw, serially, with repairs flagged) ──
      const ws2 = wb.addWorksheet('Punch Details', {
        pageSetup: { orientation: 'landscape', fitToPage: true },
      });

      addStyleHeader(ws2, punchHeaders, 1);
      setColWidths(ws2, punchColWidths);

      punchDetailData.forEach((row, i) => {
        addDataRow(ws2, i + 2, punchHeaders.map(h => row[h]), punchColWidths);
      });

      ws2.views = [{ state: 'frozen', ySplit: 1 }];
      ws2.autoFilter = {
        from: { row: 1, column: 1 },
        to: { row: 1, column: punchHeaders.length },
      };
    }

    await sendExcelWorkbook(res, wb, `attendance_${fnDate}_to_${fnDateEnd}`);
  } catch (error) {
    console.error('Export error:', error);
    res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'Export failed' });
  }
}

async function exportFormattedAttendance(req, res) {
  try {
    const {
      startDate,
      endDate,
      employee_id,
      department_id,
      format,
      sort_by,
      sort_dir,
    } = req.query;

    requireExcelFormat(format);
    const payload = getFormattedAttendance({
      from: startDate,
      to: endDate,
      employeeId: employee_id ? Number(employee_id) : null,
      departmentId: department_id ? Number(department_id) : null,
      sortBy: sort_by,
      sortDir: sort_dir,
    });

    const headers = FORMATTED_EXPORT_HEADERS;
    const rows = payload.records.map(projectFormattedAttendanceRow);

    const filename = `attendance_table_${startDate}_to_${endDate}`;

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'AMS';
    workbook.created = new Date();

    const sheet = workbook.addWorksheet('Attendance Table', {
      pageSetup: {
        orientation: 'landscape',
        fitToPage: true,
        margins: completePageMargins({ top: 0.4, right: 0.4, bottom: 0.4, left: 0.4 }),
      },
    });
    const widths = [26, 13, 20, 14, 18, 16, 12, 12, 12, 12, 12, 11, 11, 11, 11, 22, 24, 14];
    addStyleHeader(sheet, headers, 1);
    setColWidths(sheet, widths);

    rows.forEach((row, index) => {
      addDataRow(sheet, index + 2, headers.map((header) => row[header]), widths);
      const excelRow = sheet.getRow(index + 2);
      if (row.Status === 'Needs review') {
        excelRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF2CC' } };
      }
    });

    if (payload.total_row) {
      const totalRow = sheet.getRow(rows.length + 2);
      totalRow.getCell(1).value = 'TOTAL';
      totalRow.getCell(12).value = payload.total_row.d1;
      totalRow.getCell(13).value = payload.total_row.d2;
      totalRow.getCell(14).value = payload.total_row.d3;
      totalRow.getCell(15).value = payload.total_row.e;
      totalRow.getCell(16).value = payload.total_row.working_hour_excl;
      totalRow.getCell(17).value = payload.total_row.working_hour_incl;
      totalRow.getCell(18).value = payload.total_row.total_diff;
      totalRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      totalRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
    }

    sheet.views = [{ state: 'frozen', ySplit: 1, xSplit: 1 }];
    sheet.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: 1, column: headers.length },
    };

    await sendExcelWorkbook(res, workbook, filename);
  } catch (error) {
    console.error('Formatted attendance export error:', error);
    res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'Export failed' });
  }
}

async function exportMonthlySummary(req, res) {
  try {
    const {
      year,
      month,
      department_id,
      format,
      data,
      startDate: queryStartDate,
      endDate: queryEndDate,
    } = req.query;

    requireExcelFormat(format);
    const exportData = data === 'raw' ? 'raw' : data === 'organized' ? 'organized' : 'both';
    const settings = getCachedSettings();

    let startDate;
    let endDate;
    let targetYear;
    let targetMonth;

    if ((queryStartDate !== undefined || queryEndDate !== undefined) && (!queryStartDate || !queryEndDate)) return res.status(400).json({ error: 'Select both startDate and endDate.' });
    if (queryStartDate && queryEndDate) {
      startDate = queryStartDate;
      endDate = queryEndDate;
      const parts = queryStartDate.split('-').map(Number);
      targetYear = parts[0];
      targetMonth = parts[1];
    } else {
      const range = resolveMonthRange(settings, year, month);
      startDate = range.startDate;
      endDate = range.endDate;
      targetYear = range.displayYear;
      targetMonth = range.displayMonth;
    }

    const rangeCheck = validateReportRange(startDate, endDate);
    if (!rangeCheck.valid) return res.status(400).json({ error: rangeCheck.error });
    const volumeCheck = validateReportVolume(startDate, endDate, { department_id });
    if (!volumeCheck.valid) return res.status(413).json({ error: volumeCheck.error });

    const period = await buildAttendancePeriod({
      startDate,
      endDate,
      department_id,
    });

    const summaryData = period.summary.map((row) => ({
      'Employee ID': row.emp_code,
      'Name': row.emp_name,
      'Department': row.department_name || '',
      'Designation': row.designation || '',
      'Working Days': row.working_days,
      'Days Present': row.days_present,
      'Late Days': row.late_count,
      'Half Days': row.half_day_days,
      'Holiday (Paid)': row.holiday_days,
      'Unpaid Leave (Absence)': row.unpaid_leave_days,
      'Sandwich Unpaid': row.sandwich_unpaid_days,
      'Total Absent': row.total_absent_days,
      'Late Hours': row.late_hours,
      'Owed Hours': row.owed_hours,
      'Regular Hours': row.regular_hours,
      'OT Hours': row.ot_hours,
      'Total Hours': row.total_hours,
      'Total Check-Ins': row.total_check_ins,
      'Total Check-Outs': row.total_check_outs,
      'Attendance %': row.attendance_rate,
      'Review Days': row.review_days,
    }));

    const dailyData = period.daily_breakdown.map((entry) => {
      const row = entry.row;
      const regular = sessionTimes(row?.sessions || []);
      const overtime = sessionTimes(row?.ot_sessions || []);
      return {
        'Date': exportDate(entry.date, settings),
        'Employee ID': entry.emp_code,
        'Name': entry.emp_name,
        'Department': entry.department_name || '',
        'Day': weekdayName(entry.date).slice(0, 3),
        'Status': entry.status_label,
        'Check In': fmtTime(regular.first_in),
        'Check Out': fmtTime(regular.first_out),
        'Check In 2': fmtTime(regular.second_in),
        'Check Out 2': fmtTime(regular.second_out),
        'OT Check In': fmtTime(overtime.first_in),
        'OT Check Out': fmtTime(overtime.first_out),
        'Regular Hours': row?.regular_hours != null ? Number(row.regular_hours).toFixed(2) + 'h' : '---',
        'OT Hours': row?.ot_hours != null ? Number(row.ot_hours).toFixed(2) + 'h' : '0.00h',
        'Total Hours': row?.working_hours != null ? Number(row.working_hours).toFixed(2) + 'h' : '---',
        'Paired Regular Hours': row?.regular_evidence?.paired_seconds != null ? (row.regular_evidence.paired_seconds / 3600).toFixed(2) + 'h' : '---',
        'Review Reasons': (entry.review_reasons || []).join(' '),
      };
    });

    const rawLogData = period.raw_punch_log.map((record) => ({
      'Date': exportDate(record.date, settings),
      'Employee ID': record.emp_code,
      'Name': record.emp_name,
      'Department': record.department_name || '',
      'Punch Time': exportDateTime(record.punch_time, settings),
      'Type': record.check_type === 'check_in'
        ? (record.is_overtime ? 'Overtime In' : 'Check In')
        : (record.is_overtime ? 'Overtime Out' : 'Check Out'),
      'Fixed': record.fixed
        ? (record.fixed === 'excluded'
          ? 'Excluded — not counted as overtime'
          : record.fixed === 'review' ? 'Review original punch type (unchanged)'
            : 'Review: unknown punch exception')
        : '',
      'Source': record.source || 'device',
      'Device ID': record.device_id || '',
      'Device IP': record.device_ip || '',
      'Device Model': record.device_model || '',
      'Device Serial': record.device_serial || '',
      'Notes': record.notes || '',
    }));

    const filename = queryStartDate && queryEndDate
      ? 'monthly_summary_' + queryStartDate + '_to_' + queryEndDate
      : 'monthly_summary_' + targetYear + '_' + targetMonth;

    const summaryHeaders = [
      'Employee ID', 'Name', 'Department', 'Designation', 'Working Days',
      'Days Present', 'Late Days', 'Half Days', 'Holiday (Paid)',
      'Unpaid Leave (Absence)', 'Sandwich Unpaid', 'Total Absent',
      'Late Hours', 'Owed Hours', 'Regular Hours', 'OT Hours', 'Total Hours',
      'Total Check-Ins', 'Total Check-Outs', 'Attendance %', 'Review Days',
    ];
    const dailyHeaders = [
      'Date', 'Employee ID', 'Name', 'Department', 'Day', 'Status',
      'Check In', 'Check Out', 'Check In 2', 'Check Out 2',
      'OT Check In', 'OT Check Out', 'Regular Hours', 'OT Hours', 'Total Hours',
      'Paired Regular Hours', 'Review Reasons',
    ];
    const rawHeaders = [
      'Date', 'Employee ID', 'Name', 'Department', 'Punch Time', 'Type',
      'Fixed', 'Source', 'Device ID', 'Device IP', 'Device Model', 'Device Serial', 'Notes',
    ];

    const toCsv = (headers, rows) => {
      const output = [headers.join(',')];
      for (const row of rows) {
        output.push(headers.map((header) => {
          const value = String(row[header] ?? '').replace(/"/g, '""');
          return '"' + value + '"';
        }).join(','));
      }
      return output.join('\r\n');
    };

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'AMS';
    workbook.created = new Date();

    if (exportData !== 'raw') {
      const summarySheet = workbook.addWorksheet('Monthly Summary', {
        pageSetup: { orientation: 'landscape', fitToPage: true },
      });
      const summaryWidths = [13, 26, 20, 20, 14, 14, 12, 12, 14, 20, 16, 14, 12, 12, 14, 12, 14, 16, 16, 14, 14];
      addStyleHeader(summarySheet, summaryHeaders, 1);
      setColWidths(summarySheet, summaryWidths);
      summaryData.forEach((row, index) => {
        addDataRow(summarySheet, index + 2, summaryHeaders.map((header) => row[header]), summaryWidths);
      });
      summarySheet.views = [{ state: 'frozen', ySplit: 1 }];
      summarySheet.autoFilter = {
        from: { row: 1, column: 1 },
        to: { row: 1, column: summaryHeaders.length },
      };

      const dailySheet = workbook.addWorksheet('Daily Breakdown', {
        pageSetup: { orientation: 'landscape', fitToPage: true },
      });
      const dailyWidths = [15, 13, 26, 20, 8, 18, 14, 14, 14, 14, 14, 14, 12, 10, 12, 24, 64];
      addStyleHeader(dailySheet, dailyHeaders, 1);
      setColWidths(dailySheet, dailyWidths);
      dailyData.forEach((row, index) => {
        addDataRow(dailySheet, index + 2, dailyHeaders.map((header) => row[header]), dailyWidths);
      });
      dailySheet.views = [{ state: 'frozen', ySplit: 1 }];
      dailySheet.autoFilter = {
        from: { row: 1, column: 1 },
        to: { row: 1, column: dailyHeaders.length },
      };
    }

    if (exportData !== 'organized') {
      const rawSheet = workbook.addWorksheet('Punch Details', {
        pageSetup: { orientation: 'landscape', fitToPage: true },
      });
      const rawWidths = [15, 13, 26, 20, 20, 13, 42, 10, 10, 14, 16, 18, 20];
      addStyleHeader(rawSheet, rawHeaders, 1);
      setColWidths(rawSheet, rawWidths);
      rawLogData.forEach((row, index) => {
        addDataRow(rawSheet, index + 2, rawHeaders.map((header) => row[header]), rawWidths);
      });
      rawSheet.views = [{ state: 'frozen', ySplit: 1 }];
      rawSheet.autoFilter = {
        from: { row: 1, column: 1 },
        to: { row: 1, column: rawHeaders.length },
      };
    }

    await sendExcelWorkbook(res, workbook, filename);
  } catch (error) {
    console.error('Export monthly error:', error);
    res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'Export failed' });
  }
}

module.exports = {
  getMonthlySummary,
  exportAttendance,
  exportMonthlySummary,
  exportFormattedAttendance,
  resolveExportRange,
  validateReportRange,
  validateReportVolume,
};
