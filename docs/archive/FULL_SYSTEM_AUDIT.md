# Full System Audit — Post-Merge Baseline

Audit date: 2026-10-07  
Audited branch: `master`  
Audited merge commit: `08478f5821d9b9b2b1c8f0865d2ac715fae9f689`  
Audit mode: **read-only / findings only**. No production code was changed during this audit.

## Purpose

This document is the durable remediation backlog for the merged Attendance Management System. It covers:

- database and persistence
- attendance correctness
- employee lifecycle
- ZKTeco / IoT ingestion
- direct device transport
- cPanel / office bridge transport
- realtime Socket.IO contracts
- reports / exports
- holidays / leave / sandwich logic
- settings semantics
- authentication / auditability
- frontend/backend API contracts
- performance / scaling
- CI / test coverage

The intent is to fix these findings in controlled phases after the audit, not ad hoc.

## Severity model

- **P0 — Data loss / corruption / privacy:** can destroy or permanently omit business data, expose sensitive data, or corrupt persistence.
- **P1 — High correctness / reliability:** can produce materially wrong attendance/device behavior or break a primary workflow.
- **P2 — Medium:** inconsistency, misleading UI/reporting, partial feature implementation, or scaling risk.
- **P3 — Low / cleanup:** dead code, operational polish, or non-blocking maintainability issue.

---

# Executive summary

The merged system has strong foundations and now has real authentication, regression tests, device command isolation in direct mode, a stable attendance domain, and improved UX. However, the audit found several **real data-integrity and IoT workflow issues** that should be addressed before treating the system as production-final.

The most important themes are:

1. **Historical attendance can be deleted when an employee is deleted.**
2. **Unmatched device punches are silently discarded instead of being staged for reconciliation.**
3. **The sql.js persistence model can lose or corrupt recent data on abrupt process/host failure and the database file is still tracked in Git.**
4. **The Pull Logs and realtime attendance event contracts are inconsistent between backend and frontend.**
5. **Device auto-sync lifecycle has several state bugs: Disconnect does not stop auto-sync, auto-sync enable/disable is not persisted, and edited device connection settings do not refresh the live connector.**
6. **Bridge mode has not received the same K40 command/realtime isolation fixes as direct mode.**
7. **The device poller repeatedly downloads the terminal's full attendance history every 10 seconds by default, which will scale poorly and can increase terminal timeout risk.**
8. **Several attendance/settings/date rules are displayed or configured but not actually enforced by backend mutation paths.**
9. **Dashboard counts and employee eligibility rules can disagree with the richer attendance summary.**
10. **Automated tests do not yet cover the highest-risk integration workflows.**

---

# Finding register

## P0 — Data preservation, privacy, and persistence

### AUD-001 — Employee deletion destroys historical attendance

**Severity:** P0  
**Status:** Confirmed  
**Affected workflow:** Employees → Delete employee → historical attendance/reports

The schema defines:

- `attendance_records.employee_id -> employees.id ON DELETE CASCADE`
- `leave_requests.employee_id -> employees.id ON DELETE CASCADE`
- `attendance_day_status.employee_id -> employees.id ON DELETE CASCADE`
- device mappings also cascade

The employee controller performs a real hard delete after physical device cleanup.

**Evidence**

- `backend/src/server.js` — table definitions for `attendance_records`, `leave_requests`, `attendance_day_status`
- `backend/src/controllers/employeeController.js::deleteEmployee`
- `backend/src/repositories/employeeRepository.js::remove`

**Impact**

Deleting an employee can permanently remove historical punch records, corrections, and leave materialization. That makes historical payroll/audit reporting non-reconstructable.

**Fix direction**

Use soft deletion / archival for employees. Historical attendance should retain a stable employee reference or snapshot even after the employee becomes inactive/archived.

---

### AUD-002 — Unmatched IoT punches are silently discarded

**Severity:** P0  
**Status:** Confirmed  
**Affected workflow:** ZKTeco punch → device sync → employee mapping

`syncSingleRecord()` resolves the employee using device mapping and then a legacy global fallback. If no employee is found, it returns `null`. The raw device punch is not written to a staging/quarantine table and is not returned as an unmatched record.

**Evidence**

- `backend/src/services/device/syncService.js::syncSingleRecord`
- `backend/src/services/device/syncService.js::pullLogsFromDevice`

**Impact**

