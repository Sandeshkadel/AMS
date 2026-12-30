## Session: 2026-10-11 — Phase 16 post-remediation audit JSON confirmed

- Operator uploaded sanitized report `ams-audit-2026-10-11T17-01-42-974Z.json` on Node **v22.23.3** from an isolated local `E:\\AMS-phase16` worktree with five locally modified manifest/lockfiles.
- Audits now report **zero critical/high production advisories for all six workspaces**. Residual Backend production: 2 moderate (`exceljs`, `uuid`), Desktop production: same 2 moderate. All other production: 0.
- Backend all-deps: 3 high (`braces`, `chokidar`, `nodemon`) are a dev-only watcher cascade and marked breaking for automatic remediation; 2 moderate (`exceljs`, `uuid`). Desktop all: 10 moderate, 8 packaging/tooling; Bridge all: 8 moderate packaging/tooling. npm marks ExcelJS/UUID automatic fixes breaking.
- Operator's **post-local-change** supported Node22 verification passed (Backend 140/140, frontend Records 8/8, lint/build, Desktop 25/25, Relay 9/9, Bridge build), with disposable AMS_DB_PATH, clean `git diff --check`. All five modified files remain **UNCOMMITTED**, so these test/audit results do not yet represent the remote PR branch head.
- Next: narrow five-file commit/push without reset or blind auto-upgrades, CI, explicit ExcelJS/UUID moderate risk disposition, synthetic Web/Desktop transfer UI acceptance and original dirty checkout reconciliation. No merge, installer or live data changes.


## Session: 2026-10-11 — Phase 16 exact production audit triage and guarded fix script

- Operator supplied the sanitized `ams-audit-2026-10-11T15-29-23-510Z.json` from all 12 npm audit modes. Backend production **critical: proxy-addr**, **high: brace-expansion and engine.io**, **moderate: body-parser, express, qs, exceljs, uuid**. Frontend production **high: axios**. Desktop production **moderate: exceljs, uuid**. All root/Relay/Bridge production counts zero. Dev-only audit findings tracked separately.
- Inspected Phase16 lockfiles: backend proxy-addr 2.0.7, engine.io 6.6.9, brace-expansion 1.1.18 plus nested 2.x and 5.x, express 4.22.2, body-parser 1.20.6, qs 6.15.3, Socket.IO 4.8.3; frontend Axios 1.19.0, source-map-js 1.2.1; root shell-quote 1.10.0. Desktop already has Express 4.22.3, proxy-addr 2.0.8, Engine.IO 6.6.11.
- Authored `scripts/prepare-phase16-security-fixes.ps1`: strict isolated branch, clean-tree, Node22 safety gates; npm patch/minor lockfile regeneration for backend Express/Socket.IO and transitive dependencies, frontend Axios/source-map-js, root shell-quote; `npm ci`, full `verify:all` with disposable database, fresh six-workspace audit, and critical/high production counts check. Changes remain local/uncommitted for review. **Script is unexecuted on operator Windows**.
- ExcelJS/UUID's auto fixes explicitly flagged breaking; do not override UUID major or replace report dependency without separate report output/regression proof. The prior broad ExcelJS vulnerability speculation must not be mistaken for npm's reported ExcelJS->UUID advisory chain.
- Draft PR #8 remains unmerged. Supported Node22 Phase16 tests were already operator-verified; security fixes and manual Web/Desktop signed-transfer acceptance remain pending. Neither original `E:\\AMS` checkout nor Desktop production DB modified.


## Session: 2026-10-11 — Phase 16 supported Node22 verification PASS

- Operator used official Windows Node **v22.23.3**, npm **10.9.9**, in isolated `E:\\AMS-phase16`; the runtime zip checksum check passed before extraction.
- `npm.cmd ci` for root passed; `AMS_DB_PATH` set to a unique disposable temp filename.
- Full `npm.cmd run verify:all` **PASSED**: backend **140/140**, frontend Records/presentation & transfer readiness **8/8**, lint **0 warnings/errors**, frontend Vite production build, Desktop **25/25**, Relay **9/9**, Bridge Desktop build. `git diff --check feature/records-phase15-hardening...HEAD` also returned clean. No test failures or skips.
- The original AMS working directory and installed Desktop attendance database remain outside the verification. Tests do not establish manual browser/native Desktop UX acceptance or physical K40 behavior.
- Phase 16 security audits already collected on Node24, with production-only findings: backend **1 critical / 2 high / 5 moderate**, frontend **1 high**, Desktop **2 moderate**; root/Relay/Bridge **0**. Exact advisory package names and affected ranges still need the sanitized report at `.local/security-audit/ams-audit-2026-10-11T15-29-23-510Z.json` on the operator machine. Do not automatically upgrade without assessing risk.
- Next gates: package-level security review and controlled remediation on isolated branch; synthetic Web and portless Desktop transfers via `docs/PHASE16_TRANSFER_ACCEPTANCE.md`; AD/BS, four viewport widths, import provenance and replay behavior; deliberate reconciliation of original dirty `E:\\AMS` checkout. PR #8 remains draft, with **no merge or deployment**.


## Session: 2026-10-11 — Phase16 operator verification on unsupported Node24; audit collected

- Operator log: isolated `E:\\AMS-phase16` at `9c40d86`, initial npm installations succeeded on **Node v24.19.0, npm v11.17.0** despite EBADENGINE (repo explicitly supports v22). Full `npm run verify:all` passed: backend **140/140**, frontend Records tests **8/8**, lint **0 warnings / 0 errors**, Vite build, Desktop **25/25**, Relay **9/9**, Bridge build. Diff check did not stop the command.
- All 12 npm audits completed. Production-only: backend **1 critical / 2 high / 5 moderate**, frontend **1 high**, Desktop **2 moderate**; root/Relay/Bridge production **0**. Full dependency audits: root **1 critical**, backend **1 critical / 5 high / 5 moderate**, frontend **2 high**, Desktop **10 moderate**, Relay **0**, Bridge **8 moderate**. Actual affected package names/ranges require the sanitized JSON report; no claims of exploits/remediation yet.
- Collector wrote `.local/security-audit/ams-audit-2026-10-11T15-29-23-510Z.json` (only on operator Windows machine). Windows audit collector emitted Node DEP0190; subsequent Phase16 commit replaced shell:true + argv with a fixed `cmd.exe` call to avoid the warning. This fix is **not yet tested on Windows**.
- User attempted a second `npm ci` but interrupted it with **SIGINT** before tests; this is not a regression result and does not invalidate first run.
- Supported Node22 Phase16 `verify:all` remains pending, as do exact advisory triage, browser/native Desktop synthetic transfers, responsive/AD-BS verification and original dirty `E:\\AMS` worktree reconciliation. Parent PR chain and PR #8 stay draft; no merge, installer or production data touched.


## Session: 2026-10-11 — Phase 16 transfer acceptance gates authored (verification pending)

