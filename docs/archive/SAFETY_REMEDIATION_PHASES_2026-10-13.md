# AMS emergency safety remediation — phases (2026-10-13)

**Priority:** protect real K40 biometric enrollment and existing AMS history. **Branch:** `feature/ams-iot-transfer-hardening`.

This remediation follows the confirmed incident in which the UI's employee Archive/Delete action unexpectedly called a physical K40 user deletion. Hardware fingerprints/templates may have been irreversibly erased; code changes CANNOT recreate them. **No live database or K40 was used or modified during these patches.** Keep old backend and desktop builds stopped until new code and tests have been applied.

## Phase 0 — remove destructive biometric-user functionality — SOURCE GATE PASSED; installed/hardware acceptance pending

- Removed the *implementation*, not merely the button or an if-check, from these production layers:
  `backend/src/services/device/connectors/zktecoAdapter.js`,
  `backend/src/services/device/connectors/bridgeZktecoAdapter.js`,
  `backend/src/services/device/bridgeRuntime.js`,
  `backend/src/services/device/deviceUserService.js`,
  `backend/src/controllers/deviceMappingController.js`,
  `backend/src/services/device/deviceMapping.js`,
  `backend/src/controllers/employeeController.js`.
- Removed employee **Delete / Archive** action from `frontend/src/pages/Employees.jsx`. Replaced old DELETE API routes with inert HTTP **405** responses so cached / older clients cannot delete any user. Physical K40 deletion and attendance-clear commands do not exist in the connector/office Bridge dispatch implementation.
- Removed legacy employee Sync Device / Push to Device buttons and legacy bulk sync implementation/endpoints/remote command. Employees **Edit** and AMS mapping **Edit** are **database-only**, not implicit physical K40 writes.
- Removed physical K40 user **Add/Edit** implementations and UI forms as well as deletion. Direct and Bridge connectors are now limited to reads, connection management, and log streaming. Old physical-user create/edit requests return HTTP 405. AMS-side employee edits, mappings, import and attendance records remain available. No terminal biometric enrollment can be created, edited or deleted from the current connector implementations.
- Removed **Delete Device** as an AMS configuration-destroying action: the prior UI and delete controller could drop K40 mappings. The replacement **Deactivate / Reactivate** uses `PUT /devices/:id`; mappings and local history are preserved. The old DELETE device API returns 405.

## Phase 1 — protect attendance evidence — SOURCE GATE PASSED; browser/data acceptance pending

- Four-slot **Delete Punch** now requires a confirmation dialog, typed reason, and transactional audit through existing attendance controller.
- Editing an existing time in the four-slot grid no longer sends an immediate PUT with a generic reason. It opens the correction modal and requires a typed operator reason before saving; the backend audit preserves before/after evidence.
- `punchSession.normalizePunchSequence()` preserves **all original Check In/Out types**. No rule silently converts two Check Ins into an invented Check Out. Suspect sequences are marked `review`.
- `pairPunchSessions()` computes hours only from consecutive, non-ambiguous IN → OUT evidence. Consecutive same-type punches do not fabricate payable time. Monthly Summary and Excel export labels show review warnings rather than false "auto-fixed" claims.
- Employee Active/Inactive toggle now warns and confirms because deactivation can make new device punches unmatched.

## Phase 2 — recover missed punches and validate workflow — SOURCE GATE PASSED; live K40 acceptance pending

- Automatic recovery now uses the connector's isolated `pullAttendanceLogsFresh()` reader at the configured timer, **even while realtime is active**, to catch packet losses. It shares the existing device lock with manual reads. Does not send commands on the realtime socket.
- Manual Pull Logs became authenticated **POST /api/devices/:id/pull-logs**, not a state-changing GET. Old GET explicitly returns HTTP 405; both UI callers updated. Installed older frontends must be rebuilt/upgraded with the backend.
- Settings API now validates input before saving the batch (known number ranges, HH:MM, booleans, enums, weekdays).
- Header device counts initialize from authoritative `GET /api/devices` instead of waiting for a realtime event.
- Added `backend/test/criticalSafetyActions.test.js`, adjusted bridge production safety tests, and added `frontend/test/safetyActions.test.mjs` to the frontend regression suite.
- Added `scripts/verify-safety-release.ps1` for isolated Windows safety tests using a temporary SQLite file and Node 22 (no backend startup, Cloudflare exposure, or physical device commands).

