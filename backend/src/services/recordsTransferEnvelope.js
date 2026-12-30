const {
  createHash, createPublicKey, randomUUID, sign, verify,
} = require('node:crypto');

const FORMAT = 'mih.ams-records';
const VERSION = 1;
const MAX_PACKAGE_BYTES = 16 * 1024 * 1024;
const MAX_EMPLOYEES = 5000;
const MAX_RECORDS = 50000;
const MAX_EVENTS = 60000;
const MAX_DATE_SPAN_DAYS = 93;

function reject(message) {
  const error = new Error(message);
  error.statusCode = 400;
  throw error;
}

function isPlain(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function stableValue(value, depth = 0) {
  if (depth > 12) reject('Records package nesting limit exceeded.');
  if (Array.isArray(value)) return value.map((v) => stableValue(v, depth + 1));
  if (isPlain(value)) return Object.fromEntries(
    Object.keys(value).sort().map((key) => [key, stableValue(value[key], depth + 1)])
  );
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  reject('Records package contains an unsupported value.');
}

function canonical(value) {
  return JSON.stringify(stableValue(value));
}
function digest(value) {
  return createHash('sha256').update(canonical(value)).digest('hex');
}
function fingerprintOf(publicKey) {
  const key = createPublicKey(publicKey);
  if (key.asymmetricKeyType !== 'ed25519') reject('Records source requires an Ed25519 public key.');
  return createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex');
}
function assertKeys(value, fields, label) {
  if (!isPlain(value)) reject(`${label} must be an object.`);
  if (Object.keys(value).some((key) => !fields.includes(key))) reject(`${label} contains unsupported fields.`);
}
function assertDate(value, label) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) reject(`Invalid ${label}.`);
  const [year, month, day] = value.split('-').map(Number);
  const utc = Date.UTC(year, month - 1, day);
  const result = new Date(utc);
  if (result.getUTCFullYear() !== year || result.getUTCMonth() !== month - 1 || result.getUTCDate() !== day) reject(`Invalid ${label}.`);
  return utc;
}
function validateScope(scope) {
  assertKeys(scope, ['from', 'to', 'employee_codes'], 'Records scope');
  const begin = assertDate(scope.from, 'From date');
  const end = assertDate(scope.to, 'To date');
  const span = Math.floor((end - begin) / 86400000) + 1;
  if (span < 1 || span > MAX_DATE_SPAN_DAYS) reject(`Records range must be 1-${MAX_DATE_SPAN_DAYS} days.`);
  if (!Array.isArray(scope.employee_codes) || scope.employee_codes.length > MAX_EMPLOYEES) reject('Invalid employee code selection.');
  if (scope.employee_codes.some((c) => typeof c !== 'string' || !c || c.length > 100)) reject('Invalid selected employee code.');
}

const DATA_FIELDS = ['departments', 'employees', 'records', 'day_status', 'slot_selections', 'events', 'tombstones'];
const ALLOWED_RECORD = ['uid', 'employee_code', 'check_time', 'check_type', 'is_overtime', 'source', 'notes', 'created_at'];
const ALLOWED_EMPLOYEE = ['code', 'first_name', 'last_name', 'department_code', 'hire_date', 'shift_start', 'shift_end', 'is_active'];
const ALLOWED_DEPT = ['code', 'name'];
const ALLOWED_STATUS = ['employee_code', 'date', 'status', 'note'];
const ALLOWED_SLOT = ['employee_code', 'date', 'check_in', 'out1', 'in2', 'out2'];
const ALLOWED_EVENT = ['uid', 'employee_code', 'action', 'reason', 'before', 'after', 'actor', 'created_at', 'entity_type', 'source'];
const ALLOWED_TOMBSTONE = ['event_uid', 'employee_code', 'date', 'source_record_uid', 'created_at'];
function text(value, limit, label, { nullable = false } = {}) {
  if (nullable && value == null) return;
  if (typeof value !== 'string' || value.length > limit) reject(`Invalid ${label}.`);
}
function requiredText(value, limit, label) {
  text(value, limit, label);
  if (!value.trim()) reject(`Missing ${label}.`);
}
function validTime(value) {
  if (value == null) return true;
  return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value);
}
function validCheckTime(value, scope) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2} ([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(value)) {
    reject('Invalid attendance timestamp.');
  }
  assertDate(value.slice(0, 10), 'attendance timestamp');
  if (value.slice(0, 10) < scope.from || value.slice(0, 10) > scope.to) {
    reject('Attendance time falls outside the selected range.');
  }
}
function boundedDate(value, scope, label) {
  assertDate(value, label);
  if (value < scope.from || value > scope.to) reject(`${label} falls outside the selected range.`);
}
const SNAPSHOT_FIELDS = ['record_uid', 'check_time', 'check_type', 'is_overtime',
  'source', 'notes', 'date', 'status', 'note'];