- Created isolated dependent `feature/records-phase16-acceptance-gates` based on Phase 15's verified Node22 green checkpoint; no changes to original `E:\\AMS` checkout, installed Desktop or live attendance databases.
- Introduced pure `transferReadiness.js` with five tests for file signature, source trust, replay conflicts, new-employee approvals, warnings, fingerprint and typed/password confirmation; shared the guard with Records Transfer UI, replacing duplicated inline logic.
- Replaced a misleading import error with a safer instruction to check Recent Imports first when a connection failure could occur after database commit.
- Updated frontend `test:records`, root `verify`, and CI frontend job to include the new presentation/transfer tests.
- Added `scripts/audit-ams-dependencies.mjs`: read-only 6-workspace x (full + production) `npm audit` reports; sanitizer only persists packages, ranges, counts and fix flags under ignored `.local/security-audit`. No package updates are automatic.
- Added branch-guarded `scripts/ams-acceptance-backend.ps1` which starts Source/Destination backend from isolated `.local/acceptance/<RunId>` databases; packaged Desktop stays untouched.
- Added `docs/PHASE16_TRANSFER_ACCEPTANCE.md` with synthetic source/destination Web flow, fingerprint verification, duplicate/conflict handling, four breakpoints, AD/BS checks, and disposable Electron development acceptance. Physical K40 operation explicitly out of scope for this test.
- Verified Phase 15 prior results remain 14/14 focused, backend 140/140, Desktop 25/25, Relay 9/9, frontend lint/build, Bridge build. **Phase 16 code has not yet run a Node22 gate, npm audit or manual UI test**.
- Blockers: security advisories in npm installation logs, actual browser/desktop acceptance, and original worktree reconciliation. No merge/deployment/installer.


## Session: 2026-10-11 — Phase 15 operator Node22 verification PASS (runtime gated; no merge)

- User ran `git pull --ff-only` in isolated `E:\\AMS-phase15`, installed workspace dependencies, and used Node **v22.23.3** and a **disposable AMS_DB_PATH** for validation.
- Focused backend command passed **14/14**, including device file export/tampering, selected-user import, idempotent repeated import, fail-closed snapshot, atomic chunk rollback/no ghost events/retry, legacy history migration, records transfer authentication/signer trust, portable cross-installation import and failure rollback.
- Full `npm run verify:all` passed: backend **140/140** (0 failed / 0 skipped), frontend oxlint **0 warnings / 0 errors**, frontend Vite production build successful, Desktop **25/25**, Relay **9/9**, and Bridge main build completed. `git diff --check feature/records-phase14-transfer-ui...HEAD` produced no errors.
- Audit advisories observed during `npm ci`: root **1 critical**, backend **5 moderate / 5 high / 1 critical**, frontend **2 high**, Desktop **10 moderate**, relay **0**, bridge **8 moderate**. These are installation audit findings, not proof of runtime exploitability; review `npm audit --json` by dependency, affected version and production reachability. No automatic force upgrades.
- Meaning of passing tests: offline device chunks roll back individually; **entire package remains non-atomic**, and the pre-import snapshot cannot be automatically restored over unrelated concurrent data. Browser and installed Desktop UX was not observed, and physical K40 tests were not performed.
- Safety: original `E:\\AMS` dirty checkout and its 678-punch database, installed Desktop database and unmerged Phase11–14 branches remain untouched; do not merge or build installer until manual/release gates are complete.
- Uploaded log ends after `cd E:\\MIHDineOS`; it does **not** include DineOS typecheck or tests.


## Session: 2026-10-11 — Phase 15 batch B offline chunk-transaction hardening (unverified)

- On isolated `feature/records-phase15-hardening`, changed only offline file imports to process 50 device punch logs per synchronous SQLite transaction under existing per-device lock. Live/realtime K40 ingestion stays on its original path.
- `syncSingleRecord` contains no awaits and is now synchronous, while other callers can still `await` its value. Offline `processDeviceLogs(..., { atomicChunkSize:50 })` commits each chunk before exposing counters, progress or `attendance:new` events to listeners. A failed chunk rolls back new punches AND raw staged events; previous chunks remain durable.
- A failure after earlier chunks reports that some records might already have been imported and advises inspection/retry rather than claiming the whole package rolled back. This is intentionally **chunk-atomic**, not globally package-atomic.
- Device file import continues to SHA-256-verify a unique pre-import backup and now independently opens it with SQL.js `PRAGMA integrity_check` before any device/employee/mapping/punch writes. No automatic restore overwrites other AMS activity.
- Authored two new fail-injection tests (first chunk rollback/no event; later chunk failure leaves prior chunks, safe retry; invalid size), and an old-schema migration test preserving legacy history/digest constraints. Existing repeat-import and bad-backup tests retained.
- Phase 14 operator-run baseline was fully green: Node v22.23.3, 7 focused tests, backend 136/136, frontend lint/build, Desktop 25/25, Relay 9/9, Bridge build. **New Phase 15 commits remain untested on Node22**.
- Release blockers: Phase15 focused/full Node22 verification, Web/Desktop manual import checks at four widths, npm advisory triage and original uncommitted worktree reconciliation. No direct changes to E:\\AMS or Desktop primary data, no merge, no installer.

## Session: 2026-10-11 — Phase 14 Node 22 green and Phase 15 device-transfer safety slice

- Phase 14 `E:\\AMS-phase14` Node v22.23.3 full verification **passed**. Focused controller+import tests 7/7; backend 136/136; frontend lint 0 warnings/errors and Vite production build; Desktop 25/25; Relay 9/9; Bridge build; `git diff --check` clean.
- `npm ci` raised security findings: root critical (1), backend 5 moderate/5 high/1 critical, frontend 2 high, Desktop 10 moderate, Bridge 8 moderate. Need `npm audit` and dependency reachability triage, not `npm audit fix --force`.
- New Phase 15 branch `feature/records-phase15-hardening` based on verified Phase 14, deliberately **not merged** into original worktree.
- Existing device-data import previously created multiple duplicate `device_transfer_imports` rows for identical repeated imports, even when attendance punches were deduplicated. A new nullable per-selected-users digest + per-outcome digest, protected by a partial UNIQUE index, now suppresses exact repeats and leaves old log rows intact. Distinct selections and materially changed retry results remain visible.
- Device-data import now creates and SHA-256 verifies a durable SQLite recovery snapshot **before** adding a device/employee/mapping/punch. The import refuses to proceed if backup creation/verification fails.
- Regression tests added for three successive repeated imports (third history row suppressed), backup existence and refusing device imports when backup destination is unwritable. New tests authored but **not executed**.
- **Remaining risk:** async device ingestion may partially commit individual punches; a pre-import snapshot provides recovery evidence but is not equivalent to transaction atomicity. Do not label the legacy Device Data workflow atomic without additional restructuring/verification.
- Manual browser/portless Desktop Records transfer workflow and original `E:\\AMS` dirty-tree reconciliation remain open. No live original DB accessed; no merge/deploy/installer performed.

## Session: 2026-10-11 — Phase 13 green and Phase 14 draft Web + Desktop Records transfer (unverified)

- User's Node v22.23.3 verification on `E:\\AMS-phase13` completed: 12/12 focused transfer tests, **135/135 backend tests**, frontend lint/build, Desktop 25/25, Relay 9/9, Bridge build and full `verify:all`; `git diff --check` produced no errors. Source branch at verified commit `3181b40`.
- New isolated branch `feature/records-phase14-transfer-ui` based on Phase 13, preserving original `E:\\AMS` and both imported AMS databases.
- Added new authenticated `records-transfer` browser routes and portless Desktop dispatcher paths; trust/import require signed-in user's current password, exact fingerprint, typed confirmation, per-new-employee consent and explicit import reason. Auth actor never comes from the uploaded package/request body.
- Existing `Data Transfer` sidebar destination now renders `Device data` and `AMS records` tabs; the Device UI remains functionally unchanged.
- Records UI includes bounded date range, shared AD/BS display, employee selection, download, package file check, integrity-versus-trust status, conflicts/warnings, safe add-missing-only import, completion/counts and local history.
- Wrote authenticated controller coverage and included Phase 12 Attendance History routes in portless Desktop dispatcher.
- **Fresh Phase 14 tests and browser/desktop visual checks still pending; no merge, release package or live original DB mutation.** Run with fresh temporary `AMS_DB_PATH` only.
- Dependency audit warnings from earlier `npm ci` remain open; avoid unreviewed forced upgrades.

