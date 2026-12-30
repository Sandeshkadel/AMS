const { DEFAULT_SETTINGS, SETTINGS_META } = require('./settings');

// Validate before saving anything: the Settings page submits all fields at
// once. Reject the whole change set if any field is invalid.
function validateSettingsUpdate(payload) {
  if (!payload || Array.isArray(payload) || typeof payload !== 'object') {
    return { valid: false, error: 'Settings must be a JSON object.' };
  }
  const values = {};
  for (const [key, value] of Object.entries(payload)) {
    if (!Object.hasOwn(DEFAULT_SETTINGS, key)) continue;
    const meta = SETTINGS_META[key];
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
      return { valid: false, error: `Invalid value for ${key}.` };
    }
    const str = String(value).trim();
    if (str.length > 2000) return { valid: false, error: `Setting ${key} is too long.` };
    if (!meta) { values[key] = str; continue; }
    if (meta.type === 'number') {
      if (!/^-?\d+(\.\d+)?$/.test(str)) return { valid: false, error: `${meta.label} must be a valid number.` };
      const n = Number(str);
      if (!Number.isFinite(n) || (meta.min != null && n < meta.min) || (meta.max != null && n > meta.max)) {
        return { valid: false, error: `${meta.label} must be between ${meta.min ?? '-∞'} and ${meta.max ?? '∞'}.` };
      }
      if (meta.step === 1 && !Number.isInteger(n)) {
        return { valid: false, error: `${meta.label} must be a whole number.` };
      }
    } else if (meta.type === 'time') {
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(str)) {
        return { valid: false, error: `${meta.label} must use 24-hour HH:MM time.` };
      }
    } else if (meta.type === 'toggle') {
      if (!['true', 'false'].includes(str)) {
        return { valid: false, error: `${meta.label} must be true or false.` };
      }
    } else if (meta.type === 'select') {
      if (!meta.options?.some((opt) => String(opt.value) === str)) {
        return { valid: false, error: `Unknown option for ${meta.label}.` };
      }
    } else if (meta.type === 'weekdays') {
      const days = str === '' ? [] : str.split(',');
      if (days.some((d) => !/^[0-6]$/.test(d)) || new Set(days).size !== days.length) {
        return { valid: false, error: `${meta.label} must contain unique weekdays 0 through 6.` };
      }
    }
    values[key] = str;
  }
  return { valid: true, values };
}

module.exports = { validateSettingsUpdate };
