# Records Integrity and AMS Transfer Execution Plan

## Objective

Deliver a Records workspace that is responsive, truthful, auditable, and able to move attendance data safely between two established AMS installations without replacing either database.

This plan executes Phases 11–15 from `task_plan.md`. It does not include public relay hosting or installer production. Development and testing use the existing web and Desktop development runtimes; a new EXE is built only at the final user-requested release gate.

## Non-negotiable rules

- The backend is authoritative for attendance calculations, mutations, audit events, package validation, conflict classification, and imports.
- Never copy local numeric database IDs between installations.
- Version 1 Records import is insert-only: it may add approved missing data, but it never overwrites or deletes destination data.
- Preview performs no mutations.
- Import either commits the selected records and ledger together or rolls them back together.
- Every import creates a durable pre-import database snapshot before mutation. If the snapshot cannot be created, the import does not start.
- Existing `attendance_audit_log` evidence remains immutable.
- Source actors are preserved as provenance text; they are never impersonated as destination users or sessions.
- XLSX and CSV remain reporting formats. Only the versioned AMS Records package is importable.
- Tests and smoke databases must use temporary `AMS_DB_PATH` values. Never test migrations/import against the operator's real database.
- Preserve the unrelated untracked `deployment` file and any other user-owned changes.

## Dependency order

```text
Phase 11: truthful/responsive Records UI
    -> Phase 12: complete immutable change history
        -> Phase 13: portable IDs + package + atomic merge
            -> Phase 14: simple Data Transfer GUI
                -> Phase 15: hardening + release gate
```

Phase 13 depends on Phase 12 because a transfer package cannot faithfully carry correction provenance until the product records all relevant changes. Phase 14 depends on the finalized backend preview/import contract so the UI does not invent unsupported choices.

## Preflight checkpoint

Before Phase 11 implementation:

1. Review `git status`, `git diff --check`, and the Phase 9 diff.
2. Preserve all unrelated/untracked files.
3. Record the current supported-runtime verification result in `progress.md`.
4. Create a clean checkpoint commit for the already verified Phase 9 work and planning files before starting new schema work. Push only when requested or when the agreed branch workflow requires it.
5. Confirm Node satisfies `>=22.12.0 <23` for release-grade checks.

Preflight gate:

- No unexplained or overlapping changes in Phase 11 target files.
- Existing Phase 9 tests remain green.
- No real AMS database is selected for automated tests.

## Phase 11 — Records UI and trust cleanup

### Slice 11.1: Responsive control hierarchy

Primary files:

- `frontend/src/pages/Attendance.jsx`
- `frontend/src/features/attendance/FormattedAttendanceTable.jsx`
- Existing shared UI components only when necessary

Work:

1. Split the control card into:
   - first row: view tabs and compact live-update state;
   - optional short view description with a real width;
   - second row: only the active view's filters and Refresh fallback.
2. Allow tabs to wrap or horizontally scroll at narrow widths without shrinking text into vertical columns.
3. Remove stale copy describing a literal `0`; use crossed-circle and restore terminology already present in the formatted table.
4. Keep Refresh as a recovery action, not as the normal way filters or socket updates become visible.

Acceptance:

- No one-word-per-line description at 1440, 1280, 1024, 768, or approximately 390 CSS pixels.
- Controls remain keyboard reachable, labeled, and free from horizontal page overflow.
- Raw/Punch and Daily views use the same stable hierarchy.

### Slice 11.2: Truthful terminology and calculations

Primary files:

- `frontend/src/pages/Attendance.jsx`
- `backend/src/controllers/reportController.js`
- Any report test that asserts visible labels

Work:

1. Rename visible `Raw Records` to `Punch Details`.
2. Rename `Raw Only`, `Organized + Raw`, and `Raw Punch Log` presentation labels to `Punch Details` equivalents while keeping existing endpoint parameters compatible.
3. Describe CSV as external analysis/integration data, not as an AMS import file.
4. Remove the browser-derived Late/On Time badge from Punch Details unless an authoritative backend value is added using employee-specific shift rules and organization timezone.
5. Preserve a clear Source field: Device, Manual, Imported, or Corrected.
6. Fix the `Last 3 Months` active state.

Acceptance:

- No mutable attendance entry is presented as immutable device evidence.
- Organized policy status is calculated only by backend-authoritative views.
- Existing XLSX/CSV downloads still work.