A valid punch can exist on the physical terminal but never exist anywhere in AMS if the user is unmapped/mis-mapped at sync time. This directly matches the symptom “data exists on IoT but not in AMS.”

**Fix direction**

Introduce a durable raw-device-event staging table with device ID, enroll ID, raw state, timestamp, ingest status, and reconciliation status. Never discard a device event solely because employee mapping is unavailable.

---

### AUD-003 — sql.js persistence uses full-file overwrite and is not crash-atomic

**Severity:** P0  
**Status:** Confirmed architecture risk  
**Affected workflow:** every write, especially recent IoT punches

The database runs in memory using `sql.js`. Every save exports the entire database and writes it directly to `backend/data/ams.db` using `fs.writeFileSync(dbPath, buffer)`. Normal mutations rely primarily on a 3-second autosave safety net.

The requested `PRAGMA journal_mode = WAL` does not provide normal native-SQLite WAL durability when the database is an in-memory sql.js image that is exported manually.

**Evidence**

- `backend/src/config/database.js`

**Impact**

- abrupt host/power loss can lose recent unsaved mutations
- interruption during full-file overwrite can damage the DB image
- large DB growth makes every save more expensive and blocks the Node event loop
- a second writer process is unsafe

**Fix direction**

Preferred: migrate to native SQLite (`better-sqlite3` or equivalent) with real transactional durability.  
If sql.js must remain temporarily: write to a temporary file, fsync, atomically rename, and explicitly save after critical transactions.

---

### AUD-004 — Runtime database file is still tracked in Git

**Severity:** P0 privacy/repository hygiene  
**Status:** Confirmed  
**Affected workflow:** repository/history/privacy

`.gitignore` contains `backend/data/` and `*.db`, but `backend/data/ams.db` remains tracked in merged `master`.

**Evidence**

- repository tree on `master`
- `.gitignore`

**Impact**

Potential employee/attendance data can remain in current Git history even though future untracked DB files are ignored.

**Fix direction**

First remove the DB from the Git index without deleting the local runtime copy. Treat history rewriting as a separate explicit decision because it changes repository history.

---

## P1 — IoT ingestion correctness and device workflow

### AUD-005 — Pull Logs API response does not match the frontend contract

**Severity:** P1  
**Status:** Confirmed  
**Affected workflow:** Devices → Pull Logs / Re-sync

Backend:

`GET /devices/:id/pull-logs` returns:

```json
{ "message": "...", "result": { ... } }
```

Frontend reads:

- `res.data.records`
- `res.data.summary`
- `res.data.employeeSummary`
- `res.data.sync`

**Evidence**

- `backend/src/controllers/deviceController.js::pullLogsFromDevice`
- `frontend/src/pages/Devices.jsx::handlePullLogs`

**Impact**

The backend can successfully import attendance while the UI shows zero/no pulled logs and no sync summary.

**Fix direction**

Define one DTO and use it consistently. Prefer returning a typed top-level result or update the frontend to consume `res.data.result`. Add an API contract test.

---

### AUD-006 — Realtime `attendance:new` payload has two incompatible schemas

**Severity:** P1  
**Status:** Confirmed  
**Affected workflow:** Dashboard live feed, Devices live activity

Manual attendance emits a repository record with fields such as:

- `id` = attendance record ID
- `emp_name`
- `emp_code`

Device sync returns/emits:

- `id` = employee ID
- `employee_name`
- `employee_code`

The frontend consumers expect `emp_name` / `emp_code` and use `record.id` for dedupe.

**Evidence**

- `backend/src/controllers/attendanceController.js::addAttendance`
- `backend/src/services/device/syncService.js::syncSingleRecord`
- `frontend/src/pages/Dashboard.jsx::onAttendanceNew`
- `frontend/src/pages/Devices.jsx::onAttendanceNew`

**Impact**

Device punches can appear with blank names/codes in live UI and realtime dedupe can behave incorrectly. A later full page reload may look correct because DB list responses use a different DTO.

**Fix direction**

Create a single attendance event DTO builder used by manual and device sources.

---

### AUD-007 — No database uniqueness guarantee for IoT attendance idempotency

**Severity:** P1  
**Status:** Confirmed  
**Affected workflow:** realtime + polling + manual sync concurrency

`attendance_records` has indexes but no unique constraint for an attendance identity. Device sync performs “check then insert.” Realtime sync uses a per-device lock, while polling/explicit pull paths do not consistently share that same lock around the complete dedupe+insert path.

