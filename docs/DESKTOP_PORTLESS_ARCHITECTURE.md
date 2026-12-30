# AMS Portless Desktop Architecture

## Direction

AMS will remain one codebase with separate runtime targets:

- Web: React + Express over HTTPS
- Desktop: React + Electron IPC, no localhost HTTP server
- Bridge: lightweight standalone gateway when Desktop is not installed

The Desktop edition keeps its database local. Remote K40 access uses a separate gateway/relay channel and does not make the local AMS database remote.

## Desktop runtime

```text
AMS Desktop.exe
  |
  +-- ams://app React UI
  |
  +-- secure preload IPC
  |
  +-- shared AMS services/repositories
  |
  +-- local ams.db
  |
  +-- direct K40 driver
  |
  +-- built-in signed Gateway Agent
```

The Electron renderer has:
- `contextIsolation: true`
- `nodeIntegration: false`
- `sandbox: true`

The renderer does not receive direct filesystem, database, Node, or device access.

## Web compatibility

The frontend continues importing the existing `services/api.js`.

- Browser/Web runtime: Axios calls `/api` exactly as before.
- Desktop runtime: the Axios adapter forwards the same request shape through Electron IPC.

This keeps page components shared and allows APIs to move from Express controllers to shared services incrementally without duplicating the UI.

## Phase plan

### Phase 1 — Portless foundation

Status: implemented and locally verified on Windows on `feature/desktop-portless-foundation`.

Current scope:
- custom `ams://app` protocol serves the production React build
- no localhost backend/server is started
- existing local AMS database is used during development
- shared database migration function is used by Web and Desktop
- Desktop uses the same local auth user/password records
- Desktop IPC implements login/session plus Dashboard read APIs
- Socket.IO is intentionally disabled in Desktop Phase 1; realtime events move to IPC later
- Web remains on the existing HTTP/Socket.IO path

Supported Desktop API calls in Phase 1:
- `POST /auth/login`
- `GET /auth/me`
- `POST /auth/logout`
- `GET /health`
- `GET /attendance/stats`
- `GET /attendance/summary`
- `GET /attendance`
- `GET /settings`
- `GET /devices`

Unsupported Desktop endpoints return `DESKTOP_API_NOT_IMPLEMENTED` rather than silently falling back to HTTP.

Commands:

```powershell
npm run desktop:install
npm run verify:desktop
npm run verify:all
npm run desktop:dev
```

`verify:all` is the repository-wide software gate: backend tests, frontend
lint/build, Desktop checks/tests, relay checks/tests, and the Bridge build check.
It intentionally does not create the Windows installer or claim physical K40 or
cross-network validation.

### Phase 2 — Core desktop API coverage

Status: implemented and locally verified through the installed Desktop workflow.

The current Desktop IPC adapter now covers every API call used by the routed AMS pages:

- Departments: list/create/update/delete
- Employees: list/create/update/archive/get/push-to-device
- Records: raw list, daily summary/stats, formatted attendance, slot mapping, manual punch, edits/deletes, bulk mark/delete, day status, punctuality
- Holidays: list/create/update/delete
- Leaves: attendance-driven leave list and sandwich details
- Reports: monthly summary plus Attendance/Formatted/Monthly Excel and CSV exports
- Settings: read/write
- Devices: list/create/update/delete, bridge status, test, connect/disconnect, status/info, pull/sync logs, auto-sync controls

Report/download buffers are transported as bytes through IPC; no localhost download endpoint is introduced.

No Web endpoint was removed or changed to Desktop-only behavior.

Remaining Desktop-specific limitation after Phase 2:
- Socket.IO is still intentionally disabled in Desktop. Live attendance/device events will move to IPC event subscriptions in Phase 4.
- automatic device reconnect on Desktop startup is deferred to Phase 4; explicit Connect/Test/Pull actions are available now.

### Phase 3 — Desktop local data packaging

Status: implemented and locally installer-verified.

Implemented:
- packaged database path: `%APPDATA%\MIH Group\AMS\data\ams.db`
- rotating backups under `%APPDATA%\MIH Group\AMS\backups`
- forced pre-migration backup when the Desktop app version changes
- crash-recovery behavior remains provided by the shared sql.js database layer
- fresh-install administrator setup in the existing login UI
- optional first-run import of an existing AMS `.db` file
- database import is queued and applied only before the database is opened
- Electron Builder NSIS x64 installer
- application runtime staging includes backend source + built React frontend, but no database or `.env`
- installer/uninstaller does not delete AppData
- release output copied to `Documents\AMS-Releases` with SHA-256 manifest

