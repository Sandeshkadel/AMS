# Full System Audit

**Audit date:** 2026-10-07  
**Audited baseline:** merged `master` after PR #1 (`08478f5821d9b9b2b1c8f0865d2ac715fae9f689`)  
**Audit branch:** `docs/full-system-audit`  
**Mode:** audit only — no application fixes were made while producing this document.

## Purpose

This audit reviews the Attendance Management System end to end after stabilization, device/K40 work, UX work, accessibility/performance work, and authentication were merged into `master`.

The review covered:

- database schema and sql.js persistence
- employee lifecycle
- attendance CRUD and audit logging
- daily/period summaries
- leave/sandwich materialization
- holidays
- ZKTeco direct transport
- office bridge transport
- device-user reconciliation/mapping
- realtime Socket.IO
- Pull Logs / auto-sync / polling
- reports and exports
- settings
- authentication/security baseline
- frontend/backend API contracts
- CI/test coverage
- repository/data hygiene

This file is the authoritative backlog for the next repair phases. Fixes should be implemented in the phase order near the end of this document.

---

# Executive summary

The system has a good stabilized foundation, but the audit found several issues that can explain reports of biometric/IOT data appearing missing, inconsistent, or different between live UI, raw records, and organized summaries.

The most important findings are:

1. **Deleting an employee can delete historical attendance permanently.**
2. **The committed runtime database is still tracked by Git.**
3. **sql.js persistence can lose recent writes or corrupt the database on an interrupted full-file save.**
4. **Devices → Pull Logs frontend and backend currently use incompatible response shapes.**
5. **Unmatched device punches are silently discarded from the sync result instead of being retained for reconciliation.**
6. **Device realtime attendance events use a different record schema from manual attendance events.**
7. **Bridge mode does not contain all of the K40 command/realtime isolation fixes that direct mode has.**
8. **Unknown ZKTeco punch states silently become Check In.**
9. **Duplicate suppression is application-only, partially hard-coded, and can race between realtime and polling.**
10. **Employee eligibility / hire-date handling has multiple correctness defects.**
11. **Recurring holidays are stored but do not actually recur in future years.**
12. **Several Device Integration settings do not control the runtime behavior they advertise.**

---

# Severity definitions

- **Critical** — can cause irreversible attendance/history loss or major data-integrity failure.
- **High** — can cause missing/misclassified biometric data, production instability, privacy exposure, or serious workflow inconsistency.
- **Medium** — correctness, reliability, reporting, scalability, or operational defects with a narrower blast radius.
- **Low** — maintainability/debt/cleanup that should not block core attendance operation.

---

# Confirmed findings

## AUD-001 — Employee deletion permanently cascades attendance history

**Severity:** Critical  
**Area:** Employee lifecycle / database integrity

### Evidence

`attendance_records.employee_id` is defined with:

`FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE`

`employeeController.deleteEmployee()` removes physical device users/mappings and then hard-deletes the employee row.

The same employee cascade pattern also applies to materialized leave rows and attendance day-status corrections.

### Impact

Deleting an employee can permanently delete historical biometric/manual attendance belonging to that employee.

This conflicts with the normal expectation that terminated/departed staff should become inactive while historical payroll/attendance evidence remains available.

### Recommended direction

- stop hard-deleting employees that have historical business data
- use `is_active = 0` / archived status for normal employee removal
- define an explicit irreversible purge flow separately, if ever needed
- add regression tests proving employee deactivation preserves attendance, audit, corrections, and reports

---

## AUD-002 — Runtime database is still tracked in Git

**Severity:** High  
**Area:** Repository hygiene / privacy / operations

### Evidence

`backend/data/ams.db` exists in the merged repository tree even though `.gitignore` now contains:

- `backend/data/`
- `*.db`

Git ignore rules do not stop tracking a file that is already committed.

### Impact

A runtime database can contain employee information, biometric mappings, attendance history, settings, authentication password hashes, and session metadata.

### Recommended direction

