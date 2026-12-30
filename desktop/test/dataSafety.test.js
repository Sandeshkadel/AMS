const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  ensureDesktopDataLayout,
  isSqliteDatabase,
  createDatabaseBackup,
  needsVersionBackup,
  recordDesktopVersion,
  queueDatabaseImport,
  applyPendingDatabaseImport,
} = require('../src/dataSafety');

const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'binary');

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ams-desktop-data-'));
}

function fakeSqlite(filePath, marker = 'data') {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, Buffer.concat([SQLITE_HEADER, Buffer.from(marker)]));
}

test('desktop data layout keeps database and backups outside application files', () => {
  const root = tempRoot();
  try {
    const layout = ensureDesktopDataLayout(root);
    assert.equal(layout.dbPath, path.join(root, 'data', 'ams.db'));
    assert.equal(layout.backupsDir, path.join(root, 'backups'));
    assert.equal(fs.existsSync(layout.dataDir), true);
    assert.equal(fs.existsSync(layout.backupsDir), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('desktop startup backup creates a SQLite copy without touching source', () => {
  const root = tempRoot();
  try {
    const layout = ensureDesktopDataLayout(root);
    fakeSqlite(layout.dbPath, 'original');
    const before = fs.readFileSync(layout.dbPath);

    const backup = createDatabaseBackup({
      dbPath: layout.dbPath,
      backupsDir: layout.backupsDir,
      force: true,
      retain: 20,
      now: new Date('2026-10-08T10:00:00Z'),
    });

    assert.ok(backup);
    assert.equal(isSqliteDatabase(backup), true);
    assert.deepEqual(fs.readFileSync(layout.dbPath), before);
    assert.deepEqual(fs.readFileSync(backup), before);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('queued import is applied before open and backs up the previous database', () => {
  const root = tempRoot();
  try {
    const layout = ensureDesktopDataLayout(root);
    const source = path.join(root, 'existing-ams.db');
    fakeSqlite(layout.dbPath, 'fresh-install');
    fakeSqlite(source, 'imported-data');

    queueDatabaseImport({
      sourcePath: source,
      pendingImportPath: layout.pendingImportPath,
    });

    const result = applyPendingDatabaseImport({
      dbPath: layout.dbPath,
      backupsDir: layout.backupsDir,
      pendingImportPath: layout.pendingImportPath,
    });

    assert.equal(result.imported, true);
    assert.equal(fs.existsSync(layout.pendingImportPath), false);
    assert.deepEqual(fs.readFileSync(layout.dbPath), fs.readFileSync(source));
    assert.equal(fs.readdirSync(layout.backupsDir).filter((name) => name.endsWith('.db')).length, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('database import rejects non-SQLite files', () => {
  const root = tempRoot();
  try {
    const layout = ensureDesktopDataLayout(root);
    const invalid = path.join(root, 'not-a-db.db');
    fs.writeFileSync(invalid, 'not sqlite');

    assert.throws(() => queueDatabaseImport({
      sourcePath: invalid,
      pendingImportPath: layout.pendingImportPath,
    }), /not a valid SQLite/i);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('desktop version changes require a pre-migration backup only once per version', () => {
  const root = tempRoot();
  try {
    const layout = ensureDesktopDataLayout(root);

    assert.equal(needsVersionBackup(layout.versionStatePath, '0.1.0'), true);
    recordDesktopVersion(layout.versionStatePath, '0.1.0');
    assert.equal(needsVersionBackup(layout.versionStatePath, '0.1.0'), false);
    assert.equal(needsVersionBackup(layout.versionStatePath, '0.2.0'), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('forced backups created at the same timestamp remain collision-safe', () => {
  const root = tempRoot();
  try {
    const layout = ensureDesktopDataLayout(root);
    fakeSqlite(layout.dbPath, 'source');
    const now = new Date('2026-10-08T10:00:00.123Z');

    const first = createDatabaseBackup({
      dbPath: layout.dbPath,
      backupsDir: layout.backupsDir,
      force: true,
      now,
    });
    const second = createDatabaseBackup({
      dbPath: layout.dbPath,
      backupsDir: layout.backupsDir,
      force: true,
      now,
    });

    assert.notEqual(first, second);
    assert.equal(fs.existsSync(first), true);
    assert.equal(fs.existsSync(second), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
