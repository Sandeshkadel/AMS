const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_CONFIG = Object.freeze({
  gateway_enabled: false,
  relay_url: '',
  cloud_relay_enabled: false,
  cloud_relay_url: '',
});

function sanitizeRelayUrl(value) {
  const url = String(value || '').trim();
  if (!url) return '';
  if (/^wss:\/\//i.test(url)) return url;
  if (/^ws:\/\/(localhost|127\.0\.0\.1)(?::\d+)?(?:\/.*)?$/i.test(url)) return url;
  throw new Error('Relay URL must use wss://. Plain ws:// is allowed only for localhost development.');
}

class GatewayConfigStore {
  constructor(filePath) {
    this.filePath = path.resolve(String(filePath || ''));
  }

  read() {
    if (!fs.existsSync(this.filePath)) return { ...DEFAULT_CONFIG };
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      return {
        gateway_enabled: raw.gateway_enabled === true,
        relay_url: sanitizeRelayUrl(raw.relay_url || ''),
        cloud_relay_enabled: raw.cloud_relay_enabled === true,
        cloud_relay_url: sanitizeRelayUrl(raw.cloud_relay_url || ''),
      };
    } catch (_) {
      return { ...DEFAULT_CONFIG };
    }
  }

  write(patch = {}) {
    const current = this.read();
    const next = {
      gateway_enabled:
        patch.gateway_enabled === undefined ? current.gateway_enabled : patch.gateway_enabled === true,
      relay_url:
        patch.relay_url === undefined ? current.relay_url : sanitizeRelayUrl(patch.relay_url),
      cloud_relay_enabled:
        patch.cloud_relay_enabled === undefined
          ? current.cloud_relay_enabled
          : patch.cloud_relay_enabled === true,
      cloud_relay_url:
        patch.cloud_relay_url === undefined
          ? current.cloud_relay_url
          : sanitizeRelayUrl(patch.cloud_relay_url),
    };
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const temp = this.filePath + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(next, null, 2), 'utf8');
    fs.renameSync(temp, this.filePath);
    return next;
  }
}

module.exports = { GatewayConfigStore, sanitizeRelayUrl };
