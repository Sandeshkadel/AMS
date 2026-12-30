// Presentation-only helpers: backend policies and raw API values remain authoritative.
export function attendanceSourceLabel(source) {
  switch (String(source || '').toLowerCase()) {
    case 'device': return 'Device';
    case 'manual': return 'Manual';
    case 'import':
    case 'imported': return 'Imported';
    case 'override':
    case 'corrected': return 'Corrected';
    default: return 'Unknown';
  }
}

export function getLastThreeMonthsRange(today) {
  const date = new Date(today + 'T12:00:00');
  if (Number.isNaN(date.getTime())) throw new Error('Invalid local date');
  const day = date.getDate();
  date.setDate(1);
  date.setMonth(date.getMonth() - 3);
  const lastDay = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  date.setDate(Math.min(day, lastDay));
  return {
    from: [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-'),
    to: today,
  };
}

export function isLastThreeMonthsPreset(period, from, to, today) {
  if (period !== 'custom') return false;
  const selected = getLastThreeMonthsRange(today);
  return selected.from === from && selected.to === to;
}

// The formatted table is date-first by default; the backend supplies ordered rows.
export const DEFAULT_FORMATTED_SORT = Object.freeze({ field: 'date', direction: 'desc' });

export function nextFormattedSort(current, field) {
  if (current.field === field) {
    return { field, direction: current.direction === 'asc' ? 'desc' : 'asc' };
  }
  return { field, direction: field === 'date' || field === 'date_bs' ? 'desc' : 'asc' };
}

// Review-only is a presentation filter; never discard or mutate saved attendance.
export function visibleFormattedRecords(records, needsReviewOnly) {
  return needsReviewOnly ? records.filter((record) => record.needs_review === true) : records;
}

/**
 * The editable Attendance Table contains only days backed by stored punches.
 * Report other roster employees separately so a partially mapped K40 does
 * not make AMS look like it contains only one employee.
 */
export function employeesWithoutFormattedPunches(records, employees, filters = {}) {
  const withPunches = new Set((records || []).map((record) => String(record.employee_id)));
  return (employees || []).filter((employee) => (
    (!filters.employeeId || String(employee.id) === String(filters.employeeId)) &&
    (!filters.departmentId || String(employee.department_id) === String(filters.departmentId)) &&
    (employee.is_active !== false && employee.is_active !== 0 && employee.is_active !== '0'
      || String(employee.id) === String(filters.employeeId)) &&
    !withPunches.has(String(employee.id))
  ));
}

/** Validate an AD date range before requesting or exporting attendance. */
export function attendanceRangeError(from, to, maxDays = null) {
  if (!from || !to) return 'Select both From and To dates.';
  const pattern = /^\d{4}-\d{2}-\d{2}$/;
  if (!pattern.test(from) || !pattern.test(to)) return 'Choose valid dates.';
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) ||
      new Date(start).toISOString().slice(0, 10) !== from ||
      new Date(end).toISOString().slice(0, 10) !== to) {
    return 'Choose valid dates.';
  }
  if (start > end) return 'From date must be on or before To date.';
  if (maxDays && (end - start) / 86400000 + 1 > maxDays) {
    return `Attendance Table supports a maximum of ${maxDays} days. Choose a shorter range.`;
  }
  return '';
}
