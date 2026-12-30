# AMS — remaining work, safety gates and next phases
**Updated:** 2026-10-13  
**Working branch:** `feature/ams-iot-transfer-hardening` (integration target); `fix/ams-safe-single-user-import-20261013` (tested draft safety PR #12)  
**Baseline reviewed:** `d08951cee4e8df0f2baf61c231426ece8dd68a6b` (before this document)  
**Status:** SOURCE SAFETY GATE PASSED on Windows at `7769a95` (317/317 tests); **NOT RELEASE-APPROVED**. No live K40 writes, database import, deployment, Desktop installation or production acceptance were performed.

## The incident and non-negotiable rules

An operator used an AMS employee Delete/Archive action and the application also deleted that employee's physical K40 user enrollment. Treat this as a **confirmed destructive behavior in the old release**. The new feature-branch code has removed direct/bridge physical roster Add/Edit/Delete, physical restart and device log-clearing implementations; old DELETE endpoints reject attempts. However **the old running backend or installed Desktop EXE remains dangerous until replaced**.

**Never**: connect a known-outdated backend/EXE to the real K40; auto-re-enroll, reset or clear a terminal; delete a physical biometric user when someone edits/unmaps/deactivates an AMS employee; overwrite the only SQLite DB; infer checkout from repeated check-in without raw evidence; call an untested button "working."

**Safety distinction:** "Unlink mapping" must preserve the AMS employee and attendance history as well as the physical terminal user. "Deactivate device" must preserve its configuration and mappings. Explicitly editing an AMS record must not silently perform K40 writes.

## Status key

- **[x] CODE COMMITTED:** present in the feature branch but not necessarily runtime-verified.
- **[ ] TODO:** incomplete or requires independent verification.
- **BLOCKER:** release cannot proceed until an objective acceptance check passes.

## Phase 0 — preserve evidence and stop further physical loss (IMMEDIATE)

- [x] Removed employee Delete/Archive UI and destructive employee controller; old DELETE returns HTTP 405.
- [x] Removed K40 roster Add/Edit/Delete, restart and clear-log implementations from both direct and bridge connectors and bridge dispatch; removed legacy Sync/Push entry points.
- [x] Replaced irreversible AMS device Delete with Deactivate/Reactivate; old hard-delete returns HTTP 405.
- [ ] **STOP-SHIP** — Verify the current **running** web backend and installed Desktop EXE are stopped/outdated; do not expose either old version again via Cloudflare.
- [x] **RECOVERY EVIDENCE — HASHED COPIES:** Operator-provided PowerShell log confirms four byte-for-byte SHA256-verified copies (Desktop and Cloudflare Demo `ams.db` plus each `.bak`) in `E:\\AMS-Recovery-Evidence\\20261014-001914` (2026-10-14 00:19 Nepal local). Source hash was identical before and after copy; copy hash matched. All 954,368 bytes. Exact hashes/paths in `docs/PROJECT_STATE.md`. **Different main DB hashes — never interchange these installations.**
- [x] **RECOVERY EVIDENCE — SQLITE STRUCTURE PASS:** Read-only in-memory sql.js checks on all four **copied** files returned `PRAGMA integrity_check = OK` and `PRAGMA foreign_key_check = 0`; table counts recorded in `docs/PROJECT_STATE.md` (Desktop: 4 employees/402 punches/4 mappings/622 raw events; Demo: 4/407/2/627). The two installations are not interchangeable.
- [ ] **RECOVERY EVIDENCE — STILL OPEN:** Confirm old AMS writers stopped, protect off-machine evidence and investigate physical K40 user loss. Backup-only fingerprint comparison found 2 shared October 13 raw events, 0 Desktop-only, **5 Demo-only** (14:08:27, 14:08:31, 14:33:20, 14:33:22, 15:34:37; raw states 0,0,0,0,1). All five have imported status and linked-attendance IDs. Mapping **pairs** did not overlap (Desktop 4, Demo 2), but employee-code differences could explain this; compare employee-code and enroll-ID sets independently before interpreting. Do not move, alter, delete, or merge original database rows.
- [ ] **RECOVERY EVIDENCE** — Inventory the affected K40 enrollment(s) and available authorized device/template backup(s); establish whether attendance punches remain on K40 or in AMS. **No AMS command can reconstruct deleted fingerprint templates.** Only a validated authorized backup restore or a separately approved reenrollment could restore biometrics; do not test restoration on real employees.
- [ ] **CONFIRM** — Have an authorized administrator review the incident, identify which device/user was affected, and record a recovery decision before any device administration.

**Pass criteria:** no old code connected to the K40; immutable DB/backups and incident evidence secured; no accidental hardware mutation.

## Phase 1 — isolated code checks and CI (BLOCKER)

- [x] Added `scripts/verify-safety-release.ps1`, `backend/test/criticalSafetyActions.test.js`, inactive-device tests, frontend safety tests, and bridge read-only tests.
- [x] **PASS — Windows isolated source safety gate**, not the production database (Node v22.23.3, commit `7769a95`; backend 205/205, frontend 45/45, Desktop 67/67, lint and Vite build passed):
  ```powershell
  cd E:\AMS-cloud-relay-test
  git pull --ff-only
  powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\verify-safety-release.ps1
  ```
  This runs backend tests, frontend records/safety tests, lint, production frontend build and Desktop static checks against a disposable temp SQLite DB. **Do not start the AMS server to execute the script.**
- [x] Save the operator's full green Windows safety-gate results and verified commit SHA in `docs/PROJECT_STATE.md`. The first 204/205 failure was an obsolete archive/delete test; the replacement DELETE-405/preserved-history test passed. Never skip failures to produce an installer.
- [ ] **CI infrastructure:** The latest checked run [`38438087202`](https://github.com/M-I-H-Group/Attendence-Management-System/actions/runs/38438087202), for the verified source commit `7769a95`, still has five unassigned jobs (backend/frontend/desktop/relay/bridge): `runner_id=0`, blank runner names, zero executed steps. Investigate Actions runner availability/config/billing and rerun when jobs actually start. This is **unrun CI**, not a failing assertion or passing CI.
- [ ] Validate the source and generated bundles have no physical-user DELETE/SET, clear-log, restart routes, IPC handlers or bridge protocol actions. Run simulated requests against old-client endpoints and assert 405, with **zero device SDK calls**.
- [ ] Test both K40 access modes (direct and bridge) with a **fake connector only**, including failed/retried connection and inactive-device denial.
- [ ] **Security gate:** Review auth/CORS and public quick-tunnel workflows; AMS currently lacks RBAC, so any shared AMS credentials enable data-changing actions. Do not present a public demo as read-only.

**Pass criteria:** reproducible zero-failure Windows safety verification, CI jobs that actually execute, and explicit read-only K40 contract tests.

## Phase 2 — attendance integrity and device sync (HIGH)

- [x] Stop automatic Check In→Check Out reinterpretation; keep original raw punch type and mark uncertain sequences for review. Require an explicit reason and confirmation for formatted-table punch corrections/deletions.
- [x] Show raw K40 state in Exceptions; importer compares raw status to mapped type and rejects contradictions. Never automatically rewrite already-stored records.
- [x] Commit periodic dedicated-session catch-up reads even with a healthy realtime listener; use authenticated POST for manual Pull Logs.
- [ ] Test realistic time sequences (duplicate Check In, missing Check Out, overnight/multi-session, overtime/break status, single scan, misordered timestamps and duplicate device rows) against **Punch Details, Attendance Table, Daily Summary, Monthly Summary and Excel**. All screens must respect the same evidence policy and explain differences.
- [ ] Validate the disputed **2026-10-13 ~14:08** punch using linked raw `raw_device_events.raw_state` and K40 data; don't change employee records, payroll, or fingerprints based on a screenshot alone.
- [ ] Simulate dropped realtime events, auto-sync restarts, physical network disconnection and long pulls; ensure scheduled recovery fills gaps exactly once without creating duplicate attendance. Test operation status display, restore failures and deactivated-device isolation.
- [ ] Prove employee bulk-import/unmap behavior using a disposable SQLite copy: mapped employees, unmatched backfill, visible Results/Records, no stale `device_enroll_id`, and **no deletion of employee, historic attendance or physical K40 user**.
- [ ] Confirm the 93-day formatted range, From/To live filters, Settings → Attendance Table values and calculate/save workflows under real browser usage.

**Pass criteria:** cross-screen calculations reconcile with stored evidence; no invented checkout; no missing/duplicated punches under simulated stream/poll failure.

## Phase 3 — transfers, export, data preservation (HIGH)

- [ ] **Excel:** obtain the original problematic `.xlsx` and Microsoft's repair log; inspect the actual damaged XML part, then export and open new `.xlsx` files in desktop Excel, including large data, Unicode and different attendance ranges. Serializer roundtrip alone does **not** prove Excel acceptance.
- [x] Device-data transfer now reports partial import `committed_batches` and `partial_import` when batches have already been saved.
- [ ] **Redesign for whole-package atomicity** or explicitly retain resumable/partial-commit semantics with clear user choice. Test failures after employee/mapping prep, first/middle/final 50-record chunk, retry/idempotency, rollback/backup restore and duplicate/missing records. Never test imports on the sole production database.
- [ ] Verify **AMS Records Transfer** signed manifests, source identity approval, timezone check, fingerprint pinning, backup and deduplication using temporary independent databases.
- [ ] Validate archive/deactivate/unlink have **no cascading DELETE** of unrelated DB rows or device enrollment. Add DB invariant tests around cross-device mappings and accidental reactivation.
- [ ] Verify Reports exports, dashboards, punctuality and leave calculations on a controlled seeded dataset; record expected totals.

**Pass criteria:** Excel workbook opens without a repair prompt; import outcomes and data changes exactly match the UI preview and confirmation; restore/backup procedures are repeatable.

## Phase 4 — complete button-by-button behavior audit (HIGH)

The existing read-only inventory is `docs/ACTION_BUTTON_AUDIT_2026-10-13.md`. It is **not** an end-to-end test report and describes the original vulnerable implementation. Retain it as incident evidence; do not silently overwrite history.

- [ ] Create a structured acceptance matrix with **each actual visible button**, label, preconditions, network/API request, tables/rows affected, hardware effect (`none` unless separately authorized), success/error/rollback behavior and screenshot or test evidence.
- [ ] Cover: Login/Logout, Dashboard, Employees, Departments, Holidays, Leaves, Attendance Punch Details, four-slot Attendance Table, Exceptions, Daily Summary, Monthly Summary, Punctuality, Devices, Device Users/Mapping, Bulk Import, Data Transfer, Settings, Windows Desktop gateway and remote pairing.
- [ ] Add automated click tests for at least every destructive or sensitive button, including confirmation cancellation, offline state, double-clicks, races, stale filters and error recovery.
- [ ] Test **no write-capable K40 control can appear** anywhere in web, installed Desktop or remote client; verify server rejects old requests regardless of frontend.
- [ ] Confirm web and Desktop share the intended code but **not** silently the same SQLite DB. Record app version/build SHA visibly in test notes.

**Pass criteria:** every action is marked **PASS**, **FAIL (with issue ID)** or **UNTESTED**; no "appears wired" entry counts as PASS.

## Phase 5 — safe release and controlled deployment (FINAL GATE)

- [ ] Produce a new versioned Windows installer from the **exact fully tested commit**; record installer SHA256, dependencies/Node 22, build logs and rollback steps. Old `AMS-Desktop-Setup-0.3.5.exe` must **not** be assumed safe after code commits.
- [ ] Rebuild `frontend/dist` and restart only the newly verified backend; ensure old port 5001 processes are stopped, current `FRONTEND_URL` matches Cloudflare, and the real DB backup is complete. Never point the verification script at live DB.
- [ ] Test first in a disposable database/browser with no live K40. Restore a production backup only by explicit authorization and a documented plan.
- [ ] After authorized acceptance, consider a **read-only** K40 test first, confirming physical device roster and attendance counts without changing templates.
- [ ] Verify Excel and local/remote browser/desktop UI against a known seed; obtain explicit release sign-off before re-enabling shared access or broader rollout.
- [ ] Close the task only when tests, safety invariants and deployment checks have timestamped evidence in `docs/PROJECT_STATE.md`.

**Pass criteria:** no critical defect open; verified current installer/web version; protected backup; signed release evidence; no unauthorized K40 writes.

## Current known blockers (quick reference)

| Blocker | Current evidence | Next action |
| --- | --- | --- |
| Missing biometric enrollment | Historical Archive/Delete action called physical K40 deletion | Preserve evidence; authorized K40/template backup review; no automated recovery |
| Windows regression gate | **PASSED** Node v22.23.3 at `7769a95`: backend 205, frontend 45, Desktop 67, lint/build green | Completed source gate; next verify controlled Web/Desktop and physical read-only workflows separately |
| GitHub CI | Run `38438087202` for `7769a95`: five jobs with zero steps and `runner_id=0` | Fix Actions runner availability and rerun CI |
| Old installed app/backend | GitHub code changes do not update processes or EXE | Stop old instances; release only a validated replacement |
| Excel corruption warning | Original broken XLSX and repair log not independently inspected | Inspect provided files, reproduce, verify with actual Excel |
| Partial transfer commits | Per-chunk device transfer; partial-import reports added | Design/test atomicity or explicitly resumable semantics |
| Physical Check Out discrepancy | **Audit-explained**: Demo's 14:08:27 raw state 0 `check_in` was explicitly overridden to 14:08:00 `check_out`, source `override`; both audit ledgers record matching before/after and actor/reason presence | Independently assess approval/accuracy and original terminal punch mode; no automatic reversal or rewriting |
| Cross-database identity conflict | Zero matching employee-code/enroll-ID pairs, despite two shared codes and two shared enroll IDs | **Do not auto-link/import/merge**; independently establish device serial and operator-approved employee mapping |
| Whole-app buttons | Source inventory exists, no complete runtime click matrix | Browser/Desktop automated and controlled acceptance suite |

## Resume point for the next session

1. Read **this document**, `docs/SAFETY_REMEDIATION_PHASES_2026-10-13.md` and `docs/ACTION_BUTTON_AUDIT_2026-10-13.md`.
2. Review tested draft PR #12 on `fix/ams-safe-single-user-import-20261013` (integration target `feature/ams-iot-transfer-hardening`); **do not merge, deploy, install or run live K40 writes by default**.
3. The **Windows safety script PASSED** with 317/317 tests. Continue Phase 0 recovery-evidence backups and old-process isolation, then Phase 1 simulated/CI verification, then the remaining phases. GitHub CI jobs showing zero steps are unrun and need runner investigation.
4. Continue through phases in order. Update the checkboxes with **proof**, not assumptions.
5. Record commits, test results, failures and changes in `docs/PROJECT_STATE.md`. **Do not delete the evidence/history of the original Archive/Delete incident.**


## 2026-10-13 verified checkpoint (source gate only)

**Operator log:** Local `E:\AMS-cloud-relay-test` fast-forwarded to commit `7769a95` on `fix/ams-safe-single-user-import-20261013`. The release-safety script selected **Node v22.23.3**, then passed 205 backend tests, 45 frontend tests, 67 Desktop tests, zero-warning frontend lint and a Vite production build. The build noted a non-blocking >500 kB chunk-size warning. The removed `employeeRepository.remove()` was **not restored**; the new legacy DELETE 405 and evidence preservation test passed.

**Do not conflate source verification with deployment:** No live K40, existing Desktop install, browser clicks, Microsoft Excel open, Cloudflare deployment or actual production database safety/restore was verified. The old installer/backend may still contain destructive commands and must stay away from the physical terminal. The original biometric-template loss is not reversed.

**CI check:** [Run 38438087202](https://github.com/M-I-H-Group/Attendence-Management-System/actions/runs/38438087202) remained unassigned for all five jobs (`runner_id=0`, zero steps); this is infrastructure failure, not code test failure. CI release gate remains open.

**Immediate next action:** Follow the pending Phase 0 protected backup/evidence items **before** any web/installer upgrade. Backends must be stopped during each SQLite copy. Identify both web/demo and installed Desktop database paths independently; checksum copied files, retain pristine originals, and do not point any test or restore at the sole live DB. After copies are verified, proceed through the remaining simulated Web/Desktop button matrix, actual Excel and K40 read-only comparison, then prepare a signed-off versioned installer. PR #12 remains a draft and no merge/deploy is authorized.


## 2026-10-14 — Phase 0 evidence checkpoint

PowerShell produced `Verified: True` for Desktop primary, Desktop `.bak`, Cloudflare Demo primary, and Cloudflare Demo `.bak`, with matching source-before / source-after / destination SHA256 and a saved `backup-manifest.json`. **The backup-copy stage is complete.** Independent writer-stop confirmation and SQLite integrity/foreign key verification remain open. There is no proof that physical K40 users, biometric templates or historical device punches have been restored. The automated source safety gate remains green at tested commit `7769a95`, while CI and controlled Web/Desktop/hardware acceptance remain pending. Maintain draft/unmerged PR #12 and keep old releases disconnected from the K40.


## 2026-10-14 — Phase 0 integrity checkpoint

Operator output from Node/sql.js against **only the four evidence copies** showed all four `integrity: "OK"`, `foreignKeyIssues: 0`. Desktop main and prior image each contain 4 employees, 402 attendance records, 4 mappings and 622 raw events. Demo main and prior image each contain 4 employees, 407 attendance records, 2 mappings and 627 raw events. Equal counts across a `.db` and `.bak` are not evidence of byte identity (Desktop hashes differ). The source-of-truth and reason for divergence have **not** been established. This confirms **backup and offline consistency sub-gates**, not a fully completed Phase 0 or approval to deploy or change K40. Next investigate date/status counts using **copies only**, keep all database images separate, then do controlled button acceptance.

## 2026-10-14 — Daily backup divergence isolated (read-only)

On **2026-10-13 only**, the Desktop copy has 2 saved attendance records and 2 raw device events, while the Cloudflare Demo copy has 7 of each. Whole-database raw statuses are Desktop `imported=402, unmatched=220` and Demo `imported=407, unmatched=220`. This supports **five additional imported events and attendance records in aggregate in Demo**, not yet a one-to-one matching conclusion. The 2-row device mapping discrepancy is independent of this daily count check. Before any transfer, compare **physical event fingerprints constructed without installation-local `device_id`** using both unmodified copies, check raw in/out states and whether imported events link to stored punches, and retain any mismatches as audit evidence. Under no condition overwrite Demo with Desktop or vice versa based on counts alone.


## 2026-10-14 — Five K40 event fingerprints and mapping identity remain unresolved

Protected-backup read-only comparison identified the Demo-only five raw events (October 13) with **raw terminal status 0/Check In** at 14:08:27, 14:08:31, 14:33:20, 14:33:22, and **raw status 1/Check Out** at 15:34:37. All five have `ingest_status=imported` and an attendance-record link. The two disputed **14:08** checkouts are stored as Check In **because the saved raw state is 0**; independently confirm physical K40 punch mode/function-key configuration without modifying the device. A saved raw-event row is not absolute proof of the actual button pressed. Mapping pair fingerprints have **zero overlap** (4 Desktop and 2 Demo), but may differ because AMS employee codes are installation-specific. Do not assert physical enrollments are all different until employee codes and enroll IDs are independently compared. See `docs/PROJECT_STATE.md` for full evidence and original identifiers' pseudonymous fingerprints.


## 2026-10-14 — STOP-SHIP: cross-installation mapping conflicts + edited/stale punch candidate

Backup-only HMAC comparison found **2 shared employee codes, 2 shared enrollment IDs but 0 identical employee-code/enroll-ID pairs** across Desktop (4 mappings) and Cloudflare Demo (2 mappings). The same pseudonymous employee code is paired with *different* enroll IDs across installations; the same two enrollment IDs are paired with *different* employee codes. Device serial/physical terminal identity is not yet checked, so do not equate an enroll number alone with a human identity. This is a **cross-database automatic matching/merge blocker**; neither installation may be chosen as source of truth without a human-approved identity reconciliation.

Five Demo-only K40 raw events have attendance links and consistent local employee IDs, but the event at **2026-10-13 14:08:27** has a saved attendance **type and time that do not match its linked raw check_in event**. The other four match type/time. Determine the actual saved attendance type/time plus any saved `attendance_audit_log` / `attendance_change_events` modifications using **read-only in-memory inspection of the protected Demo copy**; suppress employee identifiers/names and free-text reasons in terminal output. Audit records are a plausible explanation, but not yet demonstrated. Never quietly overwrite this attendance punch or the raw record; original K40 raw state 0 is still unverified against the physical device's function-key/mode at scan time.

Phase 0 backup checks and 317 Windows source tests remain passed. Runtime app acceptance, real physical K40 biometric restoration, CI job execution and release approval remain open. Details in `docs/PROJECT_STATE.md`.


## 2026-10-14 — 14:08:27 discrepancy explained by verified audit trail

Read-only inspection of the hashed **Cloudflare Demo copy** established that the raw event `2026-10-13 14:08:27`, K40 `raw_state=0`, `check_in`, is associated with an attendance row now `2026-10-13 14:08:00`, `check_out`, `source='override'`. The original raw-event ingest key and employee link remain identical. The `attendance_audit_log` and `attendance_change_events` each contain one `update`, recording before `14:08:27/check_in` and after `14:08:00/check_out`, with reason and actor recorded. **Cause of data mismatch: logged attendance override — CONFIRMED.** Whether that override correctly represents the original K40 mode, whether it was properly approved, and its payroll effect **remain unverified**. Preserve original raw evidence and both audit rows; do not auto-revert it.

**Phase priority now:** The previously unexplained per-record discrepancy is closed as a technical root-cause question, **but cross-database identity-mapping conflicts remain STOP-SHIP for any automatic transfer or merge**. Next controlled task is runtime UI/action acceptance with disposable SQLite, isolated from K40; independently validate mapped employee identity and read-only physical terminal history by an authorized administrator. No production upgrade/merge/release authorized.


## Next controlled acceptance matrix (disposable application only)

**PRECONDITIONS — not yet verified:** (1) Old AMS Web/Desktop binaries are shut down and cannot contact the K40 or open a tunnel; (2) the new source build is running against a **new disposable database**, not any original/evidence DB; (3) physical K40 connectors are stubbed/faked or network-isolated; (4) software build/commit and test evidence are recorded. Do **not** connect the real K40 simply to make a UI button pass. **All statuses below are UNTESTED for real runtime clicks**, even if source assertions/unit tests are green.

| Area / operator actions | Expected safe result and evidence required | Runtime status |
| --- | --- | --- |
| Sign in / Sign out / failed sign in | Cookie protected session, invalid login rejected, logout blocks API and Socket.IO; browser + API evidence | UNTESTED |
| Dashboard Refresh/Retry/navigation | Re-fetch correct bounded data; no K40 mutation; visible errors without stale cached status | UNTESTED |
| Employees Add/Edit/Deactivate/Reactivate | Only local AMS records change; existing attendance/mappings remain intact; never push user edits or delete a biometric person | UNTESTED |
| Legacy Delete/Archive employee | No destructive UI; direct old-client `DELETE /employees/:id` returns 405, no AMS/K40 rows removed | UNTESTED |
| Departments Add/Edit/Delete | Explicit unassignment confirmation, predictable local-only effects; cancellation leaves DB unchanged | UNTESTED |
| Records Punch Details filters/Refresh/pagination | Correct From/To dates, employee/department filters; raw evidence and saved overrides remain distinguishable | UNTESTED |
| Records Add/Edit/Delete/Bulk Delete | Server-validated reason and confirmation; atomic audit history before/after; cancel/double-submit protection | UNTESTED |
| Attendance Table four-slot corrections | Exact persisted punch rows, original raw K40 state visible; same audited reason/actor behavior; no invented checkout | UNTESTED |
| Exceptions and Daily Summary | Display original raw state and amended attendance separately; no heuristics silently rewrite historical events | UNTESTED |
| Monthly Summary / Punctuality | Read-only totals agree with confirmed saved rows and show appropriate uncertainty | UNTESTED |
| Excel export (daily/formatted/monthly) | True XLSX opens in Microsoft Excel without repair dialog; Unicode/ranges match UI | UNTESTED |
| Holidays / Leave views and mutations | Confirmed holiday changes, associated absence/sandwich recalculation explained; cancel retains old state | UNTESTED |
| Settings Save/Discard & Attendance Table settings | Invalid values fail without partial persistence; valid saved values affect expected displayed calculations | UNTESTED |
| Devices Add/Edit/Deactivate/Test/Connect/Disconnect | Hardware access only through authorized **read-only stub**; deactivated device never connects; no hard-delete | UNTESTED |
| Device Pull Logs and re-sync | Explicit POST; fake-connector progress/restore/errors and exactly-once attendance ingestion; no physical user write | UNTESTED |
| Device Users view/link/unlink/import | AMS mapping/import stays local, preserves history; no physical writes from local employee edit | UNTESTED |
| Explicit **Add K40 User / Edit K40 Name** | Always available for connected K40; on Save show **Confirm K40 Add/Edit** warning and Cancel; only explicit confirmation sends POST/PUT with `confirm_device_write: true` to backend/Bridge; duplicate UID/PIN/card/readback safeguards, **never Delete** | NEW SOURCE — RETEST PENDING; PHYSICAL UNVERIFIED |
| Bulk device-user preview/import | Explicit eligibility/selection; atomic local employee/map creation; staged evidence recovery and truthful results | UNTESTED |
| Device-data transfer preview/import/retry | Source approval, partial-commit visibility and idempotency; failure and restore paths tested on disposable copies | UNTESTED |
| AMS Records signed export/import | Source trust, verified backup, identity approval, fingerprint signing, duplicate detection and no source deletion | UNTESTED |
| Desktop gateway, Cloudflare, remote pairing/revoke | Authenticated IPC, WSS only, independent office pin, revoked transport blocked, stale grants ignored | UNTESTED |

**Stop conditions:** Any **unapproved/non-isolated** `setUser` call, any physical `deleteUser`, clear logs or restart K40; any loss of employee/attendance history from Unlink/Deactivate; any silently reassigned enrollment ID; unexpected SQLite writes to original/evidence files; any payroll calculation that silently treats an original state-0 Check In as device state-1 Check Out. Mark each runtime action PASS only with actual browser/Desktop/API evidence and an identified disposable database. Record failures with issue IDs; do not mark the whole app safe from unit tests alone.


## 2026-10-14 — Runtime acceptance harness must be network/device-isolated

Source review before any live click-testing found two operational risks in `backend/src/server.js`: `server.listen(PORT)` does **not explicitly bind loopback** (can accept connections on interfaces beyond localhost), and `autoConnectDevices()` attempts to connect any active auto-sync-enabled saved K40 configs at startup. `backend/src/controllers/deviceController.js` also performs direct device diagnostics for test-connection actions. Therefore **do not start a test browser/backend against either production DB or the copied evidence DB**, and do not claim `PORT=5099` alone prevents network or K40 access.

Before actual Phase 4 clicks, a separate **new disposable AMS_DB_PATH**, explicit loopback-only listener, and fail-closed fake/disabled hardware connector for **every** device access path (including Test Connection) are required. The old installed Desktop and Cloudflare instances should remain offline from the K40. Existing Windows source tests are green but do not substitute for this runtime isolation. No connector or network isolation code was changed in this checkpoint; acceptance remains UNTESTED.


## 2026-10-14 — Requested separate K40 Add/Edit control (source code committed; physical writes OFF)

Operator requires two **distinct database targets**: employee/profile/edit/map actions remain **local AMS DB only**, while `Devices → Device Users` has separate **Add K40 User** and **Edit K40 user name** actions. The physical operation now has a visible warning naming the device, a typed `WRITE TO K40` confirmation, and both backend and (when used) office Bridge processes must independently set `AMS_ENABLE_K40_USER_WRITES=true` to enable the SDK call. **Default is OFF / HTTP 503**. Physical user DELETE, clear, restart, legacy implicit Push/Sync remain removed (405 as applicable).

The new `backend/src/services/device/deviceRosterWrite.js` performs roster preflight, rejects duplicate enrollment IDs, chooses unused internal UID (max+1) for new user, restricts existing-user edits to name only with exact prior name and internal UID, preserves PIN/privilege/card from fresh physical roster data and refuses edits if any are unavailable; rejects editing privileged users. It calls the supported SDK `setUser` on direct/Bridge paths and re-reads the physical user roster for name/UID verification, **but cannot validate retained biometric templates** from `getUsers` alone. Neither mode writes AMS employees/mappings. New fake-SDK unit tests and source safety checks were added. Source parse and minimal V8 mocked create/edit/default-off/stale-UID checks passed; **full new Windows tests and actual K40 effects have not been verified**.

**Required before ever enabling production hardware-write flag:**
1. Pass current Node22 `scripts/verify-safety-release.ps1` on a disposable SQLite database. The earlier 317-test pass predates these new K40 Add/Edit commits.
2. Test with a **dedicated sacrificial terminal/user**, independent hardware backup and authorized operator. Confirm name edit preserves the actual **fingerprint template, PIN, card, privilege, UID and linked attendance** through both direct/office Bridge transports, including timeout/interrupted-write outcomes. If `getUsers` omits PIN/role/card, the code MUST refuse name edit; never add unsafe guess fallback.
3. Do not allow any user-identity auto-merge/import based on the currently conflicting Desktop and Demo mapping pairs. No installation/deployment/release or changes to production K40 until written operator approval. Physical profile write effects cannot be rolled back safely using a local SQLite transaction.

See `docs/PROJECT_STATE.md` for exact implementation evidence and source-phase limitations.

## 2026-10-14 — CURRENT Windows source gate passed for separate K40 Add/Edit

Operator updated `E:\AMS-cloud-relay-test` from `7769a95` → `863e593` via clean fast-forward, then ran `scripts/verify-safety-release.ps1` under portable Node **v22.23.3**. The **current** full source gate completed: **backend 213 PASS**, **frontend 45 PASS**, **Desktop 67 PASS** = **325 / 325 PASS, 0 fail**; **frontend lint 0 warnings/errors** and **Vite production build PASS**. The reported >500 kB Vite bundle chunk is an advisory performance warning, not an error. In the script, the K40 write feature flag was deliberately OFF and SQLite storage disposable; **no physical device command** was sent.

**Updated checklist status:**
- [x] Source/Node22 backend, frontend, Desktop safety regression + lint/build for new explicit default-OFF K40 Add/Edit source as of code revision `863e593`.
- [ ] Actual isolated browser + Electron **button-by-button** acceptance using disposable AMS DB and fail-closed fake K40 connector; never start a production device target to satisfy a click.
- [ ] Physically verify `setUser` behavior (especially biometric fingerprint-template, PIN/card retention) on a **sacrificial test terminal/user only**, and test office Bridge separately before any production hardware write opt-in.
- [ ] Verify old AMS processes are disconnected from physical K40 and correct Desktop/Cloudflare deployment versions.
- [ ] Reconcile conflicting Desktop/Demo employee-code/enroll-ID mappings with authorized operator review; no automatic data merge.
- [ ] GitHub CI runner execution, actual Microsoft Excel acceptance, final verified installer/rollout and explicit release approval.

**Gate still STOP-SHIP** for physical writes and deployment. Successful source/mock regression tests cannot prove firmware-side biometric-template safety. Do not set `AMS_ENABLE_K40_USER_WRITES=true` on the production backend or office Bridge, and do not touch existing production enrollments while accepting the UI.

## 2026-10-14 — Default-available K40 Add/Edit requested: warning and confirmation at Save

Operator confirmed a simpler workflow: **Add and Edit K40 device users must be enabled by default**; clicking Save should display a strong warning with **Cancel** and **Confirm K40 Add/Edit**. **No environment flag, app-setting toggle, or typed code is required.** The prior feature-flag `AMS_ENABLE_K40_USER_WRITES` instructions in earlier chronological plan entries are now **superseded**.

**Source updated, not deployed:** separate physical K40 Add/Edit workflow in `Devices → Device Users`, separate `ConfirmDialog` before write, confirmed POST/PUT with `confirm_device_write: true`, double-checked at the backend and office Bridge; original roster re-read/stale UID/name/PIN/card/role checks remain. Employees → Edit and AMS mapping Link/Edit/Unlink **must remain local-only** and must never implicitly write to the device. Physical user DELETE, attendance clearing and restart remain unavailable. The controls require an online active device as before.

**Security/incident impact:** Without the global opt-in, *any authenticated operator* who can access the Device Users screen can deliberately confirm a physical roster write. The application currently has no RBAC or separate hardware-operator role. Remote-access credentials must be shared only with trusted hardware operators. `setUser` effects on fingerprint templates are **not verified on actual K40 hardware**; do not perform a production-enrollment edit until safely tested on a sacrificial terminal/identity with independent biometric backup and verification. The previous 325/325 PASS was for the older opt-in source: **rerun the full offline Node22 Windows gate on the latest commit.** UI/browser/Desktop runtime click acceptance remains UNTESTED. No production K40 or SQLite data touched by these source changes.

## 2026-10-14 — Latest default-available K40 Add/Edit Windows gate PASS

The operator ran `git pull --ff-only` in `E:\AMS-cloud-relay-test` and advanced **`863e593` → `2dc4a6a`**, then executed `scripts/verify-safety-release.ps1` on portable **Node 22.23.3**. For this **new no-environment-flag / warning-on-Save revision** the complete source safety gate **passed: 213 backend + 45 frontend + 67 Desktop = 325/325, 0 failures**; oxlint 0 errors/warnings; Vite production build success (advisory chunk >500 kB). Script: `SAFETY RELEASE SOURCE TEST GATE PASSED. No K40 command was sent.`

- [x] Offline source tests for normally available **Add K40 User / Edit K40 user name**, separate save warning, mandatory backend/Bridge confirmation, no K40 user delete or auto employee-to-device sync.
- [ ] Actual isolated browser/Desktop clicks (disposable SQLite, *physically disconnected* or fake device) for cancel/confirm, local-only Employees edits, mapping and attendance safety.
- [ ] Operator-approved dedicated sacrificial K40/device backup test establishing actual fingerprint/PIN/card enrollment/template retention after `setUser`—the SDK mock tests do **not** prove that.
- [ ] Independent Desktop/Demo device-user mapping reconciliation, old installed-version isolation, Excel-in-Microsoft-Excel test, CI runner, and final operator-approved packaging/deployment.

**Still STOP-SHIP** for production, not because source tests failed but because actual hardware biometrics and runtime click behavior remain unverified and cross-installation identity mappings conflict. Do not automatically merge databases or write to an existing production K40 user as a test.


## 2026-10-14 — Isolated runtime acceptance harness implemented; user-run results pending

**Implementation committed to draft PR #12 (no installed app or real K40 changed):**

- `backend/src/config/acceptanceIsolation.js` allows `AMS_ACCEPTANCE_ISOLATED=true` **only** with `NODE_ENV=test`, `DEVICE_TRANSPORT=mock`, `SERVE_FRONTEND=true`, loopback `FRONTEND_URL`, non-system test port, a newly created direct child of the OS temp directory with prefix `ams-acceptance-isolated-`, and `AMS_DB_PATH` pointing exactly at `<that-new-folder>/ams.db`. Fails closed if paths/origin/transport are wrong, a symlink is used, or unexpected files exist.
- `backend/src/server.js` invokes the isolation assertion **before importing SQLite or opening listeners**, then binds acceptance HTTP strictly to **127.0.0.1**, prevents automatic device connection and the normal daily background job in acceptance mode. Production server behavior outside explicit acceptance mode is unchanged.
- `backend/src/services/device/connectors/mockZktecoAdapter.js` is a **memory-only simulated device**; it does not import the K40 SDK or dial the LAN. The connector registry selects this mock **before** direct or Bridge when isolation is validated. Physical roster Add/Edit checks still run through `performDeviceRosterWrite`, but against mock `getUsers/setUser` methods; no fingerprint templates exist in the simulator. `deviceDiagnostics.testConnection` also returns a clearly tagged `simulated:true` response, preventing the normally easy-to-miss *Test Connection* real K40 socket.
- `scripts/start-isolated-ams-acceptance.ps1` starts local Web UI acceptance with random short-lived admin credentials, new temp SQLite, mock K40 and loopback web UI at `http://127.0.0.1:15991`; it removes its uniquely owned temp folder on normal stop. The protected Desktop and Cloudflare Demo databases and old installed executable are not opened.
- `scripts/run-isolated-ams-api-tests.mjs` runs a real authenticated **HTTP** server against its own disposable SQLite/mock K40: unauthenticated access denied, login/logout session checks, local employee creation/edit, simulated device creation/connect/test-connection, simulated K40 Add/Edit **with and without save confirmation**, duplicate enrollment denial, local employee edit must not mutate K40 mock, and physical K40/employee/device delete endpoints all return 405. The script exits nonzero on any failure and cleans its temp DB. This is *API integration*, not automated physical browser clicks.
- `backend/test/acceptanceIsolation.test.js` adds direct contract tests for temp-path/origin constraints, mock-only creation, strict writer confirmation, and source guard on loopback binding + fake diagnostics.

**Verification status:** GitHub source syntax/structure checks passed for the new backend integration files and the Node `.mjs` runner was syntax checked after import-stripping in a V8 sandbox. **The current full Node22 Windows source gate and the new actual HTTP acceptance runner HAVE NOT YET BEEN EXECUTED after these commits.** Do not label any new runtime test passed until the operator supplies the script output. No Electron packaged click test, physical K40 write/fingerprint verification or real Excel acceptance performed.

**Safe operator command once the updated branch is pulled and frontend dist exists:**

```powershell
cd E:\AMS-cloud-relay-test
git status --short
git pull --ff-only origin fix/ams-safe-single-user-import-20261013
& "E:\AMS-phase16\.local\node-toolchain\node-v22.23.3-win-x64\node.exe" .\scripts\run-isolated-ams-api-tests.mjs
```

Optionally launch actual browser click checks with `powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-isolated-ams-acceptance.ps1`; use the printed one-time admin password and never add your real K40 IP/config or import Desktop/Demo backups into the test server. Confirm Add/Edit save warning **Cancel** leaves mock roster unchanged, Confirm changes only mock roster, Employees Edit only local AMS. A click result can be marked PASS only after an operator/browser actually performs it.

**Stop-ship still:** Cross-installation mapping conflicts and K40 biometric-template preservation on actual hardware remain unverified. API/mock tests do not authorize a production rollout or installed Desktop replacement.


## 2026-10-14 — Isolated HTTP readiness failure: diagnostic patch, rerun required

The operator's first execution of `scripts/run-isolated-ams-api-tests.mjs` reported only **`FAILED isolated AMS HTTP acceptance: Isolated backend failed to start.`** after a clean `git pull --ff-only` returned "Already up to date". **Zero HTTP acceptance checks passed because the startup readiness probe never succeeded**, and the runner captured no backend stdout/stderr. Do not attribute this failure to the production backend or device itself without diagnostics; no SQLite merge and no physical K40 call was issued.

**Immediate source corrections committed:** Windows OS-temp canonical path checks in `backend/src/config/acceptanceIsolation.js` now tolerate harmless path-letter casing differences (source of the actual failure remains *unproven*); test runner now prints live child stdout/stderr, PID/exit/launch status, detailed failed HTTP health result and progress, with a more generous cold-start window. No relaxation of mock-only connector, unique temporary DB, 127.0.0.1 binding or no-device-auto-connect restrictions.

**Status:** Runtime acceptance is **BLOCKED / DIAGNOSTICS PATCHED**, not PASS. Operator should update branch and rerun `node scripts/run-isolated-ams-api-tests.mjs` once; if it fails again, the improved logs will identify the next exact code path. Old 325/325 source PASS is unaffected; latest source after this patch requires retesting. Continue to forbid physical K40 and original Desktop/Demo DB writes while debugging.

## 2026-10-14 — Child-process readiness stalls resolved structurally in runner, operator retest pending

**Second actual operator test:** `scripts/run-isolated-ams-api-tests.mjs` spent all 150 probes receiving `ECONNREFUSED` on localhost port `63514`. Its Node child was still alive with no stdout/stderr and never listened; it was then terminated by the runner. **0 HTTP acceptance assertions executed; status FAIL/BLOCKED**. Merely increasing the readiness timeout did not help. The root cause of silent child initialization is not established.

**Engineering change:** the HTTP acceptance script now launches no child; it sets strict disposable/mock/loopback isolation variables, loads the exact real AMS server module and awaits its explicit `startServer()` inside the same Node v22 process. `server.js` exposes `{startServer,server,io}` and only suppresses automatic startup if **both** `AMS_ACCEPTANCE_EMBEDDED=true` and isolated mode validation are true; production auto-start otherwise remains unchanged. Stage messages show where a startup hangs. Test still makes **actual authenticated HTTP requests**, not mock controller calls. Added regression source guard preventing `spawn()` reintroduction.

**Status:** Fix COMMITTED / Windows runtime result **UNTESTED** / physical K40 untouched. Rerun the same single `node scripts/run-isolated-ams-api-tests.mjs` command after pulling branch. Mark PASS only for asserted HTTP actions observed in the new output. The protected Desktop and Demo DBs, live K40 identities, and installed Desktop EXE remain outside the test.
