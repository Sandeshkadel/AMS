const fs = require('node:fs');
const path = require('node:path');
const { createPublicKey, generateKeyPairSync } = require('node:crypto');
const { getDb, getDatabasePath } = require('../config/database');
const { fingerprintOf } = require('./recordsTransferEnvelope');

function keyLocation() {
  // Key lives beside the installation database, outside application bundles.
  // It is never sent to a browser and never stored in AMS SQLite tables.
  return path.join(path.dirname(getDatabasePath()), '.ams-records-signing-key.pem');
}

function signingIdentity() {
  const row = getDb().prepare('SELECT * FROM records_transfer_installation LIMIT 1').get();
  if (!row) throw new Error('Records installation identity is missing. Run migrations first.');
  const file = keyLocation();
  let pem;
  if (fs.existsSync(file)) {
    pem = fs.readFileSync(file, 'utf8');
  } else {
    if (row.signing_public_key) {
      // Restored/copied database without its signing key: never impersonate
      // the former installation by silently generating a replacement key.
      throw new Error('Records signing key is missing; manual recovery is required.');
    }
    const pair = generateKeyPairSync('ed25519');
    pem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    try {
      fs.writeFileSync(file, pem, { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      pem = fs.readFileSync(file, 'utf8');
    }
  }
  const publicKey = createPublicKey(pem).export({ type: 'spki', format: 'pem' }).toString();
  const fingerprint = fingerprintOf(publicKey);
  if (row.signing_public_key && (row.signing_public_key !== publicKey || row.signing_fingerprint !== fingerprint)) {
    throw new Error('Records signing identity mismatch. Export disabled until recovery.');
  }
  if (!row.signing_public_key) {
    getDb().prepare('UPDATE records_transfer_installation SET signing_public_key = ?, signing_fingerprint = ? WHERE installation_id = ? AND signing_public_key IS NULL')
      .run(publicKey, fingerprint, row.installation_id);
  }
  return {
    installationId: row.installation_id,
    publicKey,
    fingerprint,
    privateKey: pem,
  };
}

module.exports = { signingIdentity, keyLocation };