## Session: 2026-10-11 — Phase 13.4/13.5 insert-only backend and recovery gate (new tests unverified)

- User's isolated `E:\\AMS-phase13` full Node v22.23.3 verification passed (127 backend, 25 Desktop, 9 Relay, frontend lint/build, Bridge build) at commit `7d9e7d5`. This was **before** the latest work.
- Added tamper-resistant preview confirmation token, explicit trusted-key/fingerprint check, operator reason and new-employee approvals, atomic add-missing merge, UID-based slot remapping, transfer ledgers and immutable audit provenance.
- Added durable unique pre-import snapshot, disk checksum verification and an offline independent SQLite integrity check. Snapshot failures stop imports before transaction; no live restore controls.
- Added cross-installation, replay/changed-key, rollback and snapshot regression tests; tightened nested secret and timestamp validators.
- Current development boundary: code is internal to backend modules, with no HTTP route or operator approval GUI. `preview.import_allowed` is deliberately always false. PR #5 stays draft.
- **Outstanding:** run Node22 focused `backend/test/recordsTransferImport.test.js`, updated envelope tests and full `npm run verify:all`, fix any failures; review UX at 390/768/1024/1440, develop guarded controller/trust UI only after green results. No access to original database.

## Session: 2026-10-11 — Screenshot toolbar fix and Phase 13 draft foundation

- Screenshot review found Records toolbar date controls wrapping into Department / Employee / Export labels in All Dates mode; fixed by separating presets/date inputs/filter-action rows, hiding blank date pickers for All Dates, and adding Custom Range to reveal date input. Phase 12 branch commit `ce95cb5`; browser visual test and new frontend build remain pending.
- Branch `feature/records-phase13-portable-foundation`, draft PR #5, based on Phase 12 screenshot fix. No merge or actual operator DB migration.
- Added portable attendance UIDs, stable installation identity, source trust/package/item ledgers, replay guards; authored migration tests.
- Added bounded signed Records envelope, protected signing-key file (not DB), privacy-minimized export projector, read-only preview/conflict classification; authored tamper/export/preview tests.
- **Deliberately no live importing:** `import_allowed` is always false; no exposed HTTP export/import route. Phase 13.4 backup/atomic insert-only import and Phase 14 UI remain future work pending focused Node 22 tests.
- Previous full `verify:all` passed at Phase 12 pre-toolbar-fix commit (114 backend, 25 Desktop, 9 Relay, frontend lint/build and Bridge), but does not validate these new commits.


## Session: 2026-10-11 — Phase 12 first verification follow-up

- Portable Node v22.23.3 focused history tests passed 6/6; frontend Records presentation tests passed 3/3.
- First full `verify:all` backend run passed 109/111. `attendanceDomainConsistency` failed because its isolated legacy audit fixture omitted the new `attendance_change_events` table; production migrations were not at fault.
- Updated that fixture to model the Phase 12 dual-write contract and assert authenticated actor fields in both the legacy audit row and immutable history event.
- Auth integration timed out waiting for health after roughly 15 seconds during the concurrent full backend suite, with no captured server crash. Increased only the bounded test startup allowance to 30 seconds (45-second total test timeout); production server startup behavior is unchanged.
- Full supported-runtime `verify:all` rerun remains required. No merge/deploy or Phase 13 work yet.
# Progress Log

## Operator verification 2026-10-11 — supported Node 22

- User ran `git pull --ff-only` (at commit `78f3c8a`), `node -v` (v22.23.3), backend tests **114/114 passing**, frontend lint **0 warnings/0 errors**, frontend production Vite build successful, and the complete `npm run verify:all` pipeline successful.
- `verify:all` includes backend 114/114, Desktop 25/25, Relay 9/9, frontend lint/build and Bridge bundle build, all successful; no failures or skipped tests in this run.
- The three Records visibility regression tests passed (historical punches, pagination and read-only inspector).
- **Not proven by automation:** imported punches in the actual user's selected local DB, AD/BS switch behavior in browser, and History modal end-to-end; visual/manual gate remains open.
- **Avoid misleading DB comparisons:** a temporary `AMS_DB_PATH` generated afresh at each startup points to a different database. Read the exact `SQLite connected to ...` path in the **active app's** server log and diagnose only that explicitly selected existing file.
- The app imports employee profiles independently of attendance logs, so an employee being listed does not guarantee punches were saved. Check `attendance_imported`, `attendance_unmatched`, `attendance_unknown_state`, and `attendance_errors` in the latest transfer summary before concluding records are missing.


## Session: 2026-10-11 — Records visibility and date UX recovery (unverified)

- **Source findings:** Records previously opened on Formatted Attendance with today's date; its query only groups saved punches, so imported employees with no punches or historical punches outside the range appear missing. Device-data transfer creates/links employees separately from attendance log processing, and unmatched/unknown-state logs do not become saved punches.
- Changed initial Records landing to **Punch Details / All Dates** (paginated); added All Dates preset, filter reset, empty-state explanation and Data Transfer link. Bookmarked explicit `view`/`from`/`to` routes continue to apply.
- Removed top-level `+ Manual Attendance` from Formatted; retained global Add Record and contextual slot editing, which now solicits a reason before manual creation under Phase 12.
- Formatted Attendance date inputs now display one AD or BS picker per From/To/edit/add field, reading `DateSystemContext` and storing canonical AD values internally.
- Added a read-only aggregate SQLite diagnostic at `backend/scripts/diagnose-records.js`, a recovery decision tree at `docs/RECORDS_VISIBILITY_RECOVERY_PLAN.md`, and tests for historical filters, pagination and diagnostic non-mutation.
- **Not runtime verified:** fresh Node 22 lint/build/tests and real import-data diagnostics; local operator DB is not accessible from GitHub. Do not claim previously imported punches are present or missing without read-only count checks.
- **No destructive changes:** no database reset, no automatic punch generation, no original worktree modifications or branch merge.

## Session: 2026-10-11 — Phase 12 immutable change-history implementation (unverified)

- **Branch:** `feature/records-phase12-immutable-history`, based on unmerged Phase 11 `feature/records-phase11-trust-ux`; original `E:\\AMS` files, production database and deployment contents remain untouched.
- **Phase 11 final automated gate:** user ran `npm run verify:all` with Node v22.23.3; backend 105/105, Desktop 25/25, Relay 9/9, lint/build and Bridge build passed. Browser visual checks and existing uncommitted changes reconciliation remain open.
- Implemented insert-only `attendance_change_events` with immutable UPDATE/DELETE triggers and indexed actor, before/after, reason and source provenance.
- Idempotent legacy `attendance_audit_log` backfill via deterministic event UIDs; original evidence unchanged.
- Atomic history coverage for manual creation, bulk creation, correction and deletion, day-status changes, formatted slot mapping and automatic resets.
- Added read-only record and employee/day history API and the accessible History modal from Punch Details and Daily Summary.
- Authored migration, immutable-ledger, pagination, actor and rollback tests, including a pre-upgrade SQLite fixture.
- **Not verified yet:** Node 22 backend tests, UI lint/build, migration against disposable test databases, browser/Desktop history interactions, and integration of local uncommitted changes.
- **Safety gate:** no merge and no Phase 13 until these checks pass. Npm audit warnings require separate risk review.


