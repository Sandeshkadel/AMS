# Task Plan: AMS Remote Gateway Phased Delivery

## Goal
Deliver a verified Windows Desktop AMS with reliable local/remote K40 workflows, trustworthy and usable Records, and a safe offline way to merge AMS attendance between established installations while deferring public relay hosting.

## Next Step
Phase 16: safely commit the five locally verified lockfile/manifest changes; run CI and inspect residual moderate audit risks; complete synthetic Web/Desktop transfer acceptance. `verify:all` and production critical/high advisory removal have passed locally on supported Node22. Follow `docs/PHASE16_TRANSFER_ACCEPTANCE.md`. Preserve original E:\\AMS data; no release or merge.

## Current Phase
Phase 11 - implementation committed on feature/records-phase11-trust-ux; **verification pending**

## Execution Runbook
The detailed dependency order, vertical slices, target files, acceptance criteria, test commands, commit gates, and deferred scope are in `docs/RECORDS_TRANSFER_EXECUTION_PLAN.md`.

## Phases

### Phase 1: Remote command reliability
- [x] Trace Office Gateway -> relay -> remote Desktop command flow
- [x] Identify timeout and unknown-outcome risks
- [x] Add regression tests for long-running remote commands
- [x] Implement action-specific command deadlines consistently across relay and client
- [x] Run focused Desktop/relay checks
- **Status:** complete

### Phase 2: Remote workflow completeness and UX
- [x] Validate every exposed remote action and error state
- [x] Add progress/operation state where long device work needs it
- [x] Decide and implement the intended remote user-management surface
- **Status:** complete

### Phase 3: Reproducibility and automated gates
- [x] Commit verified Desktop and relay lockfiles
- [x] Add Desktop, relay, and Bridge checks to CI
- [x] Add one documented full-software verification command
- **Status:** complete

### Phase 4: Desktop end-to-end validation
- [x] Exercise two independent Desktop identities through a real local relay
- [x] Verify pairing, gateway discovery, progress/result routing, and revocation
- [x] Verify isolated Electron Desktop startup without using the real AMS database
- [ ] Visually inspect the remote-access UI in a native-window-capable session
- [x] Move device-user details from the page bottom into an accessible modal shared by web/Desktop
- [x] Document the remaining physical K40 verification boundary
- **Status:** in_progress

### Phase 5: Windows release
- [x] Run the complete release gate on supported Node 22
- [x] Build and inspect the Windows installer
- [ ] Perform install/update/uninstall smoke tests
- [x] Produce the final EXE only after prior phases pass
- **Status:** in_progress

### Phase 6: GUI private relay test workflow
- [x] Trace Desktop packaging, relay lifecycle, and Remote Access UI boundaries
- [x] Add a narrow main-process service for bundled relay and Tailscale Serve lifecycle/status
- [x] Add user-friendly Office PC controls, diagnostics, and actionable error states
- [x] Add regression tests and update packaging/runtime documentation
- [x] Run focused checks, full verification, and rebuild the installer if all gates pass
- **Status:** complete

### Phase 7: Offline device-data transfer
- [x] Confirm which K40 datasets the current connector can read safely
- [x] Define a versioned, bounded export package and validation contract
- [x] Add office-PC export and receiving-PC preview/import flows
- [x] Reuse raw-event staging so repeated imports do not duplicate attendance
- [x] Add regression tests, UI states, and operator documentation
- [x] Run the complete Desktop verification gate on supported Node 22
- **Status:** complete (physical K40 transfer remains an environment smoke test)

### Phase 8: Offline import diagnosis and user selection
- [x] Trace package preview/import through employee mapping, raw-event staging, final attendance, and Records queries
- [x] Reproduce why a successful real import can show no new Records
- [x] Add selectable device-user import plus an Import all path using existing device-user UI conventions
- [x] Make import outcomes and required follow-up actions explicit in the UI
- [x] Add regression coverage and run relevant backend/frontend/Desktop checks
- **Status:** complete (real package re-import remains an environment smoke test)

### Phase 9: Live device and Records UX
- [x] Reproduce the connected-device action mismatch during Pull Logs and Resync Logs
- [x] Trace Records query cost, refresh events, filter/apply behavior, and socket lifecycle
- [x] Add regression coverage for confirmed root causes
- [x] Keep connected actions stable during device work and make Records update live
- [x] Make filters/search reactive without request storms or unbounded queries
- [x] Run focused performance checks and the full supported-runtime gate
- **Status:** complete (physical K40 timing remains an environment smoke test)

