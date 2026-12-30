const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
process.env.AMS_DB_PATH = path.join(
  fs.mkdtempSync(path.join(os.tmpdir(), 'ams-device-history-upgrade-')), 'legacy.db'
);
const { initDatabase, getDb } = require('../src/config/database');
const { runMigrations } = require('../src/services/migrations');

test('legacy device-import history survives non-destructive digest migration', async () => {
  await initDatabase();
  const db = getDb();
  // This table predates Phase 15: the digest columns and unique index did not exist.
  db.exec(`
    CREATE TABLE device_transfer_imports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      package_id TEXT NOT NULL,
      checksum TEXT NOT NULL,
      source_transfer_key TEXT NOT NULL,
      source_name TEXT NOT NULL,
      device_id INTEGER NOT NULL,
      exported_at TEXT NOT NULL,
      users_total INTEGER NOT NULL DEFAULT 0,
      attendance_total INTEGER NOT NULL DEFAULT 0,
      employees_created INTEGER NOT NULL DEFAULT 0,
      employees_linked INTEGER NOT NULL DEFAULT 0,
      employees_needing_review INTEGER NOT NULL DEFAULT 0,
      attendance_imported INTEGER NOT NULL DEFAULT 0,
      attendance_duplicate INTEGER NOT NULL DEFAULT 0,
      attendance_unmatched INTEGER NOT NULL DEFAULT 0,
      attendance_unknown_state INTEGER NOT NULL DEFAULT 0,
      attendance_errors INTEGER NOT NULL DEFAULT 0,
      imported_at TEXT DEFAULT (datetime('now'))
    );
  `);
  const insert = db.prepare(`
    INSERT INTO device_transfer_imports
      (package_id, checksum, source_transfer_key, source_name, device_id, exported_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  insert.run('legacy-file', 'old-hash', 'old-device', 'Legacy K40', 5, '2026-09-30T10:00:00Z');
  insert.run('legacy-file', 'old-hash', 'old-device', 'Legacy K40', 5, '2026-09-30T10:00:00Z');

  runMigrations();
  const columns = db.prepare('PRAGMA table_info(device_transfer_imports)').all().map((row) => row.name);
  assert.ok(columns.includes('selection_digest'));
  assert.ok(columns.includes('outcome_digest'));
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM device_transfer_imports
    WHERE package_id = 'legacy-file' AND selection_digest IS NULL AND outcome_digest IS NULL`).get().n, 2);
  runMigrations();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM device_transfer_imports').get().n, 2);

  const withDigest = db.prepare(`
    INSERT INTO device_transfer_imports
      (package_id, checksum, source_transfer_key, source_name, device_id,
       exported_at, selection_digest, outcome_digest)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const args = ['new-file', 'digest-a', 'new-device', 'New K40', 5,
    '2026-10-10T10:00:00Z', 'selection-1', 'result-1'];
  withDigest.run(...args);
  assert.throws(() => withDigest.run(...args), /UNIQUE/);
  withDigest.run(...args.slice(0, -1), 'result-2');
  withDigest.run(...args.slice(0, -2), 'selection-2', 'result-1');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM device_transfer_imports').get().n, 5);
});
