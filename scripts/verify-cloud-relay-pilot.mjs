#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const version = process.versions.node.split('.').map(Number);
if (version[0] !== 22 || version[1] < 12) {
  console.error('AMS cloud relay pilot requires Node >=22.12.0 and <23. Found ' + process.version);
  process.exit(1);
}

function invoke(command, args) {
  if (process.platform === 'win32' && command === 'npm') {
    return spawnSync(process.env.ComSpec || 'cmd.exe',
      ['/d', '/s', '/c', 'npm ' + args.join(' ')],
      { cwd: root, stdio: 'inherit', windowsHide: true });
  }
  return spawnSync(command, args, { cwd: root, stdio: 'inherit' });
}

function run(label, command, args) {
  console.log('\n==> ' + label);
  const result = invoke(command, args);
  if (result.error || result.status !== 0) {
    throw new Error(label + ' failed: ' + (result.error?.message || ('exit ' + result.status)));
  }
}

const steps = [
  ['Relay syntax and security/integration tests', 'npm', ['--prefix', 'relay', 'run', 'check']],
  ['Desktop syntax and independent SQLite security tests', 'npm', ['--prefix', 'desktop', 'run', 'check']],
  ['Backend tests', 'npm', ['--prefix', 'backend', 'test']],
  ['Frontend lint', 'npm', ['--prefix', 'frontend', 'run', 'lint']],
  ['Frontend production build', 'npm', ['--prefix', 'frontend', 'run', 'build']],
  ['Stage Desktop installer runtime', process.execPath, ['desktop/scripts/prepare-runtime.js']],
];

try {
  for (const [label, command, args] of steps) run(label, command, args);
  const require = createRequire(import.meta.url);
  const { checkRuntimeManifest } = require('../desktop/scripts/runtimeIntegrity.js');
  const runtime = path.join(root, 'desktop', 'runtime');
  const manifest = JSON.parse(fs.readFileSync(path.join(runtime, 'runtime-manifest.json'), 'utf8'));
  checkRuntimeManifest(runtime, manifest);
  console.log('\nAMS CLOUD RELAY PILOT SOFTWARE GATES PASSED.');
  console.log('IMPORTANT: This does not prove the Windows/Linux installers, physical K40, or cross-network transport.');
  console.log('Cloudflare public exposure and the production merge still require manual release approval.');
} catch (error) {
  console.error('\nAMS CLOUD RELAY PILOT BLOCKED: ' + error.message);
  process.exitCode = 1;
}
