const test = require('node:test');
const assert = require('node:assert/strict');

process.env.AMS_SMTP_ENCRYPTION_KEY = 'test-only-mih-ams-encryption-key-123456789';

const {
  encryptPassword,
  decryptPassword,
  parseRecipients,
  SMTP_KEYS,
} = require('../src/services/smtpService');

test('encrypts and decrypts SMTP secrets without storing plaintext', () => {
  const password = 'Sensitive-mail-password-123!';
  const encrypted = encryptPassword(password);
  assert.notEqual(encrypted, password);
  assert.match(encrypted, /^v1:/);
  assert.equal(decryptPassword(encrypted), password);
});

test('uses a fresh nonce for each SMTP password encryption', () => {
  const left = encryptPassword('same password');
  const right = encryptPassword('same password');
  assert.notEqual(left, right);
  assert.equal(decryptPassword(left), 'same password');
  assert.equal(decryptPassword(right), 'same password');
});

test('rejects tampered SMTP ciphertext', () => {
  const encrypted = encryptPassword('password');
  const parts = encrypted.split(':');
  parts[3] = Buffer.from('tampered').toString('base64');
  assert.throws(() => decryptPassword(parts.join(':')), /Unable to decrypt/);
});

test('parses unique comma- and semicolon-separated administrator recipients', () => {
  assert.deepEqual(
    parseRecipients('hr@example.com, admin@example.com;hr@example.com'),
    ['hr@example.com', 'admin@example.com']
  );
});

test('uses dedicated setting keys for SMTP secrets', () => {
  assert.equal(SMTP_KEYS.password, 'smtp_password_encrypted');
  assert.notEqual(SMTP_KEYS.password, 'smtp_password');
});