### Slice 11.3: Loading, stale data, and failure states

Work:

1. Track separate load errors for Punch Details and Daily Summary.
2. Preserve the last successful result when a live/automatic refresh fails.
3. Show a bounded inline error with Retry; do not replace a failed request with a misleading empty state.
4. Keep stale-request protection for live filters.
5. Show the last successful refresh time only if it can be stated accurately.

Tests and verification:

- Add focused pure-helper/backend tests where logic is extractable.
- `npm.cmd --prefix frontend run lint`
- `npm.cmd --prefix frontend run build`
- Browser/Desktop-development visual checks at desktop, tablet, and narrow widths.
- Simulate a failed Records request and confirm last good data remains visible with an error.

Phase 11 commit gate:

- One coherent UI/trust commit.
- No schema changes.
- Frontend lint/build pass.
- Visual evidence recorded in `progress.md`.

## Phase 12 — Complete attendance change history

### Slice 12.1: Generalized immutable event ledger

Primary files:

- `backend/src/services/migrations.js`
- New `backend/src/repositories/attendanceChangeRepository.js`
- New or existing attendance-history service
- `backend/test/attendanceChangeHistory.test.js`

Planned model:

- `attendance_change_events`
  - stable `event_uid` unique identifier;
  - entity type and stable entity key;
  - nullable local employee/record references for efficient lookup;
  - action, reason, before/after JSON, metadata JSON;
  - destination actor user/name/session;
  - optional source instance/event provenance;
  - immutable created timestamp.
- Add triggers that reject UPDATE and DELETE.
- Idempotently migrate legacy `attendance_audit_log` rows into the generalized ledger using deterministic legacy event identifiers.
- Keep the original table and its immutable triggers; do not rewrite or delete it.

Red tests first:

- Event rows cannot be updated or deleted.
- Legacy migration runs twice without duplication.
- Source actor metadata never becomes a destination actor ID/session.
- Bounded history queries reject unsafe ranges/limits.

### Slice 12.2: Cover every Records mutation

Primary files:

- `backend/src/controllers/attendanceController.js`
- `backend/src/services/formattedAttendanceService.js`
- `backend/src/repositories/attendanceRepository.js`
- `backend/src/services/attendanceContracts.js`

Record events for:

- manual single attendance creation;
- bulk attendance creation;
- attendance update and delete;
- day-status set, update, and clear;
- formatted slot-selection set, update, and clear;
- later, Records package import.

Rules:

- Record mutation and event append share one database transaction.
- Manual create/edit/delete/bulk actions require a meaningful user reason.
- Low-friction slot changes may use a structured system reason plus actor and exact before/after state instead of prompting on every click.
- Existing update/delete evidence remains available after migration.

### Slice 12.3: History API and UI

Primary files:

- `backend/src/routes/attendance.js`
- `backend/src/controllers/attendanceController.js`
- New `frontend/src/features/attendance/AttendanceHistoryPanel.jsx`
- `frontend/src/pages/Attendance.jsx`

Endpoints:

- bounded record history by attendance record;
- bounded employee/date history for day status, slot mapping, and deleted-record evidence;
- pagination with deterministic newest-first ordering.

UI:

- A History action opens one accessible drawer/modal.
- Show action, original/current values, actor, time, reason, and source provenance in plain language.
- Deleted records remain discoverable from employee/date history.

Phase 12 verification:

- Focused change-history tests.
- Full backend test suite.
- Frontend lint/build.
- Temporary-database migration test from a pre-Phase-12 fixture.
- Manual UI check for create -> edit -> delete and day/slot changes.

Phase 12 commit gates:

1. Schema/repository/migration commit after migration tests pass.
2. Mutation coverage/API commit after transaction tests pass.
3. History UI commit after frontend and visual checks pass.

## Phase 13 implementation update (draft, not integrated; 2026-10-11)