function validSnapshot(value) {
  if (value == null) return;
  assertKeys(value, SNAPSHOT_FIELDS, 'Source change snapshot');
  if (JSON.stringify(value).length > 8000) reject('Source change snapshot is too large.');
  for (const [key, item] of Object.entries(value)) {
    if (item == null) continue;
    if (key === 'is_overtime') {
      if (![0, 1].includes(item)) reject('Invalid source change overtime value.');
    } else if (key === 'check_time') {
      if (typeof item !== 'string' || item.length > 30 ||
        !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(item)) reject('Invalid source change check time.');
    } else {
      text(item, key === 'notes' || key === 'note' ? 2000 : 160, `source change ${key}`);
    }
  }
}
function validateData(data, scope) {
  assertKeys(data, DATA_FIELDS, 'Records data');
  for (const key of DATA_FIELDS) {
    if (!Array.isArray(data[key])) reject(`Records data.${key} must be an array.`);
  }
  if (data.employees.length > MAX_EMPLOYEES || data.records.length > MAX_RECORDS || data.events.length > MAX_EVENTS
    || data.departments.length > MAX_EMPLOYEES || data.day_status.length > MAX_RECORDS
    || data.slot_selections.length > MAX_RECORDS || data.tombstones.length > MAX_EVENTS) {
    reject('Records package exceeds its item limits.');
  }
  const uidSet = new Set();
  const employeeSet = new Set();
  const deptCodes = new Set();
  const dayKeys = new Set();
  const slotKeys = new Set();
  const sourceEventIds = new Set();

  for (const e of data.employees) {
    assertKeys(e, ALLOWED_EMPLOYEE, 'Employee entry');
    requiredText(e.code, 100, 'employee code');
    requiredText(e.first_name, 200, 'employee first name');
    requiredText(e.last_name, 200, 'employee last name');
    text(e.department_code, 100, 'department code', { nullable: true });
    if (e.hire_date != null) assertDate(e.hire_date, 'employee hire date');
    if (!validTime(e.shift_start) || !validTime(e.shift_end)) reject('Invalid employee shift time.');
    if (![0, 1].includes(e.is_active)) reject('Invalid employee active status.');
    if (employeeSet.has(e.code)) reject('Invalid or repeated employee code.');
    if (scope.employee_codes.length && !scope.employee_codes.includes(e.code)) reject('Unselected employee in package.');
    employeeSet.add(e.code);
  }
  for (const dept of data.departments) {
    assertKeys(dept, ALLOWED_DEPT, 'Department entry');
    requiredText(dept.code, 100, 'department code');
    requiredText(dept.name, 200, 'department name');
    if (deptCodes.has(dept.code)) reject('Repeated department code.');
    deptCodes.add(dept.code);
  }
  for (const e of data.employees) {
    if (e.department_code && !deptCodes.has(e.department_code)) reject('Employee department missing from manifest.');
  }
  for (const r of data.records) {
    assertKeys(r, ALLOWED_RECORD, 'Attendance entry');
    if (typeof r.uid !== 'string' || !/^[A-Za-z0-9_-]{16,160}$/.test(r.uid) || uidSet.has(r.uid)) reject('Invalid or duplicate attendance UID.');
    if (!employeeSet.has(r.employee_code)) reject('Attendance employee missing from manifest.');
    validCheckTime(r.check_time, scope);
    if (!['check_in', 'check_out'].includes(r.check_type) || ![0, 1].includes(r.is_overtime)
      || !['device', 'manual', 'import', 'override'].includes(r.source)) reject('Unsupported attendance entry.');
    text(r.notes, 2000, 'attendance notes', { nullable: true });
    text(r.created_at, 50, 'attendance created_at', { nullable: true });
    uidSet.add(r.uid);
  }
  for (const status of data.day_status) {
    assertKeys(status, ALLOWED_STATUS, 'Day status');
    if (!employeeSet.has(status.employee_code)) reject('Day status employee missing from manifest.');
    boundedDate(status.date, scope, 'day status date');
    if (!['present','absent','half_day','official_duty','work_from_home','training','business_trip','leave'].includes(status.status)) {
      reject('Unsupported day status correction.');
    }
    text(status.note, 2000, 'day status note', { nullable: true });
    const key = `${status.employee_code}|${status.date}`;
    if (dayKeys.has(key)) reject('Repeated day status correction.');
    dayKeys.add(key);
  }
  for (const selection of data.slot_selections) {
    assertKeys(selection, ALLOWED_SLOT, 'Slot selection');
    if (!employeeSet.has(selection.employee_code)) reject('Slot selection employee missing.');
    boundedDate(selection.date, scope, 'slot selection date');
    const key = `${selection.employee_code}|${selection.date}`;
    if (slotKeys.has(key)) reject('Repeated slot selection.');
    slotKeys.add(key);
    for (const field of ['check_in', 'out1', 'in2', 'out2']) {
      if (selection[field] != null && selection[field] !== 0 &&
        !uidSet.has(selection[field])) reject('Slot selection references an unavailable origin UID.');
    }
  }
  for (const event of data.events) {
    assertKeys(event, ALLOWED_EVENT, 'Change event');
    requiredText(event.uid, 160, 'change event UID');
    if (sourceEventIds.has(event.uid)) reject('Duplicate source event UID.');
    sourceEventIds.add(event.uid);
    if (!employeeSet.has(event.employee_code)) reject('Change event employee missing from manifest.');
    if (!['attendance_record', 'day_status', 'slot_selection'].includes(event.entity_type)) reject('Unsupported change event entity.');
    if (typeof event.action !== 'string' || !/^[a-z][a-z_]{0,49}$/.test(event.action)) reject('Invalid change event action.');
    requiredText(event.reason, 500, 'change event reason');
    text(event.actor, 100, 'source actor', { nullable: true });
    text(event.source, 160, 'source provenance', { nullable: true });
    requiredText(event.created_at, 50, 'source event timestamp');
    validSnapshot(event.before);
    validSnapshot(event.after);
  }
  for (const tombstone of data.tombstones) {
    assertKeys(tombstone, ALLOWED_TOMBSTONE, 'Tombstone');
    requiredText(tombstone.event_uid, 160, 'tombstone UID');
    if (!employeeSet.has(tombstone.employee_code)) reject('Tombstone employee missing from manifest.');
    if (tombstone.date != null) boundedDate(tombstone.date, scope, 'tombstone date');
    text(tombstone.source_record_uid, 160, 'deleted origin UID', { nullable: true });
    requiredText(tombstone.created_at, 50, 'tombstone timestamp');
  }
}