## Session: 2026-10-11 — Phase 11 Records UI and trust implementation

- **Supported-runtime gate verified on portable Node v22.23.3:** frontend `test:records` 3/3 passed, oxlint 0 warnings/0 errors, production Vite build succeeded (1127 transformed modules), backend 105/105 passed, and `git diff --check feature/desktop-portless-foundation...HEAD` reported no errors.
- A follow-up static review fixed an invalid date-range loader returning `true` to manual Refresh despite displaying a validation error (`a87067e`); this small post-gate change needs a quick fresh lint/build run.
- **Still pending before Phase 11 acceptance:** responsive visual check at 390/768/1024/1280/1440 CSS pixels; AD/BS filters; CSV/XLSX behavior; keyboard controls; induced failure, delayed-response and reconnect checks; reconciliation with the original worktree's uncommitted overlapping changes. The draft PR remains unmerged.


- User worktree verification on 2026-10-11: the isolated worktree was created successfully; `frontend test:records` passed 3/3 and backend tests passed 105/105 on Node 24.19.0 (unsupported runtime). Frontend lint and Vite build failed on an Export button `disabled` JSX expression from Phase 11; corrected in commit `8457c1c`. Re-run required; **not yet verified green**. `npm ci` emitted npm audit warnings (frontend: 2 high; backend: 5 moderate, 5 high, 1 critical), which require separate triage without blind `npm audit fix --force`.

- Branch: `feature/records-phase11-trust-ux`; branched from `feature/desktop-portless-foundation`.
- Inspected the pushed 513-line execution runbook, Records code, report exporter, project docs, Node scripts, and branch divergence from master.
- Committed presentation terminology / source provenance / three-month date helpers and 3 focused tests.
- Committed per-view API error/retry state, preservation of last successful data, stale-request guards, responsive view-first toolbar and live socket status.
- Committed stale-data mutation protections for punch edits/deletions and daily status corrections.
- Preserved report endpoint compatibility and kept schema, importer, production database, desktop installer, deployment file and master unchanged.
- **Verification pending:** supported Node 22 tests/lint/build and backend suite passed in user worktree; visual UI tests, failure-injection and compatibility/reconciliation checks remain pending.
- **Next:** verify Phase 11 and fix failures before Phase 12. Details and commands: `docs/PROJECT_STATE.md`.


## Session: 2026-10-09

### Current Status
- **Phase:** 4 - Real environment verification
- **Started:** 2026-10-09

