const path = require('node:path');

// This file is separate from Electron to test storage compatibility safely.
function getPackagedUserDataPath(platform, appDataRoot) {
  if (!appDataRoot || typeof appDataRoot !== 'string') {
    throw new Error('A valid application data directory is required.');
  }
  if (platform === 'win32') return path.win32.join(appDataRoot, 'MIH Group', 'AMS');
  if (platform === 'linux') return path.posix.join(appDataRoot, 'mih-group', 'ams');
  // Unsupported macOS packaging retains Electron's default.
  return null;
}

module.exports = { getPackagedUserDataPath };