- remove `backend/data/ams.db` from the Git index in a dedicated data-hygiene phase
- keep the user's local runtime database untouched
- use migrations/seeding rather than a committed live DB
- do **not** rewrite Git history unless explicitly approved

---

## AUD-003 — sql.js persistence uses non-atomic full-database overwrites

**Severity:** High  
**Area:** Persistence / crash recovery

### Evidence

`backend/src/config/database.js` keeps the database in memory and every ~3 seconds:

1. exports the complete database image
2. calls `fs.writeFileSync(dbPath, buffer)` directly on `ams.db`

There is no temporary-file + fsync + atomic rename sequence.

### Impact

- abrupt process/power loss can lose recent writes since the last autosave
- interruption during the full-file overwrite can leave a damaged database file
- SQLite-style WAL expectations do not provide normal native SQLite durability because the active DB is a sql.js in-memory image

### Recommended direction

Short term:
- atomic temp-file save + fsync + rename
- explicit save after critical transactions
- automatic backup rotation / restore verification

Long term:
- evaluate moving from sql.js persistence to a native file-backed SQLite driver

---

## AUD-004 — Pull Logs frontend/backend API contract is broken

**Severity:** High  
**Area:** Devices UI / sync API

### Evidence

`deviceController.pullLogsFromDevice()` returns the sync service result under:

`{ message, result }`

The current Devices frontend reads:

- `res.data.records`
- `res.data.summary`
- `res.data.employeeSummary`
- `res.data.sync`

at the top level.

The sync service itself currently returns fields such as:

- `success`
- `totalRecords`
- `importedRecords`
- `records`

It does not produce the exact summary DTO the page expects.

### Impact

A physical device pull/import can succeed while the UI shows zero/no pulled logs or no sync summary.

This is a strong explanation for “device data is not there” when the database may actually have imported records.

### Recommended direction

Create one explicit Pull Logs response contract and test it end to end. Prefer a stable DTO containing:

- raw device record count
- imported records
- duplicates
- unmatched records
- rejected records
- employee summary
- sync status

---

## AUD-005 — Unmatched biometric punches are silently dropped from sync results

**Severity:** High  
**Area:** IoT ingestion / reconciliation

### Evidence

`syncService.syncSingleRecord()` resolves an employee by:

1. device-specific mapping
2. employee `device_enroll_id`
3. employee code fallback

If no employee is found, it simply returns `null`.

The pull/realtime pipeline does not persist an unmatched raw punch and does not return a structured unmatched/rejected reason.

### Impact

A real punch can exist on the ZKTeco device but be invisible in AMS because its user is unmapped or mismatched.

There is no durable dead-letter/raw-ingestion record to recover it later after mapping is fixed.

### Recommended direction

Add a durable raw device-ingestion/staging table or equivalent immutable raw log store containing at minimum:

- device ID
- enroll/user ID
- raw state
- verify mode
- raw timestamp
- normalized timestamp
- ingestion status
- rejection/unmatched reason
- mapped attendance record ID when successful

Never silently discard an IoT event.

---

## AUD-006 — Realtime attendance event schemas differ by source

**Severity:** High  
**Area:** Socket.IO / Dashboard / Devices

### Evidence

Manual attendance emits the normal repository record, with fields such as:

- `id` = attendance record ID
- `emp_name`
- `emp_code`

Device sync currently returns/emits fields such as:

- `id` = employee ID
- `employee_name`
- `employee_code`

Dashboard and Devices consume the shared `attendance:new` event assuming the repository shape.

### Impact

Device punches can appear with missing names/codes in realtime UI, and realtime deduplication can use the wrong ID.

A later page refresh can look correct because the database query returns a different shape.

### Recommended direction

After inserting a device attendance row, fetch and emit the same canonical attendance DTO used by the attendance repository/manual API.

Add one Socket.IO contract test used by both manual and device ingestion.

---

## AUD-007 — Bridge mode can reintroduce the K40 realtime/command collision

**Severity:** High  
**Area:** cPanel/bridge transport / K40 stability

