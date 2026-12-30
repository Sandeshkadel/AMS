const DeviceConnector = require('./baseConnector');
const bridgeHub = require('../bridgeHub');

// The physical K40 connector may spend up to DEVICE_PULL_TIMEOUT_SECONDS on
// each of two read attempts. The WSS request must not expire after only 45s.
function bridgeAttendanceReadTimeoutMs(value = process.env.DEVICE_PULL_TIMEOUT_SECONDS) {
  const parsed = Number.parseInt(value || '180', 10);
  const seconds = Number.isFinite(parsed) ? Math.min(Math.max(parsed, 30), 600) : 180;
  return seconds * 2000 + 25000;
}

class BridgeZKTecoAdapter extends DeviceConnector {
  constructor(config) {
    super(config);
    this._realtimeHandler = null;
  }

  async connect(timeout = 8000, attempts = 1) {
    const result = await bridgeHub.command('connect', this.config, { timeout, attempts }, Math.max(timeout + 4000, 12000));
    this.connected = true;
    return result;
  }

  async disconnect() {
    this.stopRealTimeLogs();
    if (bridgeHub.isConnected()) {
      try { await bridgeHub.command('disconnect', this.config, {}, 8000); } catch (_) {}
    }
    this.connected = false;
  }

  async getStatus() {
    return {
      connected: this.connected && bridgeHub.isConnected(),
      transport: 'bridge',
      bridge: bridgeHub.getStatus(),
      ip: this.config.ip_address,
      port: this.config.port || 4370,
    };
  }

  getSocket() {
    return null;
  }

  async ping() {
    const status = await bridgeHub.command('connectionStatus', this.config, {}, 8000);
    if (!status?.connected) {
      this.connected = false;
      throw new Error('Office bridge reports device disconnected');
    }
    this.connected = true;
    return true;
  }

  async getAttendanceSize() {
    return bridgeHub.command('getAttendanceSize', this.config, {}, 15000);
  }

  async pullAttendanceLogs(onProgress) {
    const records = await bridgeHub.command('pullAttendanceLogs', this.config, {}, bridgeAttendanceReadTimeoutMs());
    if (onProgress) onProgress({ fetched: records.length, total: records.length });
    return records;
  }

  async pullAttendanceLogsFresh(onProgress) {
    const records = await bridgeHub.command('pullAttendanceLogsFresh', this.config, {}, bridgeAttendanceReadTimeoutMs());
    if (onProgress) onProgress({ fetched: records.length, total: records.length });
    return records;
  }

  async startRealTimeLogs(onEvent) {
    if (!this.connected) throw new Error('Not connected');
    if (this._realtimeHandler) {
      bridgeHub.offAttendance(this.config.id, this._realtimeHandler);
    }
    this._realtimeHandler = onEvent;
    bridgeHub.onAttendance(this.config.id, onEvent);
    try {
      await bridgeHub.command('startRealTimeLogs', this.config, {}, 15000);
    } catch (error) {
      bridgeHub.offAttendance(this.config.id, onEvent);
      this._realtimeHandler = null;
      throw error;
    }
  }

  stopRealTimeLogs() {
    if (this._realtimeHandler) {
      bridgeHub.offAttendance(this.config.id, this._realtimeHandler);
      this._realtimeHandler = null;
    }
    if (bridgeHub.isConnected()) {
      bridgeHub.command('stopRealTimeLogs', this.config, {}, 8000).catch(() => {});
    }
  }

  async getDeviceUsers() {
    return bridgeHub.command('getDeviceUsers', this.config, {}, 30000);
  }

  async setDeviceUser(request) {
    if (!this.connected) throw new Error('Device must already be connected before an explicit roster write.');
    return bridgeHub.command('setDeviceUser', this.config, request, 45000);
  }

  async getDeviceInfo() {
    return bridgeHub.command('getDeviceInfo', this.config, {}, 20000);
  }



}

module.exports = BridgeZKTecoAdapter;
module.exports.bridgeAttendanceReadTimeoutMs = bridgeAttendanceReadTimeoutMs;
