import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { attendanceSourceLabel, getLastThreeMonthsRange, isLastThreeMonthsPreset, employeesWithoutFormattedPunches } from '../src/utils/recordsPresentation.js';

test('source labels distinguish device, manual, imported, and corrected entries', () => {
  for (const [source, expected] of [
    ['device', 'Device'], ['manual', 'Manual'], ['import', 'Imported'],
    ['imported', 'Imported'], ['override', 'Corrected'], ['corrected', 'Corrected'],
    [null, 'Unknown'],
  ]) assert.equal(attendanceSourceLabel(source), expected);
});

test('three-month range is clamped at shorter months and leap days', () => {
  assert.deepEqual(getLastThreeMonthsRange('2026-10-11'), { from: '2026-07-11', to: '2026-10-11' });
  assert.deepEqual(getLastThreeMonthsRange('2024-05-31'), { from: '2024-02-29', to: '2024-05-31' });
  assert.deepEqual(getLastThreeMonthsRange('2025-05-31'), { from: '2025-02-28', to: '2025-05-31' });
});

test('preset active state requires the matching custom range', () => {
  assert.equal(isLastThreeMonthsPreset('custom', '2026-07-11', '2026-10-11', '2026-10-11'), true);
  assert.equal(isLastThreeMonthsPreset('custom', '2026-07-10', '2026-10-11', '2026-10-11'), false);
  assert.equal(isLastThreeMonthsPreset('month', '2026-07-11', '2026-10-11', '2026-10-11'), false);
});

test('formatted attendance shows every roster employee without punches instead of just the mapped one', () => {
  const roster = [
    { id: 1, first_name: 'One', department_id: 7, is_active: 1 },
    { id: 2, first_name: 'Two', department_id: 7, is_active: 1 },
    { id: 3, first_name: 'Three', department_id: 8, is_active: 1 },
    { id: 4, first_name: 'Former', department_id: 7, is_active: 0 },
  ];
  const rows = [{ employee_id: 1, date: '2026-10-13' }, { employee_id: 1, date: '2026-10-12' }];
  assert.deepEqual(employeesWithoutFormattedPunches(rows, roster).map((employee) => employee.id), [2, 3]);
  assert.deepEqual(employeesWithoutFormattedPunches(rows, roster, { departmentId: '7' }).map((employee) => employee.id), [2]);
  assert.deepEqual(employeesWithoutFormattedPunches(rows, roster, { employeeId: '2' }).map((employee) => employee.id), [2]);
  assert.deepEqual(employeesWithoutFormattedPunches(rows, roster, { employeeId: '1' }), []);
  assert.deepEqual(rows, [{ employee_id: 1, date: '2026-10-13' }, { employee_id: 1, date: '2026-10-12' }]);
});

test('formatted attendance timeline includes a separate expandable roster for employees without punches', () => {
  const fs = requireFs();
  assert.ok(fs.includes('employeesWithoutFormattedPunches('));
  assert.ok(fs.includes('showNoPunchEmployees'));
  assert.ok(fs.includes('employeesWithoutPunches.length'));
  assert.ok(fs.includes("'Show'"));
  assert.ok(fs.includes('without punches'));
  assert.ok(fs.includes('not silently added to the hour-difference total'));
});

function requireFs() {
  return readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../src/features/attendance/FormattedAttendanceTable.jsx'), 'utf8');
}
