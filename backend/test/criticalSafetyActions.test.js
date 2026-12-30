const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { normalizePunchSequence, pairPunchSessions } = require('../src/services/punchSession');
const { validateSettingsUpdate } = require('../src/services/validateSettings');

const source = (relativePath) => fs.readFileSync(path.join(__dirname, '..', relativePath), 'utf8');
const frontend = (relativePath) => fs.readFileSync(path.join(__dirname, '../../frontend/src', relativePath), 'utf8');

test('K40 destructive operations stay absent; only explicitly confirmed roster writes exist', () => {
  for (const name of [
    'services/device/connectors/zktecoAdapter.js',
    'services/device/connectors/bridgeZktecoAdapter.js',
    'services/device/bridgeRuntime.js',
    'services/device/deviceUserService.js',
    'services/device/deviceRosterWrite.js',
  ]) {
    const code = source('src/' + name);
    assert.doesNotMatch(code, /\.deleteUser\s*\(|deleteDeviceUser\s*\(|clearAttendanceLog\s*\(|\.restart\s*\(/, name);
  }
  assert.doesNotMatch(source('src/services/device/bridgeRuntime.js'), /case ['"]deleteDeviceUser['"]|case ['"]clearAttendanceLog['"]/);
  const write = source('src/services/device/deviceRosterWrite.js');
  assert.match(write, /confirm_device_write/);
  assert.doesNotMatch(write, /AMS_ENABLE_K40_USER_WRITES|assertRosterWriteEnabled/);
  assert.match(write, /\.setUser\s*\(/);
  assert.match(write, /existing\.password/);
  assert.match(write, /expected_uid/);
  for (const name of [
    'services/device/connectors/zktecoAdapter.js',
    'services/device/connectors/bridgeZktecoAdapter.js',
    'services/device/bridgeRuntime.js',
    'services/device/deviceUserService.js',
    'services/device/deviceMapping.js',
    'controllers/employeeController.js',
  ]) {
    assert.doesNotMatch(source('src/' + name), /\.setUser\s*\(/, name);
  }
  assert.match(source('src/routes/deviceMappings.js'), /createPhysicalDeviceUser/);
  assert.match(source('src/routes/deviceMappings.js'), /updatePhysicalDeviceUser/);
  assert.match(source('src/routes/deviceMappings.js'), /DEVICE_USER_DELETE_DISABLED/);
});

test('no employee archive action can traverse into a physical user deletion', () => {
  const ctrl = source('src/controllers/employeeController.js');
  const mapping = source('src/services/device/deviceMapping.js');
  const userService = source('src/services/device/deviceUserService.js');
  const ui = frontend('pages/Employees.jsx');
  assert.doesNotMatch(ctrl, /deleteEmployee\s*\(|removeEmployeeFromAllDevices/);
  assert.doesNotMatch(mapping, /removeEmployeeFromDevice\s*\(|removeEmployeeFromAllDevices\s*\(/);
  assert.doesNotMatch(userService, /async function deleteDeviceUser\s*\(/);
  assert.doesNotMatch(ui, /handleDelete\(|Archive employee|Delete\s*<\/Button>/);
  assert.match(source('src/routes/employees.js'), /EMPLOYEE_DELETE_REMOVED/);
  assert.match(source('src/routes/deviceMappings.js'), /DEVICE_USER_DELETE_DISABLED/);
});

test('employee and mapping edits cannot automatically write biometric roster', () => {
  const employee = source('src/controllers/employeeController.js');
  const mapping = source('src/services/device/deviceMapping.js');
  const remote = source('src/services/device/remoteCommandService.js');
  assert.doesNotMatch(employee, /syncEmployeeToAllDevices/);
  assert.doesNotMatch(mapping, /syncEmployeeToDevice|setDeviceUser/);
  assert.doesNotMatch(remote, /case ['"]users.sync['"]/);
  assert.doesNotMatch(frontend('pages/Employees.jsx'), /Sync device|pushToDevices\(/);
  assert.doesNotMatch(frontend('features/devices/DeviceUserDetailsModal.jsx'), /Push to device/);
});

test('Sync One is explicit-only: uses K40 edit/create path, legacy sync endpoint stays 405', () => {
  const panel = frontend('features/devices/DeviceUsersPanel.jsx');
  // Sync One (name update) for mapped/name_mismatch users
  assert.match(panel, /openSyncEmployeeName/);
  // Sync One (recreate slot) for ams_only users whose K40 slot is absent
  assert.match(panel, /openSyncEmployeeCreate/);
  // Both use syncSource state — device_user_id locked, no free-form UID guessing
  assert.match(panel, /syncSource/);
  assert.match(panel, /Boolean\(rosterEditor\.syncSource\)/);
  // Confirmation is mandatory; recreate path explicitly warns fingerprints are NOT restored
  assert.match(panel, /Confirm Sync to K40/);
  assert.match(panel, /biometric fingerprint templates are NOT restored/);
  // Must not use the legacy unsafe sync-employee endpoint
  assert.doesNotMatch(panel, /\/sync-employee\//);
  // Legacy sync routes still blocked at the server
  const routes = source('src/routes/deviceMappings.js');
  assert.match(routes, /Legacy biometric sync removed/);
  assert.match(routes, /Bulk biometric sync removed/);
  // No automatic sync triggered from employee controller
  assert.doesNotMatch(source('src/controllers/employeeController.js'), /syncEmployeeToAllDevices/);
});

test('two original Check In punches are NEVER transformed into a fictional checkout', () => {
  const first = new Date(2026, 9, 13, 9, 55);
  const second = new Date(2026, 9, 13, 14, 8);
  const result = normalizePunchSequence({ checkIns: [first, second], checkOuts: [] });
  assert.deepEqual(result.checkIns, [first, second]);
  assert.deepEqual(result.checkOuts, []);
  assert.ok(result.repairs.some((r) => r.treated === 'review'));
  const orphan = normalizePunchSequence({ checkIns: [], checkOuts: [second] });
  assert.deepEqual(orphan.checkIns, []);
  assert.deepEqual(orphan.checkOuts, [second]);
});


test('ambiguous repeated Check In entries cannot fabricate a paid working session', () => {
  const time = (hour, minute = 0) => new Date(2026, 9, 13, hour, minute);
  assert.deepEqual(pairPunchSessions([time(10), time(14)], [time(18)]), []);
  assert.deepEqual(pairPunchSessions([time(10), time(14), time(19)], [time(18), time(21)]), [
    { in: time(19), out: time(21) },
  ]);
  assert.deepEqual(pairPunchSessions([time(10)], [time(18)]), [
    { in: time(10), out: time(18) },
  ]);
  assert.deepEqual(pairPunchSessions([], [time(18)]), []);
});

test('there is no remaining employee archive or device hard-delete repository helper', () => {
  const employeeRepository = source('src/repositories/employeeRepository.js');
  const deviceRepository = source('src/repositories/deviceRepository.js');
  assert.doesNotMatch(employeeRepository, /function remove\s*\(/);
  assert.doesNotMatch(deviceRepository, /function remove\s*\(/);
  assert.doesNotMatch(deviceRepository, /DELETE FROM device_configs/);
  assert.match(source('src/routes/employees.js'), /EMPLOYEE_DELETE_REMOVED/);
  assert.match(source('src/routes/devices.js'), /DEVICE_DELETION_REMOVED/);
});

test('deleting AMS device configuration and mapping rows is no longer reachable', () => {
  assert.doesNotMatch(source('src/controllers/deviceController.js'), /async function deleteDevice\(/);
  assert.match(source('src/routes/devices.js'), /DEVICE_DELETION_REMOVED/);
  const devices = frontend('pages/Devices.jsx');
  assert.doesNotMatch(devices, /handleDelete|confirmDelete|deleteDialog/);
  assert.match(devices, /reactivateDevice\(/);
  assert.match(devices, /confirmDeactivate\(/);
});

test('server refuses invalid settings before persisting any fields', () => {
  assert.equal(validateSettingsUpdate({ sync_interval_seconds: 300 }).valid, true);
  assert.equal(validateSettingsUpdate({ sync_interval_seconds: 5 }).valid, false);
  assert.equal(validateSettingsUpdate({ formatted_correction_window_minutes: -1 }).valid, false);
  assert.equal(validateSettingsUpdate({ formatted_standard_check_in: '28:99' }).valid, false);
  assert.equal(validateSettingsUpdate({ enable_overtime_tracking: 'nonsense' }).valid, false);
  assert.equal(validateSettingsUpdate({ weekend_days: '7,1' }).valid, false);
  assert.equal(validateSettingsUpdate({ date_system: 'AD' }).valid, true);
});

test('device transfer failure discloses existing identity mappings and committed batches', () => {
  const service = source('src/services/device/deviceDataTransferService.js');
  const api = source('src/controllers/deviceController.js');
  const ui = frontend('pages/DeviceDataTransfer.jsx');
  assert.match(service, /partial\.committedBatches = committedBatches/);
  assert.match(service, /partial\.identitiesMayRemain = true/);
  assert.match(service, /partial\.backupVerified = true/);
  assert.match(api, /partial_import: error\.partialImport === true/);
  assert.match(api, /committed_batches: error\.partialImport === true/);
  assert.match(ui, /responseData\?\.partial_import === true/);
  assert.match(ui, /already saved in AMS/);
  assert.match(ui, /Do not assume a failed transfer means zero records were saved/);
});

test('live K40 catch-up uses dedicated command session on the recovery timer even with realtime active', () => {
  const sync = source('src/services/device/syncService.js');
  assert.match(sync, /await connector\.pullAttendanceLogsFresh\(\)/);
  assert.doesNotMatch(sync, /if \(syncState\.realtime && syncState\.realtimeConnector === connector\)\s*\{\s*syncState\.status = 'realtime';\s*return;/);
  assert.match(source('src/routes/devices.js'), /router\.post\('\/devices\/:id\/pull-logs'/);
});

test('partial import error always carries preparedUsers summary so operators know what was created', () => {
  const service = source('src/services/device/deviceDataTransferService.js');
  // The users summary must be attached before the partial error is thrown so
  // callers can report exactly how many employees/mappings were created.
  assert.match(service, /partial\.preparedUsers = users/);
});

test('invalid device timestamp is staged for review before mapping or inserting attendance', () => {
  const sync = source('src/services/device/syncService.js');
  const guard = sync.match(/if \(normalized\.error\) \{([\s\S]*?)\n  \}/)?.[1];
  assert.ok(guard, 'invalid timestamp guard exists');
  assert.match(guard, /markStatus\(staged\.ingest_key, 'error'/);
  assert.match(guard, /return \{ \.\.\.baseOutcome, status: 'error'/);
  assert.ok(sync.indexOf('if (normalized.error)') < sync.indexOf('const punchType = validateDevicePunchType(record)'));
  // Actual invalid timestamps and database rollback exercised by deviceIngestSafety.test.js.
});

test('device data export does not pull attendance from live K40 as a side effect', () => {
  const service = source('src/services/device/deviceDataTransferService.js');
  // exportDeviceDataPackage must only read existing DB records, not contact hardware.
  assert.doesNotMatch(service, /pullLogsFromDevice/);
});

test('database ROLLBACK restores dirty state and returns before persistence', () => {
  const db = source('src/config/database.js');
  const branch = db.match(/if \(isRollback\) \{([\s\S]*?)\n\s*\}/)?.[1];
  assert.ok(branch, 'ROLLBACK guard exists');
  assert.doesNotMatch(branch, /_persistIfCommitted|\.save\(/);
  assert.match(branch, /this\._dirty = this\._dirtyStack\.length > 0 \? this\._dirtyStack\.pop\(\) : false;/);
  assert.match(branch, /return;/);
  // Real SQLite transaction behavior is covered in databasePersistenceSafety.test.js.
});
