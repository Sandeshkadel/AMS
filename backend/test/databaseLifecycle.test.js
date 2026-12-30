const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

test('importing database config does not keep a Node process alive', () => {
  const databasePath = path.join(__dirname, '../src/config/database.js');
  const result = spawnSync(
    process.execPath,
    ['-e', 'require(' + JSON.stringify(databasePath) + ');'],
    {
      encoding: 'utf8',
      timeout: 2000,
    }
  );

  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr || 'database import process did not exit cleanly');
});