Commands:

```powershell
npm run desktop:install
npm run verify:desktop
npm run desktop:dev
npm run release:desktop
```

The installed application is still portless: React is loaded through `ams://app` and application calls use Electron IPC rather than a localhost Express listener.

### Phase 4 — Direct device + realtime IPC

Status: implemented in code; physical K40 validation pending office-network access.

Implemented:
- Desktop auto-connects active auto-sync devices on startup
- existing ConnectionManager and SyncService are reused
- device lifecycle and `attendance:new` events are published to local subscribers as well as Web Socket.IO
- Desktop renderer receives the same event names through narrow Electron IPC
- the frontend socket facade uses Socket.IO on Web and IPC on Desktop
- clean Desktop shutdown stops auto-sync and direct device sessions

No second K40 connection stack was introduced.

### Phase 5 — Built-in Gateway Agent

Status: implemented in code; public relay + physical K40 validation pending.

The Desktop can optionally act as an office Gateway. Remote Access is disabled by default.

When enabled:
- the office Desktop opens an outbound relay WebSocket connection
- no inbound LAN/router port is required
- K40 port 4370 stays private
- remote commands are executed through the same local device services used by normal AMS
- the Gateway never exposes arbitrary Node, shell, filesystem or LAN proxy access

Desktop UI:
- Settings → Device Integration → Remote Access
- Devices → Remote Office Gateways

### Phase 6 — Cryptographic gateway identity

Status: implemented and mock-testable without a K40.

Implemented:
- per-installation Ed25519 key pair
- private key encrypted through Electron `safeStorage` / Windows protected storage before it is written to AppData
- random installation ID + public key registration
- canonical signed envelopes
- timestamps and short freshness windows
- replay nonce tracking
- explicit remote biometric action allowlist
- 8-digit short-lived pairing codes
- pairing-attempt rate limiting
- office-side list of authorized remote Desktops
- immediate authorization revocation

User login passwords/password hashes are never used as Gateway credentials.

Current allowlist:
- `devices.list`
- `device.status`
- `device.test`
- `device.connect`
- `device.disconnect`
- `device.info`
- `attendance.pull`
- `users.list`
- `users.sync`

### Phase 7 — Relay service

Status: implemented; public WSS deployment pending hosting selection.

The provider-independent service lives under `relay/`.

It provides:
- signed Gateway/client registration
- online Gateway presence
- short-lived pairing codes
- persisted public identities + authorization relationships
- request/response correlation
- replay rejection
- command allowlist enforcement
- authorization revocation

It does not persist:
- AMS attendance databases
- employee records
- AMS user passwords
- installation private keys
- pairing codes after process memory/expiry

Internet deployment must put the relay behind TLS and expose a `wss://` URL.

Commands:

```powershell
npm run relay:install
npm run relay:check
npm run relay:dev
npm run release:relay
```

### GUI-managed private relay test

AMS Desktop packages the relay runtime for private cross-network testing without
Node.js, repository files, or a terminal on the office PC.

In **Settings → Device Integration → Remote Access**, **Start private relay**:

- verifies that Tailscale is installed, signed in, and online
- starts the relay only on `127.0.0.1:8787`
- publishes only `/ams-relay` through Tailscale Serve over HTTPS/WSS
- enables this Desktop as the office Gateway
- displays the `wss://.../ams-relay` address to copy to the remote Desktop
- restores the private relay automatically when AMS starts

The Electron renderer cannot execute processes or provide command arguments. It
can request only fixed private-relay start, status, stop, and official-download
operations from the main process. Stopping the feature removes only the fixed
`/ams-relay` HTTPS mapping instead of resetting unrelated Tailscale Serve state.

Tailscale remains a test transport, not a bundled dependency. Both PCs must have
Tailscale installed and signed in to an authorized tailnet. The final no-extra-
software customer path remains a hosted public WSS relay.

### Phase 8 — Remote K40 client

Status: implemented for AMS Desktop; real cross-network K40 validation pending.

A paired remote Desktop can:
- discover the office Gateway's actual configured device inventory
- see Gateway online/offline presence
- Test device handshake
- request device information
- Connect / Disconnect
- Pull Logs on the office AMS with request-correlated progress
- view a read-only inventory of users currently stored on the office K40
- explicitly confirm synchronization of all AMS-mapped employees to the office K40

