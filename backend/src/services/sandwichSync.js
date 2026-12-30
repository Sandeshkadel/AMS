const { getDb } = require('../config/database');
function db() { return getDb(); }
const leaveRepository = require('../repositories/leaveRepository');
const { getCachedSettings, getSandwichPolicy, getWeekendDays, todayInTimezone } = require('./settings');
const { isPresentLike, isAwayLike } = require('./dayStatus');
const { computeSandwichUnpaidDays, addDays, toDateKey, dayOfWeek } = require('./sandwichPolicy');
const { holidayDatesInRange } = require('./holidayCalendar');
const { effectiveJoinDate } = require('./employeeEligibility');

const PAD_DAYS = 40;
const ABSENCE_WINDOW_DAYS = 60;

function minKey(a, b) { return a == null ? b : (b == null ? a : (a < b ? a : b)); }
function maxKey(a, b) { return a == null ? b : (b == null ? a : (a > b ? a : b)); }

async function computeEmployeeSandwich(employeeId, { anchorStart, anchorEnd, today } = {}) {
  const settings = getCachedSettings();
  const policy = getSandwichPolicy(settings);
  if (!policy.enabled) return { winStart: null, winEnd: null, sandwichRows: [], absenceRows: [] };

  const weekendDays = getWeekendDays(settings);
  const todayStr = today || todayInTimezone(settings.timezone);

  const leaveRows = db().prepare(
    `SELECT start_date, end_date FROM leave_requests WHERE employee_id = ? AND status = 'approved' AND auto_generated = 0`
  ).all(employeeId);

  const manualLeaveSet = new Set();
  let minLeaveStart = null;
  let maxLeaveEnd = null;
  for (const r of leaveRows) {
    const s = toDateKey(r.start_date);
    const e = toDateKey(r.end_date);
    minLeaveStart = minKey(minLeaveStart, s);
    maxLeaveEnd = maxKey(maxLeaveEnd, e);
    for (let d = s; d <= e; d = addDays(d, 1)) manualLeaveSet.add(d);
  }

  let winStart = addDays(todayStr, -ABSENCE_WINDOW_DAYS);
  let winEnd = todayStr;
  if (minLeaveStart) {
    winStart = minKey(winStart, addDays(minLeaveStart, -PAD_DAYS));
    winEnd = maxKey(winEnd, addDays(maxLeaveEnd, PAD_DAYS));
  }
  if (anchorStart) winStart = minKey(winStart, addDays(anchorStart, -PAD_DAYS));
  if (anchorEnd) winEnd = maxKey(winEnd, addDays(anchorEnd, PAD_DAYS));

  const holidaySet = holidayDatesInRange(winStart, winEnd);

  const isWorkingDay = (key) => !weekendDays.includes(dayOfWeek(key)) && !holidaySet.has(key);

  const emp = db().prepare('SELECT hire_date, created_at FROM employees WHERE id = ?').get(employeeId);
  const joinKey = emp ? effectiveJoinDate(emp) : null;

  const attRows = db().prepare(
    `SELECT DISTINCT DATE(check_time) AS d FROM attendance_records WHERE employee_id = ? AND is_overtime = 0 AND check_time >= ? AND check_time < ?`
  ).all(employeeId, winStart, addDays(winEnd, 1));
  const presentSet = new Set(attRows.map(r => toDateKey(r.d)));

  const corrRows = db().prepare(
    'SELECT date, status FROM attendance_day_status WHERE employee_id = ? AND date >= ? AND date <= ?'
  ).all(employeeId, winStart, winEnd);
  const presentLikeSet = new Set();
  const awaySet = new Set();
  for (const c of corrRows) {
    const k = toDateKey(c.date);
    if (isAwayLike(c.status)) awaySet.add(k);
    else if (isPresentLike(c.status)) presentLikeSet.add(k);
  }

  const absentSet = new Set();
  if (policy.detectAbsences) {
    for (let d = winStart; d <= winEnd; d = addDays(d, 1)) {
      if (d >= todayStr) continue;
      if (joinKey && d < joinKey) continue;
      if (!isWorkingDay(d)) continue;
      if (presentSet.has(d)) continue;
      if (presentLikeSet.has(d)) continue;
      if (awaySet.has(d)) continue;
      absentSet.add(d);
    }
  }

  const absenceRows = Array.from(absentSet).sort().map(d => ({ leave_date: d, is_sandwich: false }));

  const leaveSet = new Set([...manualLeaveSet, ...absentSet, ...awaySet]);
  if (leaveSet.size === 0) return { winStart, winEnd, sandwichRows: [], absenceRows };

  const result = computeSandwichUnpaidDays({
    weekendDays,
    holidaySet,
    leaveDatesByEmployee: new Map([[employeeId, leaveSet]]),
    maxBlockDays: policy.maxBlockDays,
    includeWeekends: policy.includeWeekends,
    includeHolidays: policy.includeHolidays,
    rangeStart: winStart,
    rangeEnd: winEnd,
  });

  const sandwichRows = [];
  for (const block of result.blocks) {
    for (const d of block.days) {
      sandwichRows.push({ leave_date: d, block_start: block.blockStart, block_end: block.blockEnd, is_sandwich: true });
    }
  }

  return { winStart, winEnd, sandwichRows, absenceRows };
}

