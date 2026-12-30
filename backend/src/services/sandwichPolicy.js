// Sandwich (a.k.a. "sandwich holiday") leave policy.
//
// A non-working day is either a weekend day (from the organization's
// `weekend_days` setting) or a public holiday from the `holidays` table.
// Non-working days form maximal contiguous "blocks" (e.g. Saturday-Sunday, or
// a multi-day festival such as Dashain).
//
// The sandwich rule: if an employee is on APPROVED leave on the working day
// immediately BEFORE a block AND the working day immediately AFTER the block,
// every non-working day inside that block is converted to UNPAID leave. The
// employee loses the paid holiday, which discourages extending leaves around
// long weekends / festivals.
//
// An optional cap (`maxBlockDays`) protects very long blocks (e.g. a full
// week-long government festival) from being sandwiched. The default cap of 2
// means only short gaps (single holiday, weekend, long weekend) are converted
// to unpaid; a value of 0 applies the rule to non-working blocks of ANY length.
//
// The pure helpers (`computeSandwichUnpaidDays`, ...) have no database
// dependency so they can be unit-tested directly.

const { getDb } = require('../config/database');
function db() { return getDb(); }
const { getCachedSettings, getSandwichPolicy, getWeekendDays } = require('./settings');
const { holidayDatesInRange } = require('./holidayCalendar');

const DAY_MS = 24 * 60 * 60 * 1000;

