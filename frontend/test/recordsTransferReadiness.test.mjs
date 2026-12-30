import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateRecordsImportReadiness } from '../src/features/recordsTransfer/transferReadiness.js';

const ready = () => ({
  preview: {
    verified: { valid: true },
    source_status: 'trusted',
    package_status: 'new',
    employees: [{ employee_code: 'E-01', status: 'matched' },
      { employee_code: 'E-02', status: 'create_if_approved' }],
    records: [{ uid: 'origin_01', disposition: 'add_if_approved' },
      { uid: 'origin_02', disposition: 'semantic_duplicate' }],
    warnings: ['Existing destination corrections are preserved.'],
    import_allowed: false, // preview-only flag is not an import authorization.
  },
  sourceFingerprint: 'abc123',
  confirmedFingerprint: 'abc123',
  approvedNewEmployeeCodes: ['E-02'],
  acceptWarnings: true,
  confirmationText: 'IMPORT RECORDS',
  reason: 'Approved office attendance transfer',
  password: 'test-only-password',
});

test('exactly reviewed and approved package offers import, without treating preview as authorization', () => {
  const result = evaluateRecordsImportReadiness(ready());
  assert.deepEqual(result, { allowed: true, blockers: [] });
});

test('missing or forged source trust, signature, and package identity refuse import', () => {
  for (const [change, expected] of [
    [{ verified: { valid: false } }, 'file_unverified'],
    [{ source_status: 'new_untrusted_source' }, 'source_not_trusted'],
    [{ source_status: 'source_key_changed' }, 'source_not_trusted'],
    [{ package_status: 'already_imported' }, 'package_not_new'],
    [{ package_status: 'package_id_conflict' }, 'package_not_new'],
  ]) {
    const input = ready();
    input.preview = { ...input.preview, ...change };
    const result = evaluateRecordsImportReadiness(input);
    assert.equal(result.allowed, false);
    assert.ok(result.blockers.includes(expected));
  }
});

test('employee conflicts, record conflicts, and missing individually approved identities block', () => {
  const conflict = ready();
  conflict.preview.employees.push({ employee_code: 'E-03', status: 'identity_conflict' });
  assert.ok(evaluateRecordsImportReadiness(conflict).blockers.includes('employee_conflict'));

  const changed = ready();
  changed.preview.records.push({ uid: 'origin_03', disposition: 'origin_payload_conflict' });
  assert.ok(evaluateRecordsImportReadiness(changed).blockers.includes('record_conflict'));

  for (const approvals of [[], ['E-01'], ['E-02', 'E-02'], ['E-02', 'E-99']]) {
    const input = ready();
    input.approvedNewEmployeeCodes = approvals;
    assert.ok(evaluateRecordsImportReadiness(input).blockers.includes('employee_approval'));
  }
});

test('missing typed confirmation, fingerprint match, reason, password or accepted warnings block', () => {
  const checks = [
    ['confirmedFingerprint', 'other', 'fingerprint'],
    ['confirmationText', 'IMPORT', 'confirmation_text'],
    ['reason', 'ok', 'reason'],
    ['reason', 'x'.repeat(501), 'reason'],
    ['password', '', 'password'],
    ['acceptWarnings', false, 'warnings'],
  ];
  for (const [field, value, expected] of checks) {
    const input = ready();
    input[field] = value;
    assert.ok(evaluateRecordsImportReadiness(input).blockers.includes(expected), field);
  }
});

test('all-matched package can proceed without new-employee approvals or warnings', () => {
  const input = ready();
  input.preview.employees = [{ employee_code: 'E-01', status: 'matched' }];
  input.preview.warnings = [];
  input.approvedNewEmployeeCodes = [];
  input.acceptWarnings = false;
  assert.equal(evaluateRecordsImportReadiness(input).allowed, true);
});