`bulkInsertDevice()` uses `INSERT OR IGNORE`, but without a relevant unique constraint there is nothing for SQLite to ignore.

**Evidence**

- `backend/src/server.js` attendance schema
- `backend/src/services/device/syncService.js::syncSingleRecord`
- `backend/src/repositories/attendanceRepository.js::bulkInsertDevice`

**Impact**

The same physical event can be inserted twice under race conditions.

**Fix direction**

Define a durable idempotency key or an appropriate unique identity constraint, then use a single transaction/insert strategy for all device ingestion paths.

---

### AUD-008 — Hard-coded 1-minute near-duplicate suppression can discard legitimate punches

**Severity:** P1  
**Status:** Confirmed  
**Affected workflow:** IoT ingestion

Device sync suppresses same-type punches within a fixed 1-minute window:

```js
const cooldownMin = 1;
```

This is independent of the configured `duplicate_punch_interval_minutes` setting.

Because unmatched/filtered raw device events are not staged, a suppressed event disappears from AMS.

**Evidence**

- `backend/src/services/device/syncService.js::syncSingleRecord`
- `backend/src/services/settings.js::getDuplicatePunchGapMs`

**Impact**

A legitimate repeated scan inside one minute can be omitted.

**Fix direction**

Persist raw device events first, then apply configurable duplicate classification as a derived ingest decision. Never destroy the raw evidence.

---

### AUD-009 — Unknown ZKTeco punch states default to Check In

**Severity:** P1  
**Status:** Confirmed  
**Affected workflow:** device state mapping

Unknown state codes fall back to:

```js
{ checkType: 'check_in', isOvertime: 0, label: 'Check In' }
```

**Evidence**

- `backend/src/services/device/zkteco.js::mapZkState`

**Impact**

A new/vendor-specific/invalid state can silently become a normal check-in instead of being flagged for reconciliation.

**Fix direction**

Return an explicit unknown state and quarantine it for review. Only known states should enter organized attendance automatically.

---

### AUD-010 — Auto-sync polls the entire terminal history every 10 seconds by default

**Severity:** P1 reliability/scaling  
**Status:** Confirmed  
**Affected workflow:** all connected devices

Default `sync_interval_seconds` is 10. Every poll calls `pullAttendanceLogsFresh()`, which downloads the terminal's full attendance set, then loops through every event and performs DB lookup/dedupe work.

**Evidence**

- `backend/src/services/settings.js`
- `backend/src/services/device/syncService.js::startAutoSync`
- `backend/src/services/device/zkteco.js::pullAttendanceLogs`

**Impact**

As terminal history grows:

- more second-session connections
- larger transfers
- more ZKTeco parser/timeout pressure
- increasing CPU/DB query cost
- higher chance of polling failure even when realtime is healthy

**Fix direction**

Use realtime as primary ingest and a much less frequent recovery poll. Track a durable high-water mark/raw event identity where possible. Avoid full-history polling at 10-second cadence.

---

### AUD-011 — Disconnect does not stop auto-sync, so the device can reconnect itself

**Severity:** P1  
**Status:** Confirmed  
**Affected workflow:** Devices → Disconnect

`disconnectDevice()` calls `connectionManager.disconnect(id)` but does not call `stopAutoSync(id)`. The existing interval remains alive; its next poll calls `ensureConnected()`, which reconnects the device.

**Evidence**

- `backend/src/controllers/deviceController.js::disconnectDevice`
- `backend/src/services/device/syncService.js::startAutoSync`

**Impact**

The user can click Disconnect and have the system reconnect shortly afterward.

**Fix direction**

Disconnect must stop realtime/polling state, or the product must clearly separate “disconnect now” from “keep auto-connect enabled.”

---

### AUD-012 — Auto-sync enable/disable is not persisted

**Severity:** P1 workflow  
**Status:** Confirmed

`POST /devices/:id/auto-sync` only changes in-memory interval state. On server restart, every `device_configs.is_active = 1` device is auto-connected and auto-sync is started again.

**Evidence**

- `backend/src/controllers/deviceController.js::toggleAutoSync`
- `backend/src/server.js::autoConnectDevices`

**Impact**

A user's disabled auto-sync choice is lost on restart.

**Fix direction**

Persist per-device auto-sync state or remove the endpoint if the intended rule is “all active devices always sync.”

---

### AUD-013 — Editing device IP/port does not refresh an active connector

**Severity:** P1  
**Status:** Confirmed architecture behavior