function unsignedPart(packageData) {
  const { format, version, package_id, exported_at, source, scope, data } = packageData;
  return { format, version, package_id, exported_at, source, scope, data };
}

function buildEnvelope({ source, scope, data, privateKey, packageId = randomUUID(), exportedAt = new Date().toISOString() }) {
  const publicKey = createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }).toString();
  const sourceInfo = { ...source, public_key: publicKey, fingerprint: fingerprintOf(publicKey) };
  const unsigned = { format: FORMAT, version: VERSION, package_id: packageId, exported_at: exportedAt,
    source: sourceInfo, scope, data };
  validateUnsigned(unsigned);
  const checksum = { algorithm: 'sha256', value: digest(unsigned) };
  const signed = { ...unsigned, checksum };
  const signature = { algorithm: 'ed25519', value: sign(null, Buffer.from(canonical(signed)), privateKey).toString('base64') };
  const result = { ...signed, signature };
  if (Buffer.byteLength(JSON.stringify(result)) > MAX_PACKAGE_BYTES) reject('Records package too large.');
  return result;
}

function validateUnsigned(pkg) {
  if (pkg.format !== FORMAT || pkg.version !== VERSION) reject('Unsupported Records package format/version.');
  if (typeof pkg.package_id !== 'string' || !/^[A-Za-z0-9_-]{16,160}$/.test(pkg.package_id)) reject('Invalid Records package ID.');
  if (typeof pkg.exported_at !== 'string' || !Number.isFinite(Date.parse(pkg.exported_at))) reject('Invalid export timestamp.');
  assertKeys(pkg.source, ['installation_id', 'name', 'public_key', 'fingerprint', 'timezone'], 'Records source');
  if (typeof pkg.source.installation_id !== 'string' || !pkg.source.installation_id || pkg.source.installation_id.length > 160) reject('Invalid source installation.');
  if (typeof pkg.source.name !== 'string' || pkg.source.name.length > 200) reject('Invalid source name.');
  if (typeof pkg.source.timezone !== 'string' || pkg.source.timezone.length > 100) reject('Invalid source timezone.');
  if (pkg.source.fingerprint !== fingerprintOf(pkg.source.public_key)) reject('Source key fingerprint mismatch.');
  validateScope(pkg.scope);
  validateData(pkg.data, pkg.scope);
}