### Evidence

Direct mode was hardened so the persistent realtime socket is reserved for realtime traffic and normal commands use serialized short-lived command sessions.

The office bridge agent still executes several commands against its persistent device object while realtime streaming may be active, including:

- `getDeviceUsers`
- `setDeviceUser`
- `deleteDeviceUser`
- `getDeviceInfo`
- `ping`
- restart/clear commands

Bridge `getDeviceInfo` also still calls the K40-problematic `getAttendanceSize()`.

Additionally, the cloud ConnectionManager has no raw device socket for bridge mode, so its heartbeat falls through to `connector.ping()`, which causes a bridge command on the persistent terminal session while realtime may be active.

### Impact

The timeout/null-packet/parser-crash class previously fixed for local direct mode can return after deploying through the office bridge.

### Recommended direction

Mirror the direct adapter isolation architecture inside the bridge agent:

- persistent session exclusively for realtime
- serialized short-lived command sessions for command/response work
- no `getAttendanceSize()` metadata call on K40
- heartbeat should test bridge/session health without injecting competing ZKTeco commands into the realtime connection

---

## AUD-008 — Unknown ZKTeco punch state silently becomes Check In

**Severity:** High  
**Area:** Device protocol mapping

### Evidence

`mapZkState()` maps states 0–5 explicitly, but any unknown state falls back to:

`{ checkType: 'check_in', isOvertime: 0, label: 'Check In' }`

### Impact

Unexpected firmware/device states can silently create false check-ins instead of being visible as unsupported/raw events.

### Recommended direction

Unknown states must be retained as raw events and flagged as unsupported/rejected until an explicit mapping is defined.

---

## AUD-009 — Duplicate protection is race-prone and partially hard-coded

**Severity:** High  
**Area:** IoT ingestion / attendance integrity

### Evidence

`attendance_records` has indexes but no uniqueness constraint covering the logical punch key.

Device sync performs:

1. SELECT exact duplicate
2. SELECT near duplicate
3. INSERT

Realtime ingestion and polling/manual pull can execute overlapping ingestion work. The database itself does not guarantee uniqueness.

Device sync also hard-codes a 1-minute near-duplicate window rather than using `duplicate_punch_interval_minutes`.

`bulkInsertDevice()` uses `INSERT OR IGNORE`, but without a matching UNIQUE constraint there is nothing meaningful to ignore for duplicate punch keys.

### Impact

- the same physical punch can race into duplicate rows
- a legitimate same-type punch within the hard-coded minute can be silently discarded
- configured duplicate policy and actual device-ingestion policy can disagree

### Recommended direction

- define the canonical duplicate key/policy
- add the appropriate database uniqueness protection
- serialize ingestion per device through one queue
- use the configured duplicate interval consistently
- report duplicate/rejected counts rather than returning `null`

---

## AUD-010 — Historical device logs can be hidden by employee join-date rules

**Severity:** High / Product-decision required  
**Area:** Historical imports / reports

### Evidence

Device sync can insert historical punches once a device user maps to an employee.

Organized reports/exports and employee eligibility logic intentionally exclude dates before:

`COALESCE(hire_date, DATE(created_at))`

If an employee is created/imported in AMS today and then old biometric history is pulled from the device, punches earlier than the AMS employee creation date can exist in raw storage but be excluded from organized summaries/reports unless `hire_date` is explicitly backdated.

### Impact

Old IoT records may look “missing” from summary/export even though raw records exist.

### Recommended direction

Decide product behavior explicitly:

- require correct hire date before importing history, or
- derive/import historical eligibility safely, or
- display a clear “raw punch exists before employee eligibility date” reconciliation state

Do not silently hide this distinction.

---

## AUD-011 — Missing hire date breaks auto-absence generation

**Severity:** Medium/High  
**Area:** Sandwich/absence materialization

### Evidence

`sandwichSync.computeEmployeeSandwich()` currently computes:

`maxKey(toDateKey(emp.hire_date), toDateKey(emp.created_at))`