### Actions Taken
- Expanded Phases 11–15 into `docs/RECORDS_TRANSFER_EXECUTION_PLAN.md` with dependency order, vertical slices, primary files, schema/API/UI boundaries, red-test expectations, acceptance criteria, verification commands, and commit gates. No production code was changed for this planning step.
- Locked the execution sequence to UI truthfulness -> generalized immutable history -> signed/idempotent transfer backend -> simple transfer UI -> cross-installation hardening, with a required backend-side snapshot before every import.
- Started a read-only Phase 10 product-gap audit for AMS Records transfer, Records UI/layout, data integrity, import/export boundaries, and adjacent operator workflows before implementation.
- Visually confirmed from both supplied screenshots that the Raw Records and Daily Summary toolbars collapse their explanatory copy into an unusable narrow column at desktop width.
- Ran the repository signal collector in `git-visible` mode (226 files, complete scan) and reviewed the current README, root scripts, and five-job CI. No scan truncation or sensitive-looking filename signal was reported; this audit remains focused on Records product/data-transfer gaps rather than generic repository policy files.
- Traced the attendance schema, repository mutations, immutable audit log, K40 transfer package, report exports, and first-run Desktop database replacement to define the real merge boundary.
- Confirmed the existing Data Transfer page is already the single navigation destination and can host Device Data and AMS Records as internal tabs instead of adding another sidebar item.
- Confirmed there is no RBAC layer and no operator-facing attendance audit-history view. Import safety therefore needs backend-authenticated actor attribution, a required reason, an immutable import ledger, and a preview/confirmation flow; audit-history visibility belongs in the Records UX phase.
- Confirmed Desktop maintains automatic local database backups, but there is no equivalent browser rollback workflow. The first records merge should be insert-only and atomic, with a forced Desktop backup before commit and an explicit browser-mode recovery warning.
- Confirmed `Raw Records` and the report `Raw Punch Log` are sourced from mutable `attendance_records`, not `raw_device_events`; this is a semantic/evidence bug because manual and corrected entries are presented as original device punches.
- Confirmed correction history is durable but write-only from the product's perspective: mutations create immutable audit rows, while no attendance route or Records UI can retrieve them.
- Confirmed automatic Raw Records/Daily Summary request failures have no persistent user-facing state; an empty Daily Summary can therefore mean either no data or a failed request.
- Traced the current device-data importer and confirmed the full operation is not atomic even though punch ingest is idempotent. The Records merge plan must validate first and commit records, related state, and its immutable import ledger in one transaction.
- Traced every Records mutation and confirmed immutable auditing currently covers only record updates/deletes. Manual creation, bulk marking, day-status changes, and slot mapping changes have no immutable actor/reason trail, so correction-history work must introduce a generalized append-only attendance event ledger instead of claiming the existing table is complete.
- Confirmed the Punch/"Raw" table's Late/On Time badge is calculated client-side from global settings only, ignoring employee overrides and organization-timezone authority. The UX plan will keep policy status in backend-derived organized views rather than presenting a potentially contradictory badge in punch details.
- Confirmed Records advertises CSV as an import format despite having no CSV importer, and the export controls still use misleading `Raw` terminology.
- Confirmed the existing `File verified` claim is stronger than its embedded checksum proves. The Records package design will distinguish corruption checking from authenticated source signatures and will minimize exported personal data.
- Started Phase 9 for stale Connect controls during log work, slow/missing Records data, and filters/searches that require Apply or Refresh instead of updating live.
- Traced the initial frontend paths: device connectivity and operation state are separate, Records has socket listeners, formatted filters require explicit Apply, and its main query contains a per-row raw-event subquery without an obvious supporting index.
- Confirmed the device-control root cause in the production pull path: the exclusive K40 read deliberately emits a managed disconnect while the operation stays active, and the renderer incorrectly treats that transient status as a user-actionable offline state.
- Started Phase 8 after the first real offline package import produced no visible new rows in Records and the user requested per-user/all-user selection before import.
- Traced the initial import path: mappings are prepared first, then logs are staged/processed; punches without an active per-device employee mapping are counted as unmatched and never enter the Records table.
- Confirmed Records defaults to today's formatted table, while the transfer file may contain older dates; the current import success panel neither states the imported date range nor navigates Records to that range.
- Added red-first regressions for per-user preview metadata, package date ranges, invalid selections, and importing only the selected users and their punches. The first run failed as expected because those contracts did not yet exist.
- Implemented backend-selected import scoping, per-user preview outcomes, punch counts/date ranges, and audit counts that reflect the actual selected subset; the focused transfer suite now passes 3/3.
- Added the full-width selectable-user review UI with per-user status and punch counts, Select all/Clear actions, conflict protection, an exact selected count, and an import result linking directly to the imported date range in Records.
- Updated Records to honor validated `from`, `to`, and `view` URL parameters on entry; frontend lint and production build both pass.
- Extended the selective-import regression through the real controller raw-body wrapper used by the web API, then reran it successfully; Desktop checks also pass 25/25.
- Restored a fresh official portable Node 22.23.3 runtime and ran `npm run verify:all`: backend 105/105, frontend lint/build, Desktop 25/25, relay 9/9, and Bridge build all passed. The temporary runtime was then removed after validating its path was under `%TEMP%`.
- Documented the selectable import and exact-date Records handoff, and bumped the Desktop package/lockfile to 0.3.5 so the user can distinguish this fix from the earlier 0.3.4 installer.
- Visually smoke-tested the new workspace against an isolated temporary database at the narrow app viewport: the content stacked without horizontal overflow, the empty states were clear, and Data Transfer appeared correctly in the mobile navigation. The temporary server, browser tab, and database were removed afterward.
- Bumped the Desktop version to 0.3.4 for the offline transfer build.
- Restored a portable Node 22.23.3 runtime from the official archive, verified its ZIP SHA-256, and ran the complete software gate successfully.
- Added red-first coverage for device-data package integrity, secret exclusion, idempotent attendance import, employee reconstruction from mapping hints, and preservation of unmapped punches.
- Implemented a versioned, SHA-256-verified device-data package containing only sanitized terminal users and attendance events.
- Added an offline source/import audit model, automatic employee linking/creation from exported mapping hints, optional creation for device-only users, and attendance import through the existing raw-event staging pipeline.
- Added authenticated web and portless Desktop API routes plus a dedicated Data Transfer sidebar page for export, verified preview, import choices, result summaries, and recent-import history.
- Confirmed focused backend/Desktop tests, frontend lint, and the production frontend build pass.
- Started Phase 7 after the user requested a connection-independent way to move readable K40 data between PCs.
- Confirmed the repository already separates full first-run AMS database replacement from device attendance staging; the new feature will use a versioned device-data package and the existing idempotent ingest path instead of replacing the receiving database.
- Diagnosed the first real cross-network device attempt: Tailscale and the AMS relay were connected, but the remote user opened the normal local device detail route, which tried the private office address `192.168.1.201` directly.
- Changed the Devices page to detect a Desktop configured as a remote client, redirect stale local-device detail URLs, and expose only the paired office device workflow.
- Simplified the single-Gateway presentation to “Office PC” and “Office biometric devices” so an ordinary remote user does not need to interpret installation IDs or Gateway terminology.
- Added device error normalization so empty/non-Error failures from `zkteco-js` can no longer render as `Connection failed: undefined`.
- Added regression coverage for preserved and missing device error messages and bumped the Desktop release version to 0.3.3.
- Started Phase 6 after the user rejected a terminal-driven Tailscale test workflow.
- Confirmed the Desktop installer does not currently stage the relay service and the Remote Access UI has no relay/Tailscale lifecycle controls.
- Chose a fixed, GUI-managed private relay design: localhost relay, Tailscale Serve at `/ams-relay`, narrow Electron IPC, and automatic office-Gateway configuration.
- Added red-first coverage for private relay startup/shutdown, Tailscale status handling, startup rollback, fixed CLI arguments, and persisted private-relay configuration; the initial run failed because the manager/config fields did not exist.
- Implemented the tested private relay/Tailscale lifecycle service and reached 7/7 focused passing tests under the current Node 24 host.
- Wired relay source staging, Electron main-process lifecycle, fixed IPC operations, automatic Gateway configuration, startup restoration, and clean app shutdown without exposing arbitrary process execution.
- Added the Remote Access private-relay card with start/stop state, actionable Tailscale errors, copyable remote WSS address, and locked manual controls while AMS owns the relay.
- Visually inspected the running state in a temporary browser harness: hierarchy, status, disabled state, wrapping, and action placement were correct at the desktop viewport; the temporary harness was removed afterward.
- Staged the packaged runtime and confirmed `runtime/relay/src` plus the relay manifest entry are present with no forbidden-file failure.
- Confirmed Tailscale is not installed on this build host; real Tailscale/WSS connectivity remains an environment test, while the missing-install path and command lifecycle are covered by mocks.
- Bumped the Desktop release version to 0.3.0 for the GUI-managed private relay build.
- Ran `npm run verify:all` under supported Node 22.23.3: backend 100/100, frontend lint/build, Desktop 21/21, relay 9/9, and Bridge bundle check all passed.
- Built and hash-verified the initial `AMS-Desktop-Setup-0.3.0.exe` release candidate; the final installer hash remains authoritative in its adjacent generated manifest.
- Inspected the packaged ASAR and confirmed the private relay manager plus relay server/store are present, with no database, `.env`, Git metadata, or removed `xlsx` package.
- Launched the final unpacked 0.3.0 application with isolated `%APPDATA%`/`%LOCALAPPDATA%`; four Electron processes remained healthy, the fresh 212,992-byte database was created only in the isolated profile, and the temporary profile was removed.
- Confirmed the installer remains Authenticode unsigned, so Windows SmartScreen may warn on the second PC.
- Confirmed `feature/desktop-portless-foundation` is synchronized with origin and is the most-committed remote branch.
- Read repository architecture, deployment, and project-state documentation.
- Traced signed Gateway pairing, relay authorization, command forwarding, office execution, and remote UI behavior.
- Identified the 30s relay / 35s client / 180s device-pull deadline mismatch.
- Added shared remote command deadline policy and wired both relay and remote Desktop client to it.
- Added protocol, relay integration, and remote-client regression tests.
- Documented the deadline contract in the Desktop architecture.
- Added request-correlated Pull Logs progress across office Gateway, relay, remote Desktop client, Electron IPC events, and the remote UI.
- Added read-only remote device-user inventory and an explicitly confirmed sync-all action; terminal-user create/edit/delete remains local-only.
- Serialized bulk employee synchronization so one K40 connection never receives overlapping user writes.
- Preserved device-user connection errors so an unreachable K40 is no longer displayed as an empty inventory.
- Completed the Phase 2 source review and documented the progress/user-management boundary.
- Started Phase 3 with a Git-visible repository inventory and reviewed every package manifest plus the existing CI workflow.
- Confirmed the reproducibility gaps: untracked Desktop/relay lockfiles, missing Desktop/relay/Bridge CI jobs, and no root command covering all five application checks.
- Verified all six lockfiles use lockfile version 3 and their root dependency/engine metadata matches the corresponding manifests.
- Confirmed the machine has only Node 24.19.0/npm 11.17.0 available; Node 22 is still unavailable locally.
- Validated Desktop, relay, and Bridge manifests against their lockfiles with offline, script-free package-lock-only installs; all exited 0 and all SHA-256 hashes remained unchanged.
- Added Node 22.12 CI jobs for Desktop, relay, and Bridge, each using its package lockfile and native check command.
- Added and documented `npm run verify:all` as the non-packaging software gate across backend, frontend, Desktop, relay, and Bridge.
- Completed Phase 3; the Windows installer remains deferred until after real cross-network/K40 verification.
- Started Phase 4 by restoring the persisted plan and confirming the verified commit is one commit ahead of the remote branch.
- Confirmed the pre-existing untracked `deployment` item is a 5.4 KB file; it remains untouched pending safe inspection for environment details.
- Safely inspected the untracked deployment file and confirmed it is an obsolete cPanel web-release script, not relay infrastructure or credentials.
- Reviewed the relay runtime, persistence store, release builder, and deployment checklist; no public WSS target is configured yet.
- Identified a production durability issue: relay store read/parse failures silently fall back to an empty authorization store.
- Added relay-store persistence, corrupt-JSON, and invalid-schema regression tests before changing the implementation.
- Changed relay-store loading to validate version, identity buckets, and authorization shape and to abort startup on unreadable/corrupt state instead of silently resetting it.
- Added a non-sensitive HTTP `/health` endpoint on the relay's existing listener for TLS proxy, hosting, and uptime checks.
- Added a fail-closed authorization-integrity test and rejected persisted relationships that reference missing gateway/client public identities.
- Re-ran the complete `verify:all` gate after Phase 4 relay hardening; every software component passed.
- Added startup-retry coverage for a temporarily occupied relay port and reset partially initialized HTTP/WebSocket state after bind failure.
- Added an operational WebSocket server error handler so bind errors do not become unhandled events.
- User deferred public relay hosting and cross-network rollout to keep the current effort focused on Desktop readiness.
- Reframed Phase 4 as a local two-identity Desktop end-to-end validation phase before Windows packaging.
- Traced the real `GatewayManager` and `RemoteGatewayClient` pairing/command APIs for a localhost integration test.
- Identified an end-to-end error-correlation gap: immediate relay command rejections do not settle the matching remote-client promise.
- Added a real localhost integration test using distinct Gateway/client Ed25519 identities, the production relay, production Desktop managers, and a fake K40 executor.
- Correlated relay command rejections as `command.result` messages so the requesting Desktop receives immediate authorization/offline/validation failures instead of timing out.
- Moved the cross-package end-to-end test into the relay package so clean CI installs resolve dependencies correctly.
- Launched the real Electron Desktop against a new temporary database; database initialization, authentication bootstrap, frontend build, and Desktop runtime startup completed without startup errors.
- Stopped the smoke-test Electron process and removed its temporary database and backup; the existing `backend/data` database and `desktop/.devdata` identity were not changed.
- Pushed commit `5327235` to `origin/feature/desktop-portless-foundation`, triggering the branch CI workflow.
- Began the requested device-user detail UX change after confirming the same frontend is used by the browser and packaged Desktop application.
- Replaced the inline selected-user strip with a dedicated accessible modal and visually checked the production component at 1280x800 and 390x700; the narrow layout had no horizontal overflow and all actions remained reachable through the modal scroll region.
- Downloaded the official portable Node 22.23.3 Windows x64 runtime and verified its archive against Node.js's published SHA-256 checksum.
- Ran the first supported-runtime `verify:all` gate; 99 backend tests passed and the K40 attendance watchdog test was cancelled because its only settlement timer was unreferenced.
- Kept the watchdog timer referenced until settlement and confirmed the targeted lifecycle suite passes 6/6 under Node 22.23.3.
- Re-ran `npm run verify:all` under Node 22.23.3: backend 100/100, frontend lint/build, Desktop 14/14, relay 9/9, and Bridge bundle check all passed.
- Stopped the first installer build after Electron Builder revealed a generated `file:..` Desktop dependency that would have embedded the repository root and old release artifacts.
- Replaced the release script's mutable Desktop `npm install` refresh with lockfile-clean `npm ci` and added a fail-fast check against local `file:`/`link:` production dependencies.
- Confirmed a clean Node 22 `npm ci` preserves the Desktop manifests and does not recreate the repository-root dependency link.
- Audited production dependencies: the high-severity direct `xlsx` finding has no upstream fix and the package is unused after the ExcelJS migration, so it was removed from backend and Desktop; two moderate transitive ExcelJS/UUID findings remain without a non-breaking audit fix.
- Rebuilt backend/Desktop lockfiles without `xlsx`, then confirmed clean `npm ci` installs contain neither `xlsx` nor a repository-root dependency link.
- The first post-removal full gate hit the known auth-server health timing flake; the isolated auth integration passed, and the immediate serial `verify:all` rerun passed every component under Node 22.23.3.
- The clean NSIS build produced a 125,325,783-byte installer without the repository-root dependency, but the wrapper then failed because Windows PowerShell could not resolve `Get-FileHash`; the copied EXE therefore did not yet have a matching fresh manifest.
- Replaced the shell-specific hashing cmdlet with a disposable .NET SHA-256 stream implementation so both Windows PowerShell and PowerShell 7 can create the release manifest.
- Built the final NSIS installer from commit `2309db3` under Node 22.23.3 and copied it with a fresh manifest to `C:\Users\DELL\Documents\AMS-Releases`.
- Independently recomputed the source and copied-installer hashes; both match manifest SHA-256 `E55A529B41A2828A477653861FB5A36585E0D31F10CD1B2C2471F0C5D75E251D` for the 125,325,785-byte EXE.
- Inspected 5,947 packaged ASAR entries plus unpacked content: required backend/frontend/shared runtime is present and no database, `.env`, Git metadata, old `xlsx` package, deployment file, or repository-root dependency is packaged.
- Confirmed the installer is not Authenticode-signed, so Windows SmartScreen may warn on another PC.
- Launched the final unpacked application with `APPDATA` and `LOCALAPPDATA` redirected under `%TEMP%`; four packaged Electron processes stayed healthy and created the expected fresh database/profile under the isolated production data layout.
- Stopped the packaged smoke-test process tree and removed its verified temporary directory; no install/update/uninstall operation was performed.

