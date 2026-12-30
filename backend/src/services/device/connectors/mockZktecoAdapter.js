// Disposable, in-memory K40 simulator for isolated runtime acceptance only.
// No SDK import, network socket, bridge or physical device calls.
const DeviceConnector = require('./baseConnector');
const { performDeviceRosterWrite } = require('../deviceRosterWrite');
const { assertAcceptanceIsolation } = require('../../../config/acceptanceIsolation');

class MockZktecoAdapter extends DeviceConnector {
  constructor(config) {
    assertAcceptanceIsolation();
    super(config);
    this.users = [
      { uid: 1, userId: '1', name: 'SIMULATED USER ONLY', password: '', role: 0, cardno: 0 },
    ];
    this.streaming = false;
  }

  async connect() {
    assertAcceptanceIsolation();
    this.connected = true;
    return { simulated: true, sessionId: 1 };
  }

  async disconnect() {
    this.connected = false;
    this.streaming = false;
  }

  async getStatus() { return { connected: this.connected, simulated: true }; }
  getSocket() { return null; }
  async ping() { if (!this.connected) throw new Error('Mock device disconnected'); return true; }
  async getAttendanceSize() { return 0; }
  async getDeviceInfo() {
    return {
      device_name: 'ISOLATED MOCK K40 — NO HARDWARE',
      model: 'SIMULATED',
      simulated: true,
      attendance_size: 0,
    };
  }
  async getDeviceUsers() {
    if (!this.connected) throw new Error('Mock device disconnected');
    return { data: this.users.map(user => ({ ...user, password: undefined })) };
  }
  async setDeviceUser(request) {
    if (!this.connected) throw new Error('Mock device disconnected');
    const zk = {
      getUsers: async () => ({ data: this.users.map(user => ({ ...user })) }),
      setUser: async (uid, userId, name, password, role, cardno) => {
        const updated = { uid, userId, name, password, role, cardno };
        const index = this.users.findIndex(row => Number(row.userId) === Number(userId));
        if (index < 0) this.users.push(updated);
        else this.users[index] = updated;
        return true;
      },
    };
    return performDeviceRosterWrite(zk, request);
  }
  async pullAttendanceLogs(onProgress) {
    onProgress?.({ fetched: 0, total: 0 });
    return [];
  }
  async pullAttendanceLogsFresh(onProgress) { return this.pullAttendanceLogs(onProgress); }
  async startRealTimeLogs() { this.streaming = true; }
  stopRealTimeLogs() { this.streaming = false; }
}

module.exports = MockZktecoAdapter;
