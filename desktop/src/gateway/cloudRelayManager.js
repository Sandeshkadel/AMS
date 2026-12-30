const { EventEmitter } = require('node:events');

const LOCAL_HOST = '127.0.0.1';
const DEFAULT_PORT = 8787;

// Cloudflared runs separately and forwards a named public hostname to this
// loopback-only WebSocket service. Never bind the relay to a public interface.
class CloudRelayManager extends EventEmitter {
  constructor({ RelayServerImpl, relayStorePath, approvedGatewayIdentity, port = DEFAULT_PORT, logger = console } = {}) {
    super();
    if (typeof RelayServerImpl !== 'function') throw new Error('RelayServer implementation is required.');
    if (!relayStorePath) throw new Error('Persistent relay store path is required.');
    if (!approvedGatewayIdentity?.installationId || !approvedGatewayIdentity?.publicKeyPem) {
      throw new Error('Approved office gateway identity is required before cloud relay can start.');
    }
    this.approvedGatewayIdentity = approvedGatewayIdentity;
    this.RelayServerImpl = RelayServerImpl;
    this.relayStorePath = relayStorePath;
    this.port = port;
    this.logger = logger;
    this.relay = null;
    this.state = 'stopped';
    this.error = null;
  }

  getStatus() {
    return {
      state: this.state,
      running: this.state === 'running',
      local_url: `ws://${LOCAL_HOST}:${this.port}`,
      error: this.error,
    };
  }

  _transition(state, error = null) {
    this.state = state;
    this.error = error;
    this.emit('status', this.getStatus());
  }

  async start() {
    if (this.relay && this.state === 'running') return this.getStatus();
    this._transition('starting');
    let relay;
    try {
      relay = new this.RelayServerImpl({
        host: LOCAL_HOST,
        port: this.port,
        storePath: this.relayStorePath,
        approvedGatewayIdentity: this.approvedGatewayIdentity,
        logger: this.logger,
      });
      await relay.start();
      this.relay = relay;
      this._transition('running');
      return this.getStatus();
    } catch (error) {
      if (relay) {
        try { await relay.stop(); } catch (cleanupError) {
          this.logger.warn?.('[Cloud Relay] Cleanup failed:', cleanupError.message);
        }
      }
      this.relay = null;
      this._transition('error', error.message || 'Could not start local relay.');
      throw error;
    }
  }

  async stop() {
    if (!this.relay) {
      this._transition('stopped');
      return this.getStatus();
    }
    const relay = this.relay;
    this.relay = null;
    try {
      await relay.stop();
      this._transition('stopped');
      return this.getStatus();
    } catch (error) {
      this._transition('error', error.message || 'Could not stop local relay.');
      throw error;
    }
  }
}

module.exports = { CloudRelayManager };
