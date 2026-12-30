const crypto = require('node:crypto');

function refused(message) {
  const error = new Error(message);
  error.code = 'DEVICE_IMPORT_REVIEW_REQUIRED';
  error.statusCode = 409;
  throw error;
}

/**
 * A digest of the package *and* destination mapping preview. It is a stale
 * review guard, not proof that a device-data JSON file came from the office.
 */
function deviceImportPreviewToken(packageData, preview) {
  const users = preview.users.items.map((row) => ({
    device_user_id: row.device_user_id,
    source_name: row.name,
    status: row.import_status,
    employee_code: row.employee_code,
    employee_name: row.employee_name,
  })).sort((a, b) => a.device_user_id.localeCompare(b.device_user_id));
  return crypto.createHash('sha256').update(JSON.stringify({
    package_checksum: packageData.checksum.value,
    source_transfer_key: packageData.data.source.transfer_key,
    existing_source: preview.existing_source,
    users,
  })).digest('hex');
}

function assertDeviceImportReview(preview, options = {}) {
  if (options.confirmationText !== 'IMPORT DEVICE DATA' ||
      options.acknowledgeUnverifiedSource !== true ||
      typeof options.previewToken !== 'string' ||
      options.previewToken !== preview.preview_token) {
    refused('The source warning or import preview was not confirmed. Preview the file again before importing.');
  }
  const selectedIds = options.selectedDeviceUserIds;
  if (!Array.isArray(selectedIds) || !selectedIds.length ||
      selectedIds.some((id) => typeof id !== 'string' || !/^[1-9][0-9]*$/.test(id))) {
    refused('Explicitly select the device users to import.');
  }
  const selected = new Set(selectedIds);
  if (selected.size !== selectedIds.length) refused('Selected device users contain duplicates.');

  const byId = new Map(preview.users.items.map((item) => [item.device_user_id, item]));
  const requiredLinks = new Map();
  for (const id of selected) {
    const row = byId.get(id);
    if (!row || row.importable === false || row.import_status === 'conflict') {
      refused('A selected user is no longer eligible for import. Refresh the preview.');
    }
    if (row.import_status === 'link_existing') {
      requiredLinks.set(id, row.employee_code);
    }
  }

  // Explicit per-identity consent is mandatory for linking a device user to
  // a preexisting AMS employee. A matching employee code in JSON is not proof.
  const approvals = options.approvedExistingLinks;
  if (!Array.isArray(approvals) || approvals.length !== requiredLinks.size) {
    refused('Review and approve each link to an existing employee individually.');
  }
  const approved = new Set();
  for (const link of approvals) {
    if (!link || typeof link !== 'object' ||
        typeof link.device_user_id !== 'string' ||
        typeof link.employee_code !== 'string' ||
        approved.has(link.device_user_id) ||
        requiredLinks.get(link.device_user_id) !== link.employee_code) {
      refused('The approved employee links do not match the current preview.');
    }
    approved.add(link.device_user_id);
  }
  return true;
}

module.exports = { deviceImportPreviewToken, assertDeviceImportReview };
