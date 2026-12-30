// Pure presentation-level safeguards. The backend independently validates
// every decision; this module only controls when the UI offers the action.
export function evaluateRecordsImportReadiness({
  preview,
  sourceFingerprint,
  confirmedFingerprint,
  approvedNewEmployeeCodes = [],
  acceptWarnings = false,
  confirmationText = '',
  reason = '',
  password = '',
}) {
  const blockers = [];
  if (preview?.verified?.valid !== true) blockers.push('file_unverified');
  if (preview?.source_status !== 'trusted') blockers.push('source_not_trusted');
  if (preview?.package_status !== 'new') blockers.push('package_not_new');

  const people = Array.isArray(preview?.employees) ? preview.employees : [];
  if (people.some((person) => !['matched', 'create_if_approved'].includes(person.status))) {
    blockers.push('employee_conflict');
  }
  const records = Array.isArray(preview?.records) ? preview.records : [];
  if (records.some((record) => !['add_if_approved', 'semantic_duplicate', 'already_imported'].includes(record.disposition))) {
    blockers.push('record_conflict');
  }

  const requiredCodes = people
    .filter((person) => person.status === 'create_if_approved')
    .map((person) => person.employee_code);
  const approved = Array.isArray(approvedNewEmployeeCodes) ? approvedNewEmployeeCodes : [];
  const selected = new Set(approved);
  if (selected.size !== requiredCodes.length || approved.length !== requiredCodes.length ||
    requiredCodes.some((code) => !selected.has(code))) blockers.push('employee_approval');

  if (!sourceFingerprint || confirmedFingerprint !== sourceFingerprint) blockers.push('fingerprint');
  if (confirmationText !== 'IMPORT RECORDS') blockers.push('confirmation_text');
  if (typeof reason !== 'string' || reason.trim().length < 5 || reason.trim().length > 500) blockers.push('reason');
  if (typeof password !== 'string' || !password) blockers.push('password');
  if (Array.isArray(preview?.warnings) && preview.warnings.length && acceptWarnings !== true) {
    blockers.push('warnings');
  }
  return { allowed: blockers.length === 0, blockers };
}
