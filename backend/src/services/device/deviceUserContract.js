const DEVICE_NAME_MAX_LENGTH = 24;
const DEVICE_USER_ID_MIN = 1;
const DEVICE_USER_ID_MAX = 3000;
const CARD_NUMBER_MAX = 65535;

const PRIVILEGE_LABELS = {
  0: 'User',
  2: 'Registrar',
  6: 'Administrator',
  14: 'Super Admin',
};

function toInteger(value, fallback = 0) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function sanitizeDeviceUser(raw = {}) {
  const privilege = toInteger(raw.role ?? raw.privilege, 0);
  const card = raw.cardno ?? raw.card_no ?? null;
  return {
    device_user_id: String(raw.userId ?? raw.device_user_id ?? '').trim(),
    uid: toInteger(raw.uid, 0),
    name: String(raw.name ?? raw.device_user_name ?? '').trim(),
    privilege,
    privilege_label: PRIVILEGE_LABELS[privilege] || `Role ${privilege}`,
    card_no: card === null || card === undefined || card === '' ? null : String(card),
  };
}

function validateDeviceUserPayload(payload = {}, { partial = false } = {}) {
  const errors = {};
  const value = {};

  if (!partial || payload.device_user_id !== undefined) {
    const rawId = String(payload.device_user_id ?? '').trim();
    const id = Number.parseInt(rawId, 10);
    if (!/^\d+$/.test(rawId) || !Number.isInteger(id) || id < DEVICE_USER_ID_MIN || id > DEVICE_USER_ID_MAX) {
      errors.device_user_id = `User ID must be between ${DEVICE_USER_ID_MIN} and ${DEVICE_USER_ID_MAX}.`;
    } else {
      value.device_user_id = String(id);
    }
  }

  if (!partial || payload.name !== undefined) {
    const name = String(payload.name ?? '').trim();
    if (!name) errors.name = 'Name is required.';
    else if (name.length > DEVICE_NAME_MAX_LENGTH) errors.name = `Name must be ${DEVICE_NAME_MAX_LENGTH} characters or fewer.`;
    else value.name = name;
  }

  if (payload.privilege !== undefined) {
    const privilege = toInteger(payload.privilege, -1);
    if (privilege < 0 || privilege > 14) errors.privilege = 'Privilege must be between 0 and 14.';
    else value.privilege = privilege;
  }

  if (payload.card_no !== undefined && payload.card_no !== null && payload.card_no !== '') {
    const rawCard = String(payload.card_no).trim();
    const card = Number.parseInt(rawCard, 10);
    if (!/^\d+$/.test(rawCard) || !Number.isInteger(card) || card < 0 || card > CARD_NUMBER_MAX) {
      errors.card_no = `Card number must be between 0 and ${CARD_NUMBER_MAX}.`;
    } else {
      value.card_no = card;
    }
  } else if (payload.card_no !== undefined) {
    value.card_no = 0;
  }

  // A PIN is write-only. Never expose device-returned passwords to the renderer.
  // Empty/omitted means "leave unchanged" for updates and "none" for create.
  if (payload.new_password !== undefined && payload.new_password !== null
    && payload.new_password !== '') {
    const pin = String(payload.new_password);
    if (!/^\d{1,8}$/.test(pin)) {
      errors.new_password = 'Device PIN must contain 1 to 8 digits.';
    } else {
      value.new_password = pin;
    }
  }

  return { valid: Object.keys(errors).length === 0, errors, value };
}

function buildDeviceUserDto(deviceUser, mapping = null) {
  const user = sanitizeDeviceUser(deviceUser);
  return {
    ...user,
    mapping: mapping ? {
      id: mapping.id,
      employee_id: mapping.employee_id,
      employee_code: mapping.emp_code || null,
      employee_name: mapping.emp_name || null,
      device_user_name: mapping.device_user_name || null,
      sync_status: mapping.sync_status || 'pending',
    } : null,
    mapping_status: mapping ? 'mapped' : 'device_only',
  };
}

module.exports = {
  DEVICE_NAME_MAX_LENGTH,
  DEVICE_USER_ID_MIN,
  DEVICE_USER_ID_MAX,
  CARD_NUMBER_MAX,
  PRIVILEGE_LABELS,
  sanitizeDeviceUser,
  validateDeviceUserPayload,
  buildDeviceUserDto,
};
