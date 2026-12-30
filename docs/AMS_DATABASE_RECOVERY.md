# AMS localhost database ownership and recovery

Scope: the sql.js localhost backend and other AMS entrypoints using the same database configuration. Do not run two instances or use an older AMS version against the same file. Supported local filesystem only; a network share, direct third-party writer or administrator removing a marker is outside this protection.

## Normal operation

AMS acquires an exclusive `.writer.lock` marker before opening/recovering the SQLite image. Clean shutdown removes only its own marker. A failed write, interrupted transaction at exit, or forced termination may intentionally retain the marker. It is **not** a lease; never delete it automatically based on timestamp or PID. Database files are regular files, not symlinks or hard-link aliases. The parent is canonicalized. Existing `.tmp` files stop startup, even when a primary and backup exist.

## Recovery workflow (operator-owned)

1. Stop the AMS backend gracefully; verify there are no other AMS Node, desktop, CLI or service processes using the same database. Disable any automatic restart during inspection. Do not rely on a PID alone.
2. Copy the primary database, `.bak`, `.tmp` and `.writer.lock` (where present) to a new private recovery directory. Verify SHA-256 hashes and preserve the original files. Do not expose employee data or the marker's host metadata.
3. Open copies only using a read-only SQLite inspection tool. Verify integrity, expected schema, attendance and audit counts, last acknowledged operations and the backup timestamp. A structurally valid temp image is not proof that its transaction was acknowledged.
4. If primary is healthy and the last operation's outcome is understood, archive the stale marker and any ambiguous temp file outside the active database directory **only after confirming no writer exists**. If primary is missing/corrupt or the outcome is unclear, choose a verified recovery image with owner approval. Never automatically promote a temp file.
5. Restart one AMS process; check health, counts, audit history, attendance and a sample report before allowing edits or device sync. Record recovery actions. Preserve all recovery artifacts.

A failed first mutation can be uncertain even though later HTTP requests return 503. Do not blindly retry. The marker does not provide power-loss durability or replace a verified backup strategy. Native file-backed SQLite evaluation remains separate.
