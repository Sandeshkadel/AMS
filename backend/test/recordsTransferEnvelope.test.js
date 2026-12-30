const test = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync } = require('node:crypto');
const { buildEnvelope, verifyEnvelope, digest, MAX_DATE_SPAN_DAYS } = require('../src/services/recordsTransferEnvelope');

const { privateKey } = generateKeyPairSync('ed25519');
function validSample() {
  return {
    source: { installation_id: 'source-installation-001', name: 'Local AMS', timezone: 'Asia/Kathmandu' },
    scope: { from: '2026-09-01', to: '2026-09-30', employee_codes: ['EMP-01'] },
    data: {
      departments: [{ code: 'OPS', name: 'Operations' }],
      employees: [{ code: 'EMP-01', first_name: 'Test', last_name: 'Person',
        department_code: 'OPS', hire_date: '2026-01-01', shift_start: '09:00', shift_end: '17:00', is_active: 1 }],
      records: [{ uid: 'record-origin-000001', employee_code: 'EMP-01',
        check_time: '2026-09-02 09:00:00', check_type: 'check_in',
        is_overtime: 0, source: 'device', notes: null, created_at: '2026-09-02 09:00:00' }],
      day_status: [],
      slot_selections: [],
      events: [],
      tombstones: [],
    },
    privateKey,
  };
}
test('AMS Records envelope validates canonical hash and Ed25519 signature but not source trust', () => {
  const pkg = buildEnvelope(validSample());
  const original = JSON.parse(JSON.stringify(pkg));
  assert.equal(verifyEnvelope(original).valid, true);
  assert.equal(verifyEnvelope(original).verified_source, false);
  assert.equal(original.checksum.value, digest({
    format: original.format, version: original.version, package_id: original.package_id,
    exported_at: original.exported_at, source: original.source, scope: original.scope, data: original.data,
  }));
  assert.equal(JSON.stringify(original).includes('PRIVATE KEY'), false);
});

test('tampered punch cannot pass checksum, and forged checksum cannot pass signature', () => {
  const pkg = buildEnvelope(validSample());
  pkg.data.records[0].check_time = '2026-09-02 12:00:00';
  assert.throws(() => verifyEnvelope(pkg), /checksum mismatch/);
  pkg.checksum.value = digest({
    format: pkg.format, version: pkg.version, package_id: pkg.package_id,
    exported_at: pkg.exported_at, source: pkg.source, scope: pkg.scope, data: pkg.data,
  });
  assert.throws(() => verifyEnvelope(pkg), /signature verification failed/);
});

test('transfer envelope rejects secrets, local ID references, duplicate UIDs and out-of-range dates', () => {
  const sample = validSample();
  sample.data.employees[0].password = 'bad';
  assert.throws(() => buildEnvelope(sample), /unsupported fields/);
  delete sample.data.employees[0].password;
  sample.data.records[0].id = 15;
  assert.throws(() => buildEnvelope(sample), /unsupported fields/);
  delete sample.data.records[0].id;
  sample.data.records.push({ ...sample.data.records[0] });
  assert.throws(() => buildEnvelope(sample), /duplicate attendance UID/);
  sample.data.records.pop();
  sample.data.records[0].check_time = '2026-10-01 09:00:00';
  assert.throws(() => buildEnvelope(sample), /outside the selected range/);
  sample.data.records[0].check_time = '2026-09-02 09:00:00';
  sample.scope.to = '2027-02-01';
  assert.throws(() => buildEnvelope(sample), /Records range must be/);
  assert.ok(MAX_DATE_SPAN_DAYS > 0);
});

test('slot selections may only refer to portable origin record UIDs', () => {
  const sample = validSample();
  sample.data.slot_selections.push({
    employee_code: 'EMP-01', date: '2026-09-02',
    check_in: 42, out1: null, in2: 0, out2: null,
  });
  assert.throws(() => buildEnvelope(sample), /unavailable origin UID/);
  sample.data.slot_selections[0].check_in = 'record-origin-000001';
  const pkg = buildEnvelope(sample);
  assert.equal(verifyEnvelope(pkg).valid, true);
});


test('trusted-source files still reject impossible punch times, malformed statuses and private nested fields', () => {
  const sample = validSample();
  sample.data.records[0].check_time = '2026-09-31 09:00:00';
  assert.throws(() => buildEnvelope(sample), /Invalid attendance timestamp/);
  sample.data.records[0].check_time = '2026-09-02 25:92:00';
  assert.throws(() => buildEnvelope(sample), /Invalid attendance timestamp/);
  sample.data.records[0].check_time = '2026-09-02 09:00:00';
  sample.data.day_status.push({ employee_code: 'EMP-01', date: '2026-09-03',
    status: 'unknown_special', note: null });
  assert.throws(() => buildEnvelope(sample), /Unsupported day status/);
  sample.data.day_status[0].status = 'official_duty';
  sample.data.events.push({ uid: 'evt-1', employee_code: 'EMP-01', action: 'create',
    entity_type: 'attendance_record', reason: 'Source entry correction',
    before: null, after: { check_time: '2026-09-02 09:00:00', password_hash: 'secret' },
    actor: 'original-operator', created_at: '2026-09-02 09:00:00', source: null });
  assert.throws(() => buildEnvelope(sample), /unsupported fields/);
  delete sample.data.events[0].after.password_hash;
  assert.equal(verifyEnvelope(buildEnvelope(sample)).valid, true);
});

test('slot and status objects must be unique per employee/day', () => {
  const sample = validSample();
  const status = { employee_code: 'EMP-01', date: '2026-09-03', status: 'leave', note: null };
  sample.data.day_status = [status, { ...status }];
  assert.throws(() => buildEnvelope(sample), /Repeated day status/);
  sample.data.day_status.pop();
  const slot = { employee_code: 'EMP-01', date: '2026-09-03', check_in: 'record-origin-000001',
    out1: null, in2: null, out2: 0 };
  sample.data.slot_selections = [slot, { ...slot }];
  assert.throws(() => buildEnvelope(sample), /Repeated slot selection/);
});
