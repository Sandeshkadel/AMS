const fs = require('node:fs');
const path = require('node:path');

function trustError(code, message) {
  return Object.assign(new Error(message), { code });
}

function normalizeFingerprint(value) {
  return String(value || '').replace(/[^a-fA-F0-9]/g, '').toUpperCase();
}

class GatewayTrustStore {
  constructor(filePath, protocol) {
    if (typeof protocol?.publicKeyFingerprint !== 'function') {
      throw new Error('The shared gateway protocol is required for trusted office identities.');
    }
    this.protocol = protocol;
    this.filePath = path.resolve(String(filePath || ''));
    this.data = null;
  }

  _load() {
    if (this.data) return this.data;
    if (!fs.existsSync(this.filePath)) {
      this.data = { version: 1, offices: {} };
      return this.data;
    }
    const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
    if (parsed?.version !== 1 || !parsed.offices || Array.isArray(parsed.offices)
      || typeof parsed.offices !== 'object') {
      throw trustError('OFFICE_TRUST_STORE_INVALID', 'Trusted office key storage is invalid.');
    }
    for (const [gatewayId, item] of Object.entries(parsed.offices)) {
      if (!/^inst_[A-Za-z0-9_-]{20,80}$/.test(gatewayId)
        || item?.fingerprint !== this.protocol.publicKeyFingerprint(item.publicKeyPem)
        || !/^[A-F0-9]{64}$/.test(item.fingerprint)) {
        throw trustError('OFFICE_TRUST_STORE_INVALID', 'Trusted office key storage is invalid.');
      }
    }
    this.data = parsed;
    return parsed;
  }

  get(gatewayId) {
    return this._load().offices[String(gatewayId || '')] || null;
  }

  pin(gatewayId, candidatePem, officeFingerprint) {
    const gateway = String(gatewayId || '');
    if (!/^inst_[A-Za-z0-9_-]{20,80}$/.test(gateway)) {
      throw trustError('INVALID_OFFICE_ID', 'Invalid office gateway identity.');
    }
    const actual = this.protocol.publicKeyFingerprint(candidatePem);
    const expected = normalizeFingerprint(officeFingerprint);
    if (!/^[A-F0-9]{64}$/.test(expected) || expected !== actual) {
      throw trustError('OFFICE_FINGERPRINT_MISMATCH',
        'Office fingerprint does not match. Check the key directly on the office Desktop.');
    }
    const data = this._load();
    const current = data.offices[gateway];
    if (current) {
      if (current.fingerprint !== actual) {
        throw trustError('OFFICE_KEY_CHANGED',
          'This office key changed. Do not continue until the office identity is reverified.');
      }
      return current;
    }
    const office = { publicKeyPem: String(candidatePem), fingerprint: actual };
    const updated = {
      version: 1, offices: { ...data.offices, [gateway]: office },
    };
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const temp = this.filePath + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(updated, null, 2), { mode: 0o600 });
    try {
      fs.renameSync(temp, this.filePath);
    } catch (error) {
      try { fs.rmSync(temp, { force: true }); } catch (_) {}
      throw error;
    }
    this.data = updated;
    return office;
  }
}

module.exports = { GatewayTrustStore, normalizeFingerprint };
