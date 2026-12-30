import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const backendPkg = JSON.parse(fs.readFileSync(path.join(root, 'backend', 'package.json'), 'utf8'));
const desktopPkg = JSON.parse(fs.readFileSync(path.join(root, 'desktop', 'package.json'), 'utf8'));
const bridgePkg = JSON.parse(fs.readFileSync(path.join(root, 'bridge-desktop', 'package.json'), 'utf8'));
const relayPkg = JSON.parse(fs.readFileSync(path.join(root, 'relay', 'package.json'), 'utf8'));

function compareShared(labelA, depsA, labelB, depsB) {
  const mismatches = [];
  for (const [name, versionA] of Object.entries(depsA || {})) {
    if (!(name in (depsB || {}))) continue;
    const versionB = depsB[name];
    if (versionA !== versionB) {
      mismatches.push(`${name}: ${labelA}=${versionA} vs ${labelB}=${versionB}`);
    }
  }
  return mismatches;
}

const issues = [
  ...compareShared('backend', backendPkg.dependencies, 'desktop', desktopPkg.dependencies),
  ...compareShared('backend', backendPkg.dependencies, 'bridge-desktop', bridgePkg.dependencies),
  ...compareShared('backend', backendPkg.dependencies, 'relay', relayPkg.dependencies),
  ...compareShared('desktop', desktopPkg.devDependencies, 'bridge-desktop', bridgePkg.devDependencies),
];

if (issues.length > 0) {
  console.error('Dependency version drift detected:');
  for (const issue of issues) {
    console.error(`  - ${issue}`);
  }
  process.exit(1);
}

console.log('Dependency version alignment check passed.');
