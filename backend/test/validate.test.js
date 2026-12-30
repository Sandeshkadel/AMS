const test = require('node:test');
const assert = require('node:assert/strict');
const { parseId, isValidIp, isValidEmail } = require('../src/utils/validate');

test('parseId accepts positive integer ids', () => {
  assert.equal(parseId('12'), 12);
  assert.equal(parseId(0), null);
  assert.equal(parseId('abc'), null);
});

test('isValidIp validates IPv4 addresses without accepting malformed octets', () => {
  assert.equal(isValidIp('192.168.1.20'), true);
  assert.equal(isValidIp('10.0.0.1'), true);
  assert.equal(isValidIp('256.1.1.1'), false);
  assert.equal(isValidIp('192.168.01.20'), false);
  assert.equal(isValidIp('localhost'), false);
});

test('isValidEmail performs basic email validation', () => {
  assert.equal(isValidEmail('hr@example.com'), true);
  assert.equal(isValidEmail('not-an-email'), false);
});