- Branch: `feature/records-phase13-portable-foundation`, based on `feature/records-phase12-immutable-history`. Phase 12 screenshot fix is inherited; neither branch has been merged.
- **13.1 implemented, tests written:** stable immutable `attendance_records.record_uid`, idempotent existing-record backfill, stable installation ID, unique source-record and package ledgers, stored source trust state. No attendance timestamp/employee/value is modified by UID backfill.
- **13.2 implemented as backend services, tests written:** versioned canonical `.ams-records` envelope, SHA-256 checksum and Ed25519 signature, max 93 days/16 MiB/50,000 punches/60,000 events, strict field allowlists; export projection maps slot IDs to portable UIDs, carries minimal employee identity, day status, and redacted change-history provenance, omitting auth/terminal secrets, IP and employee contacts. Private signing key file stays outside the database and never regenerates after a key loss/mismatch.
- **13.3 implemented as read-only engine, tests written:** signature checks clearly separate **file integrity** from **source trust**; same-origin replay, altered payload UID, changed source keys, employee conflicts, semantic duplicates, timezone differences and informational tombstones are classified.
- **13.4/13.5 are NOT implemented:** `previewRecordsImport(...).import_allowed === false` always; there are no live export/import HTTP routes or operator import GUI. Next step is authenticated authorization, durable pre-import snapshot, atomic transactional insert-only merge, source UID to destination UID remapping, and comprehensive rollback/repeat-import tests.
- **Current verification:** JavaScript syntax review only. Node 22 backend/frontend suite and UI screenshot fix are pending after the latest changes. Do NOT apply migrations to the operator's primary `E:\\AMS\backend\data\ams.db`; use a separately copied validation database or fresh temporary test database.
- **Issue from user screenshot:** Phase 12 toolbar now uses separate responsive rows for date presets, conditional date pickers, filters and actions. All Dates hides empty date pickers; Custom Range reveals them. Visual acceptance pending.

## Phase 13.4–13.5 service implementation (draft, not yet verified; 2026-10-11)

- **Prior verified checkpoint:** user completed `npm run verify:all` on isolated `E:\\AMS-phase13` using Node v22.23.3. All 127 backend tests, 25 Desktop tests, 9 Relay tests, frontend lint/build and Bridge build passed. This precedes the new importer modules.
- New `recordsTransferBackup.js`: saves and verifies a unique durable SQLite image before import, with optional `AMS_RECORDS_BACKUP_DIR`. A separate offline integrity check reads the snapshot without replacing the live database. Never deletes older snapshots or restores automatically.
- New internal `recordsTransferImportService.js`: validates signed package + trusted source + exact preview token + fingerprint + authenticated operator identity + reason + explicit new-employee approvals; rejects conflicts, altered origins and changed source keys. Creates one verified snapshot before a single SQLite transaction.
- Transaction inserts only missing departments, approved new employees, new punches, missing day status and slot corrections. Uses portable origin UIDs for destination selection mapping; creates append-only destination audit/change events and per-origin/package ledgers. **Existing punches/statuses/selections and source deletions are never modified or removed**.
- Source actors are preserved only as provenance metadata; the importing authenticated actor is the destination actor. A failed event/slot/item/ledger write rolls back all package mutations. Exact package replay is a no-op; repeat origins are skipped.
- Derived sandwich/absence summaries are recalculated only after a successful commit; a refresh error becomes an explicit non-transactional warning.
- Tightened package field/date/time/provenance validation to reject malformed or private nested fields even from trusted signing keys.
- New cross-installation tests simulate different local numeric IDs, signed export/import, trusted-source approvals, duplicate and changed-origin handling, untrusted/mismatched signing key, snapshot proof, forced missing snapshot and mid-import rollback.
- **Safety status:** backend-only service methods. No HTTP export, trust-approval, preview/import endpoints or Desktop/UI import controls. `preview.import_allowed` remains `false`. Source trust can only be injected within tests; no production operator authorization workflow is shipped.
- **Next gate:** Node 22 focus tests and `verify:all` on **fresh temporary AMS_DB_PATH only**, then authenticated transport/UI design. Do not run any new import against `E:\\AMS\backend\data\ams.db` or installed Desktop DB.

## Phase 13 — Portable AMS Records transfer foundation

### Slice 13.1: Stable identities and schema

Primary files:

- `backend/src/services/migrations.js`
- `backend/src/repositories/attendanceRepository.js`
- New Records-transfer identity/repository modules

Schema work:

1. Add a stable unique `record_uid` to every attendance record.
2. Idempotently backfill existing rows without changing their attendance values.
3. Ensure every new device/manual/import record receives a UID.
4. Add a persistent AMS installation identity and signing key handling.
5. Add:
   - package import ledger;
   - per-item origin mapping ledger;
   - trusted source identity/key records;
   - unique guards for package replay and source-record replay.

