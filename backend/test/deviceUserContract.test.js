const test = require('node:test');
const assert = require('node:assert/strict');
const {
  sanitizeDeviceUser,
  validateDeviceUserPayload,
  buildDeviceUserDto,
} = require('../src/services/device/deviceUserContract');

test('sanitizeDeviceUser never exposes a device password', () => {
  const user = sanitizeDeviceUser({ userId: 12, uid: 4, name: 'Ram', role: 0, cardno: 123, password: 'secret' });
  assert.deepEqual(user, {
    device_user_id: '12',
    uid: 4,
    name: 'Ram',
    privilege: 0,
    privilege_label: 'User',
    card_no: '123',
  });
  assert.equal(Object.hasOwn(user, 'password'), false);
});

test('validateDeviceUserPayload accepts a normal ZKTeco user', () => {
  const result = validateDeviceUserPayload({ device_user_id: '12', name: 'Ram Sharma', privilege: 0, card_no: 123 });
  assert.equal(result.valid, true);
  assert.equal(result.value.device_user_id, '12');
});

test('validateDeviceUserPayload rejects unsafe ids and overlong names', () => {
  assert.equal(validateDeviceUserPayload({ device_user_id: '0', name: 'Valid' }).valid, false);
  assert.equal(validateDeviceUserPayload({ device_user_id: '3001', name: 'Valid' }).valid, false);
  assert.equal(validateDeviceUserPayload({ device_user_id: '1', name: 'x'.repeat(25) }).valid, false);
});

test('buildDeviceUserDto includes mapping state without leaking secrets', () => {
  const dto = buildDeviceUserDto(
    { userId: 5, uid: 5, name: 'Sita', password: 'hidden' },
    { id: 2, employee_id: 7, emp_code: 'EMP007', emp_name: 'Sita Rai', sync_status: 'synced' }
  );
  assert.equal(dto.mapping_status, 'mapped');
  assert.equal(dto.mapping.employee_code, 'EMP007');
  assert.equal(Object.hasOwn(dto, 'password'), false);
});
