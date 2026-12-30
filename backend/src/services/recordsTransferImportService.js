const { getDb } = require('../config/database');
const { digest } = require('./recordsTransferEnvelope');
const { previewRecordsImport } = require('./recordsTransferPreviewService');
const { createPreImportSnapshot, verifySnapshot } = require('./recordsTransferBackup');
const { appendEvent } = require('../repositories/attendanceChangeRepository');
const { resyncPunchedEmployees } = require('./sandwichSync');

function block(message) {
  const error = new Error(message);
  error.statusCode = 409;
  throw error;
}
function assertActor(actor) {
  if (!actor || !Number.isSafeInteger(actor.userId) || actor.userId < 1
    || typeof actor.username !== 'string' || !actor.username.trim() || actor.username.length > 100) {
    block('An authenticated destination operator is required.');
  }
  return { userId: actor.userId, username: actor.username, sessionId: actor.sessionId ?? null };
}
function sameStrings(first, second) {
  return first.length === second.length && first.every((value, index) => value === second[index]);
}
function validateConfirmation(preview, pkg, confirmation = {}) {
  if (preview.source_status !== 'trusted' || preview.package_status !== 'new') {
    block('Only a new package from an explicitly trusted source can be imported.');
  }
  if (confirmation.previewToken !== preview.preview_token ||
    confirmation.confirmedFingerprint !== pkg.source.fingerprint) {
    block('Preview or source fingerprint changed; inspect the package and confirm again.');
  }
  if (preview.warnings.length && confirmation.acceptWarnings !== true) {
    block('Review and explicitly accept the preview warnings before importing.');
  }
  if (preview.records.some(({ disposition }) =>
    disposition === 'origin_payload_conflict' || disposition === 'employee_conflict')) {
    block('Attendance conflicts require separate review and must not be overwritten.');
  }
  if (preview.employees.some(({ status }) => !['matched', 'create_if_approved'].includes(status))) {
    block('Employee identity/department conflicts require separate review.');
  }
  const missing = preview.employees.filter(({ status }) => status === 'create_if_approved')
    .map(({ employee_code }) => employee_code).sort();
  if (!Array.isArray(confirmation.approvedNewEmployeeCodes)
    || confirmation.approvedNewEmployeeCodes.some((code) => typeof code !== 'string')
    || !sameStrings([...new Set(confirmation.approvedNewEmployeeCodes)].sort(), missing)) {
    block('Approve every new employee in this selected package explicitly, or re-export fewer employees.');
  }
}

function sourceEventUid(sourceId, eventId) {
  if (typeof eventId !== 'string' || !eventId || eventId.length > 160) {
    block('Source change event has an invalid origin ID.');
  }
  return digest({ source_installation_id: sourceId, event_id: eventId });
}
function validateEventForImport(event, codes) {
  if (!codes.has(event.employee_code)) block('Change event references an unknown employee.');
  if (!['attendance_record', 'day_status', 'slot_selection'].includes(event.entity_type)) block('Invalid source change event type.');
  if (typeof event.action !== 'string' || !/^[a-z][a-z_]{0,49}$/.test(event.action)) block('Invalid source change event action.');
  if (typeof event.reason !== 'string' || !event.reason.trim() || event.reason.length > 500) block('Invalid source change event reason.');
  if (event.actor != null && (typeof event.actor !== 'string' || event.actor.length > 100)) block('Invalid source change actor.');
  if (typeof event.created_at !== 'string' || event.created_at.length > 50) block('Invalid source change timestamp.');
  for (const snapshot of [event.before, event.after]) {
    if (snapshot == null) continue;
    if (typeof snapshot !== 'object' || Array.isArray(snapshot) || JSON.stringify(snapshot).length > 8000) {
      block('Invalid source change snapshot.');
    }
  }
}