### Phase 10: Records integrity, transfer, and UX planning
- [x] Reproduce the Raw Records/Daily Summary responsive toolbar failure
- [x] Audit report exports, device-data transfer, database replacement, attendance corrections, audit state, and import safety boundaries
- [x] Inventory remaining Records usability and data-integrity gaps with evidence and priorities
- [x] Define a versioned, idempotent, non-destructive AMS Records transfer contract
- [x] Produce phased implementation and verification gates for approval before coding
- **Status:** complete (read-only audit and planning)

### Phase 11: Records UI and trust cleanup
- [x] Split view tabs/live status from view-specific filters so text cannot collapse at desktop or narrow widths
- [x] Replace stale `0` instructions with the existing crossed-circle/restore terminology
- [x] Rename `Raw Records` to `Punch Details` or `Attendance Entries` and rename export `Raw` labels without changing file compatibility
- [x] Remove the browser-derived Late/On Time badge from punch details, or make it backend-authoritative with employee shift/timezone rules
- [x] Add persistent load-error/retry states that preserve the last successful Raw/Daily data
- [x] Correct CSV copy, Last 3 Months active state, focus/overflow behavior, and responsive layouts
- [x] Verify frontend `test:records` (3/3), lint (0 errors) and production build on Node 22.23.3; backend 105/105 tests and diff whitespace check passed
- [ ] Re-run frontend lint/build after a one-line invalid-range feedback correction
- [ ] Visually inspect responsive desktop, tablet, and narrow Desktop-window widths; verify failed/delayed requests, keyboard and export flows
- [ ] Reconcile existing uncommitted Records/Formatted Attendance work in the original `E:\\AMS` worktree before merging
- **Status:** supported-runtime gate passed in user worktree; visual and overlapping-change integration checks pending. PR #3 stays draft.

### Phase 12: Complete attendance change history
- [x] Implement a generalized append-only attendance event ledger; retain the original immutable audit table and its triggers
- [x] Implement actor, reason, before/after state and provenance for single/bulk manual create, edit/delete, day status and formatted slot changes; future package import remains Phase 13
- [x] Implement authenticated bounded history endpoints by record and employee/date
- [x] Add a read-only, keyboard-accessible History timeline from Punch Details and Daily Summary
- [x] Author focused regression tests for immutability, legacy backfill, pagination, actor attribution and transactional rollback
- [ ] **Verify the migration tests on Node 22 against disposable pre-Phase-12 and new SQLite databases**
- [ ] Verify full Node 22 `npm run verify:all`, frontend lint/build, and browser/Desktop History workflows
- [ ] Reconcile original working tree changes and Phase 11 PR merge gate before integrating Phase 12
- [x] Address Records visibility, duplicate manual actions and AD/BS controls in the Phase 12 draft branch, with separate recovery runbook
- [x] Backend all-records discovery and read-only diagnostic tests passed (114/114 suite), frontend lint/build passed, and `verify:all` passed in Node 22
- [ ] Manually verify imported punch visibility, Formatted date/user interactions, History UI and original worktree before merging
- **Status:** implementation committed on isolated branch; tests and visual checks pending; do not merge

### Phase 13: Portable AMS Records transfer foundation
- [ ] Add a persistent AMS instance identity and stable portable record IDs; never transfer local numeric IDs
- [ ] Define a versioned, bounded `.ams-records` package with source identity/signature, checksum, timezone/calculation metadata, employees/departments, current attendance entries, day statuses, slot references by portable ID, and correction provenance
- [ ] Explicitly exclude passwords, sessions, fingerprints, device credentials, organization settings, and unnecessary contact data
- [ ] Build preview-only conflict classification: employee-code mismatch, inactive employee, exact semantic duplicate, already imported, changed same-origin record, timezone/settings mismatch, and source deletions
- [x] Implement draft service-only, insert-only, idempotent merge in one transaction with immutable package/item ledger; never overwrite/delete destination records
- [x] Re-map employee/department and slot references in draft service; resync affected employees after commit
- [x] Implement required durable SHA-256-verified pre-import SQLite snapshot; add isolated read-only integrity check
- [x] Author cross-installation service tests for signing, tampering, replay, changed keys, rollback, employee approvals, local-ID remapping, and backup failures
- [ ] Execute newly authored full Node 22 suite and fix failures before integration
- [ ] Implement authenticated source-trust approval and controller routes; test that users cannot self-assert actor or trust
- [ ] Extend selection/conflict/warnings test matrix; add operator-friendly UI in Phase 14
- **Status:** 13.1–13.5 internal backend foundation drafted in PR #5; 127/127 prior tests passed before latest changes; new import tests pending; HTTP import and UI remain disabled

