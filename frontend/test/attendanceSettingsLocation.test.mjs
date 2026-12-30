import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../src');
const formatted = readFileSync(resolve(root, 'features/attendance/FormattedAttendanceTable.jsx'), 'utf8');
const settings = readFileSync(resolve(root, 'pages/Settings.jsx'), 'utf8');
const attendance = readFileSync(resolve(root, 'pages/Attendance.jsx'), 'utf8');

test('Records uses unlimited red and blue punch timelines with whole-day correction', () => {
  assert.ok(formatted.includes('Attendance timeline'));
  assert.ok(formatted.includes('Red means IN; blue means OUT'));
  assert.ok(formatted.includes("punch.check_type === 'check_in'"));
  assert.ok(formatted.includes("punch.check_type === 'check_in' ? 'text-red-700' : 'text-blue-700'"));
  assert.ok(formatted.includes("punch.check_type === 'check_in'"));

  assert.ok(formatted.includes('Fix whole day'));
  assert.ok(formatted.includes('Validate and save day'));
  assert.ok(formatted.includes('punch.display_time || punch.time'));
  assert.ok(formatted.includes('punch.display_time_capped'));
  assert.ok(formatted.includes('Actual device checkout: '));
  assert.ok(formatted.includes('needsFixOnly'));
  assert.doesNotMatch(formatted, /<table|<Table/);
  assert.doesNotMatch(formatted, /settingsForm|onSettingsChanged/);
  assert.equal(formatted.includes("api.put('/settings'"), false);
});

test('main Settings exposes attendance calculation and dedicated SMTP notification settings', () => {
  assert.ok(settings.includes('formatted_attendance'));
  assert.ok(settings.includes('One shared attendance calculation powers the Records timeline'));
  assert.ok(settings.includes('Open Attendance Records'));
  assert.ok(settings.includes('SMTPNotificationSettings'));
  assert.ok(settings.includes("api.put('/settings', settingsPatch"));
});

test('Attendance parent does not pass stale settings callback after form removal', () => {
  assert.doesNotMatch(attendance, /onSettingsChanged=/);
  assert.match(attendance, /<FormattedAttendanceTable/);
});

test('settings patch sends only changed values and their original snapshots', async () => {
  const { settingsPatch, punchSnapshot } = await import('../src/utils/editSnapshots.js');
  assert.deepEqual(
    settingsPatch({ company_name: 'New', company_address: 'Same' }, { company_name: 'Old', company_address: 'Same' }),
    { company_name: 'New', expected_settings: { company_name: 'Old' } }
  );
  assert.deepEqual(settingsPatch({ company_name: 'Same' }, { company_name: 'Same' }), { expected_settings: {} });
  assert.deepEqual(
    punchSnapshot({ id: 1, check_time: '2026-10-08 09:00:00', check_type: 'check_in', is_overtime: 0, notes: null }),
    { id: 1, check_time: '2026-10-08 09:00:00', check_type: 'check_in', is_overtime: 0, notes: '' }
  );
});
