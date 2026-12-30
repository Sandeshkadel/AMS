const { EventEmitter } = require('node:events');
const { spawn } = require('node:child_process');
const https = require('node:https');

function publicTunnelUrl(value) {
  let url;
  try { url = new URL(String(value || '').trim()); } catch {
    throw new Error('Enter the public Cloudflare hostname as a wss:// URL.');
  }
  if (url.protocol !== 'wss:' || !url.hostname || url.username || url.password
    || url.search || url.hash || url.pathname !== '/' || url.port
    || !url.hostname.includes('.') || url.hostname === 'localhost'
    || url.hostname.endsWith('.localhost') || url.hostname.endsWith('.local')
    || /^\d+\.\d+\.\d+\.\d+$/.test(url.hostname)) {
    throw new Error('Use a valid public wss:// hostname without paths, credentials or ports.');
  }
  return 'wss://' + url.hostname;
}

function probeHealth(url, timeoutMs = 4000) {
  return new Promise((resolve) => {
    const uri = publicTunnelUrl(url).replace(/^wss:/, 'https:') + '/health';
    const req = https.get(uri, { timeout: timeoutMs }, (response) => {
      let body = '';
      response.on('data', (chunk) => { body = (body + chunk.toString()).slice(0, 512); });
      response.on('end', () => {
        try {
          const data = JSON.parse(body);
          resolve(response.statusCode === 200 && data.status === 'ok'
            && data.service === 'ams-device-relay');
        } catch { resolve(false); }
      });
      response.on('error', () => resolve(false));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(false));
  });
}

class CloudflareTunnelManager extends EventEmitter {
  constructor({ spawnImpl = spawn, probeImpl = probeHealth, binary = 'cloudflared',
    logger = console } = {}) {
    super();
    this.spawnImpl = spawnImpl;
    this.probeImpl = probeImpl;
    this.binary = binary;
    this.logger = logger;
    this.child = null;
    this.state = 'stopped';
    this.error = null;
    this.publicUrl = '';
    this.lastCheckedAt = null;
    this.poll = null;
  }
  getStatus() {
    return {
      state: this.state, running: this.state === 'connected',
      public_url: this.publicUrl, error: this.error,
      last_checked_at: this.lastCheckedAt,
    };
  }
  _state(state, error = null) {
    this.state = state;
    this.error = error;
    this.emit('status', this.getStatus());
  }
  async start({ token, publicUrl } = {}) {
    if (this.child) throw new Error('Cloudflare tunnel is already running.');
    const url = publicTunnelUrl(publicUrl);
    const secret = String(token || '').trim();
    if (!/^[A-Za-z0-9_+=/.\-]{64,8192}$/.test(secret)) {
      throw new Error('A valid Cloudflare Tunnel token is required.');
    }
    this.publicUrl = url;
    this._state('connecting');
    let child;
    try {
      child = this.spawnImpl(this.binary, ['tunnel', '--no-autoupdate', 'run'], {
        windowsHide: true, shell: false,
        // Never place this credential in argv, logs, renderer state, or config JSON.
        env: { ...process.env, TUNNEL_TOKEN: secret },
        stdio: ['ignore', 'ignore', 'ignore'],
      });
      this.child = child;
      child.on('error', (error) => {
        if (this.child !== child) return;
        this.child = null;
        this._stopPoll();
        this._state('error', error.code === 'ENOENT'
          ? 'cloudflared is not installed or not available in PATH.'
          : 'Cloudflare Tunnel process could not start.');
      });
      child.on('exit', (code) => {
        if (this.child !== child) return;
        this.child = null;
        this._stopPoll();
        this._state('error', `Cloudflare Tunnel stopped unexpectedly (exit ${code ?? 'unknown'}).`);
      });
      // A process existing is not proof the Cloudflare hostname works.
      // Test the public route until it reports the AMS local relay.
      await this.check();
      if (!this.child || this.state === 'error') {
        throw new Error(this.error || 'Cloudflare Tunnel could not be started.');
      }
      if (this.child) {
        this.poll = setInterval(() => this.check().catch(() => {}), 10000);
        this.poll.unref?.();
      }
      return this.getStatus();
    } catch (error) {
      this._stopPoll();
      if (child && this.child === child) {
        this.child = null;
        child.kill();
      }
      this._state('error', error.message || 'Could not launch Cloudflare Tunnel.');
      throw error;
    }
  }
  _stopPoll() {
    if (this.poll) clearInterval(this.poll);
    this.poll = null;
  }
  async check() {
    if (!this.child) return this.getStatus();
    const checkedUrl = this.publicUrl;
    const healthy = await this.probeImpl(checkedUrl).catch(() => false);
    if (!this.child || checkedUrl !== this.publicUrl) return this.getStatus();
    this.lastCheckedAt = new Date().toISOString();
    this._state(healthy ? 'connected' : 'connecting',
      healthy ? null : 'Waiting for the Cloudflare public route. Verify hostname and origin http://127.0.0.1:8787.');
    return this.getStatus();
  }
  async stop() {
    this._stopPoll();
    const child = this.child;
    this.child = null;
    this.publicUrl = '';
    if (child) child.kill();
    this._state('stopped');
    return this.getStatus();
  }
}

module.exports = { CloudflareTunnelManager, publicTunnelUrl, probeHealth };