### Phase 14: Simple Records Transfer UI
- [x] Keep one `Data Transfer` sidebar destination with `Device data` and `AMS records` tabs, retaining the original Device UI
- [x] Implement backend signed Records export by bounded date range and selected/all employee IDs; frontend AD/BS picker and employee list
- [x] Implement signed file preview, separate source-trust check, full fingerprint verification, password re-confirmation and explicit source approval
- [x] Implement reason/confirmed fingerprint/typed `IMPORT RECORDS`/per-new-employee approval before insert-only import
- [x] Show imported/skipped counts, protected backup confirmation, date range and direct `View imported records` action
- [x] Show local import history and distinguish verified file signature from explicitly trusted source
- [x] Wire same authenticated transfer controller to Express Web and portless Desktop routes, including Attendance History routes
- [x] Author backend integration test for missing session, wrong password, fingerprint mismatch, trust approval, session actor attribution and replay
- [x] Node22 focused controller+import integration tests passed 7/7 and full `verify:all` passed (136 backend, frontend lint/build, Desktop 25, Relay 9, Bridge)
- [ ] Visual/manual acceptance at 390/768/1024/1440 widths in browser and portless Desktop, including AD/BS switching and employee selection
- [ ] Verify signed export/import between two disposable AMS instances through the actual UI, then reconcile existing dirty checkout before merging
- **Status:** automated verification passed on Node 22; browser/Desktop UI acceptance and two-installation manual flow remain pending; do not deploy/merge

### Phase 15: Transfer hardening and release gate
- [x] Require a verified pre-import recovery snapshot for existing Device Data imports; fail closed if backup creation/verification fails
- [x] Prevent duplicate Device Data import-history rows for an identical package, selected users and result while allowing legitimate remapping retries
- [x] Author tests for repeat import-history deduplication and fail-closed backup creation; preserve preexisting history through nullable migration
- [x] Implement 50-event, synchronously applied SQLite transactions for offline device-import chunks; emit events only after chunk commit, use per-device lock and verify recovery snapshots
- [x] Author fail-injected batch rollback, no-ghost-event and idempotent retry tests plus historical import-ledger upgrade test
- [x] Run tests on supported Node v22.23.3; offline chunk rollback/retry cases passed. Rare real-device failures and manual recovery remain release checks
- [ ] Whole device-data package atomicity remains intentionally out of scope: prior successfully committed batches survive later failures and require operator review/retry
- [x] Run 14/14 focused tests and full Node22 `verify:all`: backend 140/140, frontend lint/build, Desktop 25/25, Relay 9/9, Bridge build; diff check clean
- [ ] Manually test both transfer tabs at 390/768/1024/1440 widths and signed cross-installation export/import
- [ ] Review npm security advisories, determine runtime reachability and upgrade without unreviewed breaking changes
- [ ] Inspect packages and logs for secrets and ensure original destination data is never overwritten/deleted
- [ ] Reconcile original E:\\AMS uncommitted changes before any merge or deployment
- [ ] Perform installed Desktop smoke only after source/runtime validation; new EXE only on user request
- **Status:** Phase 15 automated verification PASS on Node v22.23.3 (focused 14/14, backend 140/140, full `verify:all` green). Manual Web/Desktop acceptance, dependency audits and original worktree reconciliation are still blockers; PR remains draft.

### Phase 16: AMS transfer acceptance and security audit gates
- [x] Keep Phase 15 at its operator-verified 140/140 backend checkpoint on an isolated dependent branch
- [x] Extract and test pure Records import UI consent/conflict guards and include tests in `verify:all` + frontend CI
- [x] Correct ambiguous post-request error guidance: check history before retrying uncertain import
- [x] Add read-only full + production npm security audit collector for six project lockfiles
- [x] Provide a branch-guarded disposable database launcher and Web/Desktop/manual acceptance runbook
- [x] Run Phase16 frontend transfer-readiness tests and full verification on Node v22.23.3: backend 140/140, frontend Records 8/8, Desktop 25/25, Relay 9/9, frontend lint/build and Bridge build green, diff check clean
- [x] Collect npm full + production audit findings across 6 workspaces (12 audits; collector completed)
- [x] Receive operator's sanitized npm audit JSON and identify exact production advisories: backend proxy-addr critical; brace-expansion/engine.io high; frontend axios high; backend + Desktop ExcelJS/UUID moderate and breaking-change flagged
- [x] Commit guarded isolated Node22 lockfile remediation script for compatible critical/high fixes; no automatic commits or unsafe major upgrades
- [x] Run local targeted remediation and full Node22 regression: 140/140 backend, 8/8 frontend Records, 25/25 Desktop, 9/9 Relay, lint/build/Bridge; new audit clears **all production critical/high**
- [ ] Commit/push ONLY five reviewed local manifest/lockfile changes, then verify PR CI and post-commit audit
- [ ] Complete residual moderate ExcelJS/UUID exposure review and explicit owner disposition
- [ ] Decide ExcelJS/UUID breaking-path remediation separately and validate report output
- [ ] Verify signed synthetic Web source -> destination, bad fingerprints/passwords, replay, corrections and history
- [ ] Test native development Desktop import with a third disposable database
- [ ] Check four responsive widths, AD/BS switching, keyboard use and unchanged Device tab
- [ ] Reconcile uncommitted original E:\\AMS worktree before any sequential PR-chain merge
- **Status:** full Phase 16 `verify:all` passed on **supported Node v22.23.3** (140 backend, 8 frontend Records, 25 Desktop, 9 Relay, frontend lint/build and Bridge green). Production dependency advisories, synthetic Web/Desktop transfer walkthrough and original worktree reconciliation remain required before release; PRs remain draft.

