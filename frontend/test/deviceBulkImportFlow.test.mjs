import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../src');
const modal = readFileSync(resolve(root, 'features/devices/DeviceBulkImportModal.jsx'), 'utf8');
const devices = readFileSync(resolve(root, 'features/devices/DeviceUsersPanel.jsx'), 'utf8');
const attendance = readFileSync(resolve(root, 'pages/Attendance.jsx'), 'utf8');
const employees = readFileSync(resolve(root, 'pages/Employees.jsx'), 'utf8');

test('bulk import displays the per-employee results and recovered attendance, not only the created count', () => {
  assert.match(modal, /\(summary\.results \|\| \[\]\)\.map\(/);
  assert.match(modal, /summary\.attendance\?\.imported/);
  assert.match(modal, /attendance_reconciliation\?\.imported/);
  assert.match(modal, /AMS employees created and mapped/);
});

test('reading attendance physically after bulk mapping requires a separate user click', () => {
  assert.match(modal, /async function pullAttendanceAfterImport\(/);
  assert.match(modal, /Pull K40 attendance into Records/);
  assert.match(modal, /\/pull-logs/);
  assert.match(modal, /timeout: 300000/);
  const importFunction = modal.slice(modal.indexOf('async function importSelected()'), modal.indexOf('async function pullAttendanceAfterImport()'));
  assert.doesNotMatch(importFunction, /pull-logs/);
  assert.match(modal, /Imported employees and mappings are still saved/);
});

test('Device Users, Attendance and Employees refresh after a bulk import on another client', () => {
  for (const source of [devices, attendance, employees]) {
    assert.match(source, /device:users-bulk-imported/);
  }
  assert.match(attendance, /device:user-unmapped/);
  assert.match(devices, /loadUsers\(\)/);
});