## Phase 3 — CI diagnosis and final read-only enforcement — Windows PASS; CI blocked before runner
- GitHub isolated test diagnostics for commit `1939e468d8af` found backend **197 pass / 1 failure** and frontend **43 pass / 2 failures**. All three failures were stale test expectations for features intentionally removed: legacy K40 push, All Dates filter, and Unlink Mapping caption. Test files were updated accordingly.
- Current GitHub CI runs can fail **before runner initialization** (empty step lists, runner name empty). This is an infrastructure/gating failure, not evidence that tests were executed. No green post-remediation CI is yet available.
- Added explicit server-side refusal to remotely connect a device while it is deactivated, matching the local Connect route.

## Phase 4 — follow-up acceptance and remaining hardening — **NOT COMPLETED**

1. Run targeted tests, full backend suite, frontend lint/test/build. GitHub connector edits are **not test execution**; earlier projects had an intermittent backend auth integration startup timeout, so any test failure must be reviewed rather than ignored.
2. Verify the latest **Web build** and rebuild the **Electron Desktop installer**. An older running AMS server or installed `.exe` remains unsafe despite GitHub patches; do not restart it without upgrading.
3. Make a protected backup of the current AMS SQLite DB before any import, cleanup, or restoration attempts. The currently referenced web-demo file is `%LOCALAPPDATA%\AMS-Cloudflare-Demo\ams.db`; installed Desktop AMS uses a separate DB directory. **Do not overwrite either database in an attempt to restore device fingerprints.**
4. Verify physical K40 user roster and original biometric/template backups using the device's authorized admin workflow only. Fingerprint data cannot be restored from an AMS employee row or attendance export; re-enrollment may be necessary if no proper biometric backup exists.
5. **Still needs exact file/hardware evidence:** previous Excel "repair workbook" warning (original `.xlsx` + recovery log), device-data transfer's intentionally recoverable **per-chunk** commits (atomic whole-package behavior requires redesign), and real K40 checkout status `0/1` at 14:08. Do not silently correct/payroll-classify those punches.
6. Desktop-only remote gateway/pairing workflows still need controlled end-to-end acceptance. AMS no longer exposes K40 hardware Add/Edit/Delete actions; never use existing fingerprints or users as test data.

## Do not perform before Phase 4 acceptance passes

- Running an out-of-date AMS backend or installer against the production device;
- biometric enroll/delete/clear/reset/overwrite operations;
- bulk imports or historical attendance rewrites in the only copy of the database;
- claiming all buttons are verified simply because endpoints exist.

**Working assumption for every patch:** local AMS employee deletion must NEVER send K40 user deletion; changing mappings must NEVER silently write to K40; raw punch types are evidence, not a value to guess.

### Safe Windows verification command (backend stopped)

```powershell
cd E:\AMS-cloud-relay-test
git pull --ff-only
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\verify-safety-release.ps1
```

**Do not rebuild and launch the production Desktop installer or restart the live backend solely because a GitHub commit succeeded.** Confirm this test gate and a protected AMS database backup first. A passing gate is source/test verification, not proof of fingerprint restoration or real-device safety.


## 2026-10-13 continuation — device isolation and import transparency (code committed, acceptance pending)

