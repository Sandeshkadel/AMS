'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const desktopRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(desktopRoot, '..');

const scanDirs = [
  path.join(desktopRoot, 'src'),
  path.join(desktopRoot, 'scripts'),
];
const extraFiles = [
  path.join(repoRoot, 'shared', 'gatewayProtocol.js'),
];

function collectJsFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectJsFiles(full));
    } else if (entry.isFile() && /\.(?:js|cjs|mjs)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

const files = [
  ...scanDirs.flatMap(collectJsFiles).sort(),
  ...extraFiles.filter((file) => fs.existsSync(file)),
];

if (files.length === 0) {
  console.error('No JavaScript files found to syntax-check.');
  process.exit(1);
}

for (const file of files) {
  execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
}

console.log(`Syntax check passed (${files.length} files).`);
