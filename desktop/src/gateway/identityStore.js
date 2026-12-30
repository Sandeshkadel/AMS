const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

class InstallationIdentityStore {
  constructor({ filePath, protect, unprotect } = {}) {
    this.filePath = path.resolve(String(filePath || ''));
    this.protect = protect;
    this.unprotect = unprotect;
    this.cached = null;
  }

  _validateProtector() {
    if (typeof this.protect !== 'function' || typeof this.unprotect !== 'function') {
      throw new Error('Secure Desktop key storage is unavailable.');
    }
  }

  loadOrCreate() {
    if (this.cached) return this.cached;
    this._validateProtector();

    if (fs.existsSync(this.filePath)) {
      const stored = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      if (
        stored?.version !== 1 ||
        !/^inst_[A-Za-z0-9_-]{20,80}$/.test(String(stored.installation_id || '')) ||
        !String(stored.public_key_pem || '').includes('BEGIN PUBLIC KEY') ||
        !stored.private_key_protected
      ) {
        throw new Error('Desktop gateway identity file is invalid.');
      }
      this.cached = stored;
      return stored;
    }

    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });
    const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
    const protectedPrivate = this.protect(String(privateKeyPem));

    const identity = {
      version: 1,
      installation_id: 'inst_' + crypto.randomBytes(18).toString('base64url'),
      public_key_pem: String(publicKeyPem),
      private_key_protected: Buffer.from(protectedPrivate).toString('base64'),
      created_at: new Date().toISOString(),
    };

    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const temp = this.filePath + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(identity, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(temp, this.filePath);

    this.cached = identity;
    return identity;
  }

  publicIdentity() {
    const identity = this.loadOrCreate();
    return {
      installationId: identity.installation_id,
      publicKeyPem: identity.public_key_pem,
      createdAt: identity.created_at,
    };
  }

  privateKeyPem() {
    const identity = this.loadOrCreate();
    const encrypted = Buffer.from(identity.private_key_protected, 'base64');
    const value = this.unprotect(encrypted);
    if (!String(value || '').includes('BEGIN PRIVATE KEY')) {
      throw new Error('Unable to decrypt the Desktop gateway identity.');
    }
    return String(value);
  }
}

module.exports = { InstallationIdentityStore };
