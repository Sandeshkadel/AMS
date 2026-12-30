// Explicit acceptance harness guard. No production DB, LAN listener,
// physical K40 or remote office Bridge is allowed in this mode.
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

function isAcceptanceMode() {
  return process.env.AMS_ACCEPTANCE_ISOLATED === 'true';
}

function assertAcceptanceIsolation() {
  if (!isAcceptanceMode()) {
    if (String(process.env.DEVICE_TRANSPORT || '').toLowerCase() === 'mock') {
      throw new Error('Mock K40 transport requires verified AMS acceptance isolation.');
    }
    return false;
  }

  const rootRaw = process.env.AMS_ACCEPTANCE_ROOT;
  const dbRaw = process.env.AMS_DB_PATH;
  const port = Number(process.env.PORT);
  if (process.env.NODE_ENV !== 'test' ||
      process.env.DEVICE_TRANSPORT !== 'mock' ||
      process.env.SERVE_FRONTEND !== 'true' ||
      process.env.TRUST_PROXY ||
      !rootRaw || !dbRaw ||
      !Number.isInteger(port) || port < 1025 || port > 65535) {
    throw new Error('Unsafe AMS acceptance launch: require test, mock device, loopback frontend and dedicated DB/port.');
  }

  // On Windows, os.tmpdir() may have different drive/user/path casing than
  // realpathSync() even though both refer to the SAME directory. Compare real
  // paths with case-insensitive rules on Windows, without relaxing containment.
  const root = path.resolve(rootRaw);
  const database = path.resolve(dbRaw);
  const temp = fs.realpathSync(os.tmpdir());
  const normalized = (value) => {
    const resolved = path.normalize(value);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  const canonicalRoot = fs.existsSync(root) ? fs.realpathSync(root) : root;
  if (!path.basename(root).startsWith('ams-acceptance-isolated-') ||
      normalized(path.dirname(canonicalRoot)) !== normalized(temp) ||
      normalized(database) !== normalized(path.join(root, 'ams.db')) ||
      process.env.FRONTEND_URL !== 'http://127.0.0.1:' + port ||
      !fs.existsSync(root) ||
      fs.lstatSync(root).isSymbolicLink() ||
      !fs.statSync(root).isDirectory() ||
      !process.env.AUTH_ADMIN_PASSWORD ||
      process.env.AUTH_ADMIN_PASSWORD.length < 12) {
    throw new Error('Unsafe AMS acceptance paths/origin: only fresh temporary isolated SQLite is allowed.');
  }

  const children = fs.readdirSync(root);
  if (children.some(name => !['ams.db', 'ams.db.bak', 'ams.db.tmp', 'ams.db.writer.lock'].includes(name))) {
    throw new Error('AMS acceptance root contains unexpected files.');
  }
  for (const child of children) {
    const stat = fs.lstatSync(path.join(root, child));
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
      throw new Error('AMS acceptance database paths must be regular single-link files.');
    }
  }
  return true;
}

module.exports = { isAcceptanceMode, assertAcceptanceIsolation };