const employeeSyncQueues = new Map();

async function syncEmployee(employeeId, opts = {}) {
  const key = String(employeeId);
  const prev = employeeSyncQueues.get(key) || Promise.resolve();
  const run = prev.catch(() => {}).then(() => syncEmployeeNow(employeeId, opts));
  employeeSyncQueues.set(key, run);
  try {
    return await run;
  } finally {
    if (employeeSyncQueues.get(key) === run) employeeSyncQueues.delete(key);
  }
}

async function syncEmployeeNow(employeeId, { anchorStart, anchorEnd } = {}) {
  const { winStart, winEnd, sandwichRows, absenceRows } = await computeEmployeeSandwich(employeeId, { anchorStart, anchorEnd });

  const rows = [...sandwichRows, ...absenceRows];
  await leaveRepository.replaceAutoLeaveRows(employeeId, winStart, winEnd, rows);
  return rows.length;
}

function findAllActiveEmployees() {
  return db().prepare('SELECT id FROM employees WHERE is_active = 1').all().map(r => r.id);
}

async function syncOrg() {
  const employeeIds = findAllActiveEmployees();
  for (const employeeId of employeeIds) {
    await syncEmployee(employeeId);
  }
}

async function syncAffectedEmployees(startDate, endDate) {
  const employeeIds = findAllActiveEmployees();
  for (const employeeId of employeeIds) {
    await syncEmployee(employeeId, { anchorStart: startDate, anchorEnd: endDate });
  }
}

async function resyncPunchedEmployees(records) {
  const settings = getCachedSettings();
  const today = todayInTimezone(settings.timezone);
  const affected = new Map();
  for (const rec of records) {
    const employeeId = Array.isArray(rec) ? rec[0] : rec.employee_id;
    const d = toDateKey(Array.isArray(rec) ? rec[1] : rec.check_time);
    if (employeeId == null || !d || d >= today) continue;
    if (!affected.has(employeeId)) affected.set(employeeId, [d, d]);
    else {
      const r = affected.get(employeeId);
      r[0] = r[0] < d ? r[0] : d;
      r[1] = r[1] > d ? r[1] : d;
    }
  }
  for (const [employeeId, [minD, maxD]] of affected) {
    await syncEmployee(employeeId, { anchorStart: minD, anchorEnd: maxD });
  }
  return affected.size;
}

async function backfillAllOrgs() {
  await syncOrg();
}

module.exports = {
  computeEmployeeSandwich,
  syncEmployee,
  syncOrg,
  syncAffectedEmployees,
  backfillAllOrgs,
  resyncPunchedEmployees,
};
