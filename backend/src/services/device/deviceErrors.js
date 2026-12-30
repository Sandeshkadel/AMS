function deviceErrorMessage(error, fallback = 'Biometric device operation failed.') {
  const message = typeof error === 'string' ? error : error?.message;
  const normalized = String(message || '').trim();
  return normalized || fallback;
}

function normalizeDeviceError(error, fallback) {
  const message = deviceErrorMessage(error, fallback);
  if (error instanceof Error && error.message === message) return error;

  const normalized = new Error(message);
  if (error?.code) normalized.code = error.code;
  return normalized;
}

module.exports = { deviceErrorMessage, normalizeDeviceError };
