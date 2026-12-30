# AMS action/button audit — 2026-10-13 (READ-ONLY)

**Repository:** `M-I-H-Group/Attendence-Management-System`  
**Branch/commit audited:** `feature/ams-iot-transfer-hardening` at `f0923261da8dc5161b15d6fa88b5d46c8d9fc411`.  
**Scope:** React web UI + shared desktop frontend; backend API routes, controllers, services and relevant database/device operations; Electron-only gateway actions considered separately.

**IMPORTANT LIMITATION:** This is a **source-code behavior audit**, not proof of runtime success. No isolated local test checkout, running desktop instance, SQL database copy, physical K40, Cloudflare login, or Microsoft Excel was available for hands-on testing. No K40 writes, DB edits, imports, deletion, deployment, merge or application-code fixes were performed. "Wired" below means UI action → implemented handler/API/service is traceable, **not independently functional or safe**. The exact incident prompting this audit is unknown and cannot be identified as a particular action without evidence. Existing earlier regressions/tests are present in GitHub but have not been executed for this audit.

## 1. Stop-ship findings — code-confirmed problems

### C1 — CRITICAL: "Archive employee" deletes biometric users from physical devices and may partially succeed
- UI: `frontend/src/pages/Employees.jsx`, Delete row action → Archive employee confirmation, whose text says history remains preserved.
- API: `backend/src/controllers/employeeController.js` `deleteEmployee` first calls `removeEmployeeFromAllDevices(id)`, only then removes mappings and archives the local employee.
- Physical side effect: `backend/src/services/device/deviceMapping.js` `removeEmployeeFromDevice` calls `connector.deleteDeviceUser(uid)`, not just unlink. That may remove device enrollment/biometric templates.
- **Partial failure:** If several devices are mapped, the loop deletes users on preceding devices before the first failure. Controller then returns 409 and **does not archive** the employee, even though one or more physical K40 users may already be deleted. No cross-device rollback is possible or implemented.
- **Behavior verdict:** UI is materially misleading; ordinary archiving should never silently remove a terminal account. **Do not use Archive/Delete employee.**

### C2 — CRITICAL: Push/sync employee may write the wrong terminal internal UID
- `backend/src/services/device/deviceMapping.js` `syncEmployeeToDevice`: initializes internal `uid = parseInt(deviceUserId, 10)`. It attempts `connector.getDeviceUsers()`, but **silently swallows read errors** (`catch (_) {}`) and continues to `connector.setDeviceUser(uid, ...)`.
- K40's internal `uid` and visible `userId`/enrollment ID are **not guaranteed identical**. When user enumeration fails or no matching user is found, the guessed numeric UID could already belong to a different person. Device state, user record or biometric enrollment could be overwritten/changed.
- Entry points include **Employees → Sync device**, **Employees → Edit** (automatic push if name/device fields changed), **Devices → Device Users → Push to device**, legacy mapping sync routes, and some gateway commands.
- **Behavior verdict:** Unsafe fallback; **do not use Sync device/Push to device/Sync all** or make employee-name/device-ID edits while mapped to a live K40.

### H1 — HIGH: Editing employee profile silently initiates real K40 writes
- `backend/src/controllers/employeeController.js` `updateEmployee` persists the AMS row, then automatically calls `syncEmployeeToAllDevices()` when name/display/enrollment fields change. UI `frontend/src/pages/Employees.jsx` only reports the side effect **after** submission; no independent pre-write consent.
- If device push fails, AMS data can already have changed and response still reports "Employee updated" with `device_push` partial errors. Coupled with **C2**, this can alter the wrong physical user.
- **Behavior verdict:** Non-obvious, potentially partial K40 side effect.

### H2 — HIGH: Formatted Attendance Table deletes a punch without confirmation or operator-entered reason
- `frontend/src/features/attendance/FormattedAttendanceTable.jsx` `deletePunch()` immediately performs `DELETE /attendance/:id` with hardcoded reason "Manual deletion from formatted Attendance Table".
- Contrast: `frontend/src/pages/Attendance.jsx` Punch Details single/bulk delete show `ConfirmDialog` and explicitly require the user's actual reason.
- Backend `attendanceController.deleteAttendance` **does** record a delete audit snapshot transaction, so this isn't unlogged; however, the generic synthetic reason does not capture why it was deleted, and a misclick can permanently remove an operational punch.
- **Behavior verdict:** Unsafe and inconsistent. **Do not use Delete Punch in the four-slot modal.**

