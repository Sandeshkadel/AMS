const fs = require('node:fs');
const path = require('node:path');
const { createRuntimeManifest, checkRuntimeManifest } = require('./runtimeIntegrity');

const desktopRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(desktopRoot, '..');
const runtimeRoot = path.join(desktopRoot, 'runtime');
const backendSource = path.join(repoRoot, 'backend', 'src');
const frontendSource = path.join(repoRoot, 'frontend', 'dist');
const sharedSource = path.join(repoRoot, 'shared');
const relaySource = path.join(repoRoot, 'relay', 'src');

function copyTree(source, destination) {
  if (!fs.existsSync(source)) {
    throw new Error(`Required build input is missing: ${source}`);
  }
  fs.cpSync(source, destination, {
    recursive: true,
    force: true,
    filter(currentSource) {
      const name = path.basename(currentSource);
      if (name === '.env' || name === '.git' || name === 'node_modules') return false;
      if (/\.db(?:-shm|-wal|\.bak|\.tmp)?$/i.test(name)) return false;
      return true;
    },
  });
}

fs.rmSync(runtimeRoot, { recursive: true, force: true });
fs.mkdirSync(runtimeRoot, { recursive: true });

copyTree(backendSource, path.join(runtimeRoot, 'backend', 'src'));
copyTree(frontendSource, path.join(runtimeRoot, 'frontend'));
copyTree(sharedSource, path.join(runtimeRoot, 'shared'));
copyTree(relaySource, path.join(runtimeRoot, 'relay', 'src'));

const forbidden = [];
function scan(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.git') forbidden.push(fullPath);
      else scan(fullPath);
      continue;
    }
    if (entry.name === '.env' || /\.db(?:-shm|-wal|\.bak|\.tmp)?$/i.test(entry.name)) {
      forbidden.push(fullPath);
    }
  }
}
scan(runtimeRoot);

if (forbidden.length) {
  throw new Error(`Desktop runtime staging contains forbidden files:\n${forbidden.join('\n')}`);
}

const manifest = {
  staged_at: new Date().toISOString(),
  backend_source: 'backend/src',
  frontend_source: 'frontend/dist',
  shared_source: 'shared',
  relay_source: 'relay/src',
  contains_database: false,
  contains_env: false,
  ...createRuntimeManifest(runtimeRoot, desktopRoot),
};
checkRuntimeManifest(runtimeRoot, manifest);
fs.writeFileSync(
  path.join(runtimeRoot, 'runtime-manifest.json'),
  JSON.stringify(manifest, null, 2) + '\n',
  'utf8'
);

console.log(`Desktop runtime staged at ${runtimeRoot}`);