1. **Deactivated K40 is now blocked centrally:** `connectionManager` requires an active `device_configs` row before returning a cached connection, beginning a new connection or running scheduled reconnect. It closes a connection attempt if the device was deactivated during the asynchronous handshake. `syncService` checks device activation *before* recovery polling or manual Pull Logs. Local device endpoints and remote pairing commands reject device actions for inactive devices. An explicit **Reactivate** is necessary before reconnecting. Device status inspection and disconnect remain available.
2. **Accidental delete helpers removed:** the unused `employeeRepository.remove()` archive helper and `deviceRepository.remove()` hard-delete helper are removed. Existing employee and device DELETE routes continue to return 405 for old installed clients. No cleanup or data mutation was performed.
3. **Data Transfer no longer misreports partial failures:** offline device imports use independent 50-record transactions; employee/source/mapping preparation can persist before any attendance batch completes. Error HTTP 409 now reports `partial_import`, `committed_batches`, and `backup_verified` even on a first-batch failure after identity preparation. The web UI warns about potential retained changes before import, reports how many batches may have saved and labels successful imports with unmatched/error punches as **needs review**, not "all complete". This is honest disclosure, **not** a guarantee of whole-file rollback.
4. **Source checks:** 41 production JavaScript files covering direct/bridge device services, Desktop gateway and Bridge Desktop passed JavaScript syntax parsing; static inspection found no direct physical `setUser`, `deleteUser`, `restart`, `clearAttendanceLog` calls in these files. Source checks do not run code or test actual hardware.
5. **Regression tests added:** `backend/test/inactiveDeviceIsolation.test.js` exercises an isolated inactive SQLite device record and rejects physical access via connection manager, user roster, sync pull and remote commands. `backend/test/criticalSafetyActions.test.js` asserts absent hard-delete repository functions and partial-import diagnostics. These tests have **not been executed** because latest GitHub CI jobs have zero steps and the user's Windows checkout is unavailable to this tool session.
6. **Release gate:** run `scripts/verify-safety-release.ps1` from the feature-branch Windows checkout with the backend stopped. It uses a disposable temp SQLite DB, runs backend tests, frontend regressions/lint/build, and Desktop static checks. **No live device or database acceptance has occurred.**

**Remaining issues, not silently waived:** GitHub CI runner availability, actual Windows safety-gate result and build, protected AMS SQLite backup, Excel workbook acceptance in Microsoft Excel, import transaction redesign for whole-package atomicity if required, browser/Web/desktop integration tests, and historical K40 enrollment recovery from approved backup or re-enrollment. No generated code can restore a missing fingerprint template from attendance punches.


## 2026-10-13 — follow-up: single-user import must never hard-delete employees (DRAFT PR, NOT VERIFIED)

**Branch:** `fix/ams-safe-single-user-import-20261013`, based on `feature/ams-iot-transfer-hardening`. This is a separate safety fix; it is **not** merged, installed or deployed.

- Found a remaining compensating `DELETE FROM employees WHERE id = ?` in `deviceUserService.importDeviceUserAsEmployee`: if a new local employee row was inserted and its device mapping insert failed, the catch block issued a hard-delete. Because AMS has cascading employee foreign keys, this pattern is prohibited even in a recovery path.
- Removed the employee-deletion statement. The new `deviceUserImportCommit.commitDeviceUserImport` uses `BEGIN` / `COMMIT` / `ROLLBACK` to insert **only the new AMS employee and its local mapping** as one transaction. Existing employees and attendance are not removed. Device roster reads and the post-commit unmatched-event reconciliation remain outside the transaction; neither performs biometric K40 writes.
- Added `backend/test/deviceUserImportCommit.test.js`: mapping collision must roll back new local rows while preserving a previously saved employee, its attendance record, and the original mapping; successful import saves both new rows; the import service may not issue employee-delete SQL.
- Hardened `scripts/verify-safety-release.ps1` to reject `DELETE FROM employees` anywhere under executable `backend/src/**/*.js`, and corrected the outdated README that still advertised physical K40 user deletion.
- Source syntax parsed for the three modified JavaScript files and relevant K40/AMS modules were inspected for hardware user-write methods. **No Node.js tests, Windows PowerShell gate, live DB/physical K40 tests, Excel tests or real installer upgrade ran here.**