Migration gate:

- Run twice safely.
- Preserve row counts and all existing attendance values.
- All records have unique UIDs afterward.
- No auth/settings/device secret enters transfer tables.

### Slice 13.2: Versioned export package

Primary files:

- New `backend/src/services/recordsDataTransferService.js`
- New `backend/src/controllers/recordsTransferController.js`
- New `backend/src/routes/recordsTransfer.js`
- Route registration in the existing backend application

Package outline:

- format/version/package ID/export time;
- source installation ID, public key, display name, and short fingerprint;
- selected date range and employee scope;
- source timezone and calculation-policy metadata for comparison only;
- departments by code/name;
- minimum employee identity/schedule fields needed for Records interpretation;
- current attendance rows keyed by `record_uid`;
- day-status rows;
- formatted slot selections referencing record UIDs, never local IDs;
- correction/change provenance;
- source deletion/tombstone summary for review only;
- counts, checksum, and source signature.

Exclude:

- passwords, sessions, auth users, fingerprints/templates, device passwords, relay keys, terminal PINs, and unrelated organization settings;
- employee phone/email unless explicitly required later.

Bounds:

- maximum package bytes;
- maximum employees/records/events;
- bounded date range per package, with the UI guiding larger exports into multiple files.

### Slice 13.3: Mutation-free preview

Preview classifications:

- trusted source / new source / changed source key;
- employee match by code and compatible identity;
- employee conflict or inactive employee;
- missing employee/department that can be created;
- already imported source record;
- exact semantic duplicate with a different origin;
- same origin UID with changed payload;
- timezone/policy mismatch;
- source deletion present for information only;
- importable, skipped, and blocked totals per employee.

Rules:

- Preview never inserts devices, employees, ledgers, trust records, or attendance.
- Changed source keys and changed same-origin payloads are blocked, not auto-resolved.
- Exact semantic duplicates default to Skip.

### Slice 13.4: Atomic add-missing import

Import order:

1. Revalidate the exact package and checksum/signature.
2. Recompute preview and confirm selected employee/conflict decisions are still valid.
3. Require authenticated destination actor and import reason.
4. Save the current database and create a timestamped pre-import snapshot.
5. Begin one database transaction.
6. Create only approved missing departments/employees.
7. Insert only approved missing attendance rows while preserving origin UID/provenance.
8. Remap day status and slot references through UIDs.
9. Append change/import events and package/item ledger rows.
10. Commit once; otherwise roll back everything.
11. After commit, resync only affected employee/date ranges and report any derived-summary warning without hiding the successful data commit.

Never in version 1:

- overwrite an existing attendance row;
- apply source deletions;
- replace destination settings, holidays, leave, auth, or device mappings;
- silently merge an employee-code conflict.

### Slice 13.5: Backup and recovery

- Add a backend-side timestamped database snapshot service used by both web and Desktop runtimes.
- Keep snapshots outside packaged application files with bounded retention.
- Fail closed if a snapshot cannot be created.
- Return a non-sensitive backup confirmation, not a server filesystem path, to ordinary web clients.
- Add isolated restore validation in tests; do not add one-click destructive restore until separately designed.

Phase 13 tests:

- package build/validate/signature/tamper tests;
- secret-exclusion inspection;
- preview has zero database mutations;
- package replay and item replay are idempotent;
- employee and semantic-duplicate conflicts;
- local-ID remapping for slot selections;
- rollback on a forced mid-import failure;
- timezone/policy warning behavior;
- source deletion is reported but never applied;
- backup required before mutation;
- affected-range resync behavior.

Phase 13 commit gates:

1. UID/identity/ledger migrations.
2. Export/validation contract.
3. Preview/conflict engine.
4. Atomic importer/backup integration.

Each gate requires focused tests and `git diff --check` before proceeding.

## Phase 14 — Simple Records Transfer UI

### Slice 14.1: One Data Transfer workspace

Primary files:

- `frontend/src/pages/DeviceDataTransfer.jsx`
- New `frontend/src/features/transfer/DeviceDataTransferPanel.jsx` if extraction is needed
- New `frontend/src/features/transfer/RecordsDataTransferPanel.jsx`

Work:

- Retain one sidebar destination named `Data Transfer`.
- Add compact internal tabs: `Device data` and `AMS records`.
- Preserve existing Device Data behavior while extracting it only as much as needed for maintainability.