The DB row is updated, but an already connected `ConnectionManager` entry retains its old config/connector until it is disconnected/recreated.

**Evidence**

- `backend/src/controllers/deviceController.js::updateDevice`
- `backend/src/services/device/connectionManager.js`

**Impact**

The Devices UI can display the new IP/port while the running connection continues using the old one.

**Fix direction**

Detect connection-relevant changes and perform a controlled disconnect/recreate/reconnect.

---

### AUD-014 — Bridge mode does not have parity with direct-mode K40 command isolation

**Severity:** P1 for cPanel/bridge deployment  
**Status:** Confirmed

Direct mode now reserves the persistent socket for realtime and uses serialized short-lived command sessions for device info/users.

Bridge agent behavior differs:

- `getDeviceUsers` uses the persistent device session
- `getDeviceInfo` uses the persistent device session
- bridge `getDeviceInfo` still calls the K40-fragile `getAttendanceSize()`
- realtime streaming can be active at the same time

**Evidence**

- `backend/src/services/device/connectors/zktecoAdapter.js`
- `backend/src/bridgeAgent.js`
- `backend/src/services/device/connectors/bridgeZktecoAdapter.js`

**Impact**

The same packet-contention/parser crash class previously fixed for local direct mode can reappear after cPanel/bridge deployment.

**Fix direction**

Give the bridge agent the same command-isolation abstraction as the direct adapter and remove the fragile attendance-size command from normal metadata reads.

---

### AUD-015 — Fresh log pulls still open a second ZKTeco session while realtime is active

**Severity:** P1 risk / hardware-dependent  
**Status:** Needs controlled hardware verification

Both direct and bridge fresh pull paths open a temporary ZKTeco session while the persistent realtime session may remain active.

**Evidence**

- `backend/src/services/device/connectors/zktecoAdapter.js::pullAttendanceLogsFresh`
- `backend/src/bridgeAgent.js::pullAttendanceLogsFresh`

**Impact**

Some ZKTeco terminals tolerate this; some effectively behave as single-session devices. This can cause intermittent Pull Logs timeouts even though realtime is connected.

**Fix direction**

If K40 testing confirms contention, pause realtime, execute the command through one serialized session, then restore realtime.

---

### AUD-016 — Device connection settings are partly advertised but not wired to runtime

**Severity:** P2  
**Status:** Confirmed examples

- `sync_interval_seconds` is used
- global `connection_timeout_seconds` is not used by normal device config because `device_configs` has no `connection_timeout_seconds` column
- reconnect attempts/backoff are hard-coded in `ConnectionManager`; `device_retry_attempts` does not control them
- `auto_sync_interval_minutes` is not the interval used by `startAutoSync`

**Evidence**

- `backend/src/services/settings.js`
- `backend/src/services/device/connectionManager.js`
- `backend/src/services/device/syncService.js`
- `backend/src/server.js` device schema

**Fix direction**

Either wire each visible setting to real behavior or hide/remove it from Settings metadata.

---

### AUD-017 — Legacy global enroll-ID fallback can mis-map multi-device punches

**Severity:** P2/P1 in multi-device deployments  
**Status:** Confirmed design risk

After device-specific mapping lookup fails, sync falls back to:

```sql
WHERE device_enroll_id = ? OR employee_id = ?
LIMIT 1
```

This fallback is not scoped to device.

**Evidence**

- `backend/src/services/device/syncService.js::syncSingleRecord`

**Impact**

If multiple devices reuse the same enroll ID for different people and explicit mappings are incomplete, a punch can attach to the wrong employee.

**Fix direction**

Require device-scoped mapping for device ingestion. Keep legacy fallback only as an explicit migration path, not normal runtime resolution.

---

## P1/P2 — Employee and attendance correctness

### AUD-018 — Nullable employee fields cannot reliably be cleared

**Severity:** P1 because it affects device identity  
**Status:** Confirmed

The controller intentionally converts empty values to `null`, but repository updates use `COALESCE(?, existing_column)`. Passing `null` therefore keeps the old value.

Affected examples include:

- `device_enroll_id`
- `device_id`
- department
- email/phone
- hire date
- shift overrides

**Evidence**

- `backend/src/controllers/employeeController.js::updateEmployee`
- `backend/src/repositories/employeeRepository.js::update`

**Impact**

A stale enroll ID can remain attached after the user thinks it was cleared, causing confusing device mapping or punch attribution.

**Fix direction**

