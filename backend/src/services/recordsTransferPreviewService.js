const { getDb } = require('../config/database');
const { digest, verifyEnvelope } = require('./recordsTransferEnvelope');

function norm(value) {
  return String(value || '').trim().toLocaleLowerCase('en-US');
}
function recordKey(code, value) {
  return [code, value.check_time, value.check_type, Number(value.is_overtime) ? 1 : 0].join('|');
}

// Purely read-only. Neither a valid checksum nor a self-signed public key
// makes a source trusted. Trust decisions are stored separately and must
// be explicitly approved in a later phase.
function previewRecordsImport(pkg) {
  const verified = verifyEnvelope(pkg);
  const db = getDb();
  const sourceId = pkg.source.installation_id;
  const identity = db.prepare('SELECT installation_id FROM records_transfer_installation LIMIT 1').get();
  const trusted = db.prepare('SELECT * FROM records_transfer_trusted_sources WHERE source_installation_id = ?').get(sourceId);
  let sourceStatus = 'new_untrusted_source';
  if (identity?.installation_id === sourceId) sourceStatus = 'same_installation';
  else if (trusted && trusted.signing_public_key !== pkg.source.public_key) sourceStatus = 'source_key_changed';
  else if (trusted?.trust_status === 'blocked') sourceStatus = 'blocked_source';
  else if (trusted?.trust_status === 'trusted') sourceStatus = 'trusted';
  else if (trusted) sourceStatus = 'pending_trust';

  const packageDigest = digest(pkg);
  const priorPackage = db.prepare('SELECT package_digest FROM records_transfer_packages WHERE package_id = ?').get(pkg.package_id);
  const packageStatus = !priorPackage ? 'new' :
    priorPackage.package_digest === packageDigest ? 'already_imported' : 'package_id_conflict';

  const employeeCodes = pkg.data.employees.map((e) => e.code);
  const incomingPeople = new Map(pkg.data.employees.map((e) => [e.code, e]));
  const employees = [];
  const destinationByCode = new Map();
  for (let cursor = 0; cursor < employeeCodes.length; cursor += 500) {
    const block = employeeCodes.slice(cursor, cursor + 500);
    if (!block.length) continue;
    const matches = db.prepare(`
      SELECT e.id, e.employee_id, e.first_name, e.last_name, e.department_id,
        e.is_active, e.archived_at, dept.code AS department_code
      FROM employees e LEFT JOIN departments dept ON dept.id = e.department_id
      WHERE e.employee_id IN (${block.map(() => '?').join(',')})
    `).all(...block);
    for (const found of matches) destinationByCode.set(found.employee_id, found);
  }
  for (const person of pkg.data.employees) {
    const existing = destinationByCode.get(person.code);
    let status = 'create_if_approved';
    if (existing) {
      if (Number(existing.is_active) !== 1 || existing.archived_at) status = 'blocked_inactive';
      else if (norm(existing.first_name) !== norm(person.first_name)
        || norm(existing.last_name) !== norm(person.last_name)) status = 'identity_conflict';
      else if (norm(existing.department_code) !== norm(person.department_code)) status = 'department_conflict';
      else status = 'matched';
    }
    employees.push({ employee_code: person.code, status });
  }
  const personStatus = new Map(employees.map((e) => [e.employee_code, e.status]));

  // Bound a local-time comparison to the selected export range so a preview
  // does not scan unrelated years of attendance.
  const endExclusive = new Date(Date.parse(pkg.scope.to + 'T00:00:00Z') + 86400000)
    .toISOString().slice(0, 10) + ' 00:00:00';
  const candidateRows = db.prepare(`
    SELECT e.employee_id AS code, ar.check_time, ar.check_type, ar.is_overtime
    FROM attendance_records ar JOIN employees e ON ar.employee_id = e.id
    WHERE ar.check_time >= ? AND ar.check_time < ?
    LIMIT 100001
  `).all(pkg.scope.from + ' 00:00:00', endExclusive);
  if (candidateRows.length > 100000) {
    const error = new Error('Destination records for this range exceed the preview limit. Narrow your range.');
    error.statusCode = 400;
    throw error;
  }
  const semanticKeys = new Set(candidateRows.map((r) => recordKey(r.code, r)));

  const mappings = new Map();
  for (let cursor = 0; cursor < pkg.data.records.length; cursor += 500) {
    const block = pkg.data.records.slice(cursor, cursor + 500);
    if (!block.length) continue;
    const rows = db.prepare(`
      SELECT source_record_uid, source_payload_digest
      FROM records_transfer_items
      WHERE source_installation_id = ? AND source_record_uid IN (${block.map(() => '?').join(',')})
    `).all(sourceId, ...block.map((r) => r.uid));
    for (const row of rows) mappings.set(row.source_record_uid, row.source_payload_digest);
  }

  const records = pkg.data.records.map((record) => {
    const status = personStatus.get(record.employee_code);
    const knownDigest = mappings.get(record.uid);
    let disposition;
    if (knownDigest) disposition = knownDigest === digest(record) ? 'already_imported' : 'origin_payload_conflict';
    else if (status && !['matched', 'create_if_approved'].includes(status)) disposition = 'employee_conflict';
    else if (semanticKeys.has(recordKey(record.employee_code, record))) disposition = 'semantic_duplicate';
    else disposition = 'add_if_approved';
    return { uid: record.uid, employee_code: record.employee_code, disposition };
  });
  const summary = Object.fromEntries(['add_if_approved', 'already_imported', 'origin_payload_conflict',
    'employee_conflict', 'semantic_duplicate'].map((status) => [status, records.filter((r) => r.disposition === status).length]));
  const destinationTimezone = db.prepare("SELECT setting_value FROM system_settings WHERE setting_key = 'timezone'").get()?.setting_value || 'Asia/Kathmandu';
  const warnings = [];
  if (pkg.source.timezone !== destinationTimezone) warnings.push('Timezone differs; imported timestamps require explicit review.');
  if (pkg.data.tombstones.length) warnings.push('Source deletions are shown for review only; never applied to the destination.');
  if (pkg.data.day_status.length || pkg.data.slot_selections.length) {
    warnings.push('Day-status and slot conflicts require review; existing destination corrections will not be overwritten.');
  }
  if (sourceStatus !== 'trusted') warnings.push('Source is not trusted for automatic import; signature validity alone does not grant permission.');
  const previewToken = digest({
    package_digest: packageDigest, source_status: sourceStatus,
    package_status: packageStatus, employees, records,
    timezone: destinationTimezone, warnings,
  });
  return {
    preview_token: previewToken,
    verified, source_status: sourceStatus, package_status: packageStatus,
    import_allowed: false, // Phase 13.4 must implement approval, backup, transaction and conflict gates first.
    source: { installation_id: sourceId, fingerprint: pkg.source.fingerprint, name: pkg.source.name },
    scope: pkg.scope,
    employees,
    records,
    summary,
    day_status_count: pkg.data.day_status.length,
    slot_selection_count: pkg.data.slot_selections.length,
    tombstone_count: pkg.data.tombstones.length,
    warnings,
  };
}

module.exports = { previewRecordsImport };
