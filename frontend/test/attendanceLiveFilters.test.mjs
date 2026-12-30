import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { attendanceRangeError } from '../src/utils/recordsPresentation.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../src');
const punchPage = readFileSync(resolve(root, 'pages/Attendance.jsx'), 'utf8');
const attendanceTable = readFileSync(resolve(root, 'features/attendance/FormattedAttendanceTable.jsx'), 'utf8');

test('live attendance date boundaries validate AD dates and inclusive 93-day formatted limit', () => {
  assert.equal(attendanceRangeError('2026-10-13', '2026-10-13'), '');
  assert.equal(attendanceRangeError('2026-09-14', '2026-10-13'), '');
  assert.equal(attendanceRangeError('2026-10-13', '2026-10-12'),
    'From date must be on or before To date.');
  assert.match(attendanceRangeError('', '2026-10-13'), /both From and To/);
  assert.match(attendanceRangeError('2026-02-30', '2026-03-01'), /valid dates/);
  assert.equal(attendanceRangeError('2026-01-01', '2026-04-03', 93), '');
  assert.match(attendanceRangeError('2026-01-01', '2026-04-04', 93), /maximum of 93 days/);
});

test('Punch Details uses only From/To dates, no preset or custom-range buttons', () => {
  assert.doesNotMatch(punchPage, /selectPreset|setPeriod\(|\['last3', 'Last 3 Months'\]|\['all', 'All Dates'\]/);
  assert.doesNotMatch(punchPage, /Custom Range|Show all dates/);
  assert.match(punchPage, /changeRangeBoundary\('from'/);
  assert.match(punchPage, /changeRangeBoundary\('to'/);
  assert.match(punchPage, /from: range\.from,\s*to: range\.to/);
  assert.match(punchPage, /\[customFrom, customTo, filterDept, filterEmp, recordView, recordPage, recordsRefreshToken\]/);
  assert.match(punchPage, /onDateRangeChange=\{\(from, to\) =>/);
});

test('Attendance Table has immediately applied date, department and employee filters without Apply/Reset', () => {
  assert.doesNotMatch(attendanceTable, /function applyFilters\(|function resetFilters\(/);
  assert.doesNotMatch(attendanceTable, /draftFrom|draftTo|draftEmployee|draftDepartment/);
  assert.match(attendanceTable, /value=\{filters\.from\} onChange=\{\(value\) => updateRange\('from', value\)\}/);
  assert.match(attendanceTable, /value=\{filters\.to\} onChange=\{\(value\) => updateRange\('to', value\)\}/);
  assert.match(attendanceTable, /employeeId: event\.target\.value/);
  assert.match(attendanceTable, /departmentId: event\.target\.value/);
  assert.match(attendanceTable, /\[filters, toast\]/);
  assert.match(attendanceTable, /onDateRangeChange\?\.\(next\.from, next\.to\)/);
});

test('rapid live filter changes cannot display an older request result or export invalid range', () => {
  assert.match(attendanceTable, /requestId !== requestSequence\.current/);
  assert.match(attendanceTable, /attendanceRangeError\(filters\.from, filters\.to, 93\)/);
  assert.match(attendanceTable, /disabled=\{loading \|\| !!rangeError \|\| allRows\.length === 0\}/);
  assert.match(punchPage, /disabled=\{!!rangeValidationError\}/);
});
