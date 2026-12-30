const fs = require('node:fs');
const path = require('node:path');

class TunnelTokenStore {
  constructor({ filePath, protect, unprotect } = {}) {
    this.filePath = path.resolve(filePath || '');
    this.protect = protect;
    this.unprotect = unprotect;
  }
  hasToken() {
    return fs.existsSync(this.filePath);
  }
  save(token) {
    if (typeof this.protect !== 'function') throw new Error('Windows encryption is unavailable.');
    const cleaned = String(token || '').trim();
    // Cloudflare remote-managed tokens are base64url-like with no whitespace.
    if (!/^[A-Za-z0-9_+=/.\-]{64,8192}$/.test(cleaned)) {
      throw new Error('Enter the complete Cloudflare Tunnel token, not an installation command.');
    }
    const protectedBytes = this.protect(cleaned);
    if (!protectedBytes || !Buffer.isBuffer(protectedBytes)) throw new Error('Could not protect Cloudflare token.');
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const temporary = this.filePath + '.tmp';
    try {
      fs.writeFileSync(temporary, JSON.stringify({
        version: 1, encrypted: protectedBytes.toString('base64'),
      }), { encoding: 'utf8', mode: 0o600 });
      fs.chmodSync(temporary, 0o600);
      fs.renameSync(temporary, this.filePath);
    } finally {
      if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    }
  }
  read() {
    if (!this.hasToken()) return '';
    if (typeof this.unprotect !== 'function') throw new Error('Windows decryption is unavailable.');
    const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
    if (raw?.version !== 1 || typeof raw.encrypted !== 'string') {
      throw new Error('Invalid encrypted Cloudflare Tunnel token file.');
    }
    const value = this.unprotect(Buffer.from(raw.encrypted, 'base64'));
    if (!value || !/^[A-Za-z0-9_+=/.\-]{64,8192}$/.test(value)) {
      throw new Error('Could not recover stored Cloudflare Tunnel token.');
    }
    return value;
  }
  clear() {
    try { fs.unlinkSync(this.filePath); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
}

module.exports = { TunnelTokenStore };
