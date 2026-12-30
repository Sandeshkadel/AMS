const { isIP } = require('node:net');
const { getDb } = require('../config/database');

const LEGACY_DEFAULT_IP = '192.168.1.72';

function isPrivateIPv4(value) {
  if (isIP(value) !== 4) return false;
  const [a, b] = value.split('.').map(Number);
  return a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168);
}

function ensureDefaultOfficeDevice() {
  const ipAddress = String(process.env.AMS_DEFAULT_DEVICE_IP || '').trim();
  if (!ipAddress) return { changed: false, reason: 'default device IP is not configured' };
  if (!isPrivateIPv4(ipAddress)) throw new Error('AMS_DEFAULT_DEVICE_IP must be a private IPv4 address.');

  const port = Number(process.env.AMS_DEFAULT_DEVICE_PORT || 4370);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('AMS_DEFAULT_DEVICE_PORT must be between 1 and 65535.');
  }

  const database = getDb();
  const oldDefaults = database.prepare('SELECT id FROM device_configs WHERE ip_address = ? ORDER BY id')
    .all(LEGACY_DEFAULT_IP);
  let updated = 0;
  for (const device of oldDefaults) {
    database.prepare("UPDATE device_configs SET ip_address = ?, port = ?, updated_at = datetime('now') WHERE id = ?")
      .run(ipAddress, port, device.id);
    updated += 1;
  }

  const total = database.prepare('SELECT COUNT(*) AS count FROM device_configs').get().count;
  let created = false;
  if (total === 0) {
    database.prepare(
      "INSERT INTO device_configs (name, ip_address, port, model, location, connection_mode, is_active, auto_sync_enabled) VALUES (?, ?, ?, ?, ?, 'local', 1, 0)"
    ).run('Office Biometric Terminal', ipAddress, port, 'ZKTeco K40 Pro', 'MIH Group Office');
    created = true;
  }

  if (created || updated > 0) {
    console.info('[AMS device config] Office device defaults applied:', { ip_address: ipAddress, port, created, updated });
  }
  return { changed: created || updated > 0, created, updated, ip_address: ipAddress, port };
}

module.exports = { ensureDefaultOfficeDevice, isPrivateIPv4 };