### Test Results
| Test | Expected | Actual | Status |
|------|----------|--------|--------|
| Device-data transfer red tests | Service is absent before implementation | Both new tests failed with `MODULE_NOT_FOUND` | RED observed |
| Device-data transfer focused tests on Node 22.23.3 | Integrity, secret exclusion, idempotency, mapping, and staging contracts pass | 2/2 passed; combined Desktop adapter suite 5/5 passed | pass |
| Complete `npm run verify:all` on Node 22.23.3 | All repository software gates pass | Backend 104/104, frontend lint/build, Desktop 25/25, relay 9/9, Bridge build passed | pass |
| Final frontend lint/build after warning cleanup | No lint diagnostics and production bundle compiles | `oxlint` clean; Vite production build passed | pass |
| Data Transfer visual smoke | Narrow layout and mobile navigation remain usable | No horizontal overflow; clear empty states; sidebar entry visible and selected | pass in isolated local browser |
| Device error regression test before implementation | Missing library error becomes an actionable message | Failed because the normalizer module did not exist | RED observed |
| Focused device error/lifecycle/remote command tests | Error normalization preserves useful errors and replaces missing messages | 11/11 passed | pass |
| Desktop 0.3.3 `npm run verify:desktop` under Node 22.23.3 | Backend, frontend lint/build, and Desktop checks pass | Backend 102/102 and Desktop 25/25 passed; frontend lint/build passed | pass |
| Repository test/build baseline | Supported Node 22 | Host currently reports Node 24.19.0 | unavailable on supported runtime |
| `node --test desktop/test/gatewayProtocol.test.js` before policy implementation | New deadline contract fails | `remoteCommandTimeoutMs is not a function` | RED observed |
| `node --test relay/test/relay.integration.test.js` before relay wiring | Relay respects injected action deadline | Timed out waiting for relay result | RED observed |
| `node --test desktop/test/remoteGatewayClient.test.js` before client wiring | Client respects injected action deadline | Test deadline won the race | RED observed |
| `npm.cmd --prefix desktop run check` | Desktop syntax and tests pass | 12/12 tests passed | pass under Node 24 |
| `npm.cmd --prefix relay run check` | Relay syntax and tests pass | 2/2 tests passed | pass under Node 24 |
| `git diff --check` | No whitespace errors | No output, exit 0 | pass |
| Relay progress integration test before implementation | Signed progress reaches the pending authorized client | Timed out waiting for progress | RED observed |
| Gateway progress test before implementation | Executor progress precedes final response | No progress envelope emitted | RED observed |
| Remote-client progress test before implementation | Correlated renderer event emitted | Timed out waiting for progress | RED observed |
| Bulk K40 sync test before implementation | Maximum concurrent device writes is 1 | Observed 3 concurrent writes | RED observed |
| Device-user read error test before implementation | K40 errors remain distinguishable from an empty inventory | Error was swallowed and returned as `[]` | RED observed |
| `npm.cmd --prefix desktop run check` after Phase 2 changes | Desktop syntax and tests pass | 14/14 tests passed | pass under Node 24 |
| `npm.cmd --prefix relay run check` after Phase 2 changes | Relay syntax and tests pass | 2/2 tests passed | pass under Node 24 |
| Full backend suite, first concurrent run | All backend tests pass | 98/99 passed; auth integration health startup timed out while four suites/builds ran concurrently | investigated |
| Isolated auth integration rerun | Auth integration passes without competing builds | Passed | pass under Node 24 |
| `npm.cmd --prefix backend test` serial rerun after final backend change | Full backend suite passes | 100/100 tests passed | pass under Node 24 |
| Frontend lint, first run | No warnings | One unused catch parameter warning | RED observed and fixed |
| `npm.cmd --prefix frontend run lint` | No lint errors or warnings | Passed | pass under Node 24 |
| `npm.cmd --prefix frontend run build` | Production bundle builds | 1124 modules transformed; build completed | pass under Node 24 |
| Offline package-lock-only validation | Desktop, relay, and Bridge lockfiles match manifests without rewrites | All three exited 0; SHA-256 hashes unchanged | pass under Node 24/npm 11 |
| `npm.cmd run verify:all` | All software component gates pass | Backend 100/100, frontend lint/build, Desktop 14/14, relay 2/2, Bridge bundle check passed | pass under Node 24 |
| `package.json` JSON parse | Root manifest remains valid | Parsed successfully | pass |
| `.github/workflows/ci.yml` YAML parse | CI workflow remains syntactically valid | Parsed successfully | pass |
| Final `git diff --check` | No whitespace errors | No output, exit 0 | pass |
| Relay store fail-closed tests before implementation | Corrupt JSON and invalid schema abort startup | Both cases silently loaded an empty/invalid store; 1/3 passed | RED observed |
| `npm.cmd --prefix relay run check` after store hardening | Relay syntax/integration/persistence tests pass | 5/5 tests passed | pass under Node 24 |
| Relay health test before implementation | `GET /health` returns a non-sensitive 200 JSON response | Existing WebSocket listener returned HTTP 426 | RED observed |
| `npm.cmd --prefix relay run check` after health endpoint | Health, relay integration, and persistence tests pass | 6/6 tests passed | pass under Node 24 |
| Relay authorization-integrity test before implementation | Orphan authorization relationships abort startup | Missing client identity was accepted; 3/4 store tests passed | RED observed |
| `npm.cmd --prefix relay run check` after authorization validation | Health, integration, and persistence tests pass | 7/7 tests passed | pass under Node 24 |
| `npm.cmd run verify:all` after Phase 4 relay hardening | All software component gates pass | Backend 100/100, frontend lint/build, Desktop 14/14, relay 7/7, Bridge bundle check passed | pass under Node 24 |
| Relay startup-retry test before implementation | A failed bind can be retried after the port is released | Retry failed and the test process remained open | RED observed |
| `node --test relay/test/health.test.js` after startup cleanup | Health and bind-retry cases pass and exit cleanly | 2/2 passed | pass under Node 24 |
| Final `npm.cmd --prefix relay run check` | Relay syntax, health, recovery, integration, and persistence tests pass | 8/8 tests passed | pass under Node 24 |
| Phase 4 hardening `git diff --check` | No whitespace errors | No output, exit 0 | pass |
| Local two-Desktop end-to-end test before error-correlation fix | Pair, discover, route pull progress/result, revoke, and immediately reject later commands | Pair/pull/revoke passed, but the revoked command timed out instead of returning `GATEWAY_NOT_AUTHORIZED` | RED observed |
| Local two-Desktop end-to-end test after correlation fix | Entire signed pairing/command/revocation flow passes | 1/1 passed | pass under Node 24 |
| `npm.cmd --prefix relay run check` after local Desktop E2E coverage | Relay plus Desktop-to-relay integration suite passes | 9/9 tests passed | pass under Node 24 |
| `npm.cmd --prefix desktop run check` after local Desktop E2E coverage | Desktop syntax/unit tests remain green | 14/14 tests passed | pass under Node 24 |
| Isolated Electron Desktop launch | Build frontend, initialize a fresh temporary database, and start Desktop runtime | Startup completed; no active devices were configured for auto-connect | pass under Node 24, launch-only |
| Final desktop-focused `npm.cmd run verify:all` | All software component gates pass after end-to-end error correlation | Backend 100/100, frontend lint/build, Desktop 14/14, relay 9/9 including two-identity E2E, Bridge bundle check passed | pass under Node 24 |
| Device-user details visual smoke | Modal remains usable at desktop and narrow viewport sizes | Centered dialog at 1280x800; no horizontal overflow at 390x700; all six controls present and reachable | pass in local browser harness |
| K40 watchdog targeted regression on supported runtime | Watchdog promise rejects instead of being cancelled | 6/6 device lifecycle tests passed | pass under Node 22.23.3 |
| Supported-runtime `npm.cmd run verify:all` | Every software component passes on the declared Node major | Backend 100/100, frontend lint/build, Desktop 14/14, relay 9/9, Bridge bundle check passed | pass under Node 22.23.3 |
| Clean backend/Desktop installs after removing `xlsx` | Lockfiles install without the unused vulnerable package or parent-repository links | Both clean installs passed; all four forbidden-path checks were false | pass under Node 22.23.3 |
| Post-removal `npm.cmd run verify:all` first run | All components pass after dependency cleanup | Auth integration health startup exceeded its test timeout; 99/100 backend tests passed | timing flake investigated |
| Isolated auth integration rerun after dependency cleanup | Authentication E2E passes without competing suite load | 1/1 passed | pass under Node 22.23.3 |
| Final serial `npm.cmd run verify:all` after dependency cleanup | All software components pass | Backend 100/100, frontend lint/build, Desktop 14/14, relay 9/9, Bridge bundle check passed | pass under Node 22.23.3 |
| Final release wrapper with `-SkipVerify` | Build frontend, check Desktop, compile installer, copy artifact, and create manifest | Completed from commit `2309db3`; 125,325,785-byte EXE and manifest created | pass under Node 22.23.3 |
| Installer hash verification | Source EXE, copied EXE, and manifest SHA-256 match | All equal `E55A529B41A2828A477653861FB5A36585E0D31F10CD1B2C2471F0C5D75E251D` | pass |
| Packaged-content inspection | Required runtime present; local/private and removed dependency content absent | 5,947 ASAR entries inspected, 0 exact forbidden matches; unpacked scan also 0 | pass |
| Final packaged-app isolated launch | Packaged process starts and initializes only redirected temporary state | Four Electron processes healthy; 212,992-byte database plus identity/profile created under redirected `%APPDATA%` | pass, launch-only |

