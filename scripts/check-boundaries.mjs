import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const backendPkg = JSON.parse(fs.readFileSync(path.join(root, 'backend', 'package.json'), 'utf8'));
const sharedPkg = JSON.parse(fs.readFileSync(path.join(root, 'shared', 'package.json'), 'utf8'));

const allowedBackendExports = new Set(
  Object.values(backendPkg.exports || {}).map((rel) => path.resolve(root, 'backend', rel))
);
const allowedSharedExports = new Set(
  Object.values(sharedPkg.exports || {}).map((rel) => path.resolve(root, 'shared', rel))
);
allowedSharedExports.add(path.resolve(root, 'shared'));

const scanDirs = [
  path.join(root, 'bridge-desktop', 'src'),
  path.join(root, 'relay', 'src'),
  path.join(root, 'relay', 'test'),
];

function walkJs(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkJs(full));
    else if (entry.isFile() && /\.(?:js|cjs|mjs)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const requirePattern = /require\(\s*['"]([^'"]+)['"]\s*\)/g;
const violations = [];

for (const file of scanDirs.flatMap(walkJs)) {
  const source = fs.readFileSync(file, 'utf8');
  let match;
  while ((match = requirePattern.exec(source)) !== null) {
    const spec = match[1];
    if (!spec.includes('../')) continue;
    const resolvedBase = path.resolve(path.dirname(file), spec);
    const resolvedJs = resolvedBase.endsWith('.js') ? resolvedBase : `${resolvedBase}.js`;
    const inBackend = resolvedBase.startsWith(path.join(root, 'backend') + path.sep);
    const inShared =
      resolvedBase === path.join(root, 'shared') ||
      resolvedBase.startsWith(path.join(root, 'shared') + path.sep);

    if (inBackend && !allowedBackendExports.has(resolvedJs)) {
      violations.push(`${path.relative(root, file)} imports unexported backend path: ${spec}`);
    }
    if (inShared && !allowedSharedExports.has(resolvedBase) && !allowedSharedExports.has(resolvedJs)) {
      violations.push(`${path.relative(root, file)} imports unexported shared path: ${spec}`);
    }
  }
}

if (violations.length > 0) {
  console.error('Cross-package boundary violations detected:');
  for (const v of violations) console.error(`  - ${v}`);
  process.exit(1);
}

console.log('Cross-package boundary check passed.');
