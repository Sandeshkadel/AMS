const { getDb } = require('../config/database');
const { createRecordsExport } = require('../services/recordsDataExportService');
const { verifyEnvelope, MAX_PACKAGE_BYTES } = require('../services/recordsTransferEnvelope');
const { previewRecordsImport } = require('../services/recordsTransferPreviewService');
const { importVerifiedRecordsAndResync } = require('../services/recordsTransferImportService');
const { requireOperatorPassword } = require('../services/recordsTransferAccess');

function fail(res, error) {
  const status = Number(error.statusCode);
  // Never echo stack traces, SQL, signing-key paths, or package contents.
  const known = [400, 401, 403, 409, 413, 429].includes(status);
  return res.status(known ? status : 500)
    .json({ error: known ? error.message : 'Records transfer failed safely. No unauthorized changes were applied.' });
}

function unpack(body) {
  let value = body;
  if (Buffer.isBuffer(body) || typeof body === 'string') {
    if (Buffer.byteLength(body) > MAX_PACKAGE_BYTES + 131072) {
      throw Object.assign(new Error('Records transfer request exceeds size limit.'), { statusCode: 413 });
    }
    try { value = JSON.parse(String(body)); } catch (_) {
      throw Object.assign(new Error('Invalid Records transfer JSON.'), { statusCode: 400 });
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw Object.assign(new Error('Records transfer object required.'), { statusCode: 400 });
  }
  if (Buffer.byteLength(JSON.stringify(value)) > MAX_PACKAGE_BYTES + 131072) {
    throw Object.assign(new Error('Records transfer request exceeds size limit.'), { statusCode: 413 });
  }
  return value;
}

async function exportRecords(req, res) {
  try {
    const body = unpack(req.body);
    const pkg = createRecordsExport({
      from: body.from, to: body.to,
      employeeCodes: Array.isArray(body.employeeCodes) ? body.employeeCodes : [],
    });
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ package: pkg });
  } catch (error) { return fail(res, error); }
}

async function preview(req, res) {
  try {
    const pkg = unpack(req.body);
    const result = previewRecordsImport(pkg);
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ preview: result });
  } catch (error) { return fail(res, error); }
}

async function trustSource(req, res) {
  try {
    const input = unpack(req.body);
    if (input.confirmationText !== 'TRUST SOURCE') {
      return res.status(400).json({ error: 'Type TRUST SOURCE to approve this signing identity.' });
    }
    const pkg = unpack(input.package);
    verifyEnvelope(pkg);
    if (input.confirmedFingerprint !== pkg.source.fingerprint) {
      return res.status(409).json({ error: 'Fingerprint confirmation does not match the signed source.' });
    }
    const inspection = previewRecordsImport(pkg);
    if (inspection.source_status === 'same_installation' ||
      ['source_key_changed', 'blocked_source'].includes(inspection.source_status)) {
      return res.status(409).json({ error: 'This source cannot be trusted automatically; resolve its identity first.' });
    }
    const actor = await requireOperatorPassword(req, input.password);
    const source = pkg.source;
    const db = getDb();
    db.exec('BEGIN');
    try {
      const existing = db.prepare('SELECT * FROM records_transfer_trusted_sources WHERE source_installation_id = ?')
        .get(source.installation_id);
      if (existing && (existing.signing_public_key !== source.public_key ||
        existing.signing_fingerprint !== source.fingerprint || existing.trust_status === 'blocked')) {
        throw Object.assign(new Error('The source key or trust status changed.'), { statusCode: 409 });
      }
      if (!existing) {
        db.prepare(`INSERT INTO records_transfer_trusted_sources
          (source_installation_id, signing_public_key, signing_fingerprint, source_name, trust_status)
          VALUES (?, ?, ?, ?, 'trusted')`).run(source.installation_id,
          source.public_key, source.fingerprint, source.name);
      } else if (existing.trust_status === 'pending') {
        db.prepare(`UPDATE records_transfer_trusted_sources SET trust_status = 'trusted'
          WHERE source_installation_id = ? AND signing_public_key = ? AND trust_status = 'pending'`)
          .run(source.installation_id, source.public_key);
      }
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch (_) {}
      throw error;
    }
    return res.json({ trusted: true, source: source.name,
      fingerprint: source.fingerprint, approved_by: actor.username });
  } catch (error) { return fail(res, error); }
}

async function importRecords(req, res) {
  try {
    const input = unpack(req.body);
    const pkg = unpack(input.package);
    const options = input.options;
    if (!options || typeof options !== 'object' || Array.isArray(options) ||
      options.confirmationText !== 'IMPORT RECORDS') {
      return res.status(400).json({ error: 'Type IMPORT RECORDS after reviewing the preview.' });
    }
    // Never accept an actor identity supplied in the request body.
    const actor = await requireOperatorPassword(req, options.password);
    const result = await importVerifiedRecordsAndResync(pkg, {
      actor, reason: options.reason,
      previewToken: options.previewToken, confirmedFingerprint: options.confirmedFingerprint,
      approvedNewEmployeeCodes: options.approvedNewEmployeeCodes,
      acceptWarnings: options.acceptWarnings === true,
    });
    return res.json({ result: {
      ...result, date_range: { from: pkg.scope.from, to: pkg.scope.to },
    } });
  } catch (error) { return fail(res, error); }
}

function listImports(_req, res) {
  try {
    const rows = getDb().prepare(`SELECT package_id, source_installation_id, imported_records,
      skipped_records, blocked_records, destination_actor_username, import_reason, created_at
      FROM records_transfer_packages ORDER BY id DESC LIMIT 30`).all();
    return res.json({ imports: rows });
  } catch (error) { return fail(res, error); }
}

module.exports = { exportRecords, preview, trustSource, importRecords, listImports };