Terminal-user create, edit, and delete operations remain local-only. They are not
part of the remote command allowlist or exposed by the remote Desktop UI.

The two computers do not need to share the same AMS database or local device IDs. Device IDs are discovered from the office Gateway.

Remote Pull Logs executes against the office Gateway's local AMS database; the relay itself does not become an attendance database.

Remote command deadlines are shared by the relay and Desktop client so the client
does not abandon an operation before the relay can return its authoritative result:
- ordinary status/control commands: 30 seconds
- device-user inventory: 60 seconds
- attendance pulls and bulk user synchronization: 5 minutes
- the remote Desktop waits an additional 5-second transport grace period

Pull progress is transient. The office Gateway forwards only progress for the
active request, the relay delivers it only to the authorized requesting Desktop,
and the relay does not persist it.

### Offline device-data transfer

Status: implemented as a connection-independent fallback for Web and Desktop.

The **Data Transfer** workspace lets an office operator export one versioned
`.ams-device-data.json` file after a fresh device pull. The package contains:

- sanitized terminal users (ID, display name, privilege, and card number)
- non-sensitive AMS employee-code/name mapping hints when available
- raw attendance events needed by the existing idempotent ingest pipeline
- source-device metadata, export time, schema version, and SHA-256 integrity checksum

It deliberately excludes fingerprint templates, terminal PINs/passwords, AMS
login data, settings, and the AMS SQLite database. The current `zkteco-js`
connector does not expose a supported portable fingerprint/database backup.

On another AMS installation, the operator previews every device user, that
user's punch count, and the expected AMS action. The operator can select users
individually or select all non-conflicting users. Selected known employee codes
are linked or recreated; selected device-only users become AMS employees with
deterministic local employee codes. Only attendance belonging to the selected
users is processed. Conflicting mappings remain unselected and visible for
review instead of silently staging misleading partial results.

The completion summary distinguishes new, duplicate, unmatched, and failed
punches and includes the imported date range. **View imported records** opens
the Records workspace on that exact range, avoiding the normal current-day
filter hiding historical imports. Re-importing the same file uses the same
device identity and ingest keys, so it does not duplicate attendance; it also
allows punches staged by an older import to be processed after their user is
selected and mapped.

Imported sources are stored as inactive offline device identities. They never
auto-connect to the copied office LAN address and do not appear in the normal
physical Devices workspace. A separate import-history table records counts and
outcomes without retaining another copy of the transfer file.

### Desktop-only end-to-end validation

The automated localhost integration uses two independent Ed25519 installation
identities with the real `GatewayManager`, `RemoteGatewayClient`, and relay. It
verifies pairing, online discovery, Pull Logs progress/result routing, access
revocation, and immediate post-revocation denial. The executor is a deterministic
fake K40 boundary, so this test does not claim physical terminal or public-network
coverage.

The Electron entrypoint has also been launched successfully against an isolated
temporary database. A visual native-window smoke test remains required before the
Windows release because the current automation host could not expose the Electron
window for inspection.

### Phase 9 — Release targets

Status: implemented.

Provider-independent commands:

```powershell
npm run release:desktop
npm run release:web
npm run release:bridge
npm run release:relay
```

Specialized cPanel packaging remains available:

```powershell
npm run release:cpanel
npm run release:cpanel:web-only
```

Release roles:
- `release:desktop`: portless Windows AMS installer
- `release:web`: clean Node + built React ZIP with no database or `.env`
- `release:bridge`: standalone Windows office Bridge installer
- `release:relay`: provider-independent signed device-relay ZIP

The Web package is independent of the hosting provider. The relay is also packaged separately so changing website hosting does not force a change to the office Gateway architecture.

### Deferred environment validation

These checks intentionally remain pending until the required environment is available:

1. direct K40 connect/reconnect from installed Desktop
2. realtime punch → IPC → UI update
3. Pull Logs while realtime mode is active
4. office Gateway + remote Desktop across two different internet connections
5. public `wss://` relay TLS/reverse-proxy behavior
6. latency/timeouts during actual K40 commands over the relay
7. final release build/signing smoke test for Desktop v0.3.0

## Safety rules

- Existing Web behavior is preserved during migration.
- Never expose K40 port 4370 publicly.
- Never expose arbitrary Node/OS execution over IPC or relay.
- Never duplicate business rules between Web and Desktop; move shared rules into services.
- Never overwrite the local AMS database during Desktop updates.
- Each phase must pass the existing backend tests, frontend lint/build, and Desktop-specific checks before the next phase.