### H3 — HIGH: Different attendance screens may *reinterpret* raw Check In/Out and disagree
- `backend/src/services/punchSession.js` `normalizePunchSequence` **flips** the later punch in two consecutive `check_in` events into `check_out` (and vice versa). A day starting with checkout is also treated as Check In. This alters calculated sessions **in memory**, not source database rows, and is used by daily/monthly summaries and report export logic.
- The **four-slot Attendance Table** `backend/src/services/formattedAttendanceService.js` instead preserves the stored type, leaves an expected OUT slot empty, and raises an exception. Same raw evidence can therefore produce different reported hours/status.
- `frontend/src/pages/Attendance.jsx` and `frontend/src/pages/MonthlySummary.jsx` say "auto-fixed", which can be misleading: no correction is written to the original punch, but downstream calculations can be changed based on an unverified assumption.
- **Behavior verdict:** Unsafe for payroll/official reports until a single explicit, auditable policy is agreed. **Do not rely on automatic repairs to infer what the K40 actually recorded.**

### H4 — HIGH: Device Connect/Synchronization does not guarantee missed history is recovered
- `backend/src/services/device/syncService.js` `startAutoSync`: realtime listener is primary; recovery timer defaults to 300s but `doSync()` skips full-history polling whenever it believes realtime is active.
- Therefore a missed real-time event can remain missing even after many "five-minute" intervals. "Live updates connected" on the website refers to Socket.IO connectivity, **not guaranteed K40 attendance completeness**.
- **Behavior verdict:** Real-time sync is wired, **reliable catch-up is not assured**. Manual Pull Logs is currently necessary to verify missed records.

### M1 — MEDIUM: Settings API persists values without backend range/schema validation
- `frontend/src/pages/Settings.jsx` renders numeric min/max from metadata, but `backend/src/controllers/settingsController.js` filters only known keys and `settingsRepository.upsertMany()` stores `String(value)`; limits/types not enforced server-side.
- Direct API use or unusual UI input can save invalid values. Particularly sensitive: formatted calculation baseline, punch repair window, poll interval, timezone.
- **Behavior verdict:** UI saving is wired and transaction-based; server validation incomplete.

### M2 — MEDIUM: Device log pull uses state-changing GET
- `backend/src/routes/devices.js` defines `GET /devices/:id/pull-logs`; controller/service starts a long K40 hardware read and writes/imports attendance into the DB. This violates safe-GET semantics and makes accidental/replayed triggers harder to reason about.
- Auth middleware still applies; this is **not** a claim of unauthenticated access.
- **Behavior verdict:** Should be POST with explicit intent / operation locking, preserving backward compatibility carefully.

### M3 — MEDIUM: Risky status toggle needs clearer warning
- `frontend/src/pages/Employees.jsx` Active/Inactive badge toggles `PUT /employees/:id` immediately without confirmation. `syncService.syncSingleRecord` maps only to `e.is_active=1`, meaning future device events for a deactivated mapped employee can become **unmatched**, even while the person may still scan at the K40.
- **Behavior verdict:** Functionally implemented but operational effect not explained.

### M4 — MEDIUM: Device-data import can be partially applied by chunk; success messages need interpretation
- `backend/src/services/device/deviceDataTransferService.js`: backup/snapshot validation is implemented, but attendance chunks are transaction-atomic **per chunk**, not necessarily per whole file. Earlier chunks can remain committed if a later chunk fails.
- The import UI shows imported, duplicated, unmatched and error counts. A generic "Import complete" is **not** assurance that every punch was imported.
- **Behavior verdict:** Intentional recoverable partial import, should be made unmistakable to operators.

### M5 — MEDIUM: Existing Excel repair warning is not yet acceptance-verified
- User previously reported Microsoft Excel "We found a problem with some content" for `attendance_table_*.xlsx`.
- `backend/src/services/excelExport.js` was hardened (XML characters, long cell values, page margins) but **the originally broken .xlsx and Excel recovery log were not examined** and current exported XLSX was not opened in Excel. `backend/test/excelExport.test.js` only verifies serializer/roundtrip rather than desktop Excel acceptance.
- **Behavior verdict:** Export endpoint/button wired; Excel compatibility still uncertain.

### M6 — MEDIUM: Deleting a device irrevocably removes AMS device configuration and mappings
- `frontend/src/pages/Devices.jsx` Delete Device has a confirmation, `backend/src/controllers/deviceController.js` deletes `device_user_mapping` rows and `device_configs`; it does **not** call physical K40 delete and does **not** expressly erase historical attendance.
- Recovery of the mapping relationships requires restoration or manual reconfiguration. UI warning emphasizes configuration but not loss of links.
- **Behavior verdict:** Works as deletion of AMS setup, but the cascade of local mapping loss merits clearer disclosure and a verified backup.

### M7 — MEDIUM: Device status indicator may mislead after reload
- `frontend/src/components/layout/Topbar.jsx` counts device-status Socket.IO events seen since mounting instead of fetching an initial authoritative device list. It may show an incomplete online total until events arrive.
- **Behavior verdict:** Display is event-derived; not proof a terminal is offline/online.

