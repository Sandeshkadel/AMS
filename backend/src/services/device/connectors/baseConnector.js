class DeviceConnector {
  constructor(config) {
    if (new.target === DeviceConnector) {
      throw new Error('DeviceConnector is abstract and cannot be instantiated directly');
    }
    this.config = config;
    this.connected = false;
  }

  async connect() { throw new Error('Not implemented'); }
  async disconnect() { throw new Error('Not implemented'); }
  async getStatus() { throw new Error('Not implemented'); }
  async getAttendanceSize() { throw new Error('Not implemented'); }
  async getDeviceInfo() { throw new Error('Not implemented'); }
  async pullAttendanceLogs(onProgress) { throw new Error('Not implemented'); }
  async startRealTimeLogs(onEvent) { throw new Error('Not implemented'); }
  stopRealTimeLogs() { throw new Error('Not implemented'); }

  isConnected() { return this.connected; }
  getModel() { return this.config.model || 'unknown'; }
  getIp() { return this.config.ip_address; }
  getPort() { return this.config.port; }
  getConfig() { return { ...this.config }; }
}

module.exports = DeviceConnector;