### Deferred: Public remote rollout
- [ ] Deploy relay behind public WSS with persistent state
- [ ] Test two installed Desktop applications on separate internet connections
- [ ] Verify real K40 Pull Logs, recovery, and revocation across networks
- **Status:** deferred at user request

## Decisions Made
| Decision | Rationale |
|----------|-----------|
| Keep the EXE in Phase 5 | The user explicitly wants packaging at the end. |
| Preserve the office database boundary | Remote Pull Logs must execute and persist on the office Gateway; the relay must not become an attendance database. |
| Use action-specific deadlines | Short commands should fail quickly while K40 pulls need the documented multi-minute budget. |
| Defer public hosting | The current priority is the Desktop application; localhost end-to-end coverage will validate the software path without choosing infrastructure. |
| Make the Tailscale test path GUI-managed | The office user should not need Node.js, repository files, or PowerShell; the app may invoke an installed Tailscale client through a narrow fixed command surface. |
| Hide local K40 controls in remote-PC mode | A remote PC cannot reach an office `192.168.x.x` address directly; exposing those controls caused misleading failures instead of using the paired Gateway. |
| Add offline transfer without copying the whole AMS database | A portable device-data package can remove the live-connection dependency while preserving each installation's users, authentication, settings, and historical data. |
| Reuse one Data Transfer workspace with internal tabs | Device and AMS-record transfer are one operator goal; another sidebar page would expose unnecessary product complexity. |
| Keep Records transfer insert-only in v1 | Non-destructive merging is reversible and avoids silently replacing valid local corrections or replaying source deletions. |
| Use portable record IDs plus an import ledger | Local numeric database IDs cannot safely cross installations; stable origin identity provides repeat-import idempotency and conflict detection. |
| Preserve destination policy/settings | Attendance rules, holidays, leave, and organization settings may legitimately differ; packages declare source metadata and warn rather than overwriting them. |
| Treat existing XLSX/CSV as reports only | Presentation exports are not lossless or safe merge formats; only the versioned records package may be imported into AMS. |
| Generalize audit events instead of rewriting old audit rows | Existing update/delete evidence stays immutable while new event types gain actor/reason coverage without schema hacks or impersonation. |

## Errors Encountered
| Error | Resolution |
|-------|------------|
| Current host runs Node 24.19.0 while the repository supports Node 22 only | Locate a supported Node 22 runtime before claiming full verification; focused checks may be informative but must be labeled if run under Node 24. |
| One repository search command contained an invalid quoted regex | Re-ran the inventory with fixed-string searches; no source change was involved. |
| The first installer attempt added the repository root as a local Desktop dependency and began embedding the checkout | Stopped the invalid build before distribution; switch release refreshes to deterministic `npm ci` and reject `file:`/`link:` Desktop dependencies before packaging. |
| A repo-local Electron development process locked `dxcompiler.dll` during clean install | Stopped only that development process tree and retried `npm ci` successfully. |
| Windows PowerShell did not expose `Get-FileHash` after the clean installer compiled | Use a cross-version .NET SHA-256 helper and rerun packaging so the final EXE and manifest are generated together. |
| A paired remote Desktop still exposed its local device workspace and attempted the office K40 LAN address directly | Detect remote-PC mode from the persisted Gateway configuration and show only Gateway-routed office devices. |
| `zkteco-js` can reject a failed socket connection without an Error message | Normalize device-library failures to a concrete, actionable error before returning them to the UI. |