### Slice 14.2: Records export flow

Simple steps:

1. Choose date range.
2. Choose all employees or selected employees.
3. Review exact employee/record/event counts and privacy summary.
4. Export one `.ams-records.json` file.

The UI must explain that summaries on another AMS may differ if organization policies differ.

### Slice 14.3: Records import flow

Simple steps:

1. Choose file.
2. Show `File intact`, source trust state, date range, and counts.
3. Show employees in three clear groups: Ready, Already present, Needs attention.
4. Default-select only safe missing data.
5. Require an import reason and final confirmation.
6. Import and show Added, Skipped, Blocked, and Warning totals.
7. Offer `View imported records` with the exact date range.

Complexity controls:

- Hide fingerprints, policy hashes, and technical provenance behind Details.
- Do not expose an overwrite mode.
- Disabled actions always explain what prerequisite is missing.
- Keep last preview visible when recoverable import errors occur.

### Slice 14.4: Import history

- Show source name, trust state, import time, actor, range, package ID suffix, and result counts.
- Link to imported Records range.
- Do not expose private keys, server paths, or full sensitive payloads.

Phase 14 verification:

- Frontend lint/build.
- Web and Desktop-development smoke using two isolated temporary databases.
- Visual checks at desktop, tablet, and narrow Desktop-window widths.
- Keyboard-only flow and focus restoration through file preview/confirmation/results.
- Re-import the same file and confirm the UI reports Already present rather than creating duplicates.

Phase 14 commit gates:

1. Parent tabs/current Device Data extraction.
2. Records export UI.
3. Preview/import/history UI.

## Phase 15 — Hardening and final release gate

### Slice 15.1: Existing Device Data cleanup

- Add a unique package-history guard.
- Make the current device-data import atomic where the existing ingest architecture permits it.
- Keep its user-visible contract backward compatible.
- Change `File verified` to `File intact` unless a trusted signature exists.

### Slice 15.2: Cross-installation scenario matrix

Run with isolated source and destination databases:

1. Empty destination, all records imported.
2. Re-import identical package, zero duplicates.
3. Some employees already exist and match.
4. Employee code conflicts with a different identity.
5. Exact attendance duplicate with a different origin.
6. Corrected/manual records with history.
7. Day-status and slot-selection remapping.
8. Source deletion evidence present.
9. Timezone/policy mismatch.
10. Tampered, truncated, oversized, unsupported-version, and changed-key packages.
11. Forced failure after several inserts proves full rollback.
12. Backup failure proves import never begins.

### Slice 15.3: Verification ladder

After every backend slice:

```powershell
npm.cmd --prefix backend test
```

After every frontend slice:

```powershell
npm.cmd --prefix frontend run lint
npm.cmd --prefix frontend run build
```

After Desktop backup/runtime changes:

```powershell
npm.cmd --prefix desktop run check
```

Final supported-runtime gate:

```powershell
npm.cmd run verify:all
```

Also run:

- `git diff --check`;
- isolated migration/import smoke tests;
- package content inspection for excluded secrets;
- development Desktop launch against a temporary profile/database.

### Slice 15.4: Release decision

Do not build an installer merely for ordinary UI/backend testing. Build the final EXE only after:

- all Phase 11–15 acceptance criteria pass;
- supported Node 22 `verify:all` passes after the last code change;
- source/destination isolated smoke tests pass;
- unresolved physical K40/public-network limitations are documented;
- the user requests the final release build.

## Progress and commit protocol

For every slice:

1. Re-read `task_plan.md`, relevant findings, and this runbook.
2. Add a failing regression test or a reproducible visual case first when practical.
3. Make the smallest coherent implementation.
4. Run the focused gate.
5. Update `progress.md` with exact results and limitations.
6. Run `git diff --check`.
7. Commit only the completed slice; do not mix unrelated cleanup.

Do not mark a phase complete while any of its acceptance criteria or mandatory verification gates remain unfinished.

## Explicitly deferred

- Automatic overwrite/update synchronization between AMS installations.
- Applying remote/source deletions to destination records.
- Full organization-settings, holidays, leave, payroll, authentication, or device configuration transfer.
- Passphrase encryption of files; retain as a follow-up if files must cross untrusted storage/channels.
- Public WSS relay deployment and real separate-network K40 verification.
- Installer creation before the final release gate.
