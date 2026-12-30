const fs = require('node:fs');
const path = require('node:path');

const EMPTY = () => ({
  version: 1,
  gateways: {},
  clients: {},
  authorizations: {},
});

function isRecord(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function invalidStore(message, cause) {
  const error = new Error(message, cause ? { cause } : undefined);
  error.code = 'RELAY_STORE_INVALID';
  return error;
}

function validateIdentityBucket(bucket, label) {
  if (!isRecord(bucket)) throw invalidStore(`Relay store ${label} must be an object.`);
  for (const [id, identity] of Object.entries(bucket)) {
    if (!id || !isRecord(identity) || typeof identity.public_key_pem !== 'string' || !identity.public_key_pem.trim()) {
      throw invalidStore(`Relay store contains an invalid ${label} identity.`);
    }
  }
}

function validateState(value) {
  if (!isRecord(value) || value.version !== 1) {
    throw invalidStore('Relay store has an unsupported or invalid format.');
  }
  validateIdentityBucket(value.gateways, 'gateway');
  validateIdentityBucket(value.clients, 'client');
  if (!isRecord(value.authorizations)) {
    throw invalidStore('Relay store authorizations must be an object.');
  }
  for (const [gatewayId, clientIds] of Object.entries(value.authorizations)) {
    if (!gatewayId || !Array.isArray(clientIds) || clientIds.some((id) => typeof id !== 'string' || !id)) {
      throw invalidStore('Relay store contains an invalid authorization relationship.');
    }
    if (!Object.hasOwn(value.gateways, gatewayId)) {
      throw invalidStore('Relay store authorization references an unknown gateway identity.');
    }
    if (clientIds.some((clientId) => !Object.hasOwn(value.clients, clientId))) {
      throw invalidStore('Relay store authorization references an unknown client identity.');
    }
  }
  return {
    version: 1,
    gateways: value.gateways,
    clients: value.clients,
    authorizations: value.authorizations,
  };
}

class RelayStore {
  constructor(filePath) {
    this.filePath = path.resolve(String(filePath || ''));
    this.state = this._load();
  }

  _load() {
    if (!this.filePath || !fs.existsSync(this.filePath)) return EMPTY();
    let raw;
    try {
      raw = fs.readFileSync(this.filePath, 'utf8');
    } catch (cause) {
      const error = new Error(`Unable to read relay store at ${this.filePath}.`, { cause });
      error.code = 'RELAY_STORE_READ_FAILED';
      throw error;
    }
    try {
      return validateState(JSON.parse(raw));
    } catch (cause) {
      if (cause?.code === 'RELAY_STORE_INVALID') throw cause;
      throw invalidStore(`Relay store at ${this.filePath} is not valid JSON.`, cause);
    }
  }

  _save() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const temp = this.filePath + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(this.state, null, 2), {
      encoding: 'utf8', mode: 0o600,
    });
    // writeFileSync keeps permissions of a pre-existing .tmp file; never
    // let a leftover file make persisted pairing identities world-readable.
    fs.chmodSync(temp, 0o600);
    fs.renameSync(temp, this.filePath);
  }

  registerIdentity(role, id, publicKeyPem) {
    const bucket = role === 'gateway' ? this.state.gateways : this.state.clients;
    const existing = bucket[id];
    if (existing && existing.public_key_pem !== publicKeyPem) {
      const error = new Error('Identity public key does not match the registered key.');
      error.code = 'IDENTITY_KEY_MISMATCH';
      throw error;
    }
    if (!existing) {
      bucket[id] = {
        public_key_pem: publicKeyPem,
        created_at: new Date().toISOString(),
      };
      this._save();
    }
    return bucket[id];
  }

  publicKey(role, id) {
    const bucket = role === 'gateway' ? this.state.gateways : this.state.clients;
    return bucket[id]?.public_key_pem || null;
  }

  authorize(gatewayId, clientId) {
    if (!this.state.authorizations[gatewayId]) this.state.authorizations[gatewayId] = [];
    if (!this.state.authorizations[gatewayId].includes(clientId)) {
      this.state.authorizations[gatewayId].push(clientId);
      this._save();
    }
  }

  isAuthorized(gatewayId, clientId) {
    return (this.state.authorizations[gatewayId] || []).includes(clientId);
  }

  clientsForGateway(gatewayId) {
    return [...(this.state.authorizations[gatewayId] || [])];
  }

  revoke(gatewayId, clientId) {
    const current = this.state.authorizations[gatewayId] || [];
    const next = current.filter((value) => value !== clientId);
    if (next.length === current.length) return false;
    this.state.authorizations[gatewayId] = next;
    this._save();
    return true;
  }

  gatewaysForClient(clientId) {
    return Object.entries(this.state.authorizations)
      .filter(([, clients]) => clients.includes(clientId))
      .map(([gatewayId]) => gatewayId);
  }
}

module.exports = { RelayStore };