Use explicit “field supplied” update semantics instead of COALESCE for nullable fields.

---

### AUD-019 — Dashboard present count can disagree with attendance summary

**Severity:** P1 reporting correctness  
**Status:** Confirmed

`dailyStats().presentCount` counts distinct raw check-in employee IDs directly from `attendance_records` and does not filter inactive employees or apply day-status corrections.

The Dashboard simultaneously uses the richer day summary for absent/late/on-time counts.

**Evidence**

- `backend/src/repositories/attendanceRepository.js::dailyStats`
- `backend/src/controllers/attendanceController.js::getDailyStats`

**Impact**

Dashboard totals can disagree with Records and can theoretically show present counts inconsistent with total active employees.

**Fix direction**

Derive dashboard stats from the same canonical day summary/domain service.

---

### AUD-020 — Future hire dates are handled incorrectly by eligibility SQL

**Severity:** P1  
**Status:** Confirmed

Queries use:

```sql
DATE(hire_date) <= ? OR DATE(created_at) <= ?
```

If an employee was created today with a future hire date, the second condition is already true, so the employee can appear before the actual hire date.

**Evidence**

- `backend/src/repositories/attendanceRepository.js::dailySummary`
- `backend/src/repositories/attendanceRepository.js::dailyStats`

**Fix direction**

Use the intended effective join date:

```sql
DATE(COALESCE(hire_date, created_at)) <= ?
```

---

### AUD-021 — Manual attendance mutation validation is inconsistent

**Severity:** P1/P2  
**Status:** Confirmed

Bulk-mark contracts use strict date/time validation, but other attendance endpoints do not consistently use those validators.

Examples:

- manual add does not strictly validate `check_time`
- invalid manual `check_type` can be normalized to `check_in` by repository fallback
- update can pass invalid values to DB and return 500 instead of validation 400
- day-status value relies on DB CHECK rather than controller validation
- `isValidDate()` accepts any JavaScript-parseable date rather than strict `YYYY-MM-DD`

**Evidence**

- `backend/src/controllers/attendanceController.js`
- `backend/src/repositories/attendanceRepository.js::create`
- `backend/src/utils/validate.js::isValidDate`
- `backend/src/services/attendanceContracts.js`

**Fix direction**

Centralize all attendance mutation/date validation through strict contracts.

---

### AUD-022 — Several visible attendance settings are not enforced by mutation/domain paths

**Severity:** P2  
**Status:** Confirmed examples / partial implementation

Settings metadata still exposes controls whose enforcement was not found in audited attendance mutation/domain paths, including examples such as:

- `allow_future_attendance`
- `attendance_cutoff_days`
- `rounding_rule`
- `require_check_out`
- `auto_approve_overtime`
- `enable_grace_period`
- `max_early_check_in_minutes`
- `min_check_in_interval_hours`

Some related numeric values are used elsewhere, but the on/off/policy semantics are not consistently enforced.

**Evidence**

- `backend/src/services/settings.js::SETTINGS_META`
- attendance controller/repository/domain services

**Fix direction**

For every visible setting, define one owning service and one explicit test proving the setting changes behavior. Hide settings that remain informational only.

---

### AUD-023 — Raw/report views apply employee-date eligibility differently

**Severity:** P2  
**Status:** Confirmed inconsistency

The normal Records raw list can return stored attendance without a hire-date filter. Attendance export/report queries add:

```sql
DATE(ar.check_time) >= COALESCE(e.hire_date, DATE(e.created_at))
```

**Evidence**

- `backend/src/repositories/attendanceRepository.js::list`
- `backend/src/controllers/reportController.js::exportAttendance`

**Impact**

A punch may be visible in Records but absent from an export/report after hire-date changes or device clock anomalies.

**Fix direction**

Decide whether “raw” truly means all stored punches. Apply one documented rule consistently.

---

### AUD-024 — Attendance audit log does not record authenticated actor

**Severity:** P2 governance  
**Status:** Confirmed

Authentication is now available, but attendance update/delete audit mutations record source/reason without the authenticated username/session/user ID.

**Evidence**

- `backend/src/repositories/attendanceAuditRepository.js`
- `backend/src/controllers/attendanceController.js`
- `backend/src/middlewares/auth.js`

**Impact**

The system can prove what changed and why, but not who performed the change.

**Fix direction**

Add immutable actor fields and populate them from `req.user`.

---

## P1/P2 — Holidays, leave, and sandwich behavior