**Next release gate (user's isolated Windows test checkout, no live backend):**

```powershell
git status --short
git fetch origin
git switch fix/ams-safe-single-user-import-20261013
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\verify-safety-release.ps1
```

Only switch branches when `git status --short` shows no unrelated uncommitted changes, or after safely preserving them. The gate requires Node 22 and installed workspace dependencies; it uses a disposable SQLite path and does not communicate with a K40. If it fails, do not rebuild/restart an old unsafe server. After the gate passes, separately back up the correct Desktop/web SQLite file and perform controlled UI/manual and physical **read-only** acceptance. Never infer restored biometric templates from AMS attendance.


## 2026-10-13 — Operator safety gate: 204/205 backend pass; obsolete archive test corrected (RETEST PENDING)

Operator checked out `fix/ams-safe-single-user-import-20261013` into `E:\AMS-cloud-relay-test` and executed `scripts/verify-safety-release.ps1`. The first stage reported **205 backend tests: 204 passed, 1 failed**. The single failure was `backend/test/dataPreservation.test.js` calling `employeeRepository.remove(1)`, an archive/delete method deliberately removed in the emergency safety phase. The new atomic single-user import tests **3/3 passed**. The script stopped correctly after failed backend tests; frontend regressions, lint, production build and Desktop static checks did **not** run in that invocation.

On this draft PR branch, replaced that obsolete archive test with a real Express DELETE-route-handler refusal assertion: legacy `DELETE /employees/:id` returns HTTP 405 and `EMPLOYEE_DELETE_REMOVED`, the removed repository helper remains absent, and a seeded employee, saved mapping and historical punch remain unchanged in disposable SQLite. Do **not** reintroduce `employeeRepository.remove()` to make a stale test pass. Source JavaScript parsed successfully, but **the replacement test has NOT YET RUN**. Other data-preservation tests remain unchanged.

The operator's shell printed `node --version = v24.19.0` *before* launching the script. The safety script itself conditionally prepends a portable Node 22 directory and rejects versions outside supported Node 22. Because backend tests executed, its Node version gate passed; however the console did not show which executable was selected. The script now prints the actual selected Node path/version before tests. Never treat an external `node --version` as proof of the runtime used inside the gate.

**Next:** in the same isolated **clean** worktree with the backend stopped, fetch and fast-forward the same branch, then rerun `powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\verify-safety-release.ps1`. Expect the replacement employee DELETE test to pass and the gate to proceed through frontend and Desktop checks; no green outcome is claimed until operator output is reviewed. Do not start or install old unsafe builds, operate K40, or touch production SQLite in order to test.


## 2026-10-13 — Verified Windows safety source gate: PASS (supersedes earlier pending status)

Operator supplied the full `E:\AMS-cloud-relay-test` terminal log after fast-forward to `7769a959cc4f32dd89fe70d6242bc77956993c7` on `fix/ams-safe-single-user-import-20261013`. The PowerShell gate used `E:\AMS-phase16\.local\node-toolchain\node-v22.23.3-win-x64\node.exe`. **205/205 backend tests, 45/45 frontend tests and 67/67 Desktop tests passed (317 total); frontend lint 0 warnings/errors; Vite frontend production build passed** with only its >500 kB chunk advisory. The legacy employee deletion refusal test now passed, and physical K40 user-write absence and atomic device-user import rollback checks passed. The script printed `SAFETY RELEASE SOURCE TEST GATE PASSED. No K40 command was sent.`

**Separate CI limitation:** [GitHub Actions run 38438087202](https://github.com/M-I-H-Group/Attendence-Management-System/actions/runs/38438087202) for the same source SHA failed at scheduling: all five jobs have no runner (`runner_id=0`, empty name) and zero executed steps. Do not mark GitHub CI as passing or attribute these infrastructure failures to AMS code.

**Not yet permitted:** declaration of complete button audit, production deployment/restart, physical device mutation, SQLite import/restore, old installer reuse, or closing the biometric enrollment incident. Backups of **each** actual web/demo and installed Desktop database (while applications are stopped), checksum/restore-readability checks, affected K40 account/template investigation by an authorized administrator, disposable-database browser/desktop action verification, physical **read-only** roster/punch verification, Microsoft Excel workbook acceptance and release sign-off remain pending.

**Next phase:** preserve evidence first (see `docs/REMAINING_WORK_AND_RELEASE_PLAN.md` Phase 0), then complete simulated/runtime acceptance and CI investigation. Keep PR #12 draft pending review; no merge or deployment.


## 2026-10-14 — Four independently hashed recovery-evidence copies: PASS, SQLite validation pending

The operator's PowerShell log reports `Verified: True` for `Desktop-ams.db`, `Desktop-ams.db.bak`, `Cloudflare-Demo-ams.db` and `Cloudflare-Demo-ams.db.bak` in `E:\AMS-Recovery-Evidence\20261014-001914`; each file was **954,368 bytes**. Before/after source and copied-file SHA256 hashes matched for every file. The Desktop primary and Demo primary hashes differ; Desktop `.bak` differs from its primary; Demo `.bak` equals its primary. See full SHA256 hashes in `docs/PROJECT_STATE.md`.

**Still unverified:** no independent evidence in the transcript that both old app/backend writers were stopped at the moment of copy; no SQLite `PRAGMA integrity_check` has run on the copied files; no demonstration of restore-readability, absence of hidden data corruption, live roster safety, or completeness of fingerprint templates. The incident is not closed and the source-safety PASS does not authorize deployment.

**Next:** perform isolated, **read-only, in-memory** SQLite integrity inspection on the **copies**, not originals. Preserve all four copied images and `backup-manifest.json`. Complete manual browser/Desktop safety matrix and CI runner investigation after evidence validation; keep existing old app offline from K40 and hold draft PR unmerged.


## 2026-10-14 — Offline SQL.js copy integrity VERIFIED (four of four)

Operator used Node/sql.js to load **only the four evidence copies** into isolated in-memory SQLite databases. All four returned `PRAGMA integrity_check = OK` and `PRAGMA foreign_key_check` with **zero violations**. Counts:

- Installed Desktop primary and its `.bak`: `employees=4`, `attendance_records=402`, `device_user_mapping=4`, `raw_device_events=622`.
- Cloudflare Demo primary and its `.bak`: `employees=4`, `attendance_records=407`, `device_user_mapping=2`, `raw_device_events=627`.

This confirms the **backup-copy and offline SQLite structural-integrity sub-gates PASSED**. It does **not** establish why Demo has +5 stored punches, +5 raw events and two fewer mappings than Desktop; copying either DB over the other would be unsafe and is **not authorized**. The original biometric-template loss is unrelated to SQLite-integrity validity and remains an open incident.

**Next:** preserve evidence and diagnose dates/device-event status using the read-only backup copies. The original applications' stopped state, physical K40 roster/template availability, deployed-binary version, source-of-truth reconciliation, runtime UI clicks, actual Excel opening and GitHub CI runner availability are separately pending. No merge or deployment.


## 2026-10-14 — Five Demo-only October 13 K40 raw event signatures isolated

Operator performed a **backup-only** in-memory SQLite comparison. Desktop and Demo share both Desktop October 13 event signatures (2 common); Demo has five additional raw event signatures and Desktop has none absent from Demo. Demo-only timestamps: **14:08:27** (`raw_state=0`, `check_in`), **14:08:31** (`0`, `check_in`), **14:33:20** (`0`, `check_in`), **14:33:22** (`0`, `check_in`), **15:34:37** (`1`, `check_out`), all `ingest_status=imported` and non-null `attendance_record_id` in Demo. These are **saved application-captured raw states**; there is no independent proof of which mode/function key was pressed on physical K40, and no automatic Check In → Out correction is authorized.

Four Desktop mapping pairs and two Demo mapping pairs had **zero fingerprint overlap** when using the compound `employee code + enroll ID` key. Employee codes may differ across installation boundaries, so this does not establish actual K40 enroll-ID differences or prove mappings were removed. Check the two identity sets independently using copies only; validate the five reported attendance links without modifying saved punches or user data. Full pseudonymous evidence and earlier integrity hashes are in `docs/PROJECT_STATE.md`.

**Release still blocked:** old installed binary safety, full button-click matrix, true Excel opening, GitHub CI runner, independently reviewed K40 configuration/biometric loss and release approval. No database merge, production restart, K40 write or deployment is authorized.


## 2026-10-14 — Correction provenance confirmed for disputed 14:08:27 raw Check In

Operator inspected the **read-only Demo backup**. The original raw event remains `2026-10-13 14:08:27`, `raw_state='0'`, `check_in`; its linked attendance has identical ingest key and employee ID but `source='override'`, `check_time='2026-10-13 14:08:00'`, `check_type='check_out'`. Both `attendance_audit_log` and `attendance_change_events` have one matching `update` with the exact original and corrected time/type in before/after snapshots; `reasonRecorded=true` and `actorRecorded=true`. This is positive **provenance of an explicit attendance correction**, not evidence that raw punches were silently relabeled by device ingestion. No name, operator identity or free-text reason was disclosed in the test output.

**Technical mismatch explained; operator authorization and factual correctness pending.** Having a stored reason and actor does not establish which physical K40 key was pressed at 14:08 or whether a payroll-affecting manual override was appropriate. Keep raw records/audit evidence intact, and do not undo or propagate the override automatically. The **cross-database identity mapping conflicts** remain independent STOP-SHIP blockers for any automatic merge or transfer. The installed binary, physical biometric enrollment, browser button matrix, real Excel and CI remain unverified. PR #12 draft/unmerged, no production changes.


## 2026-10-14 — Requirement updated: explicit K40 Add/Edit restored in guarded draft source (not production!)

**This entry supersedes earlier statements that physical Add/Edit was permanently removed.** Operator requested a fully distinct `Devices → Device Users` workflow to **add a new user physically to K40** or **edit an existing K40 user's name**, while `Employees → Edit` and mapping Edit/Link/Unlink remain **AMS database only** and may **never** silently push to terminal. Every physical roster change must display a warning, identify the K40, and demand typed `WRITE TO K40` confirmation.

**Changes committed to unmerged draft PR #12:**
- New `deviceRosterWrite.js` with server-side flag `AMS_ENABLE_K40_USER_WRITES=true` (**OFF by default**) and server-side typed confirmation, fresh physical roster/duplicate checks, non-reused UID allocation, stale profile UID/name refusal, preservation of existing PIN/role/card arguments, denial when PIN/card are masked or unavailable, denial of privilege edits, and post-write read-back verification. Only an existing user's **display name** can currently be changed, not enrollment ID, UID, privilege, password, card or fingerprint.
- Direct K40 adapter, office Bridge adapter and `bridgeRuntime` invoke one explicit **setDeviceUser** action; same flag must be enabled independently in Bridge process. Added authenticated POST/PUT API handlers; no background sync or employee-controller K40 call was reintroduced.
- DeviceUsersPanel and DeviceUserDetailsModal offer dedicated Add and Edit Name modals with hardware warning and typed confirmation. AMS employee edits stay local-only; physical deletes, clearing logs, restart, bulk push and old Sync are still absent.
- Added `deviceRosterWrite.test.js` using mock SDK plus test updates for backend/frontend and PowerShell safety gate restricted to one reviewed `.setUser` site.

**Verification limits:** JS parser checks passed on 9 affected backend files and a few mocked V8 scenarios passed (default OFF, create, edit preserving fields, stale UID refusal). **FULL Node22 suite, frontend lint/build, Electron and live terminal tests are NOT yet run at this new feature commit.** The 317/317 test pass remains a valid result for the earlier safe source snapshot only, not this new hardware-write workflow.

**CRITICAL STOP-SHIP:** Real K40 profile-edit `setUser` firmware/template effects are **unverified**; even post-write `getUsers` does not prove biometric templates survived. **Do not enable** the flag on production, alter a real enrolled user, merge/deploy the draft or consider it cleared without an independently backed-up **sacrificial test user/terminal**, an authorized admin confirming templates/PIN/card remain intact and physical read-only verification after write. K40 deleted enrollment recovery and conflicting AMS Desktop-vs-Demo mapping identifiers remain open incidents.

## 2026-10-14 — New K40 Add/Edit source regression retest PASS (operator Windows)

Supersedes **only** the earlier statement that the full Windows/Node22 safety gate for the newly restored explicit, default-OFF physical K40 Add/Edit feature was pending. Operator supplied full PowerShell execution log from the updated safety-branch checkout at **`863e593`**:
- **213/213 backend tests** passed, including all 8 new fake-device roster-write safety cases and independent assertion that employee edits cannot automatically write the biometric roster.
- **45/45 frontend tests** passed, including the warned distinct physical Add/Edit workflow.
- **Frontend lint:** zero warnings/errors; **Vite build:** success (advisory large JS chunk warning).
- **67/67 Desktop tests** and syntax checks passed.
- **325/325 total, 0 failures**, script exited with `SAFETY RELEASE SOURCE TEST GATE PASSED. No K40 command was sent.`

Test gate uses disposable SQLite and forces `AMS_ENABLE_K40_USER_WRITES=false`. **These are offline/isolated source and fake-device checks only**, not physical K40 acceptance, actual biometric-template retention, live office Bridge, installed Desktop/UI click acceptance or deployment. Keep physical K40 writes disabled until supervised sacrificial device/user checks and explicit approval. PR #12 remains draft/unmerged, and the cross-DB mapping identity conflicts remain unresolved.


## 2026-10-14 — Add/Edit default available; hardware warning now at Save

**Operator requirement supersedes earlier physical-write feature-flag choice.** `Devices → Device Users` now allows **Add K40 User** and **Edit K40 user name** by default when the K40 is active/connected. Saving first opens a separate, detailed physical-hardware warning and requires an explicit **Confirm K40 Add/Edit** click; Cancel sends no hardware request. The prior `AMS_ENABLE_K40_USER_WRITES` setting and typed `WRITE TO K40` input were removed; backend plus office Bridge each independently require `confirm_device_write === true` to proceed with the isolated physical roster write.

**Safety still enforced:** employee edit and AMS mapping edit cannot silently change K40; physical user deletion, attendance clear, restart and legacy push stay absent. Existing K40 user edit is limited to **name only**; UID/enroll/PIN/privilege/card must not be overwritten or guessed, and stale roster edits fail. Backend validates device activation and re-reads roster. New-user enrollment or updating existing names is potentially dangerous because `zkteco-js setUser` has not been physically proven to preserve fingerprint templates on this specific K40 firmware; there is **no guarantee** that dialog acknowledgment prevents enrollment loss. A confirmed write must be tested first on a dedicated sacrificial device/test user with verified recoverability.

**Verification:** existing **325/325 Node22 operator test pass belongs to the previous flag-gated commit `863e593`**, not to this newly committed default-available flow. Current complete test gate, real browser/Desktop interactions and actual K40 biometric retention remain pending. Draft PR #12 open/unmerged; no original databases, production backend or physical K40 were changed during this GitHub-only patch.

## 2026-10-14 — Confirm-on-Save K40 Add/Edit retest now PASS 325/325

Operator's full PowerShell test output established a clean `git pull --ff-only` fast-forward from `863e593` to **`2dc4a6a`**, then portable Node **22.23.3** safety gate: **backend 213/213**, **frontend 45/45**, **Desktop 67/67**, total **325 PASS / 0 FAIL**; frontend lint **zero warnings/errors**, Vite production build **passed** (nonblocking chunk-size advisory). This is the **current default-available K40 Add/Edit revision**, where saving first opens a physical-hardware warning and requires Confirm/Cancel, and the backend checks `confirm_device_write === true` instead of an environment opt-in. The output explicitly states **no physical K40 command was sent**.

This retires the prior “latest source not yet tested” status. It does **not** retire device firmware risk, fingerprint-template-loss incident, conflicting Desktop/Demo identity mappings, CI execution, actual Electron/browser interaction/Excel checks, or production rollout. Draft PR #12 stays unmerged. Test K40 Add/Edit on a backed-up sacrificial device/user and confirm actual fingerprints remain usable before any live enrolled-user write.
