const settingsRepository = require('../repositories/settingsRepository');
const { SETTINGS_META, SETTINGS_GROUPS, loadSettings } = require('../services/settings');
const { syncOrg } = require('../services/sandwichSync');
const { validateSettingsUpdate } = require('../services/validateSettings');
const { assertSettingsSnapshot } = require('../services/editPreconditions');
const { publicSmtpSettings, saveSmtpSettings, sendSmtpMail } = require('../services/smtpService');

const SANDWICH_SENSITIVE_KEYS = new Set([
  'sandwich_leave_enabled',
  'sandwich_holiday_max_days',
  'sandwich_include_weekends',
  'sandwich_include_holidays',
  'sandwich_detect_absences',
  'weekend_days',
]);

async function getSettings(req, res) {
  try {
    const settings = loadSettings({ strict: true });
    res.json({ settings, meta: SETTINGS_META, groups: SETTINGS_GROUPS });
  } catch (error) {
    console.error('Get settings error:', error);
    res.status(503).json({ error: 'Unable to load saved settings. Do not edit until the database is available.' });
  }
}

async function updateSettings(req, res) {
  try {
    const validation = validateSettingsUpdate(req.body);
    if (!validation.valid) return res.status(400).json({ error: validation.error });
    const filtered = validation.values;

    const current = loadSettings({ strict: true });
    assertSettingsSnapshot(req.body.expected_settings, current, filtered);
    const changed = Object.fromEntries(Object.entries(filtered).filter(([key,value]) => current[key] !== value));
    const affectsSandwich = Object.keys(changed).some(k => SANDWICH_SENSITIVE_KEYS.has(k));

    if (Object.keys(changed).length) settingsRepository.upsertMany(changed);
    const settings = loadSettings({ strict: true });

    if (affectsSandwich) {
      await syncOrg().catch(err => console.error('Sandwich resync after settings change failed:', err));
    }

    res.json({ message: 'Settings updated', settings, meta: SETTINGS_META, groups: SETTINGS_GROUPS });
  } catch (error) {
    if (error.statusCode !== 409) console.error('Update settings error:', error);
    res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'Internal server error', ...(error.code ? { code: error.code } : {}) });
  }
}


async function getSmtpSettings(req, res) {
  try {
    res.json({ settings: publicSmtpSettings() });
  } catch (error) {
    res.status(error.statusCode || 500).json({
      error: error.statusCode ? error.message : 'Unable to load SMTP settings.',
      ...(error.code ? { code: error.code } : {}),
    });
  }
}

async function updateSmtpSettings(req, res) {
  try {
    const settings = saveSmtpSettings(req.body || {});
    res.json({ message: 'SMTP settings saved. The password is encrypted and never returned to the browser.', settings });
  } catch (error) {
    res.status(error.statusCode || 500).json({
      error: error.statusCode ? error.message : 'Unable to save SMTP settings.',
      ...(error.code ? { code: error.code } : {}),
    });
  }
}

async function testSmtpSettings(req, res) {
  try {
    const settings = publicSmtpSettings();
    const recipient = String(req.body?.recipient || settings.recipients.split(',')[0] || '').trim();
    if (!recipient) return res.status(400).json({ error: 'Enter a test recipient or configure an administrator recipient.' });
    await sendSmtpMail({
      to: [recipient],
      subject: 'MIH Group AMS — SMTP connection test',
      text: [
        'This is a test email from the MIH Group Attendance Management System.',
        '',
        'SMTP authentication and message delivery completed successfully.',
        'Invalid attendance notifications are ready to use when enabled.',
      ].join('\n'),
    });
    res.json({ message: 'Test email sent successfully.', recipient });
  } catch (error) {
    console.error('SMTP test failed:', error.message);
    res.status(error.statusCode || 502).json({
      error: error.statusCode ? error.message : 'SMTP test failed. Check the host, port, TLS mode, username and password.',
      ...(error.code ? { code: error.code } : {}),
    });
  }
}

module.exports = { getSettings, updateSettings, getSmtpSettings, updateSmtpSettings, testSmtpSettings };
