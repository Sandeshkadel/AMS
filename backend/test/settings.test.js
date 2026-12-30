const test = require('node:test');
const assert = require('node:assert/strict');
const { rowsToSettings } = require('../src/repositories/settingsRepository');
const { getTimezoneOffset, SETTINGS_META, SETTINGS_GROUPS } = require('../src/services/settings');

test('settings repository normalizes rows to a key/value object', () => {
  assert.deepEqual(
    rowsToSettings([
      { setting_key: 'timezone', setting_value: 'Asia/Kathmandu' },
      { setting_key: 'shift_start', setting_value: '09:00' },
    ]),
    { timezone: 'Asia/Kathmandu', shift_start: '09:00' }
  );
});

test('IANA timezone offsets respect daylight saving time', () => {
  assert.equal(getTimezoneOffset('Asia/Kathmandu', '2026-01-15T12:00:00Z'), 345);
  assert.equal(getTimezoneOffset('Asia/Kathmandu', '2026-07-15T12:00:00Z'), 345);

  assert.equal(getTimezoneOffset('Europe/London', '2026-01-15T12:00:00Z'), 0);
  assert.equal(getTimezoneOffset('Europe/London', '2026-07-15T12:00:00Z'), 60);

  assert.equal(getTimezoneOffset('America/New_York', '2026-01-15T12:00:00Z'), -300);
  assert.equal(getTimezoneOffset('America/New_York', '2026-07-15T12:00:00Z'), -240);

  assert.equal(getTimezoneOffset('Australia/Sydney', '2026-01-15T12:00:00Z'), 660);
  assert.equal(getTimezoneOffset('Australia/Sydney', '2026-07-15T12:00:00Z'), 600);
});

test('settings metadata hides controls that have no implementation', () => {
  assert.equal(Object.hasOwn(SETTINGS_META, 'require_leave_approval'), false);
  assert.equal(Object.hasOwn(SETTINGS_META, 'email_notifications_enabled'), false);
  assert.equal(Object.hasOwn(SETTINGS_META, 'notify_on_invalid_punch'), true);
  assert.equal(SETTINGS_GROUPS.some((group) => group.id === 'notification'), true);
});
