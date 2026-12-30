const test = require('node:test');
const assert = require('node:assert/strict');
const { deviceErrorMessage, normalizeDeviceError } = require('../src/services/device/deviceErrors');

test('device errors preserve useful messages from Error and string failures', () => {
  assert.equal(deviceErrorMessage(new Error('Connection timed out')), 'Connection timed out');
  assert.equal(deviceErrorMessage('Socket closed'), 'Socket closed');
});

test('device errors replace missing library messages with an actionable fallback', () => {
  const fallback = 'The biometric device did not respond.';

  assert.equal(deviceErrorMessage(undefined, fallback), fallback);
  assert.equal(deviceErrorMessage({ message: undefined }, fallback), fallback);
  assert.equal(normalizeDeviceError(undefined, fallback).message, fallback);
});
