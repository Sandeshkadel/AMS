const { getDb } = require('../config/database');
function db() { return getDb(); }
const attendanceRepository = require('../repositories/attendanceRepository');
const attendanceAuditRepository = require('../repositories/attendanceAuditRepository');
const changeRepository = require('../repositories/attendanceChangeRepository');
const employeeRepository = require('../repositories/employeeRepository');
const deviceRepository = require('../repositories/deviceRepository');
const { getCachedSettings, todayInTimezone } = require('../services/settings');
const { emitEvent } = require('../services/device/syncService');
const { buildAttendanceSocketPayload } = require('../services/attendanceEventDto');
const { syncEmployee } = require('../services/sandwichSync');
const { parseId } = require('../utils/validate');
const { assertPunchSnapshot, assertDaySnapshot, conflict } = require('../services/editPreconditions');
const {
  isStrictDate,
  normalizeAttendanceCreatePayload,
  normalizeAttendanceUpdatePayload,
  normalizeDayStatusPayload,
  normalizeBulkMarkPayload,
  normalizeBulkDeletePayload,
  normalizeOverrideReason,
} = require('../services/attendanceContracts');
const { buildDaySummary } = require('../services/attendanceDayService');
const { isPresentLike } = require('../services/dayStatus');
const { validatePunchSequence, newlyIntroducedIssues } = require('../services/punchSequenceValidator');
const { normalizePagination, paginationMeta } = require('../services/pagination');
const {
  getFormattedAttendance,
  saveFormattedSelection,
  releaseAttendanceRecordSelection,
} = require('../services/formattedAttendanceService');

async function resyncEmployee(employeeId, anchorStart, anchorEnd) {
  try { await syncEmployee(employeeId, { anchorStart, anchorEnd }); } catch (err) { console.error('Sandwich resync failed:', err.message); }
}

function assertNoNewSequenceIssues(beforeRecords, afterRecords, date) {
  const settings = getCachedSettings();
  const options = {
    date,
    timezone: settings.timezone || 'Asia/Kathmandu',
    doublePressWindowSeconds: Math.max(0, Number(settings.double_press_window_minutes ?? 2)) * 60,
  };
  const before = validatePunchSequence(beforeRecords, options);
  const after = validatePunchSequence(afterRecords, options);
  const introduced = newlyIntroducedIssues(before, after);
  if (introduced.length) {
    throw Object.assign(new Error('This change would create an invalid IN/OUT sequence: ' +
      introduced.map((issue) => issue.message).join(' ')),
    { statusCode: 409, code: 'ATTENDANCE_SEQUENCE_INVALID' });
  }
}

function regularPunchesForDay(employeeId, date) {
  return attendanceRepository.list({ employee_id: employeeId, date })
    .filter((record) => !Number(record.is_overtime));
}


function auditActor(req) {
  return {
    userId: req.user?.id ?? null,
    username: req.user?.username ?? null,
    sessionId: req.auth?.sessionId ?? null,
  };
}

function nextDay(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d + 1);
  return dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
}

async function getFormattedAttendanceTable(req, res) {
  try {
    const { from, to, employee_id, department_id, sort_by, sort_dir } = req.query;
    const payload = getFormattedAttendance({
      from,
      to,
      employeeId: employee_id ? Number(employee_id) : null,
      departmentId: department_id ? Number(department_id) : null,
      sortBy: sort_by,
      sortDir: sort_dir,
    });
    res.json(payload);
  } catch (error) {
    console.error('Formatted attendance error:', error);
    res.status(error.statusCode || 500).json({ error: error.message || 'Internal server error' });
  }
}

async function putFormattedAttendanceSelection(req, res) {
  try {
    const employeeId = Number(req.body?.employee_id);
    const date = String(req.body?.date || '');
    if (!Number.isSafeInteger(employeeId) || employeeId <= 0) {
      return res.status(400).json({ error: 'A valid employee_id is required.' });
    }

    const record = saveFormattedSelection({
      employeeId,
      date,
      values: {
        check_in: req.body?.check_in,
        out1: req.body?.out1,
        in2: req.body?.in2,
        out2: req.body?.out2,
      },
      expectedValues: req.body?.expected_selection_values,
      actor: auditActor(req),
    });

    res.json({ message: 'Attendance mapping saved', record });
  } catch (error) {
    if (error.statusCode !== 409) console.error('Formatted attendance selection error:', error);
    res.status(error.statusCode || 500).json({ error: error.message || 'Internal server error', ...(error.code ? { code: error.code } : {}) });
  }
}

