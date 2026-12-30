import test from 'node:test';
import assert from 'node:assert/strict';
import { getErrorMessage, normalizeApiError } from '../src/lib/error-message.js';

test('converts nested API error objects into a safe sentence and preserves the code', () => {
  const error = {
    message: 'Request failed',
    response: { data: { error: { code: 'DEVICE_OFFLINE', message: 'Device is offline.' } } },
  };
  normalizeApiError(error);
  assert.equal(error.response.data.error, 'Device is offline.');
  assert.equal(error.response.data.code, 'DEVICE_OFFLINE');
  assert.equal(error.message, 'Device is offline.');
});

test('normalizes a top-level code/message payload', () => {
  const error = {
    message: 'Request failed',
    response: { data: { code: 'API_UNAVAILABLE', message: 'Attendance service unavailable.' } },
  };
  normalizeApiError(error);
  assert.equal(error.response.data.error, 'Attendance service unavailable.');
});

test('provides a fallback for non-text errors', () => {
  assert.equal(getErrorMessage({ code: 'UNKNOWN' }, 'Unable to complete request.'), 'Unable to complete request.');
  assert.equal(getErrorMessage({ response: { data: { error: { code: 'X' } } } }, 'Fallback.'), 'Fallback.');
});
