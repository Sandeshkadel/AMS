const crypto = require('node:crypto');

const REMOTE_ACTIONS = Object.freeze([
  'devices.list',
  'device.status',
  'device.test',
  'device.connect',
  'device.disconnect',
  'device.info',
  'attendance.pull',
  'attendance.export.open',
  'attendance.export.page',
  'attendance.export.close',
  'users.list',
  'users.sync',
]);

const READ_ONLY_REMOTE_ACTIONS = Object.freeze([
  'devices.list',
  'device.status',
  'device.info',
  'attendance.pull',
  // Bounded, read-only snapshots of attendance already stored by the office.
  'attendance.export.open',
  'attendance.export.page',
  'attendance.export.close',
  'users.list',
]);
const READ_ONLY_REMOTE_ACTION_SET = new Set(READ_ONLY_REMOTE_ACTIONS);
function assertReadOnlyRemoteAction(action) {
  const value = String(action || '');
  if (!READ_ONLY_REMOTE_ACTION_SET.has(value)) {
    const error = new Error('This remote operation is disabled by the read-only security policy.');
    error.code = 'REMOTE_ACTION_FORBIDDEN';
    throw error;
  }
  return value;
}

const REMOTE_ACTION_SET = new Set(REMOTE_ACTIONS);
const DEFAULT_MAX_AGE_MS = 2 * 60 * 1000;
const DEFAULT_FUTURE_SKEW_MS = 30 * 1000;
const DEFAULT_REMOTE_COMMAND_TIMEOUT_MS = 30 * 1000;
const REMOTE_CLIENT_TIMEOUT_GRACE_MS = 5 * 1000;
const REMOTE_ACTION_TIMEOUTS_MS = new Map([
  ['attendance.pull', 5 * 60 * 1000],
  ['attendance.export.open', 60 * 1000],
  ['attendance.export.page', 30 * 1000],
  ['attendance.export.close', 30 * 1000],
  ['users.list', 60 * 1000],
  ['users.sync', 5 * 60 * 1000],
]);

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object' && !Buffer.isBuffer(value)) {
    return Object.keys(value).sort().reduce((result, key) => {
      result[key] = stableValue(value[key]);
      return result;
    }, {});
  }
  return value;
}

function stableStringify(value) {
  return JSON.stringify(stableValue(value));
}

// Display this SHA-256 fingerprint on the office PC and independently
// compare it on the remote PC before trusting an untrusted relay key.
function publicKeyFingerprint(publicKeyPem) {
  const key = crypto.createPublicKey(publicKeyPem);
  if (key.asymmetricKeyType !== 'ed25519') {
    const error = new Error('Office key must use Ed25519.');
    error.code = 'INVALID_OFFICE_KEY';
    throw error;
  }
  return crypto.createHash('sha256')
    .update(key.export({ format: 'der', type: 'spki' }))
    .digest('hex').toUpperCase();
}

function hashPayload(payload) {
  return crypto.createHash('sha256')
    .update(stableStringify(payload ?? null))
    .digest('base64url');
}

function canonicalEnvelope(envelope = {}) {
  return stableStringify({
    type: String(envelope.type || ''),
    actor_id: String(envelope.actorId || ''),
    gateway_id: String(envelope.gatewayId || ''),
    request_id: String(envelope.requestId || ''),
    action: String(envelope.action || ''),
    timestamp: Number(envelope.timestamp || 0),
    nonce: String(envelope.nonce || ''),
    payload_hash: hashPayload(envelope.payload ?? null),
  });
}

function signEnvelope(privateKeyPem, envelope) {
  const key = crypto.createPrivateKey(privateKeyPem);
  return crypto.sign(null, Buffer.from(canonicalEnvelope(envelope)), key).toString('base64url');
}

function verifyEnvelope(publicKeyPem, envelope, signature) {
  try {
    if (!signature) return false;
    const key = crypto.createPublicKey(publicKeyPem);
    return crypto.verify(
      null,
      Buffer.from(canonicalEnvelope(envelope)),
      key,
      Buffer.from(String(signature), 'base64url')
    );
  } catch (_) {
    return false;
  }
}

function createSignedEnvelope({
  type,
  actorId,
  gatewayId = '',
  requestId = '',
  action = '',
  payload = null,
  privateKeyPem,
  timestamp = Date.now(),
  nonce = crypto.randomBytes(18).toString('base64url'),
} = {}) {
  const envelope = {
    type: String(type || ''),
    actorId: String(actorId || ''),
    gatewayId: String(gatewayId || ''),
    requestId: String(requestId || ''),
    action: String(action || ''),
    payload,
    timestamp: Number(timestamp),
    nonce: String(nonce),
  };
  return { ...envelope, signature: signEnvelope(privateKeyPem, envelope) };
}

function assertFreshEnvelope(envelope, {
  now = Date.now(),
  maxAgeMs = DEFAULT_MAX_AGE_MS,
  futureSkewMs = DEFAULT_FUTURE_SKEW_MS,
} = {}) {
  const timestamp = Number(envelope?.timestamp);
  const nonce = String(envelope?.nonce || '');

  if (!Number.isFinite(timestamp) || timestamp <= 0) {
    throw new Error('Signed gateway message is missing a valid timestamp.');
  }
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(nonce)) {
    throw new Error('Signed gateway message is missing a valid nonce.');
  }
  if (timestamp < now - maxAgeMs) throw new Error('Signed gateway message has expired.');
  if (timestamp > now + futureSkewMs) throw new Error('Signed gateway message timestamp is too far in the future.');
  return true;
}

function assertAllowedRemoteAction(action) {
  const value = String(action || '');
  if (!REMOTE_ACTION_SET.has(value)) {
    const error = new Error('Remote device command is not allowed.');
    error.code = 'REMOTE_ACTION_NOT_ALLOWED';
    throw error;
  }
  return value;
}

function remoteCommandTimeoutMs(action) {
  const value = assertAllowedRemoteAction(action);
  return REMOTE_ACTION_TIMEOUTS_MS.get(value) || DEFAULT_REMOTE_COMMAND_TIMEOUT_MS;
}

function remoteClientTimeoutMs(action) {
  return remoteCommandTimeoutMs(action) + REMOTE_CLIENT_TIMEOUT_GRACE_MS;
}

module.exports = {
  REMOTE_ACTIONS,
  READ_ONLY_REMOTE_ACTIONS,
  assertReadOnlyRemoteAction,
  DEFAULT_MAX_AGE_MS,
  DEFAULT_FUTURE_SKEW_MS,
  stableStringify,
  hashPayload,
  publicKeyFingerprint,
  canonicalEnvelope,
  signEnvelope,
  verifyEnvelope,
  createSignedEnvelope,
  assertFreshEnvelope,
  assertAllowedRemoteAction,
  remoteCommandTimeoutMs,
  remoteClientTimeoutMs,
};
