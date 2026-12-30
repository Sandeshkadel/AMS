const DeviceConnector = require('./baseConnector');
const ZKTecoDevice = require('../zkteco');
const { performDeviceRosterWrite } = require('../deviceRosterWrite');

class ZKTecoAdapter extends DeviceConnector {
  constructor(config) {
    super(config);
    this._device = new ZKTecoDevice(config.ip_address, config.port || 4370);
    this._commandQueue = Promise.resolve();
  }

  _createCommandDevice() {
    return new ZKTecoDevice(this.config.ip_address, this.config.port || 4370);
  }

  async _withCommandDevice(operation) {
    const previous = this._commandQueue;
    let release;
    this._commandQueue = new Promise((resolve) => {
      release = resolve;
    });

    await previous.catch(() => {});

    const device = this._createCommandDevice();
    try {
      const timeoutSeconds = Math.min(
        Math.max(parseInt(process.env.DEVICE_COMMAND_CONNECT_TIMEOUT_SECONDS || '8', 10) || 8, 2),
        30
      );
      await device.connect(timeoutSeconds * 1000, 1);
      return await operation(device);
    } finally {
      try { await device.disconnect(); } catch (_) {}
      release();
    }
  }

  async connect(timeout = 8000, attempts = 1) {
    const info = await this._device.connect(timeout, attempts);
    this.connected = true;
    return info;
  }

  async disconnect() {
    await this._device.disconnect();
    this.connected = false;
  }

  async getStatus() {
    return this._device.getStatus();
  }

  getSocket() {
    return this._device.getSocket();
  }

  async ping() {
    if (!this.connected) throw new Error('Not connected');
    await this._device.ping();
    return true;
  }

  async getAttendanceSize() {
    return this._withCommandDevice((device) => device.getAttendanceSize());
  }

  async getDeviceInfo() {
    if (!this.connected) throw new Error('Not connected');

    return this._withCommandDevice(async (device) => {
      const zk = device.zk;
      const safeCall = async (methodName) => {
        try {
          if (!zk || typeof zk[methodName] !== 'function') return null;
          return await zk[methodName]();
        } catch (_) {
          return null;
        }
      };

      // Realtime events stay on the persistent connector. All normal commands
      // use this dedicated short-lived session so command replies can never be
      // confused with realtime packets on the streaming socket.
      const capacity = await safeCall('getInfo');
      const version = await safeCall('getDeviceVersion');
      const deviceName = await safeCall('getDeviceName');
      const platform = await safeCall('getPlatform');
      const os = await safeCall('getOS');
      const deviceTime = await safeCall('getTime');
      const attendanceSize =
        capacity?.logCounts ??
        capacity?.logCount ??
        capacity?.attendanceCount ??
        null;
      const vendor = await safeCall('getVendor');
      const macAddress = await safeCall('getMacAddress');

      return {
        capacity,
        version,
        device_name: deviceName,
        platform,
        os,
        device_time: deviceTime,
        attendance_size: attendanceSize,
        vendor,
        mac_address: macAddress,
        ip_address: this.config.ip_address,
        port: this.config.port || 4370,
        model: this.config.model || null,
      };
    });
  }


  async pullAttendanceLogs(onProgress) {
    return this._device.pullAttendanceLogs(onProgress);
  }

  // Polls attendance logs on a dedicated, short-lived connection so it never competes
  // with the realtime stream that may be active on the persistent socket.
  async pullAttendanceLogsFresh(onProgress) {
    return this._withCommandDevice((device) => device.pullAttendanceLogs(onProgress));
  }

  async startRealTimeLogs(onEvent) {
    await this._device.startRealTimeLogs(onEvent);
  }

  stopRealTimeLogs() {
    this._device.stopRealTimeLogs();
  }

  async getDeviceUsers() {
    if (!this.connected) throw new Error('Not connected');
    return this._withCommandDevice((device) => device.zk.getUsers());
  }

  async setDeviceUser(request) {
    if (!this.connected) throw new Error('Device must already be connected before an explicit roster write.');
    return this._withCommandDevice(device => performDeviceRosterWrite(device.zk, request));
  }



}

module.exports = ZKTecoAdapter;
