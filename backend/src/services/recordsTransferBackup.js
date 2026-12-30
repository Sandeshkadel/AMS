const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { getDatabasePath, saveDatabase } = require('../config/database');

const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'binary');

function backupRoot() {
  const selected = process.env.AMS_RECORDS_BACKUP_DIR;
  return selected ? path.resolve(selected) :
    path.join(path.dirname(getDatabasePath()), 'records-transfer-backups');
}

function hash(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

// Must execute before opening the import transaction. Never overwrites a
// previous snapshot. The selected database is the active app's image, not a
// guessed/default path. Import fails closed on any snapshot error.
function createPreImportSnapshot() {
  saveDatabase(); // flush sql.js memory to the active database file first
  const source = getDatabasePath();
  const image = fs.readFileSync(source);
  if (!image.subarray(0, SQLITE_HEADER.length).equals(SQLITE_HEADER)) {
    throw new Error('Active AMS database is not a valid SQLite image; import refused.');
  }
  const root = backupRoot();
  const resolvedSource = path.resolve(source);
  const resolvedRoot = path.resolve(root);
  if (resolvedSource === resolvedRoot) throw new Error('Invalid Records snapshot destination.');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const name = `ams-pre-records-import-${stamp}-${randomUUID()}.db`;
  const destination = path.join(root, name);
  const pending = destination + '.tmp';
  let fd;
  try {
    fd = fs.openSync(pending, 'wx', 0o600);
    fs.writeFileSync(fd, image);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(pending, destination);

    const readback = fs.readFileSync(destination);
    if (readback.length !== image.length || hash(readback) !== hash(image)) {
      throw new Error('Records pre-import snapshot verification failed.');
    }
    return { path: destination, sha256: hash(image), bytes: image.length };
  } catch (error) {
    if (fd !== undefined) fs.closeSync(fd);
    try { fs.rmSync(pending, { force: true }); } catch (_) {}
    // Do not silently continue with a corrupt or missing backup.
    throw error;
  }
}

// Diagnostic/restore verification only. Never replaces the live database.
function verifySnapshot(snapshot) {
  const bytes = fs.readFileSync(snapshot.path);
  if (!bytes.subarray(0, SQLITE_HEADER.length).equals(SQLITE_HEADER)) return false;
  return bytes.length === snapshot.bytes && hash(bytes) === snapshot.sha256;
}

// Offline recovery proof. Opens the backup independently, without changing
// the active AMS database or exposing any restore/delete operation.
async function inspectSnapshotReadable(snapshot) {
  if (!verifySnapshot(snapshot)) return { valid: false, reason: 'Snapshot checksum mismatch' };
  const initSqlJs = require('sql.js');
  const SQL = await initSqlJs();
  const image = fs.readFileSync(snapshot.path);
  const separateDb = new SQL.Database(image);
  try {
    const integrity = separateDb.exec('PRAGMA integrity_check');
    const result = integrity[0]?.values?.[0]?.[0];
    const tables = separateDb.exec(`
      SELECT name FROM sqlite_master WHERE type = 'table' AND name IN
        ('attendance_records', 'employees', 'records_transfer_packages')
      ORDER BY name
    `);
    const names = tables[0]?.values?.map((row) => row[0]) || [];
    return { valid: result === 'ok' && names.length === 3, integrity: result, expected_tables: names.length };
  } finally {
    separateDb.close();
  }
}

module.exports = { backupRoot, createPreImportSnapshot, verifySnapshot, inspectSnapshotReadable };
