// Explicit K40 roster writes only. Never call from AMS employee/mapping edits.
// No delete, clear, restart, biometric-template, or attendance mutation here.
// Every physical K40 roster write requires a separate, explicit confirmation
// from the hardware-warning dialog, even though Add/Edit are available by default.
function refuse(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  throw error;
}

function userId(value) {
  const text = String(value ?? '').trim();
  if (!/^[1-9][0-9]{0,3}$/.test(text) || Number(text) > 3000) {
    refuse('Device User ID must be an integer from 1 through 3000.');
  }
  return String(Number(text));
}

function userName(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 24 ||
      /[\u0000-\u001f\u007f]/.test(value)) {
    refuse('K40 user name must contain 1-24 characters and no control characters.');
  }
  return value.trim();
}

function normalizeUsers(result) {
  const users = Array.isArray(result) ? result : result?.data;
  if (!Array.isArray(users)) refuse('K40 user roster response was incomplete; no device write attempted.', 503);
  const ids = new Set();
  const uids = new Set();
  for (const item of users) {
    const rawId = String(item?.userId ?? item?.device_user_id ?? '').trim();
    const numericId = Number(rawId);
    const id = String(numericId);
    const uid = Number(item?.uid);
    if (!/^\d+$/.test(rawId) || !Number.isSafeInteger(numericId) || numericId < 1 || !Number.isSafeInteger(uid) || uid < 1 || uid > 65535 ||
        ids.has(id) || uids.has(uid)) {
      refuse('K40 roster contains missing/duplicate identifiers. No device write attempted.', 409);
    }
    ids.add(id);
    uids.add(uid);
  }
  return users;
}

function assertConfirm(request) {
  if (!request || request.confirm_device_write !== true ||
      !['create', 'edit'].includes(request.mode)) {
    refuse('Explicit K40 write confirmation and valid create/edit action required.');
  }
}

function findById(users, id) {
  return users.find(u => String(Number(u.userId ?? u.device_user_id)) === id);
}

async function performDeviceRosterWrite(zk, request) {
  assertConfirm(request);
  if (!zk || typeof zk.getUsers !== 'function' || typeof zk.setUser !== 'function') {
    refuse('Connected K40 connector cannot safely read and write its roster.', 503);
  }

  const id = userId(request.device_user_id);
  const name = userName(request.name);
  const before = normalizeUsers(await zk.getUsers());
  const existing = findById(before, id);
  let uid, password, role, cardno;

  if (request.mode === 'create') {
    if (existing) refuse('K40 user ID already exists; no device write attempted.', 409);
    uid = Math.max(0, ...before.map(user => Number(user.uid))) + 1;
    if (uid > 65535) refuse('No safe new device internal UID available.', 409);
    password = '';
    role = 0;
    cardno = 0;
  } else {
    if (!existing) refuse('K40 user is missing; no device write attempted.', 404);
    uid = Number(existing.uid);
    if (Number(request.expected_uid) !== uid ||
        String(request.expected_name ?? '') !== String(existing.name ?? '')) {
      refuse('K40 user details changed since you opened the editor. Refresh before editing.', 409);
    }
    // setUser writes the entire profile. Never guess unknown protected fields.
    if (typeof existing.password !== 'string' ||
        !Number.isInteger(Number(existing.role)) ||
        !Number.isInteger(Number(existing.cardno))) {
      refuse('K40 did not return all existing PIN, role and card fields. Editing is refused to avoid overwriting protected user data.', 409);
    }
    password = existing.password;
    role = Number(existing.role);
    cardno = Number(existing.cardno);
    if (!/^\d{0,8}$/.test(password) || cardno < 0 || cardno > 65535) {
      refuse('K40 returned an unsupported or masked PIN/card value. Editing cannot preserve it safely.', 409);
    }
    if (role !== 0) refuse('Editing privileged device accounts must be done through the terminal administrator.', 409);
    if (name === String(existing.name)) {
      return { action: 'unchanged', device_user_id: id, uid, name, verified: true };
    }
  }

  // Deliberately no device/AMS mapping updates, no template APIs and no delete.
  // If an SDK/device write fails, do not try compensating deletes or rollbacks.
  const result = await zk.setUser(uid, id, name, password, role, cardno);
  if (result === false) refuse('K40 reported that its roster write failed. Refresh to check device state.', 502);

  const after = normalizeUsers(await zk.getUsers());
  const saved = findById(after, id);
  if (!saved || Number(saved.uid) !== uid || String(saved.name ?? '') !== name) {
    refuse('K40 write could not be independently verified by roster re-read. Inspect the terminal before retrying.', 502);
  }
  // Preserve all other user's UID-to-enrollment relationships.
  for (const prior of before) {
    const match = findById(after, String(prior.userId ?? prior.device_user_id));
    if (!match || Number(match.uid) !== Number(prior.uid)) {
      refuse('Other K40 user identities changed during write. Stop and inspect the terminal.', 502);
    }
  }
  return { action: request.mode === 'create' ? 'created' : 'updated', device_user_id: id, uid, name, verified: true };
}

module.exports = {
  performDeviceRosterWrite, userId, userName, normalizeUsers,
};