## 2. Source-traced action inventory

Statuses used here:
- **WIRED:** handler/API and implementation exist; code trace only, *not runtime-verified*.
- **RISK:** operation exists but has a safety or correctness issue above.
- **PENDING:** inherently requires live browser/device/Excel/desktop execution to confirm results.
- **VIEW:** read-only navigation/display action; route/state handler exists.

| Surface | All main actions / button groups found | Code audit status | Key implementation / caveats |
|---|---|---|---|
| Primary navigation and Topbar | Dashboard, Employees, Departments, Records, Devices, Data Transfer, Settings navigation; mobile open/close; Sign out | WIRED / VIEW | Router `App.jsx`, Sidebar, Topbar/AuthContext; sign-out calls auth flow. No real browser click test. |
| Login | Sign in / initial admin setup; import existing desktop database | WIRED / PENDING | `Login.jsx`, `AuthContext.jsx`; desktop import available only in first-run setup and needs independent backup verification. |
| Dashboard | Refresh and Retry; date/summary visualizations | WIRED / PENDING | `Dashboard.jsx` calls multiple API reads. Refresh fetches again; not evidence of sync with K40. |
| Employees list | Add employee; Edit; Activate/Deactivate; Sync device; Delete/Archive; paging and filters | **RISK C1,C2,H1,M3** | CRUD `employeeController`, `employeeRepository`, `deviceMapping`; simple add edits local DB, mapped-name changes can write K40; archival physically deletes K40 users. |
| Departments | Add, Edit, Delete, Cancel; list | WIRED (consequential) | `departmentController` clears affected employees' `department_id` then removes department. Confirmation accurately discloses unassignment. |
| Records: Punch Details | From/To, employee/department filter, Refresh, Export Excel, Add Record, Edit/Save/Cancel, record History, Delete, select/clear, bulk Delete, pagination, sort | WIRED / PENDING; Excel M5 | `Attendance.jsx`, `attendanceController`. Single/bulk delete require confirm + override reason; API auditable. Live filter data depends on successful backend calls. |
| Records: Attendance Table | From/To and employee/department live filters; Refresh, sort, review-only switch, time editor, unused/restore slots, manage punches, Add Time, Save Correction, Delete Punch, Export Excel | **RISK H2,H3,M5** | `FormattedAttendanceTable.jsx`; `formattedAttendanceService`. Slot mapping affects displayed calculations; punch edit/delete actually modify persisted attendance. Delete Punch has no confirmation/operator reason. |
| Records: Exceptions/Anomalies | Tab switch; raw K40 state display | VIEW / PENDING | `formattedAttendanceService` anomaly rules are heuristic. Reading raw evidence is safer than changing saved punch type. |
| Records: Daily Summary | Previous/next day, date picker, Refresh, add/bulk mark, employee expansion, history, day correction, matrix sort/navigation | WIRED / **RISK H3** | `attendanceDayService`, `punchSession`, `attendanceController`; normalized report sequence can reinterpret raw types. |
| Monthly Summary | Year/month or custom date controls, department filter, export XLSX, Summary/Raw Punch Log tabs | WIRED / **RISK H3,M5** | `MonthlySummary.jsx`, `reportController`, `punchSession`; report type rewrites in memory; inspect original log before payroll. |
| Punctuality | Today/This Week/This Month, previous/next/today, category filters | WIRED / PENDING | `Punctuality.jsx` reads summary and punctuality APIs; no mutation. |
| Holidays | Add, Edit, Delete; confirm/cancel | WIRED / PENDING | Holiday controller and repository plus holiday occurrence/sandwich re-sync; deleting a holiday can alter leave classification. |
| Leaves | View leave/sandwich details | VIEW | `Leaves.jsx`; no editable buttons on this page; read endpoints only. |
| Devices | Add, Edit, Delete; Test connection; Connect; Disconnect; Pull Logs / Re-sync; live log filtering/sorting; device Details/Users/Overview switching | WIRED / **RISK H4,M2,M6** | `deviceController`, `connectionManager`, `syncService`; manual pull reads K40, stores new attendance, and temporarily disconnects/reconnects managed session. Device deletion removes AMS configuration + mappings, not K40 user itself. |
| Devices → Device Users | Refresh device users, search/filter, View, Link Employee, Unlink mapping, Import one user, Bulk import, Push to device, Edit device user, Add device user | WIRED / **RISK C2** | `DeviceUsersPanel`, `deviceUserService`, `deviceMapping`. Device Create/Edit send real hardware writes and re-read for verification; Unlink mapping removes database link but intentionally preserves AMS employee and attendance. Physical user delete route returns HTTP 405. |
| Devices → Bulk Import | Preview, choose eligible, select all, Import selected, show results, Pull K40 attendance into Records, Close | WIRED / PENDING | `DeviceBulkImportModal`, `deviceBulkImport`; imports identities & mappings, reconciles already-staged unmatched punches. New explicit Pull reads physical K40 separately. Cannot assume a new employee has punches until matched/imported. |
| Data Transfer → Device Data | Export from K40, choose file, preview, select/approve existing link, import selected, view imported records, import history, tab switching | WIRED / **RISK M4** | `DeviceDataTransfer.jsx`, `deviceDataTransferService`; selection/typed acknowledgement and pre-import snapshot implemented, but physical connectivity and imported record counts require real acceptance. |
| Data Transfer → AMS Records | Date/employee selection, export signed file, choose file/preview, approve source fingerprint, approve new identities, acknowledge warnings, import, view records/history | WIRED / PENDING | `RecordsTransferPanel`, `recordsTransferImportService`; password and signature/preview confirmations, backup/transaction path. No intentional source DELETE on import. |
| Settings | Section tabs, all metadata fields, toggles, weekday buttons, Save changes, Discard, links to reports/devices | WIRED / **RISK M1** | `Settings.jsx`, `settingsController`; saves same persistent keys; backend type/range validation incomplete. |
| Desktop-only Remote Sharing | Office/remote mode, pair code, approve/decline, revoke, connect/change office, Cloudflare relay start/stop, copy address | WIRED / PENDING | `RemoteAccessSettings.jsx` calls `window.amsDesktop` Electron IPC, not browser API. Requires packaged desktop/real relay integration testing. |
| Desktop-only Remote Gateway | Refresh/Trust office key, device info, remote pull, receive/import attendance, review/approve identities, list users, paging | WIRED / PENDING | `RemoteGatewaysPanel.jsx`, Electron IPC, `remoteCommandService`. Remote commands include actual device operations; safety must be separately tested with read-only terminal access. |

