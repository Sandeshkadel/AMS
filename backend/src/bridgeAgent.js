const fs = require('fs');
const os = require('node:os');
const envPath = process.env.BRIDGE_ENV_FILE || (fs.existsSync('.env.bridge') ? '.env.bridge' : '.env');
require('dotenv').config({ path: envPath });

const { BridgeRuntime } = require('./services/device/bridgeRuntime');

const runtime = new BridgeRuntime({
  url: process.env.AMS_BRIDGE_URL || 'ws://localhost:5001/device-bridge',
  token: process.env.BRIDGE_TOKEN || '',
  logger: console,
  metadata: {
    appVersion: `cli-${require('../package.json').version}`,
    machineName: os.hostname(),
    platform: process.platform,
  },
});

let shuttingDown = false;

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.info(`[BridgeAgent] received ${signal}, shutting down`);
  try {
    await runtime.stop();
    process.exit(0);
  } catch (error) {
    console.error('[BridgeAgent] shutdown failed:', error.message);
    process.exit(1);
  }
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

runtime.start().catch((error) => {
  console.error('[BridgeAgent] startup failed:', error.message);
  process.exitCode = 1;
});