`toDateKey(null)` returns the literal string `"null"`.

Lexicographic comparisons against this value can cause historical dates to be treated as before the employee join boundary.

### Impact

Employees without a hire date can have absence/sandwich auto-materialization suppressed incorrectly.

### Recommended direction

Use an explicit fallback:

`hire_date ? hire_date : created_at`

and add tests for null/empty hire dates.

---

## AUD-012 — Employee eligibility SQL uses the wrong OR condition

**Severity:** Medium/High  
**Area:** Daily summary / Dashboard statistics

### Evidence

Daily employee eligibility uses conditions equivalent to:

`DATE(hire_date) <= targetDate OR DATE(created_at) <= targetDate`

If `hire_date` is in the future but the employee row was created earlier, the `created_at` side makes the employee eligible too early.

The intended rule is closer to:

`COALESCE(DATE(hire_date), DATE(created_at)) <= targetDate`

### Impact

Future hires can appear in daily totals/absence calculations before their actual hire date.

### Recommended direction

Centralize employee eligibility logic and reuse it in day summary, stats, period reports, and exports.

---

## AUD-013 — Dashboard present totals can disagree with organized summary

**Severity:** Medium  
**Area:** Dashboard statistics

### Evidence

`dailyStats()` counts present employees directly from raw non-overtime check-ins and does not join/filter active/eligible employees.

The same API then calculates absent/late/on-time using the richer `buildDaySummary()` result.

### Impact

Dashboard cards can combine two different populations/rules and disagree with Records or monthly summaries.

Examples include inactive staff, future hires, and HR day-status corrections.

### Recommended direction

Derive the full dashboard attendance counters from the same canonical day-summary service.

---

## AUD-014 — Recurring holidays do not actually recur

**Severity:** Medium  
**Area:** Holidays / attendance / sandwich leave

### Evidence

The holiday table stores `is_recurring`, and the UI can edit it.

Attendance and sandwich calculations query holidays by exact stored `YYYY-MM-DD` dates.

There is no future-year recurrence expansion/resolution.

### Impact

A holiday marked recurring behaves only on its original year/date.

### Recommended direction

Implement a canonical holiday resolver that expands recurring month/day holidays into the requested year/range and use it everywhere.

---

## AUD-015 — Device Integration settings are not authoritative

**Severity:** Medium  
**Area:** Settings / device runtime

### Confirmed mismatches

### `auto_sync_interval_minutes`
Exposed as a setting, but auto-sync currently schedules from `sync_interval_seconds`.

### `connection_timeout_seconds`
Exposed as a system setting, but ConnectionManager reads `config.connection_timeout_seconds` from the device-config row. The `device_configs` table has no such column.

### `device_retry_attempts`
Exposed as a system setting, while low-level ZKTeco connect uses its own default attempt count.

### Runtime updates
`sync_interval_seconds` is read when `startAutoSync()` creates the interval. Updating settings does not restart already-running device sync loops.

### Impact

The Settings UI can report values that do not actually control current runtime behavior.

### Recommended direction

Create one typed Device Runtime Settings object and inject it into ConnectionManager/sync/diagnostics. Restart/reconfigure running loops when relevant settings change.

---

## AUD-016 — Some transactions lack rollback protection

**Severity:** Medium  
**Area:** Database reliability

### Evidence

`leaveRepository.insertAutoLeaveRows()` starts a transaction and commits, but has no `try/catch/ROLLBACK`.

`bulkInsertDevice()` has the same pattern.

Other repositories already demonstrate the safer transaction pattern.

### Impact

An insert error during these operations can leave the in-memory database transaction open and affect later writes until recovery/restart.

### Recommended direction

Use one tested transaction helper everywhere, including rollback on every failure path.

---

## AUD-017 — Attendance listing is unbounded

**Severity:** Medium  
**Area:** API scalability / browser memory

### Evidence

`GET /api/attendance` supports filters but no pagination/limit/cursor.

With no filter, `attendanceRepository.list()` returns the entire result set ordered by time.