**Distinction:** In the current application, deleting/unmapping a *device mapping* does not mean deleting the physical K40 user or historical attendance. Conversely, **archiving an AMS employee currently does delete their physical K40 user**; these actions have dangerously different semantics.

## 3. Additional review observations

1. Backend normal business endpoints are protected by shared `authenticate` and `enforceTrustedOrigin` middleware in `backend/src/server.js`. AMS currently has no separate roles; anyone given valid admin credentials can invoke all of these actions, including hardware writes/deletions. A Cloudflare Quick Tunnel exposing the web interface does not make it read-only.
2. `backend/src/services/device/deviceUserService.js` direct **Add/Edit device user** paths have payload validation, UID allocation and post-write verification. That is better than the legacy `deviceMapping.syncEmployeeToDevice` fallback in C2, but no live K40 write tests were authorized.
3. `backend/src/controllers/attendanceController.js` handles edited/deleted attendance with transactional audit snapshots and follow-up sandwich resync. This is genuine protection, **not a justification for skipping UI confirmation**.
4. `backend/src/services/device/deviceMappingCleanup.js` cleans the legacy enrollment ID during unmap while preserving historical attendance (previously fixed). That correction is present in the audited branch; existing historical data was not modified during this audit.
5. `frontend/src/components/layout/Sidebar.jsx` only exposes main nav items; Punctuality, Monthly Summary, Holidays and Leaves remain accessible by secondary links and defined router paths.
6. The version of frontend and backend currently running on the office PC may differ from this feature-branch source; a build/installer needs updating. The old cloud demo database is separate from the installed Desktop DB.

## 4. Priority and verification gates (NOT executed)

**Immediate:** Stop using **Archive employee**, **Sync device/Push to device**, mapped-name/ID edits, **Delete Punch** in four-slot modal, and payroll decisions based on automatically changed Check In/Out assumptions. Copy/backup the current working AMS SQLite database before further experiments; do not run bulk deletions or K40 writes.

**First code-fix phase:** (a) make archiving local-only by default and use an explicit separate terminal-removal workflow, (b) remove guessed UID fallback / never write unless UID confirmed by live roster, (c) add confirmation and reason to formatted Delete Punch, (d) ensure records and audits cannot be accidentally discarded.

**Second phase:** adopt one explicit, evidence-based raw punch versus calculated session policy consistently across Attendance Table, Daily/Monthly Summary and exports; add cross-page golden tests with real (anonymized) K40 examples; fix recovery poll guarantee.

**Third phase:** test every action with (1) simulated DB/devices and failure injection, (2) protected copy of real demo DB, (3) authenticated web/Cloudflare workflows, (4) Microsoft Excel desktop opening, and finally **separately approved** safe hardware tests. For hazardous physical writes, use a disposable test user/terminal only. Confirm rollback, audit trail and multi-device failures.

**Decision:** **NOT safe to declare all buttons working.** Multiple source-confirmed hazardous action semantics exist. No production approval until critical issues are corrected and acceptance tests pass.
