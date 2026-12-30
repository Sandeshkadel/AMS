const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const desktop = require('../package.json');
const project = require('../../package.json');

test('Linux config builds Ubuntu x64 deb and AppImage with existing icon', () => {
  assert.deepEqual(desktop.build.linux.target, [
    { target: 'AppImage', arch: ['x64'] },
    { target: 'deb', arch: ['x64'] },
  ]);
  assert.ok(desktop.build.linux.artifactName.startsWith('AMS-Desktop-'));
  assert.equal(desktop.build.linux.category, 'Office');
  assert.equal(fs.existsSync(path.join(__dirname, '..', desktop.build.linux.icon)), true);
  assert.match(desktop.scripts['dist:linux'], /prepare:runtime.*electron-builder.*--linux.*AppImage.*deb.*--x64/);
  assert.equal(project.scripts['release:linux'], 'node scripts/build-linux-release.mjs');
});

test('Windows NSIS build and runtime database exclusions are preserved', () => {
  assert.equal(desktop.build.win.target[0].target, 'nsis');
  assert.ok(desktop.build.files.includes('runtime/**/*'));
  assert.ok(desktop.build.files.includes('src/**/*'));
  const stage = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'prepare-runtime.js'), 'utf8');
  assert.ok(stage.includes("name === '.env'"));
  assert.ok(stage.includes("if (/\\.db"));
});