### Impact

As attendance history grows, API latency, memory usage, browser rendering, and export-like workflows can degrade.

### Recommended direction

Add cursor/page pagination for normal browsing while keeping explicit export endpoints for large bounded data extraction.

---

## AUD-018 — Punctuality ranges silently stop after 93 days

**Severity:** Medium  
**Area:** Reporting/API correctness

### Evidence

`getPunctualitySummary()` loops while:

`day <= to && guard < 93`

There is no validation/error telling the caller that a longer requested range was truncated.

### Impact

Long-range punctuality requests can return silently incomplete results.

### Recommended direction

Either:
- reject ranges beyond the supported maximum with HTTP 400, or
- implement an efficient range aggregation that supports the full requested interval.

---

## AUD-019 — Date validation is inconsistent and too permissive

**Severity:** Medium  
**Area:** API validation

### Evidence

`utils/validate.isValidDate()` accepts anything parseable by JavaScript `Date`.

Some attendance contracts have stricter calendar-date validation, but holidays/day-status/punctuality and other routes use the permissive helper.

### Impact

Impossible or non-canonical dates can normalize unexpectedly instead of being rejected consistently.

### Recommended direction

Create one strict `YYYY-MM-DD` calendar validator and one explicit datetime validator and use them across all endpoints.

---

## AUD-020 — Device metadata is stored/reported inconsistently

**Severity:** Medium  
**Area:** Reporting/device provenance

### Evidence

Device attendance insertion stores:

`device_sn = String(deviceConfig.id)`

Exports label `device_sn` as device/model information in places.

### Impact

Historical attendance provenance can show a database device ID where operators expect a physical serial/model identity.

### Recommended direction

Define provenance columns explicitly:

- `device_config_id`
- physical serial number when available
- model
- IP at ingestion

Avoid overloading `device_sn`.

---

## AUD-021 — Schema changes are not versioned migrations

**Severity:** Medium  
**Area:** Database evolution

### Evidence

Schema setup is embedded in `server.js` with `CREATE TABLE IF NOT EXISTS`.

There is no migration version table / ordered migration runner for changing existing table constraints and columns.

### Impact

A fresh database can match current code while an older production database may retain an obsolete table shape when future changes require ALTER/backfill/index changes.

### Recommended direction

Introduce versioned idempotent migrations with a schema-version table and tests against an older fixture database.

---

## AUD-022 — Report controller contains dead pre-RBAC logic

**Severity:** Low  
**Area:** Maintainability

### Evidence

`reportController.selfEmployeeId()` contains an impossible condition:

`if (true !== 'employee') return null;`

The function is effectively dead legacy authorization logic.

### Impact

No current functional failure, but it increases confusion in a security-sensitive reporting module.

### Recommended direction

Remove dead authorization-era code during the report cleanup phase.

---

## AUD-023 — Legacy `xlsx` dependency remains after ExcelJS migration

**Severity:** Low/Medium  
**Area:** Dependency surface

### Evidence

Backend reports currently use `exceljs`, while `xlsx` remains listed in `backend/package.json`.

### Impact

Unused dependencies increase install size, maintenance burden, and security surface.

### Recommended direction

Confirm no runtime imports remain, then remove it in a separately verified dependency cleanup change.

This audit records the issue but does not start a general dependency-upgrade phase.

---

# IoT-specific findings that can explain “data is missing”

When investigating a specific missing biometric record, check these in order:

1. **Was the raw punch present on the physical terminal?**
2. **Was its ZKTeco state one of the supported 0–5 values?**
3. **Was the device user mapped to an AMS employee at ingestion time?**
   - currently unmatched punches are not persisted in a recovery queue
4. **Was it suppressed by the exact/1-minute duplicate checks?**
5. **Did realtime and polling overlap?**
   - current dedupe is not protected by a DB uniqueness constraint
6. **Was the punch inserted but the realtime UI payload malformed?**
7. **Did Pull Logs succeed but the Devices page fail to read the nested backend response?**
8. **Is the punch earlier than the employee hire/created eligibility date?**
   - raw data may exist while organized reports hide it