function verifyEnvelope(pkg) {
  if (!isPlain(pkg)) reject('Invalid Records package.');
  if (Buffer.byteLength(JSON.stringify(pkg)) > MAX_PACKAGE_BYTES) reject('Records package too large.');
  assertKeys(pkg, ['format', 'version', 'package_id', 'exported_at', 'source', 'scope', 'data', 'checksum', 'signature'], 'Records package');
  validateUnsigned(unsignedPart(pkg));
  assertKeys(pkg.checksum, ['algorithm', 'value'], 'Records checksum');
  assertKeys(pkg.signature, ['algorithm', 'value'], 'Records signature');
  if (pkg.checksum.algorithm !== 'sha256' || pkg.checksum.value !== digest(unsignedPart(pkg))) reject('Records checksum mismatch.');
  if (pkg.signature.algorithm !== 'ed25519' || typeof pkg.signature.value !== 'string'
    || !/^[A-Za-z0-9+/]+={0,2}$/.test(pkg.signature.value)) reject('Invalid Records signature.');
  const encoded = Buffer.from(canonical({ ...unsignedPart(pkg), checksum: pkg.checksum }));
  const valid = verify(null, encoded, pkg.source.public_key, Buffer.from(pkg.signature.value, 'base64'));
  if (!valid) reject('Records signature verification failed.');
  return { valid: true, fingerprint: pkg.source.fingerprint, verified_source: false };
  // "verified_source: false": a valid signature proves file/key consistency,
  // NOT organizational trust. The import preview must check explicit trusted keys.
}

module.exports = {
  FORMAT, VERSION, MAX_PACKAGE_BYTES, MAX_RECORDS, MAX_EVENTS, MAX_DATE_SPAN_DAYS,
  canonical, digest, fingerprintOf, buildEnvelope, verifyEnvelope,
};
