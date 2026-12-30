const ZKTecoAdapter = require('./zktecoAdapter');
const BridgeZKTecoAdapter = require('./bridgeZktecoAdapter');
const MockZktecoAdapter = require('./mockZktecoAdapter');
const { assertAcceptanceIsolation, isAcceptanceMode } = require('../../../config/acceptanceIsolation');

const ADAPTER_MAP = {
  'ZKTeco K40 Pro': ZKTecoAdapter,
  'ZKTeco K40': ZKTecoAdapter,
  'ZKTeco': ZKTecoAdapter,
  'zkteco': ZKTecoAdapter,
};

let _instanceMap = new Map();

function registerModel(modelName, adapterClass) {
  ADAPTER_MAP[modelName] = adapterClass;
}

function getAdapterClass(modelName) {
  return ADAPTER_MAP[modelName] || ADAPTER_MAP['ZKTeco'];
}

function createConnector(deviceConfig) {
  if (isAcceptanceMode()) {
    assertAcceptanceIsolation();
    return new MockZktecoAdapter(deviceConfig);
  }
  const transport = String(process.env.DEVICE_TRANSPORT || 'direct').toLowerCase();
  if (transport === 'mock') throw new Error('Mock K40 transport requires verified AMS acceptance isolation.');
  if (transport === 'bridge') return new BridgeZKTecoAdapter(deviceConfig);
  const AdapterClass = getAdapterClass(deviceConfig.model);
  return new AdapterClass(deviceConfig);
}

function getOrCreateConnector(deviceConfig) {
  const key = deviceConfig.id || `${deviceConfig.ip_address}:${deviceConfig.port}`;
  if (_instanceMap.has(key)) return _instanceMap.get(key);
  const connector = createConnector(deviceConfig);
  _instanceMap.set(key, connector);
  return connector;
}

function removeConnector(key, { disconnect = true } = {}) {
  const conn = _instanceMap.get(key);
  if (!conn) return;
  _instanceMap.delete(key);
  if (disconnect) conn.disconnect().catch(() => {});
}

function getAllConnectors() {
  return Array.from(_instanceMap.entries()).map(([key, conn]) => ({
    key,
    model: conn.getModel(),
    ip: conn.getIp(),
    connected: conn.isConnected(),
  }));
}

module.exports = {
  registerModel,
  getAdapterClass,
  createConnector,
  getOrCreateConnector,
  removeConnector,
  getAllConnectors,
};