9. **Was the app terminated before the sql.js database image was safely persisted?**
10. **If using bridge mode, did a command collide with the realtime terminal session?**

This checklist should be used before assuming the terminal itself failed.

---

# Risks requiring hardware/runtime validation

These were not classified as confirmed defects because they depend on device/runtime behavior, but they should be tested during the repair phases.

## RISK-001 — Device timestamp normalization

The sync service receives `record.checkTime`, constructs a JavaScript Date, calculates an IANA timezone offset, and then manually shifts the instant before storing a timezone-less SQLite datetime string.

Whether this is correct depends on how `zkteco-js` represents the terminal's local wall-clock timestamp on the host OS.

### Validation required

Use a known physical punch at a recorded terminal time and compare:

- terminal screen time
- raw `zkteco-js` value
- AMS stored `check_time`
- Dashboard/Records display
- exported value

Test near midnight as well as a normal daytime punch.

---

## RISK-002 — Organized punch repair can differ from raw device state

The system intentionally repairs/normalizes punch sequences for organized attendance views without rewriting the raw attendance row.

This is useful, but operators need a clear distinction between:

- raw terminal punch
- normalized/treated punch
- excluded duplicate/invalid punch

The repair phases should preserve both rather than silently replacing one interpretation with another.

---

# Automated-test coverage gaps

Current tests provide useful coverage for attendance contracts, period/day helpers, settings, auth primitives, device-user DTO validation, punctuality, direct K40 command isolation, and report SQL wiring.

The following high-risk workflows do **not** currently have sufficient end-to-end regression coverage:

1. employee delete/deactivate preserving historical attendance
2. full device log ingestion with mapped/unmapped/duplicate records
3. Pull Logs backend ↔ frontend response contract
4. canonical `attendance:new` Socket.IO DTO
5. realtime + polling race/duplicate behavior
6. bridge-mode command isolation while realtime is active
7. unknown ZKTeco state handling
8. recurring holiday behavior across years
9. null hire-date absence/sandwich behavior
10. future hire-date eligibility
11. sql.js crash-safe/atomic persistence
12. transaction rollback for leave/device bulk inserts
13. settings changes reconfiguring active device loops
14. long punctuality ranges
15. strict date validation across every route
16. old-schema → current-schema migration

---

# Recommended repair phases

Do not fix findings randomly. Use these phases so each batch has a clear safety boundary.

## Repair Phase 1 — Data preservation and persistence safety

**Goal:** remove irreversible data-loss risks before changing attendance interpretation.

Fix:

- AUD-001 employee hard-delete cascade
- AUD-002 tracked runtime database
- AUD-003 sql.js persistence safety
- AUD-016 transaction rollback consistency
- AUD-021 versioned schema migrations

Required tests:

- employee deactivation preserves all historical attendance
- explicit purge, if retained, requires deliberate separate action
- simulated failed transaction rolls back
- atomic DB save/recovery test
- migration test from an older fixture

Do not rewrite Git history without explicit approval.

---

## Repair Phase 2 — IoT ingestion integrity and observability

**Goal:** no physical punch should silently disappear.

Fix:

- AUD-004 Pull Logs API contract
- AUD-005 unmatched punch preservation
- AUD-006 realtime event DTO
- AUD-008 unknown ZKTeco states
- AUD-009 duplicate/race protection
- AUD-020 device provenance fields

Add a canonical raw-ingestion/reconciliation model.

Required tests:

- mapped punch
- unmapped punch
- unknown state
- exact duplicate
- near duplicate
- concurrent realtime + poll duplicate
- Pull Logs DTO contract
- Socket.IO DTO contract

This phase is the highest priority for the reported IoT “missing data” concern.

---

## Repair Phase 3 — Direct/Bridge device parity

**Goal:** cPanel bridge mode must have the same K40 safety guarantees as local direct mode.

Fix:

