const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const REQUIRED_RUNTIME_FILES = Object.freeze([
  'backend/src/services/device/attendanceExportService.js',
  'backend/src/services/device/remoteCommandService.js',
  'backend/src/services/device/syncService.js',
  'backend/src/services/migrations.js',
  'backend/src/services/settings.js',
  'backend/src/repositories/deviceEventRepository.js',
  'shared/gatewayProtocol.js',
  'relay/src/server.js',
  'relay/src/store.js',
  'frontend/index.html',
]);

const REQUIRED_DESKTOP_FILES = Object.freeze([
  'src/gateway/attendanceTransfer.js',
  'src/gateway/attendanceTimezone.js',
  'src/gateway/attendanceDuplicatePolicy.js',
  'src/gateway/gatewayTrustStore.js',
  'src/gateway/importAuthorization.js',
  'src/gateway/gatewayManager.js',
  'src/gateway/relayRoles.js',
  'src/gateway/cloudflareTunnelManager.js',
  'src/gateway/tunnelTokenStore.js',
  'src/gateway/remoteClient.js',
]);

function checkFile(root, relativePath) {
  const file = path.resolve(root, ...relativePath.split('/'));
  const base = path.resolve(root) + path.sep;
  if (!file.startsWith(base)) throw new Error('Invalid runtime file path.');
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.isSymbolicLink() || stat.size <= 0) {
    throw new Error('Missing or invalid required AMS package file: ' + relativePath);
  }
  const bytes = fs.readFileSync(file);
  return {
    size_bytes: stat.size,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
  };
}

function createRuntimeManifest(runtimeRoot, desktopRoot) {
  const files = {};
  for (const name of REQUIRED_RUNTIME_FILES) {
    files[name] = checkFile(runtimeRoot, name);
  }
  for (const name of REQUIRED_DESKTOP_FILES) {
    checkFile(desktopRoot, name);
  }
  return {
    schema_version: 1,
    required_runtime_files: files,
    contains_database: false,
    contains_env: false,
  };
}

function checkRuntimeManifest(runtimeRoot, manifest) {
  if (manifest?.schema_version !== 1
    || !manifest.required_runtime_files
    || typeof manifest.required_runtime_files !== 'object') {
    throw new Error('AMS staged runtime manifest is invalid.');
  }
  const listed = Object.keys(manifest.required_runtime_files).sort();
  const expected = [...REQUIRED_RUNTIME_FILES].sort();
  if (JSON.stringify(listed) !== JSON.stringify(expected)) {
    throw new Error('AMS runtime manifest does not cover the exact required modules.');
  }
  for (const name of expected) {
    const recorded = manifest.required_runtime_files[name];
    const current = checkFile(runtimeRoot, name);
    if (recorded?.size_bytes !== current.size_bytes || recorded?.sha256 !== current.sha256) {
      throw new Error('AMS staged runtime file differs from manifest: ' + name);
    }
  }
  if (manifest.contains_database !== false || manifest.contains_env !== false) {
    throw new Error('AMS runtime manifest incorrectly declares private data.');
  }
  return true;
}

module.exports = {
  REQUIRED_RUNTIME_FILES, REQUIRED_DESKTOP_FILES, createRuntimeManifest,
  checkRuntimeManifest,
};