function importVerifiedRecords(pkg, {
  actor, reason, previewToken, confirmedFingerprint,
  approvedNewEmployeeCodes, acceptWarnings = false,
  injectFailureAfter = null,
} = {}) {
  const destinationActor = assertActor(actor);
  if (typeof reason !== 'string' || reason.trim().length < 5 || reason.trim().length > 500) {
    block('An import reason of 5-500 characters is required.');
  }

  const preview = previewRecordsImport(pkg); // verifies checksum/signature; writes nothing
  // Exact package replay is a no-op. A package ID reused with different signed
  // bytes stays blocked by package_id_conflict.
  if (preview.source_status === 'trusted' &&
      preview.package_status === 'already_imported' &&
      confirmedFingerprint === pkg.source.fingerprint) {
    return { committed: false, already_imported: true, inserted: 0,
      semantic_duplicates: 0, employees_created: 0, backup_verified: null,
      affected_punches: [] };
  }
  validateConfirmation(preview, pkg, { previewToken, confirmedFingerprint, approvedNewEmployeeCodes, acceptWarnings });

  // A selected source cannot impersonate a different installation or replace a
  // known signing key, even if it signs its modified manifest successfully.
  const db = getDb();
  const trusted = db.prepare('SELECT * FROM records_transfer_trusted_sources WHERE source_installation_id = ?')
    .get(pkg.source.installation_id);
  if (!trusted || trusted.trust_status !== 'trusted' ||
      trusted.signing_public_key !== pkg.source.public_key ||
      trusted.signing_fingerprint !== pkg.source.fingerprint) {
    block('Source trust was revoked or changed.');
  }

  const employeeCodes = new Set(pkg.data.employees.map(({ code }) => code));
  for (const event of pkg.data.events) validateEventForImport(event, employeeCodes);
  for (const entry of pkg.data.day_status) {
    if (!employeeCodes.has(entry.employee_code) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(entry.date) ||
      entry.date < pkg.scope.from || entry.date > pkg.scope.to ||
      !['present','absent','half_day','official_duty','work_from_home','training','business_trip','leave'].includes(entry.status)) {
      block('Invalid imported day-status correction.');
    }
  }
  for (const entry of pkg.data.slot_selections) {
    if (!employeeCodes.has(entry.employee_code) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(entry.date) ||
      entry.date < pkg.scope.from || entry.date > pkg.scope.to) {
      block('Invalid imported formatted-slot correction.');
    }
  }

  // Backup is required before any database mutation. No snapshot means no import.
  const snapshot = createPreImportSnapshot();
  if (!verifySnapshot(snapshot)) block('Pre-import backup verification failed. Import cancelled.');

  let inserted = 0;
  let semanticDuplicates = 0;
  let alreadyKnown = 0;
  let newEmployees = 0;
  let addedDayStatuses = 0;
  let addedSlotSelections = 0;
  let addedProvenance = 0;
  let skippedCorrections = 0;
  const insertedPunches = [];
  const sourceToDestination = new Map();
  const employeeIds = new Map();

  db.exec('BEGIN');
  try {
    // Recompute within the same synchronous operation. The preview token
    // detects earlier source/destination conflicts and stale user decisions.
    const currentPreview = previewRecordsImport(pkg);
    if (currentPreview.preview_token !== previewToken) block('Destination changed after preview; retry.');
    validateConfirmation(currentPreview, pkg, {
      previewToken, confirmedFingerprint, approvedNewEmployeeCodes, acceptWarnings,
    });

    const departments = new Map();
    for (const dep of pkg.data.departments) {
      if (typeof dep.code !== 'string' || !dep.code || dep.code.length > 100 ||
        typeof dep.name !== 'string' || !dep.name.trim() || dep.name.length > 200) {
        block('Invalid department in package.');
      }
      const current = db.prepare('SELECT id, name FROM departments WHERE code = ?').get(dep.code);
      if (current && current.name.trim().toLowerCase() !== dep.name.trim().toLowerCase()) {
        block('Department code conflict. Import cannot rename an existing department.');
      }
      const id = current?.id || db.prepare('INSERT INTO departments (code, name) VALUES (?, ?)')
        .run(dep.code, dep.name).lastInsertRowid;
      departments.set(dep.code, id);
    }

    for (const employee of pkg.data.employees) {
      const current = db.prepare('SELECT id FROM employees WHERE employee_id = ?').get(employee.code);
      if (current) {
        employeeIds.set(employee.code, current.id);
        continue;
      }
      if (employee.department_code && !departments.has(employee.department_code)) {
        block('Missing source department; cannot create employee.');
      }
      if (typeof employee.first_name !== 'string' || !employee.first_name.trim() ||
        typeof employee.last_name !== 'string' || !employee.last_name.trim()) {
        block('Employee names are required for an approved import.');
      }
      const result = db.prepare(`
        INSERT INTO employees (employee_id, first_name, last_name, department_id,
          hire_date, shift_start, shift_end, is_active)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(employee.code, employee.first_name, employee.last_name,
        employee.department_code ? departments.get(employee.department_code) : null,
        employee.hire_date || null, employee.shift_start || null, employee.shift_end || null,
        employee.is_active === 1 ? 1 : 0);
      employeeIds.set(employee.code, result.lastInsertRowid);
      newEmployees++;
    }

    const dispositions = new Map(currentPreview.records.map((r) => [r.uid, r.disposition]));
    for (const rec of pkg.data.records) {
      const employeeId = employeeIds.get(rec.employee_code);
      const disposition = dispositions.get(rec.uid);
      const previous = db.prepare(`
        SELECT destination_record_id, source_payload_digest
        FROM records_transfer_items WHERE source_installation_id = ? AND source_record_uid = ?
      `).get(pkg.source.installation_id, rec.uid);
      if (previous) {
        if (previous.source_payload_digest !== digest(rec)) block('Previously imported record changed.');
        if (!previous.destination_record_id) block('Existing origin mapping is incomplete.');
        sourceToDestination.set(rec.uid, previous.destination_record_id);
        alreadyKnown++;
        continue;
      }
      let targetId;
      if (disposition === 'semantic_duplicate') {
        const existing = db.prepare(`
          SELECT id FROM attendance_records
          WHERE employee_id = ? AND check_time = ? AND check_type = ? AND is_overtime = ?
          ORDER BY id LIMIT 1
        `).get(employeeId, rec.check_time, rec.check_type, rec.is_overtime);
        if (!existing) block('Semantic duplicate disappeared; preview again.');
        targetId = existing.id;
        semanticDuplicates++;
      } else if (disposition === 'add_if_approved') {
        if (typeof rec.notes !== 'string' && rec.notes != null) block('Invalid imported punch note.');
        if (rec.notes?.length > 2000) block('Imported punch note is too long.');
        targetId = db.prepare(`
          INSERT INTO attendance_records (employee_id, check_time, check_type,
            is_overtime, source, notes, record_uid)
          VALUES (?, ?, ?, ?, 'import', ?, ?)
        `).run(employeeId, rec.check_time, rec.check_type, rec.is_overtime,
          rec.notes || null, rec.uid).lastInsertRowid;
        inserted++;
        const persisted = db.prepare('SELECT * FROM attendance_records WHERE id = ?').get(targetId);
        appendEvent({
          entityType: 'attendance_record', entityKey: `record:${targetId}`,
          employeeId, recordId: targetId, action: 'import',
          reason: reason.trim(), after: persisted,
          metadata: { source: 'ams-records', packageId: pkg.package_id, sourceRecordUid: rec.uid },
          actor: destinationActor, sourceInstanceId: pkg.source.installation_id,
        });
        insertedPunches.push({ employee_id: employeeId, check_time: rec.check_time });
      } else block('Blocked record classification during import.');
      sourceToDestination.set(rec.uid, targetId);
      db.prepare(`
        INSERT INTO records_transfer_items
          (source_installation_id, source_record_uid, source_payload_digest,
            destination_record_id, import_package_id, disposition)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(pkg.source.installation_id, rec.uid, digest(rec), targetId,
        pkg.package_id, disposition === 'semantic_duplicate' ? 'semantic_duplicate' : 'inserted');

      // Failure-injection belongs to tests only and occurs *after* a write.
      if (process.env.NODE_ENV === 'test' && injectFailureAfter === inserted + semanticDuplicates) {
        throw new Error('Injected mid-import failure for atomic rollback test.');
      }
    }

    for (const row of pkg.data.day_status) {
      const employeeId = employeeIds.get(row.employee_code);
      const existing = db.prepare('SELECT id FROM attendance_day_status WHERE employee_id = ? AND date = ?').get(employeeId, row.date);
      if (existing) { skippedCorrections++; continue; }
      db.prepare('INSERT INTO attendance_day_status (employee_id, date, status, note) VALUES (?, ?, ?, ?)')
        .run(employeeId, row.date, row.status, row.note || null);
      const after = db.prepare('SELECT * FROM attendance_day_status WHERE employee_id = ? AND date = ?').get(employeeId, row.date);
      appendEvent({
        entityType: 'day_status', entityKey: `day:${employeeId}:${row.date}`,
        employeeId, action: 'import', reason: reason.trim(), after,
        metadata: { source: 'ams-records', packageId: pkg.package_id },
        actor: destinationActor, sourceInstanceId: pkg.source.installation_id,
      });
      addedDayStatuses++;
      insertedPunches.push({ employee_id: employeeId, check_time: row.date + ' 00:00:00' });
    }

    for (const row of pkg.data.slot_selections) {
      const employeeId = employeeIds.get(row.employee_code);
      const existing = db.prepare('SELECT id FROM attendance_slot_selections WHERE employee_id = ? AND date = ?').get(employeeId, row.date);
      if (existing) { skippedCorrections++; continue; }
      const resolve = (value) => {
        if (value == null) return -1;
        if (value === 0) return 0;
        if (!sourceToDestination.has(value)) block('Slot cannot be resolved to an imported or duplicate punch.');
        return sourceToDestination.get(value);
      };
      const slotIds = ['check_in', 'out1', 'in2', 'out2'].map((field) => resolve(row[field]));
      db.prepare(`
        INSERT INTO attendance_slot_selections
          (employee_id, date, check_in_record_id, out1_record_id, in2_record_id, out2_record_id)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(employeeId, row.date, ...slotIds);
      const after = db.prepare('SELECT * FROM attendance_slot_selections WHERE employee_id = ? AND date = ?')
        .get(employeeId, row.date);
      appendEvent({
        entityType: 'slot_selection', entityKey: `slot:${employeeId}:${row.date}`,
        employeeId, action: 'import', reason: reason.trim(), after,
        metadata: { source: 'ams-records', packageId: pkg.package_id },
        actor: destinationActor, sourceInstanceId: pkg.source.installation_id,
      });
      addedSlotSelections++;
    }

    // Source history is provenance, never an impersonated destination action.
    // Tombstones are informational only: no destination DELETE is performed.
    for (const entry of pkg.data.events) {
      const eventId = sourceEventUid(pkg.source.installation_id, entry.uid);
      const already = db.prepare('SELECT id FROM attendance_change_events WHERE event_uid = ?').get(eventId);
      if (already) continue;
      const employeeId = employeeIds.get(entry.employee_code);
      appendEvent({
        eventUid: eventId, entityType: entry.entity_type,
        entityKey: `source:${eventId}`, employeeId, action: 'source_change',
        reason: entry.reason, before: entry.before || null, after: entry.after || null,
        metadata: {
          source: 'ams-records-provenance', packageId: pkg.package_id,
          sourceAction: entry.action, sourceActor: entry.actor, sourceCreatedAt: entry.created_at,
        },
        actor: destinationActor, sourceInstanceId: pkg.source.installation_id,
        sourceEventUid: entry.uid,
      });
      addedProvenance++;
    }

    db.prepare(`
      INSERT INTO records_transfer_packages
        (package_id, source_installation_id, package_digest,
          destination_actor_user_id, destination_actor_username,
          import_reason, imported_records, skipped_records, blocked_records)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)
    `).run(pkg.package_id, pkg.source.installation_id, digest(pkg),
      destinationActor.userId, destinationActor.username, reason.trim(),
      inserted, semanticDuplicates + alreadyKnown);

    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch (_) {}
    throw error;
  }

  // Derived summaries can be refreshed only after a successful data commit.
  // Failure here does not undo imported punches or misreport the merge itself.
  return {
    committed: true, inserted, semantic_duplicates: semanticDuplicates,
    already_known: alreadyKnown, employees_created: newEmployees,
    day_status_created: addedDayStatuses, slot_selections_created: addedSlotSelections,
    source_events_copied: addedProvenance, existing_corrections_preserved: skippedCorrections,
    backup_verified: true,
    affected_punches: insertedPunches,
  };
}

async function importVerifiedRecordsAndResync(pkg, options) {
  const result = importVerifiedRecords(pkg, options);
  try {
    result.summary_employees_refreshed = await resyncPunchedEmployees(result.affected_punches);
  } catch (error) {
    result.summary_warning = 'Attendance imported, but recalculating derived summaries failed. Retry refresh.';
  }
  delete result.affected_punches; // internal IDs never returned to a browser
  return result;
}

module.exports = { importVerifiedRecords, importVerifiedRecordsAndResync };
