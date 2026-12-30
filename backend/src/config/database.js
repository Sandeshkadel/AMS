const initSqlJs = require('sql.js');
const path = require('path');
const fs = require('fs');
const { acquireDatabaseWriter, assertRegularDatabaseFile } = require('./databaseWriter');

const defaultDataDir = path.join(__dirname, '../../data');
const configuredDbPath = process.env.AMS_DB_PATH
  ? path.resolve(process.env.AMS_DB_PATH)
  : path.join(defaultDataDir, 'ams.db');
const dataDir = path.dirname(configuredDbPath);
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
// Resolve parent aliases/junctions before deriving every sidecar path.
const dbPath = path.join(fs.realpathSync(dataDir), path.basename(configuredDbPath));
const tempDbPath = `${dbPath}.tmp`;
const backupDbPath = `${dbPath}.bak`;

function writeDurableFile(filePath, buffer) {
  const fd = fs.openSync(filePath, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, buffer);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function recoverDatabaseFile() {
  assertRegularDatabaseFile(dbPath);
  assertRegularDatabaseFile(backupDbPath);
  assertRegularDatabaseFile(tempDbPath);
  // Preserve ambiguous commit evidence even when a primary file exists.
  // Do not let the next successful write truncate an interrupted .tmp.
  if (fs.existsSync(tempDbPath)) {
    throw new Error('Database recovery required: interrupted temporary database exists. Preserve primary, backup and temp files and inspect before startup.');
  }
  if (fs.existsSync(dbPath)) return;
  if (fs.existsSync(backupDbPath)) {
    fs.copyFileSync(backupDbPath, dbPath, fs.constants.COPYFILE_EXCL);
  }
}

function replaceDatabaseFile(buffer) {
  writeDurableFile(tempDbPath, buffer);

  if (fs.existsSync(backupDbPath)) fs.rmSync(backupDbPath, { force: true });
  if (fs.existsSync(dbPath)) fs.renameSync(dbPath, backupDbPath);

  try {
    fs.renameSync(tempDbPath, dbPath);
  } catch (error) {
    if (!fs.existsSync(dbPath) && fs.existsSync(backupDbPath)) {
      fs.renameSync(backupDbPath, dbPath);
    }
    throw error;
  }
}

// Wrapper around sql.js that provides a better-sqlite3 compatible API
class DatabaseWrapper {
  constructor(sqlDb, persist = replaceDatabaseFile) {
    this._db = sqlDb;
    this._persist = persist;
    this._dirty = false;
    this._transactionDepth = 0;
    this._dirtyStack = [];
    this._persistenceFailed = false;
  }

  assertAvailable() {
    if (this._persistenceFailed) {
      throw Object.assign(new Error('Database persistence failed. AMS is unavailable until recovery; do not retry the operation.'), {
        code: 'AMS_DATABASE_UNAVAILABLE', statusCode: 503,
      });
    }
  }

  isAvailable() {
    return !this._persistenceFailed;
  }

  _persistIfCommitted() {
    if (this._transactionDepth === 0) this.save();
  }

  prepare(sql) {
    return {
      all: (...params) => {
        this.assertAvailable();
        const stmt = this._db.prepare(sql);
        try {
          if (params.length > 0) stmt.bind(params);
          const rows = [];
          while (stmt.step()) {
            rows.push(stmt.getAsObject());
          }
          return rows;
        } finally {
          stmt.free();
        }
      },
      get: (...params) => {
        this.assertAvailable();
        const stmt = this._db.prepare(sql);
        try {
          if (params.length > 0) stmt.bind(params);
          let row = null;
          if (stmt.step()) row = stmt.getAsObject();
          return row || undefined;
        } finally {
          stmt.free();
        }
      },
      run: (...params) => {
        this.assertAvailable();
        try {
          this._db.run(sql, params);
          const changes = this._db.getRowsModified();
          // Get last insert rowid
          let lastInsertRowid = 0;
          try {
            const result = this._db.exec('SELECT last_insert_rowid() as id');
            if (result.length > 0 && result[0].values.length > 0) {
              lastInsertRowid = result[0].values[0][0];
            }
          } catch (_) {}
          this._dirty = true;
          this._persistIfCommitted();
          return { changes, lastInsertRowid };
        } catch (err) {
          throw err;
        }
      },
    };
  }

  exec(sql) {
    this.assertAvailable();
    const statement = String(sql || '').trim();
    const isBegin = /^BEGIN(?:\s|;|$)/i.test(statement);
    const isCommit = /^COMMIT(?:\s|;|$)/i.test(statement);
    const isRollback = /^ROLLBACK(?:\s|;|$)/i.test(statement) && !/^ROLLBACK\s+TO\b/i.test(statement);
    // Strip comments and CREATE TRIGGER ... END blocks so trigger-internal
    // BEGIN ... END keywords are not mistaken for transaction control.
    const strippedForTxCheck = statement
      .replace(/--[^\r\n]*/g, '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\bCREATE\s+(?:TEMP(?:ORARY)?\s+)?TRIGGER\b[\s\S]*?\bEND\s*;/gi, '');
    const statements = strippedForTxCheck
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    const hasTxStatement = statements.some((s) => /^(?:BEGIN|COMMIT|ROLLBACK)(?:\s|$)/i.test(s));

    if (statements.length > 1 && hasTxStatement) {
      throw new Error('Multi-statement exec() with transaction control is not allowed; use transaction(fn) instead.');
    }

    this._db.run(sql);

    if (isBegin) {
      this._dirtyStack.push(this._dirty);
      this._transactionDepth += 1;
      return;
    }

    if (isRollback) {
      this._transactionDepth = Math.max(0, this._transactionDepth - 1);
      this._dirty = this._dirtyStack.length > 0 ? this._dirtyStack.pop() : false;
      return;
    }

    this._dirty = true;

    if (isCommit) {
      this._transactionDepth = Math.max(0, this._transactionDepth - 1);
      if (this._dirtyStack.length > 0) this._dirtyStack.pop();
      this._persistIfCommitted();
      return;
    }

    this._persistIfCommitted();
  }

  pragma(str) {
    this.assertAvailable();
    try {
      this._db.run(`PRAGMA ${str}`);
    } catch (error) {
      console.warn(`SQLite PRAGMA "${str}" failed:`, error.message);
    }
  }

  save() {
    this.assertAvailable();
    // Never export a database while a transaction is open.
    if (!this._dirty || this._transactionDepth > 0) return;
    try {
      this._persist(Buffer.from(this._db.export()));
      this._dirty = false;
    } catch (cause) {
      // SQL may already be committed in memory. Retrying automatically could
      // persist an operation that the caller was told failed. Fail closed.
      this._persistenceFailed = true;
      console.error('AMS database persistence failed; stop and inspect database files before restarting.', cause.message);
      this.assertAvailable();
    }
  }

  getRowsModified() {
    this.assertAvailable();
    return this._db.getRowsModified();
  }

  /**
   * Executes fn inside a single SQLite transaction so sql.js persists to disk
   * at most once on COMMIT (and rolls back cleanly on error). Matches the
   * better-sqlite3 transaction() contract for future engine migration.
   */
  transaction(fn) {
    this.assertAvailable();
    this.exec('BEGIN');
    try {
      const result = fn();
      this.exec('COMMIT');
      return result;
    } catch (error) {
      try { this.exec('ROLLBACK'); } catch (_) {}
      throw error;
    }
  }
}

let wrapper = null;
let writer = null;
let initialization = null;
let autosaveTimer = null;

function startAutosaveTimer() {
  if (autosaveTimer) return;
  autosaveTimer = setInterval(() => {
    if (!wrapper?.isAvailable()) return;
    try { wrapper.save(); } catch (_) {
      // save() latches the failure; do not crash or retry an uncertain commit.
    }
  }, 3000);

  // Autosave is a background safety net. It must never keep a CLI process,
  // test worker, or graceful shutdown alive by itself.
  autosaveTimer.unref?.();
}

function initDatabase() {
  if (wrapper) {
    wrapper.assertAvailable();
    return Promise.resolve(wrapper);
  }
  if (!initialization) {
    initialization = initializeOwnedDatabase().finally(() => { initialization = null; });
  }
  return initialization;
}

async function initializeOwnedDatabase() {
  // Acquire before reading/recovering any snapshot or running migrations.
  writer = acquireDatabaseWriter(dbPath);
  try {
    return await loadOwnedDatabase();
  } catch (error) {
    // No wrapper means startup did not expose a writable database.
    // Leave ambiguous committed state marked for inspection otherwise.
    if (!wrapper) {
      writer.release();
      writer = null;
    }
    throw error;
  }
}

async function loadOwnedDatabase() {
  recoverDatabaseFile();
  const SQL = await initSqlJs();
  let sqlDb;
  if (fs.existsSync(dbPath)) {
    const fileBuffer = fs.readFileSync(dbPath);
    sqlDb = new SQL.Database(fileBuffer);
    try {
      const check = sqlDb.exec('PRAGMA quick_check');
      if (check.length !== 1 || check[0].values.length !== 1 || check[0].values[0][0] !== 'ok') {
        throw new Error('Database integrity check failed; preserve database files and recover from a verified backup.');
      }
    } catch (error) {
      sqlDb.close();
      throw error;
    }
  } else {
    sqlDb = new SQL.Database();
  }
  wrapper = new DatabaseWrapper(sqlDb);
  wrapper.pragma('journal_mode = WAL');
  wrapper.pragma('foreign_keys = ON');
  wrapper.save();
  startAutosaveTimer();
  console.log(`SQLite connected to ${dbPath}`);
  return wrapper;
}

function getDb() {
  return wrapper;
}

function saveDatabase() {
  if (wrapper) wrapper.save();
}

function testConnection() {
  if (!wrapper) return false;
  try {
    wrapper.prepare('SELECT 1').get();
    return true;
  } catch (err) {
    console.error('SQLite connection failed:', err.message);
    return false;
  }
}

function isDatabaseAvailable() {
  return !!wrapper?.isAvailable();
}

// The HTTP server owns graceful signal handling. Committed writes are already
// persisted synchronously; never flush an open/failed transaction at exit.
process.on('exit', (code) => {
  if (!writer || !isDatabaseAvailable() || code !== 0 || wrapper._transactionDepth !== 0) return;
  try {
    wrapper.save();
    writer.release();
  } catch (error) {
    console.error('AMS database shutdown requires inspection:', error.message);
    process.exitCode = 1;
  }
});

module.exports = { initDatabase, getDb, saveDatabase, testConnection, isDatabaseAvailable, getDatabasePath: () => dbPath, DatabaseWrapper };