### AUD-025 — Recurring holidays do not actually recur

**Severity:** P1/P2  
**Status:** Confirmed

The holidays table/API stores `is_recurring`, but attendance/sandwich queries retrieve holidays by exact stored date.

**Evidence**

- `backend/src/repositories/holidayRepository.js`
- `backend/src/services/sandwichPolicy.js`
- attendance day/period services

**Impact**

A recurring holiday created for one year does not automatically apply in future years.

**Fix direction**

Expand recurring holidays by month/day during calendar resolution, or materialize yearly instances.

---

### AUD-026 — Holiday dates are not unique

**Severity:** P2  
**Status:** Confirmed schema gap

No unique constraint prevents multiple holiday rows for the same date.

**Evidence**

- `backend/src/server.js` holidays schema
- `backend/src/repositories/holidayRepository.js`

**Impact**

Duplicate rows can distort holiday counts and create confusing edit/delete semantics even if some Set-based calculations deduplicate dates.

**Fix direction**

Define whether multiple named holidays on one date are valid. If not, enforce uniqueness. If yes, ensure all counts use distinct dates.

---

### AUD-027 — Missing hire date can suppress automatic absence generation

**Severity:** P1  
**Status:** Confirmed

`computeEmployeeSandwich()` calculates:

```js
maxKey(toDateKey(emp.hire_date), toDateKey(emp.created_at))
```

`toDateKey(null)` becomes the string `"null"`, which sorts after normal numeric date strings. That can cause every historical date to be treated as “before join date.”

**Evidence**

- `backend/src/services/sandwichSync.js::computeEmployeeSandwich`
- `backend/src/services/sandwichPolicy.js::toDateKey`

**Impact**

Employees without a hire date may fail to receive auto-generated absence rows.

**Fix direction**

Handle nullable hire date explicitly: use hire date when present, otherwise created date.

---

### AUD-028 — Auto-leave rebuild is not one atomic transaction

**Severity:** P2  
**Status:** Confirmed

The sync flow deletes prior auto-generated leave rows, then separately inserts the newly calculated rows. The insert helper starts its own transaction but lacks a full rollback wrapper.

**Evidence**

- `backend/src/services/sandwichSync.js::syncEmployeeNow`
- `backend/src/repositories/leaveRepository.js::deleteAutoLeaveForEmployee`
- `backend/src/repositories/leaveRepository.js::insertAutoLeaveRows`

**Impact**

A failure between delete and insert can leave materialized leave incomplete.

**Fix direction**

Wrap replace/rebuild in one transaction with rollback.

---

## P2 — Reporting, provenance, and API behavior

### AUD-029 — Device provenance column is misleading

**Severity:** P2  
**Status:** Confirmed

Device sync stores:

```js
device_sn = String(deviceConfig.id)
```

Some exports label this field as “Device Model.”

**Evidence**

- `backend/src/services/device/syncService.js`
- `backend/src/controllers/reportController.js`

**Impact**

Exports do not contain an actual serial number/model in that column.

**Fix direction**

Store explicit `device_id`, actual serial number when available, and model separately.

---

### AUD-030 — Primary list/report endpoints are unpaginated and can return unbounded data

**Severity:** P2 performance  
**Status:** Confirmed

Examples:

- attendance list
- employees
- device pulled logs
- broad report/export ranges

The frontend also renders large arrays directly.

**Evidence**

- `backend/src/repositories/attendanceRepository.js::list`
- page API consumers in `frontend/src/pages/*`

**Impact**

Long-running installations can see slow API responses, large memory spikes, slow browser rendering, and heavy export operations.

**Fix direction**

Add server-side pagination for interactive lists. Keep exports streaming/bounded separately.

---

### AUD-031 — Export date boundary can include next-day midnight in the single-date legacy path

**Severity:** P3/P2  
**Status:** Confirmed edge case

The legacy `date` export path builds the end boundary using the next day at `00:00:00` and compares using `<=`.

**Evidence**

- `backend/src/controllers/reportController.js::exportAttendance`

**Impact**

A punch exactly at midnight of the following day can be included in the prior day's export.

**Fix direction**

Use half-open ranges: `>= start AND < nextDay`.

---

### AUD-032 — Device/sync errors are insufficiently observable to the user

**Severity:** P2  
**Status:** Confirmed

Examples:

- pull controller often returns generic `Internal server error`
- unmatched device events are not counted/exposed
- polling failure logs to backend console but does not always emit a fresh UI-visible device error state
- sync result does not describe skipped/unmatched reasons in a durable way

**Evidence**

- `backend/src/controllers/deviceController.js`
- `backend/src/services/device/syncService.js`

**Fix direction**

Define structured sync diagnostics: fetched/imported/duplicate/unmatched/unknown-state/errors, with safe user-facing messages and detailed server logs.

---

## P2/P3 — Security/runtime/operational consistency

### AUD-033 — Authentication baseline is present, but login throttling is single-process memory only

**Severity:** P3 for current single-node deployment  
**Status:** Confirmed

Failed login state is stored in an in-memory Map. It resets on process restart and is not shared across multiple backend instances.

**Evidence**

- `backend/src/controllers/authController.js`

**Fix direction**

Acceptable for single-instance baseline. If deployed behind multiple instances later, move throttling to a shared store or reverse-proxy/WAF layer.

---

### AUD-034 — No engine/runtime version is pinned while CI and local development use different Node majors

**Severity:** P2 operational  
**Status:** Confirmed

CI uses Node 22. Local hardware testing during this project was performed on Node 24. `package.json` has no `engines` contract.

**Evidence**

- `.github/workflows/ci.yml`
- root/backend/frontend package files

**Impact**

Native/network/device library behavior can differ by Node version, especially around older ZKTeco dependencies.

**Fix direction**

Choose one supported production Node major and declare it in docs/package engines/CI.

---

### AUD-035 — Master CI is red, but the failure occurred before any steps ran

**Severity:** P2 release-status / infrastructure  
**Status:** Confirmed

GitHub Actions run:

- run ID: `37640012674`
- commit: `08478f5821d9b9b2b1c8f0865d2ac715fae9f689`
- backend job: failure, **0 steps**
- frontend job: failure, **0 steps**

This is consistent with runner/infrastructure failure rather than a test/build failure.

**Impact**

The merged `master` currently has a red CI status even though local backend tests and frontend lint/build were reported passing.

**Fix direction**

Repair/retry GitHub runner execution separately. Do not “fix” application code solely because this run is red.

---

## P2 — Missing automated coverage

### AUD-036 — Highest-risk workflows are not covered by integration tests

**Severity:** P2  
**Status:** Confirmed

Current tests cover contracts/services well, but the following high-risk paths are missing or incomplete:

- employee delete must preserve attendance history
- employee nullable field clearing
- syncService unmatched-event handling
- realtime vs poll duplicate races/idempotency
- Pull Logs controller/frontend response contract
- `attendance:new` realtime DTO contract
- bridge-mode command isolation
- Disconnect + auto-sync lifecycle
- persisted auto-sync preference
- device edit while connected
- recurring holidays
- missing-hire-date sandwich behavior
- strict validation for manual add/update/day-status
- sql.js crash/atomic persistence behavior
- authenticated actor recorded in audit log
- end-to-end login → protected API → Socket.IO → logout
- production deployment smoke test

**Evidence**

- `backend/test/*`

**Fix direction**

Every remediation phase below must add tests before or with the fix.

---

# Fix phases

Do not fix all findings in one branch. Use the phases below in order.

## Phase A — Data preservation and IoT evidence

**Goal:** Stop irreversible data loss before changing business behavior.

Target findings:

- AUD-001 employee hard delete
- AUD-002 unmatched IoT punches
- AUD-003 persistence durability
- AUD-004 tracked DB
- AUD-007 database idempotency foundation

Expected work:

1. introduce employee archive/soft-delete behavior
2. preserve historical attendance
3. add raw device-event staging/quarantine
4. add explicit ingest status: imported / duplicate / unmatched / unknown_state / error
5. establish a durable attendance/device idempotency key
6. remove runtime DB from Git index
7. choose native SQLite migration or temporary atomic sql.js save strategy
8. add migration/backup instructions and data-integrity tests

**Do not proceed to Phase B until production/local data has been backed up.**

---

## Phase B — IoT contract and realtime correctness

**Goal:** Make every device event and UI representation deterministic.

Target findings:

- AUD-005 Pull Logs response
- AUD-006 realtime DTO
- AUD-008 duplicate window semantics
- AUD-009 unknown ZK state
- AUD-017 device-scoped mapping
- AUD-029 device provenance
- AUD-032 sync diagnostics

Expected work:

