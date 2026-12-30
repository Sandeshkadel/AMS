function parseId(value) {
  const n = parseInt(value, 10);
  if (isNaN(n) || n <= 0) return null;
  return n;
}

function isValidDate(value) {
  if (!value) return false;
  const d = new Date(value);
  return !isNaN(d.getTime());
}

function isValidIp(value) {
  if (!value) return false;
  const parts = value.split('.');
  if (parts.length !== 4) return false;
  return parts.every(p => {
    const n = parseInt(p, 10);
    return !isNaN(n) && n >= 0 && n <= 255 && String(n) === p;
  });
}

function isValidEmail(value) {
  if (!value) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function isBoolean(value) {
  return typeof value === 'boolean' || value === 'true' || value === 'false';
}

function toBoolean(value) {
  if (typeof value === 'boolean') return value;
  return value === 'true';
}

module.exports = { parseId, isValidDate, isValidIp, isValidEmail, isBoolean, toBoolean };
