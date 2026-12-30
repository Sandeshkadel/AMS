const fs = require('node:fs');
const path = require('node:path');

const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'binary');

function ensureDesktopDataLayout(rootDir) {
  const root = path.resolve(rootDir);
  const dataDir = path.join(root, 'data');
  const backupsDir = path.join(root, 'backups');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(backupsDir, { recursive: true });

  return {
    root,
    dataDir,
    backupsDir,
    dbPath: path.join(dataDir, 'ams.db'),
    pendingImportPath: path.join(root, 'pending-database-import.json'),
    versionStatePath: path.join(root, 'desktop-version.json'),
  };
}

function timestampForFile(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    '-',
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
    '-',
    String(date.getMilliseconds()).padStart(3, '0'),
  ].join('');
}

function isSqliteDatabase(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return false;
  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size < SQLITE_HEADER.length) return false;

  const fd = fs.openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(SQLITE_HEADER.length);
    fs.readSync(fd, header, 0, header.length, 0);
    return header.equals(SQLITE_HEADER);
  } finally {
    fs.closeSync(fd);
  }
}

function listBackups(backupsDir) {
  if (!fs.existsSync(backupsDir)) return [];
  return fs.readdirSync(backupsDir)
    .filter((name) => /^ams-\d{8}-\d{6}(?:-\d{3})?(?:-\d+)?\.db$/.test(name))
    .map((name) => {
      const fullPath = path.join(backupsDir, name);
      return { name, fullPath, stat: fs.statSync(fullPath) };
    })
    .sort((left, right) => right.stat.mtimeMs - left.stat.mtimeMs);
}

function pruneBackups(backupsDir, retain = 20) {
  const keep = Math.max(1, Number(retain) || 20);
  const backups = listBackups(backupsDir);
  for (const backup of backups.slice(keep)) {
    fs.rmSync(backup.fullPath, { force: true });
  }
  return Math.min(backups.length, keep);
}

function createDatabaseBackup({
  dbPath,
  backupsDir,
  force = false,
  minIntervalMs = 12 * 60 * 60 * 1000,
  retain = 20,
  now = new Date(),
} = {}) {
  if (!isSqliteDatabase(dbPath)) return null;
  fs.mkdirSync(backupsDir, { recursive: true });

  if (!force) {
    const latest = listBackups(backupsDir)[0];
    if (latest && now.getTime() - latest.stat.mtimeMs < minIntervalMs) {
      return null;
    }
  }

  const stem = `ams-${timestampForFile(now)}`;
  let target = path.join(backupsDir, `${stem}.db`);
  let collision = 1;
  while (fs.existsSync(target)) {
    target = path.join(backupsDir, `${stem}-${collision}.db`);
    collision += 1;
  }
  const temp = `${target}.tmp`;
  fs.copyFileSync(dbPath, temp);
  fs.renameSync(temp, target);
  pruneBackups(backupsDir, retain);
  return target;
}

function readRecordedVersion(versionStatePath) {
  if (!versionStatePath || !fs.existsSync(versionStatePath)) return null;
  try {
    const value = JSON.parse(fs.readFileSync(versionStatePath, 'utf8'));
    return typeof value?.version === 'string' ? value.version : null;
  } catch {
    return null;
  }
}

function needsVersionBackup(versionStatePath, currentVersion) {
  const current = String(currentVersion || '').trim();
  if (!current) return false;
  const previous = readRecordedVersion(versionStatePath);
  return previous !== current;
}

function recordDesktopVersion(versionStatePath, currentVersion) {
  const current = String(currentVersion || '').trim();
  if (!versionStatePath || !current) return;
  fs.writeFileSync(versionStatePath, JSON.stringify({
    version: current,
    recorded_at: new Date().toISOString(),
  }, null, 2), 'utf8');
}

function queueDatabaseImport({ sourcePath, pendingImportPath } = {}) {
  const source = path.resolve(String(sourcePath || ''));
  if (!isSqliteDatabase(source)) {
    throw new Error('The selected file is not a valid SQLite AMS database.');
  }

  const payload = {
    source_path: source,
    requested_at: new Date().toISOString(),
  };
  fs.writeFileSync(pendingImportPath, JSON.stringify(payload, null, 2), 'utf8');
  return payload;
}

function applyPendingDatabaseImport({
  dbPath,
  backupsDir,
  pendingImportPath,
  retain = 20,
} = {}) {
  if (!fs.existsSync(pendingImportPath)) return null;

  let pending;
  try {
    pending = JSON.parse(fs.readFileSync(pendingImportPath, 'utf8'));
  } catch (error) {
    fs.rmSync(pendingImportPath, { force: true });
    throw new Error(`Desktop database import request is invalid: ${error.message}`);
  }

  const sourcePath = path.resolve(String(pending?.source_path || ''));
  if (!isSqliteDatabase(sourcePath)) {
    fs.rmSync(pendingImportPath, { force: true });
    throw new Error('The database selected for import is missing or invalid.');
  }

  if (isSqliteDatabase(dbPath)) {
    createDatabaseBackup({
      dbPath,
      backupsDir,
      force: true,
      retain,
    });
  }

  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const importTemp = `${dbPath}.import.tmp`;
  fs.copyFileSync(sourcePath, importTemp);

  if (!isSqliteDatabase(importTemp)) {
    fs.rmSync(importTemp, { force: true });
    throw new Error('The copied database failed SQLite validation.');
  }

  fs.rmSync(dbPath, { force: true });
  fs.renameSync(importTemp, dbPath);
  fs.rmSync(pendingImportPath, { force: true });

  return {
    imported: true,
    sourcePath,
    dbPath,
  };
}

module.exports = {
  ensureDesktopDataLayout,
  timestampForFile,
  isSqliteDatabase,
  listBackups,
  pruneBackups,
  createDatabaseBackup,
  readRecordedVersion,
  needsVersionBackup,
  recordDesktopVersion,
  queueDatabaseImport,
  applyPendingDatabaseImport,
};