1. create shared device ingest DTOs
2. create shared `attendance:new` event DTO
3. make Pull Logs response contract explicit and tested
4. never default unknown punch states to check-in
5. use device-specific mapping as normal path
6. expose fetched/imported/duplicate/unmatched/unknown counts
7. preserve actual device provenance
8. add backend contract/integration tests

---

## Phase C — Device lifecycle and K40/bridge reliability

**Goal:** Make Connect/Disconnect/Test/Pull Logs behavior predictable in direct and bridge deployments.

Target findings:

- AUD-010 full-history polling
- AUD-011 Disconnect reconnecting
- AUD-012 non-persisted auto-sync
- AUD-013 stale connector after edit
- AUD-014 bridge isolation gap
- AUD-015 second-session hardware risk
- AUD-016 device settings mismatch

Expected work:

1. define persisted device lifecycle state
2. stop auto-sync when user disconnects
3. persist auto-sync preference
4. controlled connector restart after IP/port changes
5. port direct-mode command isolation into bridge agent
6. remove bridge K40 `getAttendanceSize` metadata command
7. reduce fallback polling frequency and/or implement incremental recovery
8. hardware-test K40 single-session behavior
9. wire or hide connection/retry settings

---

## Phase D — Employee and attendance-domain consistency

**Goal:** Make every attendance surface use one set of date/eligibility/mutation rules.

Target findings:

- AUD-018 nullable employee fields
- AUD-019 dashboard stats
- AUD-020 future hire eligibility
- AUD-021 mutation validation
- AUD-022 settings enforcement
- AUD-023 raw/report eligibility mismatch
- AUD-024 audit actor

Expected work:

1. explicit nullable update semantics
2. canonical effective join-date helper
3. derive Dashboard stats from day service
4. strict validation for all mutations
5. enforce or hide attendance settings
6. define raw-vs-organized hire-date policy
7. store authenticated actor in mutation audit logs

---

## Phase E — Holiday, leave, and report consistency

**Goal:** Make calendar and derived absence behavior deterministic.

Target findings:

- AUD-025 recurring holidays
- AUD-026 holiday uniqueness
- AUD-027 no-hire-date absence bug
- AUD-028 non-atomic auto-leave rebuild
- AUD-031 export boundary

Expected work:

1. canonical holiday calendar resolver
2. define same-day holiday policy
3. fix nullable hire-date handling
4. transactional auto-leave replacement
5. half-open report/export ranges
6. tests across AD/BS and timezone boundaries

---

## Phase F — Scale, observability, and release confidence

**Goal:** Make the system maintainable as data volume and deployment complexity grow.

Target findings:

- AUD-030 pagination/unbounded data
- AUD-033 auth throttling scalability
- AUD-034 Node runtime pinning
- AUD-035 CI runner status
- AUD-036 missing integration coverage

Expected work:

1. paginate interactive endpoints
2. bound expensive summary/report requests
3. standardize supported Node version
4. restore reliable GitHub Actions execution
5. add integration tests for every prior phase
6. add deployment smoke-test checklist
7. only after correctness is stable, revisit deferred dependency/security cleanup if desired

---

# Suggested priority order

If only a small number of fixes can be done first, use this order:

1. **AUD-001** — employee deletion/history loss
2. **AUD-002** — unmatched IoT punch loss
3. **AUD-003 / AUD-004** — DB durability and tracked runtime data
4. **AUD-005 / AUD-006** — Pull Logs + realtime contracts
5. **AUD-011 / AUD-012 / AUD-013** — device lifecycle
6. **AUD-014 / AUD-015** — bridge/K40 connection reliability
7. **AUD-007 / AUD-008 / AUD-009** — ingest idempotency/classification
8. **AUD-018 / AUD-019 / AUD-020 / AUD-021** — attendance/employee consistency
9. remaining P2/P3 findings

---

# What was not changed during this audit

- no backend production code
- no frontend production code
- no database schema
- no runtime database data
- no device configuration
- no dependency versions
- no Git history rewrite
- no branches deleted
- no production deployment

Only audit documentation was added on the docs branch.

---

# Audit conclusion

The system is usable and substantially improved compared with the initial state, but it should not yet be considered “data-final.” The biggest remaining risk is not the UI; it is **preserving every biometric event and historical attendance record with deterministic mapping, durable storage, and one canonical attendance contract**.

The recommended next action is to begin **Phase A — Data preservation and IoT evidence** on a dedicated fix branch, after taking a verified backup of the live `ams.db`.
