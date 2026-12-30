const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const os = require('node:os');

function assertRegularDatabaseFile(filePath) {
  let stat;
  try { stat = fs.lstatSync(filePath); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
    throw new Error('Unsafe database file or alias. Use a regular, single-link database file: ' + filePath);
  }
}

// Exclusive creation is atomic on supported local filesystems. This is an
// application writer marker, NOT a lease or an OS-held SQLite file lock.
// No time/PID-based automatic deletion: PID reuse, pauses and other hosts
// make those heuristics unsafe. All AMS writers must use this protocol.
function acquireDatabaseWriter(dbPath) {
  const marker = dbPath + '.writer.lock';
  const owner = JSON.stringify({
    version: 1, token: randomUUID(), pid: process.pid,
    hostname: os.hostname(), started_at: new Date().toISOString(),
  }) + '\n';
  let fd;
  try { fd = fs.openSync(marker, 'wx', 0o600); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw Object.assign(new Error(
      'AMS database writer marker already exists. Stop other AMS instances or inspect an interrupted shutdown before recovery: ' + marker
    ), { code: 'AMS_DATABASE_WRITER_LOCKED' });
  }
  // If writing the marker itself fails, leave it in place for inspection.
  try { fs.writeFileSync(fd, owner); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }

  let released = false;
  return {
    release() {
      if (released) return;
      let current;
      try {
        assertRegularDatabaseFile(marker);
        current = fs.readFileSync(marker, 'utf8');
      } catch (error) {
        // Test harnesses may remove their owned disposable directory first.
        if (error.code === 'ENOENT') { released = true; return; }
        throw error;
      }
      if (current !== owner) throw new Error('Database writer marker ownership changed; refusing to remove it.');
      fs.unlinkSync(marker);
      released = true;
    },
  };
}

module.exports = { acquireDatabaseWriter, assertRegularDatabaseFile };