async function getAttendanceRecordHistory(req, res) {
  try {
    const result = changeRepository.listByRecord(req.params.id, {
      page: req.query.page,
      limit: req.query.limit,
    });
    res.json(result);
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'Unable to load attendance history.' });
  }
}

async function getAttendanceEmployeeDayHistory(req, res) {
  try {
    const result = changeRepository.listByEmployeeDate(req.params.employee_id, req.params.date, {
      page: req.query.page,
      limit: req.query.limit,
    });
    res.json(result);
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'Unable to load attendance history.' });
  }
}

async function listAttendance(req, res) {
  try {
    const { employee_id, date, from, to, department_id } = req.query;
    const filters = { employee_id, date, from, to, department_id };
    const paging = normalizePagination(req.query, {
      defaultPageSize: 250,
      maxPageSize: 5000,
    });
    const { records, total } = attendanceRepository.listPage(filters, {
      limit: paging.pageSize,
      offset: paging.offset,
    });
    const counts = attendanceRepository.countByType(filters);
    res.json({
      records,
      pagination: paginationMeta({
        page: paging.page,
        pageSize: paging.pageSize,
        total,
      }),
      counts,
    });
  } catch (error) {
    console.error('List attendance error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

async function getDailySummary(req, res) {
  try {
    const settings2 = getCachedSettings();
    const { date, department_id } = req.query;
    const targetDate = date || todayInTimezone(settings2.timezone);
    if (!isStrictDate(targetDate)) return res.status(400).json({ error: 'Invalid date.' });
    const { summary, is_weekend, is_holiday } = await buildDaySummary(targetDate, department_id);
    res.json({ date: targetDate, is_weekend, is_holiday, summary });
  } catch (error) {
    console.error('Daily summary error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

async function getPunctualitySummary(req, res) {
  try {
    const { from, to, department_id } = req.query;
    if (!isStrictDate(from) || !isStrictDate(to) || from > to) return res.status(400).json({ error: 'Invalid date range.' });

    const agg = new Map();
    let day = from;
    let guard = 0;
    while (day <= to && guard < 93) {
      const { summary } = await buildDaySummary(day, department_id);
      for (const s of summary) {
        if (s.workday?.state === 'in_progress' || s.workday?.state === 'needs_fix') continue;
        const p = s.punctuality;
        if (!p) continue;
        const ci = p.check_in;
        const co = p.check_out;
        let a = agg.get(s.employee_id);
        if (!a) {
          a = {
            employee_id: s.employee_id,
            emp_code: s.emp_code,
            emp_name: s.emp_name,
            department_name: s.department_name,
            days_tracked: 0,
            counts: {},
            total_early_minutes: 0,
            total_late_minutes: 0,
            total_working_hours: 0,
            sum_check_in_diff: 0,
            check_in_days: 0,
            sum_check_out_diff: 0,
            check_out_days: 0,
            statuses: {},
            shiftRef: `${p.shift_start} - ${p.shift_end} · ${p.late_threshold_minutes}m tolerance`,
          };
          agg.set(s.employee_id, a);
        }
        a.days_tracked++;
        if (p.key) a.counts[p.key] = (a.counts[p.key] || 0) + 1;
        if (ci) {
          if (ci.diff_minutes > 0) a.total_early_minutes += ci.diff_minutes;
          if (ci.diff_minutes < 0) a.total_late_minutes += Math.abs(ci.diff_minutes);
          a.sum_check_in_diff += ci.diff_minutes;
          a.check_in_days++;
        }
        if (co) {
          a.sum_check_out_diff += co.diff_minutes;
          a.check_out_days++;
        }
        if (s.status) a.statuses[s.status] = (a.statuses[s.status] || 0) + 1;
        if (s.working_hours) a.total_working_hours += s.working_hours;
      }
      day = nextDay(day);
      guard++;
    }

    const result = Array.from(agg.values()).map(a => ({
      ...a,
      avg_check_in_diff: a.check_in_days > 0 ? Math.round(a.sum_check_in_diff / a.check_in_days) : null,
      avg_check_out_diff: a.check_out_days > 0 ? Math.round(a.sum_check_out_diff / a.check_out_days) : null,
      avg_working_hours: a.days_tracked > 0 ? Math.round((a.total_working_hours / a.days_tracked) * 100) / 100 : 0,
    }));

    // Keep both names during stabilization: the current UI reads "employees"
    // while older callers used "summary".
    res.json({ employees: result, summary: result });
  } catch (error) {
    console.error('Punctuality summary error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

async function listDayStatuses(req, res) {
  try {
    const { date, from, to } = req.query;
    let statuses;
    if (date) {
      if (!isStrictDate(date)) return res.status(400).json({ error: 'Invalid date.' });
      statuses = db().prepare('SELECT * FROM attendance_day_status WHERE date = ?').all(date);
    } else if (from && to) {
      if (!isStrictDate(from) || !isStrictDate(to) || from > to) return res.status(400).json({ error: 'Invalid date range.' });
      statuses = db().prepare('SELECT * FROM attendance_day_status WHERE date >= ? AND date <= ?').all(from, to);
    } else {
      return res.status(400).json({ error: 'Provide date or from/to.' });
    }
    res.json({ statuses });
  } catch (error) {
    console.error('List day statuses error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

async function setDayStatus(req, res) {
  try {
    const parsed = normalizeDayStatusPayload(req.body);
    if (!parsed.valid) return res.status(400).json({ error: parsed.error });
    const { employee_id: employeeId, date, status, note } = parsed.value;

    const employee = employeeRepository.findById(employeeId);
    if (!employee) return res.status(404).json({ error: 'Employee not found.' });

    const before = db().prepare('SELECT * FROM attendance_day_status WHERE employee_id = ? AND date = ?').get(employeeId, date) || null;
    assertDaySnapshot(req.body.expected_day_status, before);
    if ((before?.status ?? null) === status && (before?.note ?? null) === (status ? note : null)) {
      return res.json({ message: 'Day status unchanged' });
    }

    db().exec('BEGIN');
    try {
      if (status) {
        db().prepare(`INSERT INTO attendance_day_status (employee_id, date, status, note) VALUES (?, ?, ?, ?)
          ON CONFLICT(employee_id, date) DO UPDATE SET status = excluded.status, note = excluded.note, updated_at = datetime('now')`
        ).run(employeeId, date, status, note);
      } else {
        db().prepare('DELETE FROM attendance_day_status WHERE employee_id = ? AND date = ?').run(employeeId, date);
      }
      const after = db().prepare('SELECT * FROM attendance_day_status WHERE employee_id = ? AND date = ?').get(employeeId, date) || null;
      changeRepository.appendEvent({
        entityType: 'day_status', entityKey: `day:${employeeId}:${date}`,
        employeeId, action: before ? (after ? 'update' : 'clear') : 'set',
        reason: note?.trim().slice(0, 500) || (status ? `Day status set to ${status}` : 'Day status correction cleared'),
        before, after, metadata: { source: 'attendance-api' }, actor: auditActor(req),
      });
      db().exec('COMMIT');
    } catch (error) {
      try { db().exec('ROLLBACK'); } catch (_) {}
      throw error;
    }

    await resyncEmployee(employeeId, date, date);
    res.json({ message: status ? 'Day status set' : 'Day status correction cleared' });
  } catch (error) {
    if (error.statusCode !== 409) console.error('Set day status error:', error);
    res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'Internal server error', ...(error.code ? { code: error.code } : {}) });
  }
}

async function addAttendance(req, res) {
  try {
    const parsed = normalizeAttendanceCreatePayload(req.body);
    if (!parsed.valid) return res.status(400).json({ error: parsed.error });
    const value = parsed.value;

    const employee = employeeRepository.findById(value.employee_id);
    if (!employee) return res.status(404).json({ error: 'Employee not found.' });

    if (attendanceRepository.findExactDuplicate(value.employee_id, value.check_time, value.check_type, null, value.is_overtime)) {
      return res.status(409).json({ error: 'Duplicate attendance record.' });
    }
    if (!Number(value.is_overtime)) {
      const day = value.check_time.slice(0, 10);
      const before = regularPunchesForDay(value.employee_id, day);
      assertNoNewSequenceIssues(before, [...before, value], day);
    }

    const reason = normalizeOverrideReason(req.body?.override_reason);
    if (!reason.valid) return res.status(400).json({ error: reason.error });

    let rec;
    db().exec('BEGIN');
    try {
      const result = attendanceRepository.create(value);
      if (result.changes === 0) {
        db().exec('ROLLBACK');
        return res.status(409).json({ error: 'Duplicate attendance record.' });
      }
      rec = attendanceRepository.findById(result.lastInsertRowid);
      changeRepository.appendEvent({
        entityType: 'attendance_record', entityKey: `record:${rec.id}`,
        employeeId: value.employee_id, recordId: rec.id, action: 'create',
        reason: reason.value, after: attendanceAuditRepository.snapshot(rec),
        metadata: { source: 'manual', bulk: false }, actor: auditActor(req),
      });
      db().exec('COMMIT');
    } catch (error) {
      try { db().exec('ROLLBACK'); } catch (_) {}
      throw error;
    }
    emitEvent('attendance:new', buildAttendanceSocketPayload(rec));
    const day = value.check_time.slice(0, 10);
    await resyncEmployee(value.employee_id, day, day);
    res.status(201).json({ message: 'Attendance added', record: rec });
  } catch (error) {
    if (error.statusCode !== 409) console.error('Add attendance error:', error);
    res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'Internal server error', ...(error.code ? { code: error.code } : {}) });
  }
}

async function correctAttendanceDay(req, res) {
  try {
    const employeeId = normalizePositiveId(req.body?.employee_id);
    const date = String(req.body?.date || '');
    const reason = normalizeOverrideReason(req.body?.override_reason);
    const desired = req.body?.punches;
    const expected = req.body?.expected_punches;

    if (!employeeId) return res.status(400).json({ error: 'A valid employee_id is required.' });
    if (!isStrictDate(date)) return res.status(400).json({ error: 'A valid correction date is required.' });
    if (!reason.valid) return res.status(400).json({ error: reason.error });
    if (!Array.isArray(desired) || desired.length > 100) {
      return res.status(400).json({ error: 'punches must be an array containing at most 100 events.' });
    }
    if (!Array.isArray(expected)) {
      return res.status(400).json({ error: 'A complete expected_punches snapshot is required. Refresh the day before correcting it.' });
    }

    const employee = employeeRepository.findById(employeeId);
    if (!employee) return res.status(404).json({ error: 'Employee not found.' });

    const existing = attendanceRepository.list({ employee_id: employeeId, date })
      .filter((record) => !Number(record.is_overtime));
    if (expected.length !== existing.length) {
      return res.status(409).json({ error: 'Attendance punches changed in another session. Reload this day before correcting it.', code: 'ATTENDANCE_DAY_CONFLICT' });
    }
    const existingById = new Map(existing.map((record) => [Number(record.id), record]));
    const expectedIds = new Set();
    for (const snapshot of expected) {
      const id = normalizePositiveId(snapshot?.id);
      const current = id ? existingById.get(id) : null;
      if (!current || expectedIds.has(id)) {
        return res.status(409).json({ error: 'The expected punch snapshot is stale or incomplete. Reload this day before correcting it.', code: 'ATTENDANCE_DAY_CONFLICT' });
      }
      assertPunchSnapshot(snapshot, current);
      expectedIds.add(id);
    }

    const seenIds = new Set();
    const candidate = [];
    for (const item of desired) {
      const id = item?.id == null || item.id === '' ? null : normalizePositiveId(item.id);
      if (item?.id != null && item.id !== '' && !id) return res.status(400).json({ error: 'Each punch id must be a valid positive integer or null.' });
      if (id && (!existingById.has(id) || seenIds.has(id))) {
        return res.status(400).json({ error: 'A punch id does not belong to this employee and date.' });
      }
      if (id) seenIds.add(id);
      const checkTime = normalizeDateTime(item?.check_time);
      if (!checkTime || checkTime.slice(0, 10) !== date) {
        return res.status(400).json({ error: 'Every corrected punch must contain a valid time on the selected date.' });
      }
      if (!['check_in', 'check_out'].includes(item?.check_type)) {
        return res.status(400).json({ error: 'Every corrected punch must be IN or OUT.' });
      }
      const notesValue = item?.notes == null ? null : String(item.notes).trim();
      if (notesValue && notesValue.length > 2000) return res.status(400).json({ error: 'Punch notes must be 2000 characters or fewer.' });
      candidate.push({
        id,
        employee_id: employeeId,
        check_time: checkTime,
        check_type: item.check_type,
        is_overtime: 0,
        notes: notesValue || null,
      });
    }

    const settings = getCachedSettings();
    const validation = validatePunchSequence(candidate, {
      date,
      timezone: settings.timezone || 'Asia/Kathmandu',
      doublePressWindowSeconds: Math.max(0, Number(settings.double_press_window_minutes ?? 2)) * 60,
    });
    if (!validation.valid) {
      return res.status(400).json({
        error: 'This correction still contains an invalid IN/OUT sequence.',
        code: 'ATTENDANCE_SEQUENCE_INVALID',
        issues: validation.issues.map((issue) => issue.message),
      });
    }

    const desiredIds = new Set(candidate.filter((item) => item.id).map((item) => item.id));
    let created = 0;
    let updated = 0;
    let deleted = 0;
    db().exec('BEGIN');
    try {
      for (const item of candidate) {
        if (!item.id) {
          const result = attendanceRepository.create({
            employee_id: employeeId,
            check_time: item.check_time,
            check_type: item.check_type,
            notes: item.notes,
            is_overtime: 0,
          });
          if (!result.changes || !result.lastInsertRowid) throw conflict('A corrected punch duplicates an existing event.', 'ATTENDANCE_RECORD_CONFLICT');
          const inserted = attendanceRepository.findById(result.lastInsertRowid);
          changeRepository.appendEvent({
            entityType: 'attendance_record',
            entityKey: 'record:' + result.lastInsertRowid,
            employeeId,
            recordId: result.lastInsertRowid,
            action: 'create',
            reason: reason.value,
            before: null,
            after: attendanceAuditRepository.snapshot(inserted),
            metadata: { source: 'attendance-day-correction' },
            actor: auditActor(req),
          });
          created += 1;
          continue;
        }

        const before = existingById.get(item.id);
        const changed = before.check_time !== item.check_time ||
          before.check_type !== item.check_type ||
          (before.notes || null) !== item.notes;
        if (!changed) continue;
        if (attendanceRepository.findExactDuplicate(employeeId, item.check_time, item.check_type, item.id, 0)) {
          throw conflict('A corrected punch duplicates another saved punch.', 'ATTENDANCE_RECORD_CONFLICT');
        }
        attendanceRepository.update(item.id, {
          check_time: item.check_time,
          check_type: item.check_type,
          notes: item.notes,
          is_overtime: 0,
        });
        const after = attendanceRepository.findById(item.id);
        attendanceAuditRepository.recordMutation({
          attendance_record_id: item.id,
          employee_id: employeeId,
          action: 'update',
          reason: reason.value,
          before,
          after,
          metadata: { source: 'attendance-day-correction', batch: true },
          actor: auditActor(req),
        });
        releaseAttendanceRecordSelection(item.id, auditActor(req));
        updated += 1;
      }

      for (const before of existing) {
        if (desiredIds.has(Number(before.id))) continue;
        attendanceAuditRepository.recordMutation({
          attendance_record_id: Number(before.id),
          employee_id: employeeId,
          action: 'delete',
          reason: reason.value,
          before,
          after: null,
          metadata: { source: 'attendance-day-correction', batch: true },
          actor: auditActor(req),
        });
        attendanceRepository.remove(before.id);
        releaseAttendanceRecordSelection(before.id, auditActor(req));
        deleted += 1;
      }
      db().exec('COMMIT');
    } catch (error) {
      try { db().exec('ROLLBACK'); } catch (_) {}
      throw error;
    }

    await resyncEmployee(employeeId, date, date);
    const records = attendanceRepository.list({ employee_id: employeeId, date })
      .filter((record) => !Number(record.is_overtime))
      .sort((left, right) => String(left.check_time).localeCompare(String(right.check_time)));
    res.json({ message: 'Attendance day corrected and audit-logged.', created, updated, deleted, records });
  } catch (error) {
    if (error.statusCode !== 409) console.error('Correct attendance day error:', error);
    res.status(error.statusCode || 500).json({
      error: error.statusCode ? error.message : 'Internal server error',
      ...(error.code ? { code: error.code } : {}),
    });
  }
}

async function updateAttendance(req, res) {
  try {
    const { id } = req.params;
    const parsed = normalizeAttendanceUpdatePayload(req.body);
    if (!parsed.valid) return res.status(400).json({ error: parsed.error });
    const { check_time, check_type, notes, is_overtime } = parsed.value;
    const reason = normalizeOverrideReason(req.body.override_reason);
    if (!reason.valid) return res.status(400).json({ error: reason.error });

    const existing = attendanceRepository.findById(id);
    if (!existing) return res.status(404).json({ error: 'Record not found.' });

    assertPunchSnapshot(req.body.expected_record, existing);
    const nextCheckTime = check_time || existing.check_time;
    const nextCheckType = check_type || existing.check_type;
    const nextOvertime = is_overtime !== undefined ? (is_overtime ? 1 : 0) : Number(existing.is_overtime);
    const nextNotes = notes !== undefined ? notes : existing.notes;
    const oldDay = String(existing.check_time).split(' ')[0].split('T')[0];
    const newDay = String(nextCheckTime).split(' ')[0].split('T')[0];

    if (attendanceRepository.findExactDuplicate(existing.employee_id, nextCheckTime, nextCheckType, id, nextOvertime)) {
      return res.status(409).json({ error: 'Duplicate record.' });
    }

    if (!Number(existing.is_overtime) || !Number(nextOvertime)) {
      if (oldDay === newDay) {
        const before = regularPunchesForDay(existing.employee_id, oldDay);
        const after = before
          .filter((record) => Number(record.id) !== Number(id))
          .concat(Number(nextOvertime) ? [] : [{ ...existing, check_time: nextCheckTime, check_type: nextCheckType, notes: nextNotes, is_overtime: 0 }]);
        assertNoNewSequenceIssues(before, after, oldDay);
      } else {
        if (!Number(existing.is_overtime)) {
          const beforeOld = regularPunchesForDay(existing.employee_id, oldDay);
          const afterOld = beforeOld.filter((record) => Number(record.id) !== Number(id));
          assertNoNewSequenceIssues(beforeOld, afterOld, oldDay);
        }
        if (!Number(nextOvertime)) {
          const beforeNew = regularPunchesForDay(existing.employee_id, newDay);
          assertNoNewSequenceIssues(beforeNew, [...beforeNew, { ...existing, check_time: nextCheckTime, check_type: nextCheckType, notes: nextNotes, is_overtime: 0 }], newDay);
        }
      }
    }

    let updated;
    db().exec('BEGIN');
    try {
      attendanceRepository.update(id, {
        check_time: nextCheckTime,
        check_type: nextCheckType,
        notes: nextNotes,
        is_overtime: nextOvertime,
      });
      updated = attendanceRepository.findById(id);
      attendanceAuditRepository.recordMutation({
        attendance_record_id: Number(id),
        employee_id: existing.employee_id,
        action: 'update',
        reason: reason.value,
        before: existing,
        after: updated,
        metadata: { source: 'attendance-api' },
        actor: auditActor(req),
      });
      if (oldDay !== newDay || existing.check_type !== nextCheckType || nextOvertime !== Number(existing.is_overtime)) {
        releaseAttendanceRecordSelection(id, auditActor(req));
      }
      db().exec('COMMIT');
    } catch (error) {
      try { db().exec('ROLLBACK'); } catch (_) {}
      throw error;
    }

    await Promise.all([
      resyncEmployee(existing.employee_id, oldDay, oldDay),
      newDay === oldDay ? Promise.resolve() : resyncEmployee(existing.employee_id, newDay, newDay),
    ]);
    res.json({ message: 'Attendance updated', record: updated });
  } catch (error) {
    if (error.statusCode !== 409) console.error('Update attendance error:', error);
    res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'Internal server error', ...(error.code ? { code: error.code } : {}) });
  }
}

async function deleteAttendance(req, res) {
  try {
    const { id } = req.params;
    const reason = normalizeOverrideReason(req.body?.override_reason);
    if (!reason.valid) return res.status(400).json({ error: reason.error });

    const existing = attendanceRepository.findById(id);
    if (!existing) return res.status(404).json({ error: 'Record not found.' });

    assertPunchSnapshot(req.body?.expected_record, existing);
    if (!Number(existing.is_overtime)) {
      const day = String(existing.check_time).split(' ')[0].split('T')[0];
      const before = regularPunchesForDay(existing.employee_id, day);
      const after = before.filter((record) => Number(record.id) !== Number(existing.id));
      assertNoNewSequenceIssues(before, after, day);
    }
    db().exec('BEGIN');
    try {
      attendanceAuditRepository.recordMutation({
        attendance_record_id: Number(id),
        employee_id: existing.employee_id,
        action: 'delete',
        reason: reason.value,
        before: existing,
        after: null,
        metadata: { source: 'attendance-api', bulk: false },
        actor: auditActor(req),
      });
      attendanceRepository.remove(id);
      releaseAttendanceRecordSelection(id, auditActor(req));
      db().exec('COMMIT');
    } catch (error) {
      try { db().exec('ROLLBACK'); } catch (_) {}
      throw error;
    }

    const day = String(existing.check_time).split(' ')[0].split('T')[0];
    await resyncEmployee(existing.employee_id, day, day);
    res.json({ message: 'Record deleted' });
  } catch (error) {
    if (error.statusCode !== 409) console.error('Delete attendance error:', error);
    res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'Internal server error', ...(error.code ? { code: error.code } : {}) });
  }
}

async function bulkMarkAttendance(req, res) {
  try {
    const parsed = normalizeBulkMarkPayload(req.body);
    if (!parsed.valid) return res.status(400).json({ error: parsed.error });

    const { employee_ids, date, notes, entries } = parsed.value;
    const rows = [];
    for (const employeeId of employee_ids) {
      for (const entry of entries) {
        rows.push([employeeId, entry.check_time, entry.check_type, entry.is_overtime]);
      }
    }

    const reason = normalizeOverrideReason(req.body?.override_reason);
    if (!reason.valid) return res.status(400).json({ error: reason.error });
    for (const employeeId of employee_ids) {
      if (entries.some((entry) => !Number(entry.is_overtime))) {
        const before = regularPunchesForDay(employeeId, date);
        const after = [...before, ...entries.filter((entry) => !Number(entry.is_overtime)).map((entry) => ({
          employee_id: employeeId, check_time: entry.check_time, check_type: entry.check_type,
          is_overtime: 0, notes,
        }))];
        assertNoNewSequenceIssues(before, after, date);
      }
    }
    const inserted = attendanceRepository.bulkInsertManual(rows, notes, (recordId) => {
      const record = attendanceRepository.findById(recordId);
      changeRepository.appendEvent({
        entityType: 'attendance_record', entityKey: `record:${recordId}`,
        employeeId: record.employee_id, recordId, action: 'create',
        reason: reason.value, after: attendanceAuditRepository.snapshot(record),
        metadata: { source: 'manual', bulk: true }, actor: auditActor(req),
      });
    });
    await Promise.all(employee_ids.map((employeeId) => resyncEmployee(employeeId, date, date)));
    res.json({
      message: `${inserted} records created`,
      records_created: inserted,
      employees_affected: employee_ids.length,
      requested_records: rows.length,
    });
  } catch (error) {
    console.error('Bulk mark attendance error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

async function bulkDeleteAttendance(req, res) {
  try {
    const parsed = normalizeBulkDeletePayload(req.body);
    if (!parsed.valid) return res.status(400).json({ error: parsed.error });
    const reason = normalizeOverrideReason(parsed.value.override_reason);
    if (!reason.valid) return res.status(400).json({ error: reason.error });

    const affected = new Set();
    const recordsToDelete = [];

    if (parsed.value.mode === 'ids') {
      for (const id of parsed.value.ids) {
        const record = attendanceRepository.findById(id);
        if (record) recordsToDelete.push(record);
      }
    } else {
      const { employee_ids, from, to } = parsed.value;
      for (const employeeId of employee_ids) {
        recordsToDelete.push(...attendanceRepository.list({ employee_id: employeeId, from, to }));
      }
    }

    const uniqueRecords = Array.from(new Map(recordsToDelete.map((record) => [Number(record.id), record])).values());
    const deletedIds = new Set(uniqueRecords.map((record) => Number(record.id)));
    const affectedRegularDays = new Map();
    for (const record of uniqueRecords) {
      if (Number(record.is_overtime)) continue;
      const date = String(record.check_time).split(' ')[0].split('T')[0];
      const key = Number(record.employee_id) + '|' + date;
      if (!affectedRegularDays.has(key)) {
        affectedRegularDays.set(key, { employeeId: Number(record.employee_id), date });
      }
    }
    for (const { employeeId, date } of affectedRegularDays.values()) {
      const before = regularPunchesForDay(employeeId, date);
      const after = before.filter((record) => !deletedIds.has(Number(record.id)));
      assertNoNewSequenceIssues(before, after, date);
    }
    if (req.body.expected_records !== undefined) {
      const expected = req.body.expected_records;
      if (parsed.value.mode !== 'ids' || !Array.isArray(expected) || expected.length !== parsed.value.ids.length ||
          expected.some(row => !row || !Number.isSafeInteger(row.id)) || new Set(expected.map(row => row.id)).size !== expected.length ||
          parsed.value.ids.some(id => !expected.some(row => row.id === id))) {
        return res.status(400).json({ error: 'Expected snapshots must match all selected record IDs.' });
      }
      if (uniqueRecords.length !== expected.length) throw conflict('A selected punch no longer exists. Refresh before deleting.', 'ATTENDANCE_RECORD_CONFLICT');
      const byId = new Map(expected.map(row => [row.id, row]));
      for (const record of uniqueRecords) assertPunchSnapshot(byId.get(Number(record.id)), record);
    }

    db().exec('BEGIN');
    try {
      for (const record of uniqueRecords) {
        attendanceAuditRepository.recordMutation({
          attendance_record_id: Number(record.id),
          employee_id: record.employee_id,
          action: 'delete',
          reason: reason.value,
          before: record,
          after: null,
          metadata: { source: 'attendance-api', bulk: true },
          actor: auditActor(req),
        });
        attendanceRepository.remove(record.id);
        releaseAttendanceRecordSelection(record.id, auditActor(req));
        const day = String(record.check_time).split(' ')[0].split('T')[0];
        affected.add(`${record.employee_id}|${day}`);
      }
      db().exec('COMMIT');
    } catch (error) {
      try { db().exec('ROLLBACK'); } catch (_) {}
      throw error;
    }

    await Promise.all(Array.from(affected, async (key) => {
      const [employeeId, day] = key.split('|');
      await resyncEmployee(parseInt(employeeId, 10), day, day);
    }));

    res.json({
      message: `${uniqueRecords.length} records deleted`,
      records_deleted: uniqueRecords.length,
      affected_days: affected.size,
    });
  } catch (error) {
    if (error.statusCode !== 409) console.error('Bulk delete attendance error:', error);
    res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'Internal server error', ...(error.code ? { code: error.code } : {}) });
  }
}

async function getDailyStats(req, res) {
  try {
    const settings2 = getCachedSettings();
    const { date } = req.query;
    const targetDate = date || todayInTimezone(settings2.timezone);
    if (!isStrictDate(targetDate)) return res.status(400).json({ error: 'Invalid date.' });
    const { summary, is_weekend, is_holiday } = await buildDaySummary(targetDate);
    const totalEmployees = summary.length;
    const presentCount = summary.filter((employee) => isPresentLike(employee.status)).length;
    const absentCount = summary.filter((employee) => employee.status === 'absent').length;
    const lateCount = summary.filter((employee) => employee.is_late).length;
    const onTimeCount = summary.filter(
      (employee) => employee.first_check_in && isPresentLike(employee.status) && !employee.is_late
    ).length;
    res.json({
      date: targetDate,
      totalEmployees,
      presentCount,
      absentCount,
      lateCount,
      onTimeCount,
      is_weekend,
      is_holiday,
    });
  } catch (error) {
    console.error('Daily stats error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

async function syncFromDevice(req, res) {
  try {
    const { deviceId } = req.body;
    if (!deviceId) return res.status(400).json({ error: 'deviceId is required.' });
    const { pullLogsFromDevice } = require('../services/device/syncService');
    const result = await pullLogsFromDevice(deviceId);
    res.json({ message: 'Sync completed', result });
  } catch (error) {
    console.error('Sync from device error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

module.exports = {
  getFormattedAttendanceTable,
  putFormattedAttendanceSelection,
  listAttendance, getDailySummary, getPunctualitySummary,
  listDayStatuses, setDayStatus, getAttendanceRecordHistory, getAttendanceEmployeeDayHistory,
  addAttendance, updateAttendance, correctAttendanceDay,
  deleteAttendance, bulkMarkAttendance, bulkDeleteAttendance,
  getDailyStats, syncFromDevice,
};
