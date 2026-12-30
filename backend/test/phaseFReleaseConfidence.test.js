const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { normalizePagination, paginationMeta, daySpan } = require('../src/services/pagination');
const { validateReportRange } = require('../src/controllers/reportController');

function runIsolated(script, dbPath, extraEnv = {}) {
  return spawnSync(process.execPath, ['-e', script], {
    cwd: path.join(__dirname, '..'),
    encoding: 'utf8',
    timeout: 10000,
    env: {
      ...process.env,
      AMS_DB_PATH: dbPath,
      NODE_ENV: 'test',
      ...extraEnv,
    },
  });
}

test('pagination is bounded and returns stable metadata', () => {
  assert.deepEqual(normalizePagination({ page: '3', page_size: '9999' }, {
    defaultPageSize: 100,
    maxPageSize: 500,
  }), {
    page: 3,
    pageSize: 500,
    offset: 1000,
  });

  assert.deepEqual(paginationMeta({ page: 2, pageSize: 50, total: 125 }), {
    page: 2,
    page_size: 50,
    total: 125,
    total_pages: 3,
    has_previous: true,
    has_next: true,
  });
});

test('report ranges are bounded independently of row volume', () => {
  assert.equal(daySpan('2026-01-01', '2026-12-31'), 365);
  assert.equal(validateReportRange('2026-01-01', '2026-12-31').valid, true);
  assert.equal(validateReportRange('2025-01-01', '2026-12-31').valid, false);
});

test('committed sql.js writes are present on disk before process shutdown', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-durable-commit-'));
  const dbPath = path.join(dir, 'ams.db');

  const result = runIsolated(`
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    const initSqlJs = require('sql.js');
    const { initDatabase } = require('./src/config/database');

    (async () => {
      const db = await initDatabase();
      db.exec('CREATE TABLE durability_probe (id INTEGER PRIMARY KEY, value TEXT)');
      db.prepare('INSERT INTO durability_probe (value) VALUES (?)').run('persisted');

      assert.equal(fs.existsSync(process.env.AMS_DB_PATH), true);
      const SQL = await initSqlJs();
      const diskDb = new SQL.Database(fs.readFileSync(process.env.AMS_DB_PATH));
      const result = diskDb.exec('SELECT value FROM durability_probe WHERE id = 1');
      assert.equal(result[0].values[0][0], 'persisted');
    })().catch((error) => {
      console.error(error);
      process.exit(1);
    });
  `, dbPath);

  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('login throttle state survives a backend process restart', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-auth-throttle-'));
  const dbPath = path.join(dir, 'ams.db');

  const first = runIsolated(`
    const { initDatabase } = require('./src/config/database');
    const auth = require('./src/services/authService');
    (async () => {
      await initDatabase();
      auth.ensureAuthSchema();
      auth.saveLoginAttempt('127.0.0.1', {
        failures: 5,
        startedAt: 2000000000000,
        blockedUntil: 2000000060000,
      });
    })().catch((error) => {
      console.error(error);
      process.exit(1);
    });
  `, dbPath);
  assert.equal(first.status, 0, first.stderr);

  const second = runIsolated(`
    const assert = require('node:assert/strict');
    const { initDatabase } = require('./src/config/database');
    const auth = require('./src/services/authService');
    (async () => {
      await initDatabase();
      auth.ensureAuthSchema();
      const state = auth.getLoginAttempt('127.0.0.1');
      assert.equal(Number(state.failures), 5);
      assert.equal(Number(state.blocked_until), 2000000060000);
    })().catch((error) => {
      console.error(error);
      process.exit(1);
    });
  `, dbPath);
  assert.equal(second.status, 0, second.stderr);

  fs.rmSync(dir, { recursive: true, force: true });
});