- AUD-007 bridge realtime/command isolation
- bridge heartbeat behavior
- remove K40-fragile bridge attendance-size metadata call
- keep command sessions serialized per physical device

Required physical tests:

- direct mode Test / Overview / Users / Pull Logs / realtime punch
- bridge mode same sequence
- leave page open for heartbeat interval while realtime remains active
- repeated Pull Logs + reconciliation without terminal crash

---

## Repair Phase 4 — Attendance and calendar correctness

**Goal:** every attendance surface uses one eligibility/calendar policy.

Fix:

- AUD-010 historical imports vs eligibility decision
- AUD-011 null hire-date bug
- AUD-012 eligibility OR bug
- AUD-013 Dashboard stats consistency
- AUD-014 recurring holidays
- AUD-019 strict date validation

Also centralize:

- employee eligible-on-date
- holiday resolution
- day classification

Required tests should compare Dashboard, Records, Monthly Summary, and exports for the same fixture.

---

## Repair Phase 5 — Runtime settings correctness

**Goal:** every visible Settings control must actually control runtime behavior.

Fix:

- AUD-015 Device Integration settings

Audit every remaining visible setting and either:

- wire it into runtime behavior, or
- hide it until implemented

Relevant running device loops must reconfigure safely after setting changes.

---

## Repair Phase 6 — Scale, reporting, and cleanup

**Goal:** improve behavior at production data volumes after correctness is stable.

Fix:

- AUD-017 attendance pagination
- AUD-018 punctuality 93-day truncation
- AUD-022 dead report authorization code
- AUD-023 unused XLSX dependency after usage verification

Add query/performance fixtures with realistic attendance volumes.

---

# Fix-order summary

| Priority | Finding | Severity | Phase |
| --- | --- | --- | --- |
| 1 | Employee deletion destroys history | Critical | 1 |
| 2 | Runtime DB tracked in Git | High | 1 |
| 3 | sql.js persistence durability | High | 1 |
| 4 | Pull Logs contract mismatch | High | 2 |
| 5 | Unmatched IoT punches silently disappear | High | 2 |
| 6 | Realtime attendance DTO mismatch | High | 2 |
| 7 | Unknown ZKTeco state → Check In | High | 2 |
| 8 | Duplicate/race protection | High | 2 |
| 9 | Bridge K40 session collision | High | 3 |
| 10 | Historical IoT records vs eligibility | High / decision | 4 |
| 11 | Null hire-date absence bug | Medium/High | 4 |
| 12 | Future hire eligibility bug | Medium/High | 4 |
| 13 | Dashboard stats inconsistency | Medium | 4 |
| 14 | Recurring holidays not recurring | Medium | 4 |
| 15 | Device settings not authoritative | Medium | 5 |
| 16 | Transaction rollback gaps | Medium | 1 |
| 17 | Unbounded attendance listing | Medium | 6 |
| 18 | Punctuality silently truncates | Medium | 6 |
| 19 | Inconsistent date validation | Medium | 4 |
| 20 | Device provenance mismatch | Medium | 2 |
| 21 | No versioned migrations | Medium | 1 |
| 22 | Dead report auth code | Low | 6 |
| 23 | Legacy xlsx dependency | Low/Medium | 6 |

---

# Rules for future repair branches

For every repair phase:

1. branch from the latest verified integration branch
2. inspect current code and tests before modification
3. add regression tests that fail for the audited issue
4. change the smallest responsible layer
5. do not mix unrelated UX restyling into backend correctness work
6. do not discard the user's local `backend/data/ams.db`
7. do not rewrite Git history without explicit approval
8. run backend tests + frontend lint/build after each phase
9. perform physical K40 tests on the user's machine for device phases
10. update this audit document and `PROJECT_STATE.md` when each finding is closed

---

# Current audit status

**Audit complete.**

No production code was changed during this audit.

The next recommended implementation work is **Repair Phase 1 — Data preservation and persistence safety**, followed by **Repair Phase 2 — IoT ingestion integrity and observability**.
