const ZktecoJs = require('zkteco-js');
const { deviceErrorMessage, normalizeDeviceError } = require('./deviceErrors');
const { mapZkState } = require('./punchState');

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function pullTimeoutMs() {
  const seconds = parseInt(process.env.DEVICE_PULL_TIMEOUT_SECONDS || '180', 10) || 180;
  return Math.min(Math.max(seconds, 30), 600) * 1000;
}

function withTimeout(promise, timeoutMs, message, onTimeout) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { onTimeout?.(); } catch (_) {}
      reject(new Error(message));
    }, timeoutMs);

    Promise.resolve(promise).then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

class ZKTecoDevice {
  constructor(ip, port = 4370) {
    this.ip = ip;
    this.port = port;
    this.zk = null;
    this.connected = false;
    this.sessionId = 0;
    this.realTimeCallback = null;
    this.realTimeActive = false;
  }

  async connect(timeout = 8000, attempts = 3) {
    let lastError = null;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        const t = timeout + (attempt - 1) * 2000; // increase timeout per attempt
        this.zk = new ZktecoJs(this.ip, this.port, t);
        await this.zk.createSocket();
        this.connected = true;
        this.sessionId = this.zk?.ztcp?.sessionId || 0;
        console.info(`ZKTeco: connected to ${this.ip}:${this.port} (attempt ${attempt})`);
        return { sessionId: this.sessionId, ip: this.ip, port: this.port };
      } catch (err) {
        lastError = normalizeDeviceError(
          err,
          `The biometric device at ${this.ip}:${this.port} did not respond. Confirm it is powered on and reachable from the office PC.`
        );
        console.warn(`ZKTeco: connect attempt ${attempt} failed for ${this.ip}:${this.port}: ${lastError.message}`);
        if (attempt < attempts) await delay(1000 * attempt);
      }
    }
    console.error(`ZKTeco: failed to connect to ${this.ip}:${this.port} after ${attempts} attempts`, lastError);
    throw lastError;
  }

  async disconnect() {
    try {
      this.realTimeActive = false;
      this.realTimeCallback = null;
      if (this.zk) await this.zk.disconnect();
    } catch (err) {
      console.warn('ZKTeco: disconnect error', err.message);
    }
    this.connected = false;
  }

  async getStatus() {
    return { connected: this.connected, sessionId: this.sessionId, ip: this.ip, port: this.port };
  }

  getSocket() {
    return this.zk?.ztcp?.socket || null;
  }

  async ping() {
    if (!this.connected || !this.zk) throw new Error('Not connected');
    await this.zk.getTime();
    return true;
  }

  async getAttendanceSize() {
    if (!this.connected) throw new Error('Not connected');
    try {
      return await this.zk.getAttendanceSize();
    } catch (err) {
      console.warn('ZKTeco: getAttendanceSize failed', err.message);
      throw err;
    }
  }

  async pullAttendanceLogs(onProgress, attempts = 2) {
    if (!this.connected) throw new Error('Not connected');
    let lastError = null;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        const timeoutMs = pullTimeoutMs();
        const result = await withTimeout(
          this.zk.getAttendances((received, total) => {
            if (onProgress) onProgress({ fetched: received, total });
          }),
          timeoutMs,
          `Attendance log read timed out after ${Math.round(timeoutMs / 1000)} seconds.`,
          () => {
            try { this.zk?.ztcp?.socket?.destroy?.(); } catch (_) {}
            this.connected = false;
          }
        );
        const records = (result.data || []).map((r) => {
          const m = mapZkState(r.state);
          return {
            enrollId: r.user_id,
            deviceRecordId: r.uid ?? null,
            verifyMode: r.type,
            inOutMode: r.state,
            checkTime: r.record_time instanceof Date ? r.record_time.toString() : r.record_time,
            checkTimeFormatted: new Date(r.record_time).toLocaleString('en-US', {
              year: 'numeric', month: 'short', day: 'numeric',
              hour: '2-digit', minute: '2-digit', second: '2-digit',
            }),
            checkType: m.checkType,
            isOvertime: m.isOvertime,
            typeLabel: m.label,
            unknownState: !!m.unknownState,
          };
        });
        return records;
      } catch (err) {
        lastError = normalizeDeviceError(
          err,
          `The biometric device at ${this.ip}:${this.port} stopped responding while its attendance logs were being read.`
        );
        console.warn(`ZKTeco: pullAttendanceLogs attempt ${attempt} failed for ${this.ip}: ${lastError.message}`);
        if (attempt < attempts) {
          if (!this.connected) {
            try {
              await this.connect(8000, 1);
            } catch (connectError) {
              lastError = connectError;
              break;
            }
          }
          await delay(1000 * attempt);
        }
      }
    }
    console.error(`ZKTeco: Failed to pull attendance logs after ${attempts} attempts for ${this.ip}`, lastError);
    throw lastError;
  }

  async startRealTimeLogs(onEvent) {
    if (!this.connected) throw new Error('Not connected');
    this.realTimeCallback = onEvent;
    this.realTimeActive = true;
    try {
      await this.zk.getRealTimeLogs((data) => {
        if (!this.realTimeActive) return;
        if (data && data.record_time && data.user_id) {
          const m = mapZkState(data.state);
          const event = {
            enrollId: String(data.user_id),
            deviceRecordId: data.uid ?? null,
            verifyMode: data.type,
            inOutMode: data.state,
            checkTime: data.record_time instanceof Date ? data.record_time.toString() : data.record_time,
            checkType: m.checkType,
            isOvertime: m.isOvertime,
            typeLabel: m.label,
            unknownState: !!m.unknownState,
          };
          if (this.realTimeCallback) this.realTimeCallback(event);
        }
      });
    } catch (err) {
      console.error('ZKTeco: startRealTimeLogs failed', deviceErrorMessage(err));
      this.realTimeActive = false;
      throw err;
    }
  }

  stopRealTimeLogs() {
    this.realTimeActive = false;
    this.realTimeCallback = null;
  }
}

module.exports = ZKTecoDevice;
module.exports.pullTimeoutMs = pullTimeoutMs;
module.exports.withTimeout = withTimeout;
