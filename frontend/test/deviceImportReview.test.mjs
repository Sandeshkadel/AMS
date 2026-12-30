import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)),
  '../src/pages/DeviceDataTransfer.jsx');

test('device package import requires explicit review rather than auto-selecting all users', () => {
  const source = fs.readFileSync(file, 'utf8');
  assert.match(source, /\/\/ No employees are selected automatically from an unverified device file/);
  assert.match(source, /setSelectedUserIds\(new Set\(\)\)/);
  assert.match(source, /Checksum valid — sender unverified/);
  assert.doesNotMatch(source, /File verified/);
});

test('import UI submits current preview, acknowledged source and manually approved existing employee links', () => {
  const source = fs.readFileSync(file, 'utf8');
  for (const field of [
    'preview_token: preview.preview_token',
    'confirmation_text: confirmationText',
    'acknowledge_unverified_source: acknowledgeSource',
    'approved_existing_links: previewUsers',
    "user.import_status === 'link_existing'",
    'toggleExistingApproval(user.device_user_id)',
    "confirmationText !== 'IMPORT DEVICE DATA'",
    'missingExistingApprovals',
  ]) assert.ok(source.includes(field), 'missing review control: ' + field);
});
