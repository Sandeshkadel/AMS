#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const desktopDir = path.join(repoRoot, 'desktop');
const outputDir = path.join(desktopDir, 'release');
const desktopPackage = JSON.parse(fs.readFileSync(path.join(desktopDir, 'package.json'), 'utf8'));
const version = desktopPackage.version;

if (process.platform !== 'linux' || process.arch !== 'x64') {
  console.error('Build on x86_64 Ubuntu/Linux; Windows installers use a separate build.');
  process.exit(1);
}
if (!/^v22\./.test(process.version) || Number(process.versions.node.split('.')[1]) < 12) {
  console.error('AMS Linux packaging requires Node.js >=22.12.0 and <23.');
  process.exit(1);
}

function run(label, args) {
  console.log('\n==> ' + label);
  const child = spawnSync('npm', args, {
    cwd: repoRoot,
    env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' },
    stdio: 'inherit',
  });
  if (child.error || child.status !== 0) {
    throw new Error(label + ' failed: ' + (child.error?.message || ('exit ' + child.status)));
  }
}

for (const directory of ['backend', 'frontend', 'desktop']) {
  if (!fs.existsSync(path.join(repoRoot, directory, 'package-lock.json'))) {
    throw new Error('Missing dependency lockfile in ' + directory);
  }
  if (!fs.existsSync(path.join(repoRoot, directory, 'node_modules'))) {
    run('Installing ' + directory + ' dependencies', ['ci', '--prefix', directory]);
  }
}

run('Verifying backend, frontend and Desktop', ['run', 'verify:desktop']);
const buildStartedAt = Date.now();
run('Packaging Ubuntu .deb and AppImage', ['run', 'linux:installer']);

const expected = ['AppImage', 'deb'].map((extension) =>
  path.join(outputDir, 'AMS-Desktop-' + version + '-linux-x64.' + extension)
);
const artifacts = expected.map((filename) => {
  if (!fs.existsSync(filename)) throw new Error('Missing Linux package: ' + filename);
  const stat = fs.statSync(filename);
  if (!stat.isFile() || stat.size === 0 || stat.mtimeMs < buildStartedAt - 2000) {
    throw new Error('Package was not freshly built: ' + filename);
  }
  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(filename)).digest('hex');
  return { file: path.basename(filename), size_bytes: stat.size, sha256 };
});

const git = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' });
const manifest = {
  product: desktopPackage.build.productName,
  version,
  platform: 'linux',
  architecture: 'x64',
  created_at: new Date().toISOString(),
  commit: git.status === 0 ? git.stdout.trim() : null,
  database_embedded: false,
  database_location: '$XDG_CONFIG_HOME/mih-group/ams/data/ams.db (defaults to ~/.config)',
  artifacts,
};
const manifestPath = path.join(outputDir, 'AMS-Desktop-' + version + '-linux-x64.manifest.json');
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

console.log('\nUBUNTU BUILD COMPLETE — artifacts in ' + outputDir);
for (const artifact of artifacts) console.log(artifact.file + '  SHA256=' + artifact.sha256);
console.log('Manifest: ' + manifestPath);
console.log('The staged runtime excludes source .env and attendance database files.');