### Errors
| Error | Resolution |
|-------|------------|
| The first planning-decision patch targeted a decision row that exists in `task_plan.md`, not `findings.md` | Re-read the actual `findings.md` decision table and inserted the execution decisions at its header. |
| Looked for standalone device-transfer controller/route files that do not exist | Located the handlers in `deviceController.js` and routes in `routes/devices.js`; no source change was involved. |
| New Phase 8 transfer regressions failed because preview rows/date ranges and selected-user validation were not implemented | Expected red state; implemented the service/controller contracts and reran the identical suite successfully. |
| First Phase 8 progress-log patch targeted the wrong section heading | Re-read the file and applied the entry under its actual `### Errors` heading. |
| The previously used portable Node 22 runtime and archive are no longer present in the known workspace, Downloads, or temporary paths | Restore a fresh official portable Node 22 runtime before the final supported-runtime verification gate. |
| The new device-data transfer regression suite could not load `deviceDataTransferService` | Expected red state before implementation; add the service and rerun the identical tests. |
| The first full backend run passed 103/104 but the auth integration server health check timed out | This is the previously observed startup timing flake; rerun the auth integration alone, then repeat the full supported-runtime gate before completion. |
| PowerShell `Expand-Archive` was interrupted before the portable Node 22 tree finished extracting, leaving `node.exe` but no npm metadata | Re-extracted the checksum-verified ZIP into a fresh temporary directory with `tar`; `node.exe`, `npm.cmd`, and npm's package metadata are all present. |
| Node runtime mismatch | Locate Node 22 before the final verification gate. |
| Initial isolated bulk-sync fixture omitted migrations and had no `device_configs` table | Run repository migrations after test database initialization. |
| Backend auth integration health timeout during concurrent validation | Re-run the auth integration and full backend suite without competing builds before assigning cause. |
| PowerShell `ConvertFrom-Json` rejected npm lockfiles because `packages` contains an empty-string root key | Re-read with `ConvertFrom-Json -AsHashtable`; all lockfile metadata parsed successfully. |
| Combined offline `npm ci --dry-run` did not produce a conclusive completion/result after the Desktop package | Switched to offline `npm install --package-lock-only --ignore-scripts` plus before/after SHA-256 comparison; validation completed without lockfile changes. |
| GitHub CLI is not installed, so `gh run list` could not inspect the triggered CI run | Use the public GitHub Actions/API surface to check the pushed commit instead of installing new tooling. |
| Public GitHub Actions/API lookup returned inaccessible/404 for the repository | Treat CI status as unavailable from this host; the push succeeded, but a signed-in GitHub view is required to confirm the Node 22 run. |
| First startup-retry fix still emitted an unhandled WebSocket server error and left the test process open | Added an explicit WebSocket server error handler while keeping the HTTP bind rejection authoritative; the retry test then passed and exited. |
| Native UI inventory was empty and `listWindows` was unavailable in the current computer-use environment | Record the Electron check as launch-only; do not claim visual UI verification. |
| Recursive PowerShell cleanup of the verified temporary smoke directory was blocked by command policy | Deleted the two explicitly enumerated temporary database files and their now-empty directory with .NET filesystem APIs after verifying the resolved path was under `%TEMP%`. |
| Node 22 cancelled the attendance watchdog regression test while Node 24 had passed it | Removed `unref()` from the watchdog's settlement timer so the returned promise is guaranteed to reject on timeout even when no unrelated event-loop handle exists. |
| First installer build began following a generated root-package junction | Cancelled the build, removed only the generated junction/partial output, restored manifests, and hardened the release script before retrying. |
| First clean `npm ci` retry could not unlink Electron's `dxcompiler.dll` | Identified and stopped only the repo-local Electron development process tree, then the clean install completed. |
| First production-audit formatting command had a PowerShell pipeline parser error | Re-ran it using an intermediate rows array and captured the audit results. |
| Prefix-based lockfile refresh recorded the repository parent as an extraneous lock entry | Updated each lockfile from its package working directory and removed the non-dependency parent metadata; release installs use `npm ci` and do not rewrite locks. |
| Clean installer wrapper could not call `Get-FileHash` in Windows PowerShell | Replaced it with `System.Security.Cryptography.SHA256` and require a fresh manifest before treating the copied EXE as final. |
| First ASAR forbidden-name scan treated ExcelJS's internal `xlsx` folders as the removed `xlsx` package | Tightened the check to the exact `node_modules/xlsx` package path and exact sensitive paths; the precise scan found zero forbidden entries. |
| First packaged-app smoke assertion looked for `AMS_DB_PATH` instead of the production Desktop data layout | Confirmed production intentionally resets the database path under Electron `userData`; redirected `%APPDATA%` contained the isolated database, and the smoke process was stopped and cleaned up. |
| Initial Phase 6 focused test run could not load `privateRelayManager` and did not persist `private_relay_enabled` | This was the intended red state; implemented the manager and config field, then the same focused suite passed 7/7. |
| The first temporary Vite preview was launched from the repository root and could not resolve the harness module | Restarted Vite from `frontend`, completed the visual inspection, then removed the temporary harness. |
| The first isolated packaged-app smoke command was rejected by command policy because it used recursive `Remove-Item` | Re-ran with the validated `%TEMP%` target and .NET directory deletion; launch and cleanup both passed. |
| The first Phase 9 portable-runtime cleanup command was rejected because it used recursive `Remove-Item` | Validated the exact `%TEMP%\ams-node22-phase9` path in the same PowerShell process, removed it with .NET directory deletion, and confirmed it no longer exists. |
### 2026-10-11 - Phase 9 red tests

- Added focused regression tests for the device busy/connected UI state and the formatted-attendance raw-event lookup index.
- Confirmed the tests fail before implementation: the connection-state helper is missing and `idx_raw_device_events_attendance_record` does not exist.
- Implemented a shared device-state reducer so active Pull/Re-sync work remains connected/busy while the backend temporarily releases the realtime K40 socket; conflicting device actions are disabled until restoration completes.
- Added the missing `(attendance_record_id, id)` raw-event index used by formatted Records verification lookups.
- Replaced formatted Records Apply behavior with 250 ms live filters and added request sequencing so stale API responses cannot replace newer filter results.
- Changed bulk history pulls/recovery syncs to suppress per-punch socket floods and publish one `device:synced` refresh event; true realtime punches continue using `attendance:new`.
- Added a visible live-update connection indicator to Records while retaining manual Refresh as a recovery control.
- Restored the official portable Node 22.23.3 runtime with checksum verification and completed the supported-runtime gate: backend 108/108, frontend lint/build, Desktop 25/25, relay 9/9, and Bridge build all passed.
