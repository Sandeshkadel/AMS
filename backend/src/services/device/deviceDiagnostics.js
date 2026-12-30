const ZKTecoDevice = require('./zkteco');
const { isValidIp } = require('../../utils/validate');
const connectionManager = require('./connectionManager');
const bridgeHub = require('./bridgeHub');
const { isAcceptanceMode, assertAcceptanceIsolation } = require('../../config/acceptanceIsolation');

function normalizePort(value) {
  const port = Number.parseInt(value ?? 4370, 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Port must be between 1 and 65535.');
  }
  return port;
}

function managedConnectionTestResult(status) {
  if (!status?.online) return null;
  return {
    reachable: true,
    handshake: true,
    reused_connection: true,
    connection_status: status.status || 'connected',
    last_ping_at: status.lastPingAt || null,
    latency_ms: null,
  };
}

async function testConnection({ ip_address, port = 4370, timeoutMs = 5000 }) {
  if (!isValidIp(ip_address)) throw new Error('Invalid IP address format.');
  const normalizedPort = normalizePort(port);
  if (!isAcceptanceMode() && String(process.env.DEVICE_TRANSPORT || '').toLowerCase() === 'mock') {
    throw new Error('Mock K40 transport requires verified AMS acceptance isolation.');
  }
  if (isAcceptanceMode()) {
    assertAcceptanceIsolation();
    return { reachable: true, handshake: true, simulated: true, ip_address, port: normalizedPort, session_id: 1, latency_ms: 0 };
  }

  if (String(process.env.DEVICE_TRANSPORT || 'direct').toLowerCase() === 'bridge') {
    return bridgeHub.command(
      'testConnection',
      { ip_address, port: normalizedPort, model: 'ZKTeco' },
      { timeout: timeoutMs },
      Math.max(timeoutMs + 5000, 12000)
    );
  }

  const device = new ZKTecoDevice(ip_address, normalizedPort);
  const startedAt = Date.now();

  try {
    const connection = await device.connect(timeoutMs, 1);
    await device.ping();
    let deviceTime = null;
    try { deviceTime = await device.zk.getTime(); } catch (_) {}
    return {
      reachable: true,
      handshake: true,
      ip_address,
      port: normalizedPort,
      latency_ms: Date.now() - startedAt,
      session_id: connection.sessionId || 0,
      device_time: deviceTime || null,
    };
  } finally {
    try { await device.disconnect(); } catch (_) {}
  }
}

async function getDeviceInformation(deviceId, config) {
  const connector = await connectionManager.ensureConnected(deviceId, config);
  const info = await connector.getDeviceInfo();
  const transport = isAcceptanceMode() ? 'mock' : String(process.env.DEVICE_TRANSPORT || 'direct').toLowerCase();
  return {
    ...info,
    transport,
    bridge: transport === 'bridge' ? bridgeHub.getStatus() : null,
    connection: connectionManager.getStatus(deviceId),
  };
}

module.exports = { testConnection, normalizePort, getDeviceInformation, managedConnectionTestResult };