// Normalize a Date / mysql date / string into a local "YYYY-MM-DD" key.
function toDateKey(value) {
  if (value == null || value === '') return null;
  if (value instanceof Date) {
    const y = value.getFullYear();
    const m = String(value.getMonth() + 1).padStart(2, '0');
    const d = String(value.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(value).split('T')[0].split(' ')[0];
}

function addDays(dateKey, delta) {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(y, m - 1, d + delta);
  return toDateKey(dt);
}

function dayDiff(aKey, bKey) {
  const [ay, am, ad] = aKey.split('-').map(Number);
  const [by, bm, bd] = bKey.split('-').map(Number);
  return Math.round((new Date(by, bm - 1, bd).getTime() - new Date(ay, am - 1, ad).getTime()) / DAY_MS);
}

function dayOfWeek(dateKey) {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(y, m - 1, d).getDay();
}

function isNonWorkingDate(weekendDays, holidaySet, dateKey) {
  if (Array.isArray(weekendDays) && weekendDays.includes(dayOfWeek(dateKey))) return true;
  if (holidaySet && holidaySet.has(dateKey)) return true;
  return false;
}

// Pure core of the sandwich rule. Returns which non-working days become unpaid.
//
// Options:
//   weekendDays        - weekday numbers treated as weekends (e.g. [0, 6])
//   holidaySet         - Set of "YYYY-MM-DD" public holidays
//   leaveDatesByEmployee - Map<employeeId, Iterable<"YYYY-MM-DD">> approved leave days
//   maxBlockDays       - longest non-working block eligible for sandwiching
//                        (default 2; 0 = apply to blocks of any length)
//   includeWeekends    - whether weekends may be sandwiched (default true)
//   includeHolidays    - whether public holidays may be sandwiched (default true)
//   rangeStart/rangeEnd- optional "YYYY-MM-DD" filter for reported unpaid days
//
// Returns:
//   byEmployee: Map<employeeId, Set<"YYYY-MM-DD">> unpaid dates
//   blocks:     [{ employeeId, blockStart, blockEnd, beforeDate, afterDate, length, days }]
function computeSandwichUnpaidDays({
  weekendDays = [],
  holidaySet = new Set(),
  leaveDatesByEmployee = new Map(),
  maxBlockDays = 2,
  includeWeekends = true,
  includeHolidays = true,
  rangeStart,
  rangeEnd,
}) {
  const byEmployee = new Map();
  const blocks = [];

  const isNW = (key) => {
    if (includeWeekends && Array.isArray(weekendDays) && weekendDays.includes(dayOfWeek(key))) return true;
    if (includeHolidays && holidaySet.has(key)) return true;
    return false;
  };

  for (const [employeeId, leaveDates] of leaveDatesByEmployee) {
    const leaveSet = new Set(Array.from(leaveDates).map(toDateKey));
    const unpaid = new Set();
    const seenBlocks = new Set();

    for (const ld of leaveSet) {
      // A block can only be "sandwiched" if it touches a leave day on at least
      // one side, so the blocks worth examining are the ones adjacent to a
      // leave day.
      for (const delta of [-1, 1]) {
        const adj = addDays(ld, delta);
        if (!isNW(adj)) continue;
        if (unpaid.has(adj)) continue;

        let blockStart = adj;
        while (isNW(addDays(blockStart, -1))) blockStart = addDays(blockStart, -1);
        let blockEnd = adj;
        while (isNW(addDays(blockEnd, 1))) blockEnd = addDays(blockEnd, 1);

        const blockKey = `${blockStart}|${blockEnd}`;
        if (seenBlocks.has(blockKey)) continue;
        seenBlocks.add(blockKey);

        const length = dayDiff(blockStart, blockEnd) + 1;
        // Optional cap: blocks longer than maxBlockDays stay paid. 0 = unlimited.
        if (maxBlockDays > 0 && length > maxBlockDays) continue;

        // The days immediately before and after a maximal block are working
        // days by construction. Both must be approved leave for a sandwich.
        const beforeDate = addDays(blockStart, -1);
        const afterDate = addDays(blockEnd, 1);
        if (!leaveSet.has(beforeDate) || !leaveSet.has(afterDate)) continue;

        const days = [];
        for (let d = blockStart; d <= blockEnd; d = addDays(d, 1)) {
          if (rangeStart && d < rangeStart) continue;
          if (rangeEnd && d > rangeEnd) continue;
          days.push(d);
          unpaid.add(d);
        }

        if (days.length > 0) {
          blocks.push({
            employeeId,
            blockStart,
            blockEnd,
            beforeDate,
            afterDate,
            length,
            days,
          });
        }
      }
    }

    if (unpaid.size > 0) byEmployee.set(employeeId, unpaid);
  }

  return { byEmployee, blocks };
}

// DB-aware: compute sandwich unpaid days for every employee across a period.
async function computeForPeriod({ startDate, endDate }) {
  const settings = getCachedSettings();
  const policy = getSandwichPolicy(settings);

  if (!policy.enabled) {
    return { enabled: false, byEmployee: new Map(), blocks: [], policy };
  }

  const weekendDays = getWeekendDays(settings);
  const padStart = addDays(startDate, -40);
  const padEnd = addDays(endDate, 40);

  const holidaySet = holidayDatesInRange(padStart, padEnd);

  const leaveRows = db().prepare(
    `SELECT employee_id, start_date, end_date FROM leave_requests WHERE status = 'approved' AND start_date <= ? AND end_date >= ?`
  ).all(padEnd, padStart);

  const leaveDatesByEmployee = new Map();
  for (const row of leaveRows) {
    if (!leaveDatesByEmployee.has(row.employee_id)) {
      leaveDatesByEmployee.set(row.employee_id, new Set());
    }
    const set = leaveDatesByEmployee.get(row.employee_id);
    for (let d = toDateKey(row.start_date); d <= toDateKey(row.end_date); d = addDays(d, 1)) {
      set.add(d);
    }
  }

  const result = computeSandwichUnpaidDays({
    weekendDays,
    holidaySet,
    leaveDatesByEmployee,
    maxBlockDays: policy.maxBlockDays,
    includeWeekends: policy.includeWeekends,
    includeHolidays: policy.includeHolidays,
    rangeStart: startDate,
    rangeEnd: endDate,
  });

  return { enabled: true, ...result, policy };
}

// DB-aware: preview how a proposed leave request would be affected by the
// sandwich rule (existing approved leaves + the proposed request).
async function computeSandwichImpactForRequest({ employeeId, startDate, endDate }) {
  const settings = getCachedSettings();
  const policy = getSandwichPolicy(settings);

  if (!policy.enabled) {
    return {
      sandwich_enabled: false,
      unpaid_days: 0,
      dates: [],
      blocks: [],
      max_block_days: policy.maxBlockDays,
    };
  }

  const weekendDays = getWeekendDays(settings);
  const padStart = addDays(startDate, -40);
  const padEnd = addDays(endDate, 40);

  const holidaySet = holidayDatesInRange(padStart, padEnd);

  const leaveRows = db().prepare(
    `SELECT start_date, end_date FROM leave_requests WHERE status = 'approved' AND employee_id = ? AND start_date <= ? AND end_date >= ?`
  ).all(employeeId, padEnd, padStart);

  const set = new Set();
  for (const row of leaveRows) {
    for (let d = toDateKey(row.start_date); d <= toDateKey(row.end_date); d = addDays(d, 1)) {
      set.add(d);
    }
  }
  for (let d = toDateKey(startDate); d <= toDateKey(endDate); d = addDays(d, 1)) {
    set.add(d);
  }
  const leaveDatesByEmployee = new Map([[employeeId, set]]);

  const result = computeSandwichUnpaidDays({
    weekendDays,
    holidaySet,
    leaveDatesByEmployee,
    maxBlockDays: policy.maxBlockDays,
    includeWeekends: policy.includeWeekends,
    includeHolidays: policy.includeHolidays,
    rangeStart: startDate,
    rangeEnd: endDate,
  });

  const unpaid = result.byEmployee.get(employeeId) || new Set();

  return {
    sandwich_enabled: true,
    unpaid_days: unpaid.size,
    dates: Array.from(unpaid).sort(),
    blocks: result.blocks.map(b => ({
      block_start: b.blockStart,
      block_end: b.blockEnd,
      before: b.beforeDate,
      after: b.afterDate,
      days: b.days,
    })),
    max_block_days: policy.maxBlockDays,
  };
}

module.exports = {
  toDateKey,
  addDays,
  dayDiff,
  dayOfWeek,
  isNonWorkingDate,
  computeSandwichUnpaidDays,
  computeForPeriod,
  computeSandwichImpactForRequest,
};
