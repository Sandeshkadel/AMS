const test = require('node:test');
const assert = require('node:assert/strict');
const {
  deviceImportPreviewToken,
  assertDeviceImportReview,
} = require('../src/services/device/deviceImportReview');
const { buildDeviceDataPackage, validateDeviceDataPackage } =
  require('../src/services/device/deviceDataTransferService');

const pkg = buildDeviceDataPackage({
  source: { transfer_key: 'office-import-review', name: 'Office K40' },
  users: [
    { device_user_id: '17', name: 'Source Person', mapping: { employee_code: 'EMP017' } },
    { device_user_id: '18', name: 'New Person' },
  ],
});
function preview() {
  const result = {
    existing_source: false,
    users: {
      items: [
        { device_user_id: '17', name: 'Source Person', import_status: 'link_existing',
          employee_code: 'EMP017', employee_name: 'Actual Destination Person', importable: true },
        { device_user_id: '18', name: 'New Person', import_status: 'needs_review',
          employee_code: null, employee_name: null, importable: true },
      ],
    },
  };
  result.preview_token = deviceImportPreviewToken(pkg, result);
  return result;
}
const allowed = () => ({
  previewToken: preview().preview_token,
  selectedDeviceUserIds: ['17', '18'],
  confirmationText: 'IMPORT DEVICE DATA',
  acknowledgeUnverifiedSource: true,
  approvedExistingLinks: [{ device_user_id: '17', employee_code: 'EMP017' }],
});

test('review token is stable for the same preview but invalidates changed destination identity', () => {
  const first = preview();
  assert.equal(deviceImportPreviewToken(pkg, first), first.preview_token);
  const changed = preview();
  changed.users.items[0].employee_name = 'Different Person';
  assert.notEqual(deviceImportPreviewToken(pkg, changed), first.preview_token);
  assert.throws(() => assertDeviceImportReview(
    { ...changed, preview_token: deviceImportPreviewToken(pkg, changed) }, allowed()
  ), /preview/i);
});

test('device transfer requires explicit current preview, selected users and source acknowledgement', () => {
  assert.doesNotThrow(() => assertDeviceImportReview(preview(), allowed()));
  for (const change of [
    { confirmationText: '' },
    { acknowledgeUnverifiedSource: false },
    { previewToken: 'fake-token' },
    { selectedDeviceUserIds: [] },
    { selectedDeviceUserIds: ['18', '18'] },
    { selectedDeviceUserIds: ['999'] },
  ]) {
    assert.throws(() => assertDeviceImportReview(preview(), { ...allowed(), ...change }),
      /preview|select|duplicate|eligible|confirm|warning/i);
  }
});

test('existing employee links require exact individually reviewed destination codes', () => {
  for (const approvals of [
    [],
    [{ device_user_id: '17', employee_code: 'OTHER' }],
    [{ device_user_id: '18', employee_code: 'EMP017' }],
    [{ device_user_id: '17', employee_code: 'EMP017' }, { device_user_id: '17', employee_code: 'EMP017' }],
  ]) {
    assert.throws(() => assertDeviceImportReview(preview(), {
      ...allowed(), approvedExistingLinks: approvals,
    }), /review|link|approved/i);
  }
  assert.doesNotThrow(() => assertDeviceImportReview(preview(), {
    ...allowed(),
    selectedDeviceUserIds: ['18'],
    approvedExistingLinks: [],
  }));
});

test('conflicting destination mappings fail closed even with the correct confirmation text', () => {
  const conflict = preview();
  conflict.users.items[0].importable = false;
  conflict.users.items[0].import_status = 'conflict';
  conflict.preview_token = deviceImportPreviewToken(pkg, conflict);
  assert.throws(() => assertDeviceImportReview(conflict, {
    ...allowed(), previewToken: conflict.preview_token,
  }), /eligible|conflict|preview/i);
});

test('duplicated device identities cannot be accepted in an offline package', () => {
  const duplicate = buildDeviceDataPackage({
    source: { transfer_key: 'duplicate-device-id' },
    users: [{ device_user_id: '17', name: 'First' }, { device_user_id: '017', name: 'Second' }],
  });
  assert.throws(() => validateDeviceDataPackage(duplicate), /repeated device user ID/);
});
