# Database Scaling Note (`sql.js` → `better-sqlite3` + WAL)

AMS currently uses `sql.js` (pure WebAssembly SQLite) wrapped by `DatabaseWrapper` in `backend/src/config/database.js`. That keeps Windows and Linux Electron packaging free of native C++ rebuilds, and `DatabaseWrapper.transaction(fn)` ensures multi-row batches perform **one** atomic disk rewrite on `COMMIT`.

## When to Migrate to `better-sqlite3` + WAL

Plan the swap only when **any** of these conditions are met:
- The SQLite database file exceeds **~50 MB** (full-file `export()` + `fsync` pauses become noticeable).
- Write concurrency grows beyond a single office node/process.
- Automated pulls/imports write thousands of rows per minute.

## Migration Checklist (Requires Native Build Validation)
1. Install `better-sqlite3` in both `backend/package.json` and `desktop/package.json` (same exact pinned version — enforced by `npm run check:deps`).
2. Configure `@electron/rebuild` / `electron-builder` native module rebuilds for Windows x64 and Ubuntu x64.
3. Enable WAL mode on open:
   - `PRAGMA journal_mode = WAL;`
   - `PRAGMA synchronous = NORMAL;`
   - `PRAGMA busy_timeout = 5000;`
4. Swap the `DatabaseWrapper` backing engine in `backend/src/config/database.js` (its `prepare`, `exec`, `pragma`, and `transaction` API already matches `better-sqlite3`).
5. Update backup/recovery helpers (`databaseWriter.js`, `dataSafety.js`) to copy `-wal` and `-shm` sidecars or use SQLite's online `.backup()` API.
6. Verify full test suite, isolated acceptance, and both Windows/Linux Electron installers before cutting over any live database.
