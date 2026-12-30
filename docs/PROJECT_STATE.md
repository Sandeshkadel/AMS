# PROJECT_STATE

> Current checkpoint (2026-10-11): Phase 11 Records trust/UI changes are committed on `feature/records-phase11-trust-ux` and await supported Node 22 verification and responsive visual checks. See the latest checkpoint at the end of this document. Historical sections describe earlier revisions and may be superseded.


## Purpose
This file is the durable source of truth for the Attendance Management System codebase. It records the repository shape, architecture, data model, business rules, device integration, frontend flows, known defects, production risks, and recommended next phases.

Last audited branch: `master`
Last audited commit: `e040dce494ef83ca91da521a1bd5deb479645aff` (`first commit`)
Audit branch: `docs/codebase-knowledge`

> Important: actual code and Git history always override this document. Re-audit affected files before every implementation phase.

---

## 1. Product goal

Single-company attendance management application for MIH Group Pvt Ltd with:
- employee and department management
- daily attendance records
- ZKTeco biometric device integration
- live device/activity updates through Socket.IO
- punctuality classification
- attendance summaries and exports
- holidays
- attendance-driven absence/leave derivation
- sandwich leave policy
- Gregorian (AD) and Bikram Sambat (BS) date display
- configurable work schedule and attendance rules

The application is currently an internal admin/HR-style system. There is no implemented user/account model, login flow, or real authorization.

---

## 2. Repository layout

```text
/
├─ package.json                 root dev orchestration
├─ package-lock.json
├─ README.md                    currently stale/inaccurate in several places
├─ .gitignore
├─ backend/
│  ├─ package.json
│  ├─ package-lock.json
│  ├─ data/ams.db               runtime SQLite database committed to Git
│  └─ src/
│     ├─ server.js
│     ├─ config/
│     │  ├─ cors.js
│     │  └─ database.js
│     ├─ controllers/
│     ├─ middlewares/auth.js
│     ├─ repositories/
│     ├─ routes/
│     ├─ services/
│     │  └─ device/
│     │     └─ connectors/
│     └─ utils/
└─ frontend/
   ├─ package.json
   ├─ vite.config.js
   ├─ index.html
   ├─ public/
   └─ src/
      ├─ main.jsx
      ├─ App.jsx
      ├─ index.css
      ├─ components/
      ├─ context/
      ├─ pages/
      ├─ services/
      └─ utils/
```

Architecture is intended to be:
`route -> controller -> service/repository -> database/device`

In practice, many controllers and services query the database directly, so business rules are duplicated across daily attendance, reports, sandwich logic, and device synchronization.

---

## 3. Technology stack

### Backend
- Node.js / CommonJS
- Express 4
- Socket.IO 4
- sql.js (SQLite database loaded in memory and periodically exported)
- zkteco-js
- ExcelJS
- xlsx is installed but should be reviewed/removed
- dotenv
- CORS

### Frontend
- React 19
- Vite 8
- React Router 7
- Axios
- Socket.IO client
- Recharts
- Tailwind CSS 4
- oxlint

### Current persistence model
`backend/src/config/database.js` loads `backend/data/ams.db` fully into sql.js memory. Mutations are exported back to disk every 3 seconds and again on process exit/signals.

This wrapper mimics part of the better-sqlite3 API:
- `prepare(sql).all(...params)`
- `prepare(sql).get(...params)`
- `prepare(sql).run(...params)`
- `exec(sql)`
- `pragma(...)`

Important defect: reads currently set `_dirty = true`, causing unnecessary full DB rewrites.

---

## 4. Backend startup and runtime flow

Entry: `backend/src/server.js`

Startup sequence:
1. load dotenv
2. create Express + HTTP server
3. configure CORS
4. parse JSON/urlencoded bodies
5. initialize Socket.IO
6. mount all API routes under `/api`
7. initialize sql.js database
8. create tables/indexes directly from `runMigrations()`
9. seed default settings if settings table is empty
10. warm settings cache
11. start periodic sandwich resync
12. listen on configured port (default 5001)
13. auto-connect active biometric devices
14. start device auto-sync

Shutdown attempts to:
- shut down device manager
- close HTTP server
- force exit after 10s fallback

There is no migration version table and no external migration tooling. Schema changes are embedded in `server.js`.

---

## 5. Database schema

### departments
- id PK
- name UNIQUE
- code UNIQUE
- description
- is_active
- timestamps

### employees
- id PK
- employee_id UNIQUE
- first_name
- last_name
- email
- phone
- department_id FK -> departments
- designation
- device_id
- device_enroll_id
- device_display_name exists conceptually in controllers/UI but is not persisted as an employee column in the current CREATE TABLE
- hire_date
- is_active
- per-employee shift overrides:
  - shift_start
  - shift_end
  - grace_period_minutes
  - late_threshold_minutes
  - working_hours_full_day
  - working_hours_half_day
- timestamps

### attendance_records
- id PK
- employee_id FK -> employees ON DELETE CASCADE
- check_time
- check_type: check_in/check_out
- is_overtime
- device_ip
- device_sn
- source: device/manual/import/override
- notes
- created_at
- indexes on time and employee/time/type

No schema-level UNIQUE constraint currently enforces attendance deduplication even though repositories use `INSERT OR IGNORE` in places.

### holidays
- id
- name
- date
- description
- is_recurring
- timestamps

### leave_requests
Used as both historical/manual leave storage and materialized derived absence/sandwich rows.
- employee_id
- leave_type
- start_date/end_date
- reason
- status pending/approved/rejected
- is_sandwich
- sandwich block boundaries
- auto_generated
- timestamps

### attendance_day_status
Manual HR correction/override per employee/day:
- present
- absent
- half_day
- official_duty
- work_from_home
- training
- business_trip
- leave
Unique by employee/date.

### device_configs
- device identity/name
- IP/port
- model/location
- is_active
- last_sync_at
- timestamps

### device_user_mapping
Maps one app employee to one user id on one biometric device.
Unique:
- (device_id, employee_id)
- (device_id, device_user_id)

Includes:
- device_user_name
- direction
- sync_status pending/synced/failed

### system_settings
Key/value string store.

### sync_logs
Device sync log table. Present in schema but not consistently used by runtime code.

### sync_queue
Queue table. Present in schema but current device sync code primarily uses in-memory intervals/mutexes rather than this table.

---

## 6. Settings model

Source: `backend/src/services/settings.js`

Settings are strings in the DB/cache.

Major groups:
- company
- regional/date system
- work schedule
- leave
- attendance rules
- device
- notifications
- attendance rating

Default timezone: `Asia/Kathmandu`
Default date system: AD
Default shift: 09:00-17:00
Default weekend days: Sunday + Saturday (`0,6`)
Default full day: 8h
Default half day: 4h

Per-employee shift fields override global settings via `getEmployeeShift()`.

Important mismatch:
`settingsRepository.getSettings()` returns DB rows as an array, while the frontend and most services expect a key/value object. `updateSettings()` returns the object from `loadSettings()`, but initial GET behavior is inconsistent.

Several settings are exposed in UI without complete backing features:
- leave approval / leave allowance settings
- notification settings
- email notification settings
- carry-forward settings

---

## 7. Authentication and authorization

File: `backend/src/middlewares/auth.js`

Current implementation is a complete no-op.

All functions call `next()` and all API routes are mounted without auth middleware.

Consequences:
- anyone who can reach the backend can read and mutate employees
- anyone can edit attendance
- anyone can delete records
- anyone can modify system settings
- anyone can operate biometric device endpoints
- Socket.IO clients are unauthenticated

This is a P0 production blocker.

Recommended minimal target:
- users table
- password hashing
- secure session or short-lived access token + refresh strategy
- roles: admin / HR / viewer
- route-level permissions
- Socket.IO authentication using same identity
- server-enforced authorization; never rely on hidden frontend controls

---

## 8. Attendance domain

### Raw records
Attendance data is stored as event rows:
- check_in/check_out
- regular/overtime
- source and device metadata

### Daily summary repository
`attendanceRepository.dailySummary()` returns:
- first regular check-in
- last regular check-out
- GROUP_CONCAT of regular check-ins/outs
- GROUP_CONCAT of overtime check-ins/outs
- employee/department/shift metadata

Important contract mismatch:
GROUP_CONCAT returns strings, but downstream punch helpers expect arrays of `Date` objects.

### Punch normalization
`services/punchSession.js`:
- deduplicates near-identical events
- attempts to repair alternating check-in/check-out sequence
- flips repeated same-type events
- converts a day-starting check-out into check-in
- can exclude overtime punches before shift end
- returns repairs for audit/display

`pairPunchSessions(checkInTimes, checkOutTimes, minGapMs)` expects arrays.

Current daily summary controller calls it with an object instead of arrays and then passes that result into `normalizePunchSequence()`, which is an incompatible call chain.

### Punctuality
`services/punctuality.js` is a pure classifier using:
- firstCheckIn Date
- lastCheckOut Date
- shift start/end
- late threshold

It produces labels such as:
- early_bird
- on_time
- early_leaver
- turtle
- extended_day
- late
- late_early_leave
- no_check_out
- no_check_in

Frontend metadata mirrors these keys.

### Day status corrections
`services/dayStatus.js` defines:
Present-like:
- present
- half_day
- official_duty
- work_from_home
- training
- business_trip

Away-like:
- absent
- leave

Correction precedence in reporting:
correction > sandwich > holiday > weekend > attendance > unpaid absence.

---

## 9. Critical attendance defects found during audit

### A. Undefined variable in daily summary
`attendanceController.buildDaySummary()` defines `isHoliday` but checks `isHolidayDay`.

Result: runtime ReferenceError in absent-day path.

### B. Wrong punch helper contract
Daily summary calls:
`pairPunchSessions({ shiftStart, shiftEnd, checkIns, checkOuts })`

Actual function expects:
`pairPunchSessions(checkInTimes, checkOutTimes, minGapMs)`

### C. Wrong normalize contract
The result of `pairPunchSessions()` is an array of sessions, but `normalizePunchSequence()` expects an object of punch arrays.

### D. Punctuality API mismatch
Attendance controller calls `classifyPunctuality(firstCheckInStr, shiftStartStr, grace)`.
Actual service expects one object with Date values and shift start/end/threshold fields.

### E. Undefined variable in manual status update
`setDayStatus()` destructures `employee_id` but calls `resyncEmployee(employeeId,...)`.

### F. UI/backend bulk mark mismatch
Frontend sends:
- employee_ids
- date
- check_in_time
- check_out_time
- notes
- is_overtime

Backend expects:
- employee_ids
- date
- check_type
- notes

Backend then hardcodes 09:00/17:00.

### G. UI/backend bulk delete mismatch
Frontend sends:
- ids
- override_reason

Backend expects:
- employee_ids
- from
- to

### H. audit reason is UI-only
Frontend requires `override_reason` for edits/deletes, but backend update/delete handlers ignore it and there is no immutable audit-log table.

### I. overtime summary inconsistency
Daily repository does not produce `ot_hours`, yet controller reads `row.ot_hours`.

These defects mean daily attendance summaries must not be trusted until repaired and tested.

---

## 10. Leave and sandwich model

The current product is attendance-driven rather than leave-request-driven.

`Leaves.jsx` explicitly presents leave as derived:
- working day without attendance -> unpaid absence
- eligible holiday/weekend block bracketed by away days -> sandwich unpaid
- historical manual leave may remain

### sandwichPolicy.js
Pure logic finds maximal contiguous non-working blocks and converts them to unpaid when both adjacent working days are leave/away.
Configurable:
- enabled
- max block length
- include weekends
- include holidays

### sandwichSync.js
For each employee:
1. determines a processing window
2. reads manual approved leave
3. reads holidays/weekends
4. reads actual attendance dates
5. reads day-status corrections
6. derives completed working-day absences
7. combines manual leave + absence + away corrections
8. computes sandwich days
9. deletes/re-materializes auto-generated leave rows

There is per-employee promise serialization to reduce concurrent resync conflicts.

Important issues:
- join-date logic uses a max between hire_date and created_at; verify intended semantics
- current-day/today calculations sometimes use host-local date rather than organization timezone
- materialized auto leave is deleted and recreated rather than updated transactionally
- leave rows mix historical manual concepts and generated absence concepts in one table

### Leave endpoint defect
`leaveController.listLeaves()` passes two arguments to a repository function that accepts one object. Requested filters are ignored.

---

## 11. Reports

Main file: `backend/src/controllers/reportController.js`.
This file is very large and combines:
- range resolution
- AD/BS month logic
- employee filtering
- work-day counting
- holidays
- corrections
- leave/sandwich logic
- attendance event normalization
- hour aggregation
- lateness
- raw punch log
- Excel/CSV exports

This is a high-risk god controller.

Confirmed defects:
- MySQL `CONCAT()` remains although runtime DB is SQLite
- invalid SQL such as `WHERE 1=1 date >= ?`
- invalid SQL such as `WHERE 1=1 ( ... )`
- several uses of `db().prepare(sql, params)` without `.all(...params)`
- later code assumes those values are arrays
- duplicated date/session/attendance logic diverges from daily summary logic

Target architecture:
- one tested attendance-day calculation engine
- report aggregation consumes normalized day results
- exports consume same normalized report DTOs
- no business rules embedded in Excel/CSV formatting

---

## 12. Device integration

### Intended layering
```text
deviceController
    |
connectionManager
    |
connector registry
    |
zktecoAdapter / ZKTecoDevice
```

### ZKTeco states
Mapped in `device/zkteco.js`:
- 0 check in
- 1 check out
- 2 break out -> regular check_out
- 3 break in -> regular check_in
- 4 overtime in
- 5 overtime out

Unknown state defaults to check-in, which is risky because unknown device states should normally be rejected/logged rather than silently classified.

### Connection manager
Maintains in-memory connection state and emits status via Socket.IO.
Active devices auto-connect during startup.

### Sync service
- pulls logs from device
- resolves employee by device_enroll_id or employee_id
- converts device time using a manually configured offset
- suppresses exact and near duplicates
- inserts attendance
- emits realtime events
- resyncs sandwich/absence state
- supports polling intervals

There is a device mutex implementation, but verify every device operation actually uses it consistently.

### Timezone risk
`getTimezoneOffset()` is a static map.
This is wrong for DST-aware timezones such as London, New York, Sydney, etc.
Use IANA timezone conversion instead.

### Security leak
`getDeviceUsers()` returns biometric-device user password and card number to the HTTP layer.
The password must never be returned to ordinary clients.

### Employee delete/device consistency bug
Employee deletion calls:
`removeEmployeeFromDevice(null, employeeId)`

The service expects a real deviceId and looks up one mapping by `device_id = ?`.
Passing null does not mean all devices.
Result: app employee may be deleted while remaining enrolled on biometric hardware.

### Mapping update async defect
`updateMapping()` assigns `push = syncEmployeeToDevice(...)` without awaiting it.
The returned response can contain a Promise-like unresolved value or complete before sync result is known.

---

## 13. Frontend architecture

Entry:
`main.jsx -> BrowserRouter -> DateSystemProvider -> App`

All pages are inside `DashboardLayout`.

Routes:
- /
- /departments
- /employees
- /attendance
- /monthly-summary
- /punctuality
- /holidays
- /leaves
- /devices
- /settings

There is no login route and no protected-route layer.

### Shared UI
Reusable primitives exist for:
- Button
- Card
- Badge
- inputs/selects/textarea
- Modal
- ConfirmDialog
- EmptyState
- Spinner
- StatCard
- PageHeader
- date range selection
- BS date picker

This is a good foundation and should be preserved/refined rather than replaced wholesale.

### Large page components
Several pages contain data fetching, domain transformation, state machines, modals, tables, forms, charts, and export logic in one file.
High-priority split candidates:
- Attendance.jsx
- Dashboard.jsx
- Devices.jsx
- Employees.jsx
- MonthlySummary.jsx
- Punctuality.jsx

Recommended split:
`page -> feature hooks -> feature components -> shared UI -> api client`

Do not create dozens of tiny files; extract coherent domain features.

---

## 14. Date architecture

AD/BS conversion is duplicated in:
- backend/src/utils/bikramSambat.js
- frontend/src/utils/bikramSambat.js

They are intended to mirror one another.

Risk:
duplicated calendar algorithms can drift.

Better long-term options:
- shared package in a workspace
- one tested library/reference implementation
- comprehensive boundary tests for known BS/AD conversion dates

Frontend DateSystemContext:
- fetches `/settings`
- decides AD vs BS
- centralizes date display helpers
- exposes conversion utilities

This is useful architecture and should remain the presentation-level date abstraction.

---

## 15. API layer

Frontend Axios instance:
- baseURL `/api`
- JSON content type
- 60s timeout

No:
- auth interceptor
- standardized API error transformation
- request cancellation conventions
- CSRF strategy
- retry policy

Vite proxies:
- /api -> localhost:5001
- /socket.io -> localhost:5001

Socket client reconnects forever.

---

## 16. CORS and transport

Backend CORS allows one configured frontend origin, default localhost:5174.
Credentials are enabled.

Socket.IO uses the same general frontend origin concept but has no authentication.

If cookie-based sessions are introduced:
- add secure SameSite/HttpOnly cookies
- add CSRF protection for unsafe methods
- configure proxy/trust settings for production TLS/reverse proxy

---

## 17. Repository/data hygiene

Critical:
`backend/data/ams.db` is committed to Git.

The database may contain:
- employee PII
- attendance history
- device enrollment IDs
- internal device addresses/configuration

Add ignore rules:
```gitignore
backend/data/
*.db
*.db-wal
*.db-shm
```

Because the repository currently has only an initial commit, history cleanup is easiest now, but history rewriting/force-pushing must only be done with explicit approval.

README is stale:
- says MySQL although runtime is sql.js/SQLite
- mentions JWT despite no auth dependency/implementation
- mentions .env.example that is absent
- mentions seed/test scripts that are absent
- frontend README is still mostly the Vite template

---

## 18. Dependency risks

Backend currently installs both ExcelJS and `xlsx`.
Review all export code and remove `xlsx` if unused.
Keep one spreadsheet/export implementation unless a concrete capability requires both.

Root, backend, and frontend each have their own package manifests/lockfiles.
Root is mainly an orchestration package.

---

## 19. Maintainability hotspots

### server.js
Too much schema/migration responsibility in startup.

### reportController.js
Largest architectural hotspot. Business rules + SQL + exports combined.

### Attendance.jsx / Dashboard.jsx / Devices.jsx
Large frontend feature files with high coupling.

### duplicated date helpers
Date arithmetic and formatting are repeated across controllers/services/pages.

### mixed sync/async style
Many synchronous repositories are unnecessarily awaited; other genuinely async operations are sometimes not awaited.

### direct DB access
Controllers and services frequently bypass repositories, making database changes difficult and contracts inconsistent.

---

## 20. Recommended target boundaries

### Domain services
Introduce a small set of authoritative services:

`AttendanceDayService`
- load raw events
- normalize events
- pair sessions
- calculate regular/OT hours
- calculate late/early information
- apply manual day correction
- return one stable day DTO

`AttendancePeriodService`
- aggregate AttendanceDayService over a range
- holidays/weekends
- working days
- attendance rate
- lateness
- absence totals

`LeaveDerivationService`
- absence derivation
- sandwich derivation
- materialization policy

`DeviceSyncService`
- device fetch
- normalized device event -> attendance event
- duplicate prevention
- idempotency
- connection/sync status

Exports and UI should consume these services rather than independently re-deriving rules.

---

## 21. Recommended normalized daily DTO

Future backend responses should converge on one shape such as:

```js
{
  employeeId,
  employeeCode,
  employeeName,
  date,
  department,
  shift: {
    start,
    end,
    fullDayHours,
    halfDayHours,
    lateThresholdMinutes
  },
  rawEvents: [],
  regularSessions: [],
  overtimeSessions: [],
  firstCheckIn,
  lastCheckOut,
  regularHours,
  overtimeHours,
  status,
  correction,
  punctuality,
  isWeekend,
  isHoliday,
  repairs: []
}
```

Dashboard, Attendance, Punctuality, Monthly Summary, and exports should all derive from this contract.

---

## 22. Security priorities

P0:
1. authentication
2. authorization
3. remove device password exposure
4. stop committing live database
5. validate all mutation payloads
6. add immutable audit log for attendance overrides/deletes/settings/device actions
7. rate-limit sensitive endpoints
8. security headers (Helmet or equivalent)
9. safer error/log strategy
10. protect Socket.IO

Audit log should record:
- actor
- action
- entity
- before
- after
- reason
- timestamp
- source/IP where appropriate

Attendance modifications are especially sensitive and should never rely on a frontend-only reason field.

---

## 23. Data correctness priorities

P0:
1. repair daily summary contracts
2. repair settings GET response shape
3. repair report SQL and DB wrapper usage
4. repair bulk mark/delete request contracts
5. repair leave filters
6. repair employee deletion from all devices
7. centralize timezone handling
8. add DB-level uniqueness/idempotency constraints where appropriate
9. add transaction rollback safety around bulk operations
10. verify hire-date semantics and current-day absence handling

---

## 24. Test plan

No trustworthy production changes should be made to attendance calculations without tests.

### Pure unit tests
- BS/AD conversion known dates/boundaries
- punch dedupe
- punch normalization
- session pairing
- overnight/open session cases
- overtime-before-shift-end exclusion
- punctuality matrix
- sandwich block detection
- day classification
- timezone conversion

### DB integration tests
Use isolated temporary DB:
- employee CRUD
- attendance CRUD
- unique/dedup semantics
- day status override
- holiday effects
- leave materialization
- device mappings
- settings load/update
- employee delete cascade behavior

### API tests
- authorization matrix
- payload validation
- attendance daily summary
- monthly summary
- exports
- device-user response redaction

### Frontend
At minimum:
- build
- lint
- key component interaction tests
- manual acceptance flows

---

## 25. P0 stabilization acceptance criteria

Before UX redesign:
- daily attendance endpoint works for present/absent/weekend/holiday/correction cases
- no runtime ReferenceErrors in main routes
- dashboard/daily/monthly/export calculations agree
- raw device punch remains immutable; repairs are derived/auditable
- bulk mark/delete contracts match frontend/backend
- settings load as a correct object
- device secrets never reach browser
- employee removal handles every mapped device deterministically
- no live DB tracked in normal Git state
- authentication/authorization protect all non-health APIs
- basic CI runs backend tests + frontend lint/build

---

## 26. Current priority order

### Phase 0A - correctness safety net
- add test framework
- create fixtures
- characterize current business rules
- fix daily attendance runtime defects
- fix API contract mismatches

### Phase 0B - reporting
- extract authoritative day calculation
- repair monthly report
- make exports consume same normalized data

### Phase 0C - security/data
- auth/RBAC
- audit log
- secret redaction
- database hygiene
- validation

### Phase 0D - device consistency
- idempotent sync
- all-device employee removal
- timezone correctness
- connection lifecycle hardening

### Phase 1 - frontend architecture/UX
- split large pages by feature
- standardized loading/error/empty states
- simplify settings to implemented features
- improve responsive tables and device UX
- improve accessibility/focus management

### Phase 2 - persistence/deployment
Decide between:
- better-sqlite3 for a single-server/local deployment, or
- PostgreSQL for centralized/multi-instance production

Do not migrate databases until business-rule tests exist.

---

## 27. File responsibility map

### Backend config
- `config/database.js`: sql.js lifecycle + persistence wrapper
- `config/cors.js`: allowed frontend origin

### Backend controllers
- attendanceController: daily attendance CRUD/summary/correction
- departmentController: department CRUD
- deviceController: device CRUD/connect/sync
- deviceMappingController: employee<->device user mapping actions
- employeeController: employee CRUD/device push
- holidayController: holiday CRUD + sandwich resync
- leaveController: read-only derived leave views
- reportController: monthly aggregation and exports
- settingsController: settings read/update + sandwich resync

### Repositories
Thin SQL access for attendance, department, device, employee, holiday, leave, settings.
Current layering is inconsistent because many services/controllers still execute SQL directly.

### Core services
- dayStatus: status category semantics
- punchSession: punch cleanup/repair/pairing
- punctuality: pure punctuality classifier
- sandwichPolicy: pure + DB-aware sandwich computation
- sandwichSync: materialized absence/sandwich maintenance
- settings: defaults/cache/effective shift/policies/timezone helper
- exportFormatter: export-specific punch formatting

### Device services
- connectionManager: connection lifecycle
- connectors/baseConnector: connector contract
- connectors/registry: model/connector selection
- connectors/zktecoAdapter: adapter
- zkteco: low-level zkteco-js wrapper and punch-state mapping
- deviceMapping: app/device user mapping and push/import/delete
- syncService: pull attendance, dedupe, insert, realtime events, polling

### Frontend layout
- DashboardLayout: shell
- Sidebar: navigation
- Topbar: device/date header status

### Frontend pages
- Dashboard: organization/day overview + charts + live feed
- Attendance: raw/organized attendance management + corrections + exports
- Employees: CRUD + device enrollment/push
- Departments: CRUD
- Devices: device config/connection/mappings/import/sync
- Holidays: CRUD
- Leaves: read-only auto-derived absence/sandwich records
- MonthlySummary: monthly aggregation/export
- Punctuality: punctuality rankings/filters
- Settings: dynamic configuration form from backend metadata

---

## 28. Known design decisions to preserve unless explicitly changed

- single-company scope for now
- employee-specific shift overrides
- raw punch events should remain separate from derived repairs
- AD/BS display support
- connector abstraction for biometric hardware
- attendance-driven absence model
- manual day-status corrections
- sandwich leave is configurable
- Socket.IO live update capability
- responsive admin dashboard shell
- shared frontend UI primitives

---

## 29. Rules for future phases

Before editing:
1. inspect current Git status/branch/history
2. compare actual code with this document
3. inspect all files touched by the planned change
4. define acceptance criteria and tests
5. use a safe feature/fix branch
6. do not force-push, merge, deploy, or delete branches without approval
7. do not discard unrelated changes
8. update this file after each completed phase
9. code and test evidence override documentation
10. preserve existing behavior unless the phase explicitly changes it

---

## 30. Audit limitations

This audit semantically reviewed the handwritten source/config/documentation tree and dependency manifests. Generated lockfiles were dependency-context reviewed rather than manually interpreted line-by-line. SVG/static assets were classified as presentation assets. The committed SQLite binary was intentionally not inspected for employee content/PII; its presence itself is treated as a repository security/data-hygiene defect.

A fresh audit is required after meaningful code changes because this snapshot corresponds to commit `e040dce494ef83ca91da521a1bd5deb479645aff`.


---

## Implementation update — device management, realtime UI, and deployment transport

Implementation branch: `feature/device-management-ui-modernization`

This branch implements the approved device-management/UI plan without merging into `master`.

### Implemented device capabilities

- non-destructive IP/port + ZKTeco handshake testing
- live device metadata endpoint and Device Overview UI
- normalized device-user DTO that never exposes device passwords
- physical user listing with device user ID, internal UID, device name, privilege, card number, AMS employee identity, mapping state, and sync state
- reconciliation states: mapped, device-only, AMS-only, name-mismatch
- verified physical device-user create/edit/delete operations
- physical mutation read-back before reporting success
- per-device mutation serialization
- link/unlink an existing AMS employee
- import one device user as a new AMS employee
- push AMS-only mappings back to the device
- Socket.IO device-user change events and targeted frontend refresh
- deterministic employee edit propagation with per-device results
- employee deletion blocks local deletion when physical-device removal fails
- attendance punch identity resolution now prefers the device-specific mapping before the legacy global enroll-ID fallback

### Attendance preservation

The `attendance_records` table definition was not redesigned or altered by this implementation.
Existing daily attendance, monthly reporting, leave, holiday, punctuality, and AD/BS features were not intentionally redesigned.

The only attendance-ingestion compatibility change is device-specific employee identity resolution in `syncService.js`, which prevents per-device enrollment mappings from being ignored.

### UI modernization

- shared visual design tokens and refined card/form/table/tab/modal styling
- Motion for React added with a pinned lockfile-compatible version
- route, modal, sidebar, stats, loading, empty-state, and status animations
- reduced-motion support
- locally owned React-Bits-inspired spotlight/status effects
- accessible modal focus trap/restore behavior
- labels/hints associated with form controls
- realtime device-user refresh debounce
- redesigned Device Control Center with Overview and Users & Mappings sections
- Test Connection separated from Connect and attendance sync

### Device transports

Default remains:

```env
DEVICE_TRANSPORT=direct
```

Direct mode preserves the existing architecture where the backend reaches the device over a reachable office Wi-Fi/network.

Cloud/cPanel mode can use:

```env
DEVICE_TRANSPORT=bridge
BRIDGE_TOKEN=<secret>
```

Bridge mode adds:
- authenticated raw WebSocket bridge endpoint
- outbound Windows office bridge agent
- the same connector interface for device read/write operations
- no public exposure of ZKTeco port 4370

See `docs/DEPLOYMENT_CPANEL.md`.

### Verification infrastructure

- backend Node built-in test runner and initial pure tests
- frontend package lock updated for Motion
- GitHub Actions CI for backend `npm test`, frontend `npm run lint`, and frontend `npm run build`
- backend and bridge environment templates

### Remaining production blockers

This branch does **not** claim an internet-facing production launch is secure.

Existing blockers still include:
- normal AMS HTTP API has no real login/authorization layer
- browser Socket.IO is still unauthenticated
- runtime SQLite DB is historically tracked in Git and may contain private data
- attendance/report defects documented earlier remain outside this device/UI implementation unless directly touched
- real-device verification must be performed against the actual ZKTeco hardware
- cPanel WebSocket/Passenger behavior must be verified on the actual hosting provider

Before merging or deploying, run the verification commands documented in `docs/DEPLOYMENT_CPANEL.md` and review the branch diff.


### Final verification status for this implementation branch

Static verification completed on the changed backend/device paths:
- changed backend JavaScript parses successfully in static syntax checks
- frontend and backend package manifests/lockfiles parse and the added Motion/ws dependency versions match their lockfile entries
- the `attendance_records` CREATE TABLE definition remains unchanged from `master`
- duplicate bridge implementations were consolidated to one bridge transport
- employee-to-device name/enrollment synchronization preserves an existing physical device PIN instead of replacing it with an empty value

GitHub Actions workflow runs were created for this branch, but both backend and frontend jobs received no runner (`runner_id: 0`) and executed zero steps. Therefore CI has **not** verified `npm test`, frontend lint, or frontend build.

Before merge/deployment, run the local verification commands and real-device acceptance tests in `docs/DEPLOYMENT_CPANEL.md`. Authentication/authorization and historical database hygiene remain separate production blockers.


### Local verification follow-up — 2026-10-07

User-run verification on Windows/PowerShell:
- backend `npm test`: 7 tests passed, 0 failed
- frontend `npm run lint`: 0 warnings, 0 errors
- frontend `npm run build`: initially failed because Tailwind v4 rejected custom component-class composition via `@apply card`

Fix:
- commit `4b7ae2d01ff9f11ee4455d0c599315e8bc6166d9`
- `.interactive-card` and `.section-toolbar` now apply the underlying Tailwind utilities directly while preserving the same shared card shadow/backdrop behavior
- post-fix source check confirms no remaining `@apply card`, `@apply interactive-card`, or `@apply section-toolbar` usage

Production build must be rerun locally after pulling this commit before the branch is considered build-verified.


### UI focus regression fix — 2026-10-07

Observed behavior:
- modal form fields accepted one character and then lost/stole focus on the next parent render.

Root cause:
- shared `Modal.jsx` focus-management effect depended on `onClose`
- pages commonly pass inline callbacks such as `onClose={() => setShowForm(false)}`
- every controlled-input keystroke re-rendered the parent, produced a new callback identity, cleaned up/restarted the modal focus effect, and moved focus again

Fix:
- commit `1f01bed5737ec54724fec549b51d82cf2bee23d6`
- latest `onClose` is stored in a ref
- focus setup/cleanup now depends only on modal `open` state
- Escape still invokes the latest callback
- no page business logic, APIs, attendance logic, or form state contracts changed


---

## Stabilization execution — core correctness phases 0–4

Baseline source branch: `feature/device-management-ui-modernization`
Baseline source commit: `ba6423d31cc5f8379f7160af6d0a78e15a773fa5`
Implementation branch: `stabilization/core-correctness-0-4`

### Phase 0 — baseline freeze
- created an isolated stabilization branch from the audited feature head
- no merge, deployment, history rewrite, or database mutation
- frontend redesign work is intentionally deferred until correctness contracts are stabilized

### Phase 1 — contract test foundation
Added pure request-contract normalization for attendance bulk actions and regression tests for:
- strict calendar dates
- current UI bulk mark payload
- legacy bulk mark compatibility
- exact-record bulk delete payload
- legacy employee/date-range bulk delete compatibility
- punctuality profiles

### Phase 2 — attendance bulk API repair
Backend now accepts the current frontend contract:
- `employee_ids`
- `date`
- optional `check_in_time`
- optional `check_out_time`
- `notes`
- `is_overtime`

Legacy `check_type` requests remain supported.

Bulk delete now supports exact attendance record `ids` used by the UI while retaining the legacy employee/date-range mode.

Manual bulk insertion explicitly skips exact duplicate employee/time/type/overtime punches instead of relying on `INSERT OR IGNORE` without a matching uniqueness constraint.

### Phase 4 — punctuality correctness
Daily summary now calls `classifyPunctuality()` using its actual object contract.
Late state derives from the configured late threshold and the service result.
Range aggregation uses `key`, `bucket`, and `diff_minutes` consistently.
The range endpoint temporarily returns both `employees` and `summary` for compatibility with current and older clients.

### Verification requirement
Run `cd backend && npm test` locally before merging this stabilization batch.


### Phase 3 — immutable attendance correction audit
- added append-only `attendance_audit_log`
- no foreign key points back to an attendance record, so deleting the source record cannot remove audit evidence
- SQLite triggers reject UPDATE and DELETE against audit rows
- attendance edit, single delete, and bulk delete require a non-empty server-validated override reason
- attendance edit/delete operations and their audit entries run in the same transaction
- update auditing stores before/after snapshots
- deletion auditing stores the deleted record snapshot and whether the operation came from bulk deletion
- no audit-log read API is exposed yet; access should be added only alongside authorization/RBAC


---

## Stabilization execution — correctness phases 5–9

Implementation branch: `stabilization/core-correctness-0-4`

### Phase 5 — shared AttendanceDayService
- moved daily punch normalization, session pairing, working-hour calculation, status determination, and punctuality calculation out of `attendanceController.js`
- attendance controller now delegates daily calculations to `attendanceDayService.js`
- response fields remain compatible
- daily DTO now also exposes `day_status_correction` and `day_status_note`, which the existing Attendance UI already expects
- added helper regression tests

### Phase 6 — report emergency repair
- removed MySQL-only report SQL constructs including `CONCAT`, `HOUR`, `MINUTE`, `SUBSTRING_INDEX`, and `GROUP_CONCAT ... SEPARATOR`
- removed invalid `db().prepare(sql, params)` usage
- repaired malformed `WHERE 1=1 ...` fragments
- general attendance export remains behavior-compatible while using valid SQLite/sql.js calls
- added a source-level regression test that rejects the known incompatible report patterns

### Phase 7 — shared AttendancePeriodService
- added `attendancePeriodService.js`
- monthly summary aggregates the same daily DTO used by Attendance
- monthly CSV/XLSX export consumes the same normalized period data
- normalized period output includes employee summary, daily breakdown, and raw punch log with repair flags
- current-day no-punch rows remain in-progress rather than immediately becoming monthly absence
- correction > sandwich > holiday/weekend > attendance > absence precedence is preserved
- added period helper regression tests

### Phase 8 — Settings and Leave correctness
- Settings GET now returns the same merged key/value object shape as Settings PUT
- settings repository also normalizes DB rows to an object and has transaction rollback safety
- leave list filters now match the repository's actual single-object contract
- controls with no real leave-allocation/approval or notification implementation are hidden from Settings metadata; stored/default keys remain untouched for compatibility

### Phase 9 — timezone and persistence hardening
- `getTimezoneOffset(timezone, at)` now uses IANA timezone rules via `Intl.DateTimeFormat`
- DST-sensitive zones such as London, New York, and Sydney use the offset that applied on the punch date
- device sync calculates timezone offset per attendance punch instead of once for the current date
- timezone select labels no longer advertise fixed UTC offsets that become wrong during DST
- sql.js read-only `.all()` and `.get()` calls no longer mark the database dirty, avoiding unnecessary full DB exports every autosave interval
- added Settings/timezone regression tests

### Verification requirement
Run `cd backend && npm test` after pulling this batch. Then manually open Daily Records, Monthly Summary, Settings, and Leave/auto-leave API surfaces before the UX redesign phases.


---

## UX execution — phases 10–12

Implementation branch: `ux/foundation-shell-v2`
Base branch: `stabilization/core-correctness-0-4`

### Phase 10 — UX architecture
- added `docs/UX_SYSTEM.md` as the frontend interaction/visual contract
- primary navigation is intentionally limited to Dashboard, Employees, Departments, Records, Devices, and Settings
- hidden Punctuality, Monthly Summary, Holidays, and Leave routes remain registered and were not deleted
- page hierarchy, density, spacing, responsive rules, motion rules, form behavior, feedback behavior, and accessibility expectations are documented
- global and Records-specific table styling is explicitly frozen until table-specific phases

### Phase 11 — Design System v2 foundation
- simplified the visual system from glass/gradient/heavy-shadow styling to calm bordered white surfaces on a neutral background
- removed the external Google font dependency in favor of the system UI font stack
- standardized buttons, cards, page headers, fields, badges, tabs, modal, empty/loading states, and stat cards
- shared Button now defaults to `type="button"`; audit confirmed current shared-form submit buttons already declare their submit type explicitly
- fields now support accessible inline error state without changing existing call signatures
- added reusable `Section`, `Toolbar`, and `Alert` primitives
- modal focus trapping/restoration and the earlier typing-focus fix are preserved
- decorative motion was reduced; meaningful route/modal/status motion remains

### Phase 12 — Application shell
- simplified the sidebar to six visible destinations with subtle separators instead of many one-item section headings
- sidebar remains fixed on desktop and drawer-based on mobile
- topbar is now lightweight workspace context/status rather than a second large page heading
- content width is normalized to 1480px with consistent responsive page padding
- route transitions reduced to a short subtle fade/4px movement
- hidden routes remain reachable directly and are still handled by the topbar title map

### Phase 10–12 verification notes
- no backend files changed in this UX branch
- no page API/data/business logic files changed
- global `.table/.th/.td` rules match the pre-UX branch
- `.attendance-records-*` rules match the pre-UX branch
- visible navigation routes and hidden registered routes were source-verified
- local frontend `npm run lint` and `npm run build` are required before page redesign phases


---

## UX execution — phases 13–15

Implementation branch: `ux/core-pages-v2`
Base branch: `ux/foundation-shell-v2`

### Phase 13 — Dashboard redesign
- preserved all existing dashboard API calls, realtime Socket.IO listeners, AD/BS date controls, recent records, device status, and 7-day trend
- replaced the previous card/chart wall with a clear operational hierarchy:
  - date + refresh controls
  - present / absent / late / checked-in-now KPIs
  - compact shift/device context
  - one 7-day trend chart
  - one attention panel
  - live activity + recent records
  - present/absent detail tables
- removed redundant pie and bar charts because they repeated the same KPI counts
- partial API failures now surface as an in-app warning with retry instead of console-only feedback
- present-like HR correction statuses are included in the present detail list

### Phase 14 — Employees redesign
- preserved employee create/edit/delete, active toggle, department filtering, search, AD/BS hire date, per-employee shift overrides, and device push workflow
- reorganized the form into Personal/Work, Biometric Device, and Shift Override sections
- employee ID is visually fixed during edit because the current backend does not update that identifier
- device display name now enforces the existing 24-character device limit in the UI
- browser `alert()` error feedback was replaced with shared in-app alerts
- form save errors now appear inside the open modal instead of behind it
- delete/device-sync feedback is presented consistently
- employee directory table retains the existing project table CSS

### Phase 15 — Departments redesign
- preserved department create/edit/delete and employee counts
- reduced four dashboard-like metrics to two useful summaries
- simplified directory hierarchy and row actions
- form errors appear inside the modal; delete failures return to visible page feedback
- department table retains the existing project table CSS

### Phase 13–15 verification notes
- no backend files changed
- no global CSS changed
- Dashboard/Employees/Departments API routes were compared against the verified UX foundation and remain unchanged
- Dashboard realtime attendance/device listeners remain registered and cleaned up
- Employee device push, active toggle, BS hire date, and shift override fields remain present
- local frontend `npm run lint` and `npm run build` are required before starting Records/Devices redesign


---

## UX execution — phases 16–17

Implementation branch: `ux/records-devices-v2`
Base branch: `ux/core-pages-v2`

### Phase 16 — Records redesign
- preserved all attendance APIs and business flows: list, day summary, create, edit, single delete, bulk mark, bulk delete, day-status correction, and attendance export
- preserved the dedicated `attendance-records-table` markup and existing global/table CSS
- reorganized the page hierarchy into:
  - Records header and primary manual actions
  - compact punch/employee/check-in/check-out KPIs
  - dedicated View + Period surface
  - department/employee filter toolbar
  - contextual sticky selection bar only while raw records are selected
  - explicit Export surface
  - existing Day Summary / Employee Summary / Punch Records content
- audit-sensitive bulk delete now clearly states that a reason is required
- shared confirmation dialog disables confirmation while a required reason input is blank; backend validation remains authoritative
- create, bulk mark, and day-correction errors are also rendered inside their open modal rather than only behind the overlay
- Records defaults and existing AD/BS date controls remain intact

### Phase 17 — Devices redesign
- preserved device create/edit/delete, unsaved and saved connection tests, connect/disconnect, pull/sync logs, realtime status events, and realtime attendance events
- rebuilt Devices as a master-detail control center:
  - configured device list
  - selected-device command bar
  - Overview
  - Users & Mappings
  - Activity
- changing selected devices clears only temporary pulled-log/filter state so logs from one terminal cannot appear under another terminal
- Activity live feed is scoped to the selected biometric device
- pulled logs remain explicit; nothing is read from the physical device until requested
- Device Overview now uses a calm information grid instead of decorative spotlight cards
- Users & Mappings keeps full reconciliation fields and actions while using a cleaner header, summary, filter toolbar, and responsive selected-user actions
- device-user create/edit/delete/link/unlink/import/push APIs and Socket.IO reconciliation refresh remain unchanged
- no device passwords are introduced into frontend state or rendering

### Phase 16–17 verification notes
- no backend files changed
- no `frontend/src/index.css` changes
- Records and Devices API calls were compared with the verified Phase 13–15 branch and remain unchanged
- Records still contains exactly the established dedicated raw-record table class
- device realtime listeners remain registered and cleaned up
- local `npm run lint` and `npm run build` plus real-device smoke checks are required before starting Settings/feedback phases


---

## UX execution — phases 18–20

Implementation branch: `ux/settings-feedback-v2`
Base branch: `ux/records-devices-v2`

### Phase 18 — Settings redesign
- preserved the existing `GET /settings` and `PUT /settings` contracts
- Settings now tracks edits against the last saved snapshot
- added explicit Save and Discard behavior with a sticky unsaved-changes bar
- added a browser unload guard while settings are dirty
- removed the empty Danger Zone
- continued rendering only settings fields exposed by backend metadata
- surfaced the existing implemented `company_*` metadata through a frontend-derived Organization section because the backend group list does not currently include a company group
- Settings remains metadata-driven and no backend setting keys were added or removed
- contextual links now connect Work Schedule to Holidays, Leave configuration to Leave review, Attendance Rules to analysis tools, and Device Integration to Devices

### Phase 19 — hidden feature placement
Primary sidebar remains:
- Dashboard
- Employees
- Departments
- Records
- Devices
- Settings

Secondary routes remain registered and discoverable contextually:
- `/holidays` → Settings / Work Schedule
- `/punctuality` → Records / Related analysis
- `/monthly-summary` → Records / Related analysis
- `/leaves` → Records / Related analysis and Settings / Leave & Sandwich

No hidden route was deleted and none was restored to primary navigation.

### Phase 20 — feedback system
- added global `ToastProvider` / `useToast`
- toast region uses an accessible polite live region and respects reduced motion
- migrated transient success feedback on Settings, Employees, Departments, Attendance, Devices, Holidays, and Monthly Summary
- actionable errors and partial device-sync failures remain inline
- connection tests remain inline because they carry device-specific detail
- removed the last browser `alert()` usage from Monthly Summary
- source audit confirms zero browser `alert()` calls across all frontend pages

### Phase 18–20 verification notes
- no backend files changed
- `frontend/src/index.css` is unchanged, including all table styling
- existing hidden routes remain registered in `App.jsx`
- hidden routes remain absent from the primary sidebar
- local `npm run lint` and `npm run build` are required before accessibility/performance work


---

## Device workflow restoration and connection-test fix

Branch: `fix/device-workflow-and-connection-test`

Reason:
- the Phase 17 master-detail Devices layout made routine operations harder to discover
- user preference is the earlier direct device-card workflow where operational actions are visible immediately
- a connected terminal could show `Online / Real-time` while `Test` failed because saved-device testing opened a second independent ZKTeco socket while the Connection Manager already owned the live realtime socket

Changes:
- restored the familiar pre-Phase-17 Devices page presentation
- direct device-card controls are visible again: Connect, Pull Logs, Re-sync, Disconnect, Test, Manage Users, Edit, Delete
- restored the earlier Device Overview and Device Users presentation while retaining all current device-user backend functionality
- saved-device connection testing now checks the managed Connection Manager session first
- when the device is already online, Test returns the healthy managed-session result and does not open a competing second ZKTeco connection
- when the device is offline, Test still performs the real fresh handshake
- editing an already-online device with unchanged IP/port also uses the saved-device managed test; changed connection details still use the unsaved fresh handshake
- added regression tests for managed connection reuse
- no attendance schema or attendance business logic changed

Preferred UX rule:
- keep core biometric operations directly discoverable on each device card; do not hide Pull Logs or connection controls behind a secondary Manage workspace without explicit approval.


### Follow-up — realtime socket command isolation
- real K40 Pro testing exposed a second device stability bug after startup: realtime streaming was active on the persistent ZKTeco socket while Overview/reconciliation sent ordinary commands through that same socket
- observed failures included malformed attendance-size replies, `TIMEOUT_IN_RECEIVING_RESPONSE_AFTER_REQUESTING_DATA`, and an upstream `zkteco-js` crash on `reply.subarray(...)` after a null reply
- root cause is packet/reply contention between realtime event traffic and ordinary command/response traffic on the same TCP session
- direct ZKTeco adapter now reserves the persistent connector for realtime streaming
- device info, attendance-size reads, device-user reads/writes/deletes, restart/clear commands, and explicit log pulls use dedicated short-lived command connections
- all short-lived command connections are serialized per adapter/device so Overview, reconciliation, auto-sync, and user actions cannot overlap command sessions
- saved-device Test still reuses the already-healthy managed connection; offline Test performs a fresh handshake
- regression tests verify dedicated device-info command sessions, per-device command serialization, and managed Test reuse
- this change does not modify attendance schema, employee mapping semantics, or stored biometric data


---

## Records and Devices unified workspace refinement

Branch: `ux/records-devices-unified-workspace`
Base: `fix/device-workflow-and-connection-test`

### Records
- reduced the fragmented top-of-page layout to one `Records workspace`
- punch-record / employee / check-in / check-out counts are now one summary strip instead of four separate cards
- view selection, period/date controls, department/employee filters, refresh, export, and related analysis links now live inside the same workspace
- contextual bulk-selection actions remain separate only while records are selected
- existing Day Summary, Punch Records, and Employee Summary behavior remains unchanged
- existing `attendance-records-table` markup and global table styles were not changed
- attendance APIs, correction flows, bulk operations, and export API remain unchanged

### Devices
- fixed the structural layout problem where Overview / Users content had been rendered inside `PageHeader.actions`
- page header is now independent and aligned normally
- Devices now uses one two-column management workspace:
  - left: device selector/status list
  - right: selected device command bar and content
- direct selected-device actions remain visible: Connect/Disconnect, Pull/Re-sync Logs, Test, Manage Users, Edit, Delete
- Overview, Users & Mappings, and Activity are aligned tabs inside the selected-device workspace
- Pull Logs automatically opens Activity so sync results are immediately visible
- Activity scopes realtime scans to the selected device and contains pulled-log summaries/details in the same workspace
- switching devices clears only temporary pulled-log/filter state; stored attendance/device data is untouched
- DeviceOverviewPanel and DeviceUsersPanel support embedded presentation without duplicating outer cards
- no backend/device protocol code was changed; the K40 realtime/command-session fixes from the base branch are preserved

### Verification
- source-level API call comparison passed for Records, Devices, Device Overview, and Device Users
- realtime Socket.IO listeners/cleanup remain present
- no backend files changed
- `frontend/src/index.css` was not changed
- local frontend lint/build is still required before continuing


---

## UX execution — phases 21–22

Implementation branch: `ux/accessibility-performance`
Base branch: `ux/records-devices-unified-workspace`

### Phase 21 — accessibility hardening
- added a keyboard-visible Skip to main content link
- added a stable `#main-content` focus target
- preserved existing modal focus trap, focus restoration, form-label associations, and reduced-motion support
- closed mobile sidebar is removed from the accessibility/focus tree using responsive `aria-hidden` + `inert`; desktop sidebar remains fully interactive
- added accessible names to Records select-all, per-record selection, and editing-state checkboxes
- wrapping-label checkboxes in Bulk Mark and Holidays were audited and already had accessible names through their labels
- no table styling or attendance behavior changed

### Phase 22 — responsive/performance code splitting
- converted all 10 page routes to `React.lazy`
- application shell remains eager so Sidebar/Topbar appear without waiting for a page bundle
- lazy page loading is handled inside DashboardLayout with a shared accessible LoadingScreen fallback
- route count and route paths remain unchanged
- this isolates heavy page dependencies such as Recharts from the initial application bundle
- no bundle warning threshold was increased or hidden; local production build will determine whether an additional chart-specific split is required

### Phase 21–22 verification notes
- all 10 page imports are lazy
- no eager `./pages/*` imports remain in App.jsx
- all 10 existing routes remain registered
- no backend files changed
- `frontend/src/index.css` is unchanged
- local `npm run lint` and `npm run build` are required before proceeding to security/dependency hardening


---

## Final implementation phase — security baseline + authentication

Implementation branch: `security/auth-baseline`
Base branch: `ux/accessibility-performance`

### Scope
This is intentionally the final planned implementation phase for now.

Included:
- real user login/logout/session handling
- password hashing
- authenticated HTTP API
- authenticated browser Socket.IO
- baseline HTTP/browser security controls
- first-user bootstrap and emergency password reset
- frontend login/session UX
- regression tests

Explicitly not included:
- RBAC
- Admin/HR/Viewer roles
- permission matrices
- dependency/audit cleanup beyond this auth implementation

### Backend authentication model
- `auth_users` and `auth_sessions` are created in the existing sql.js database
- usernames are normalized to lowercase
- passwords are hashed with Node.js `crypto.scrypt`
- minimum bootstrap/reset password length is 12 characters
- login uses timing-safe hash comparison and performs scrypt work for unknown users to reduce username timing leakage
- sessions use random 32-byte opaque tokens
- only SHA-256 token hashes are persisted in `auth_sessions`
- raw session token exists only in an HttpOnly browser cookie
- cookie uses `SameSite=Lax`
- cookie is `Secure` by default when `NODE_ENV=production`
- default session lifetime is 12 hours and configurable from 1–168 hours
- expired sessions are rejected by HTTP and Socket.IO
- authenticated API responses use `Cache-Control: no-store`
- login failures are throttled per client address
- mutating browser requests require the configured trusted frontend Origin
- baseline security headers are applied
- production HSTS is enabled
- when the built frontend is served by Node, a restrictive CSP is applied

### Route protection
Public:
- `GET /api/health`
- `POST /api/auth/login`
- `POST /api/auth/logout` (safe clear/revoke path)
- `GET /api/auth/me` performs its own session authentication

Protected by the global API auth gate:
- departments
- employees
- attendance
- holidays
- leave
- devices
- reports
- settings
- device mappings

No existing business route/controller contract was rewritten for auth.

### Socket.IO
- browser Socket.IO handshakes require the same session cookie
- authenticated user/session metadata is attached to `socket.data`
- server disconnects the browser socket at session expiry
- frontend clears local auth state on authenticated socket rejection/server expiry
- the office device bridge is unchanged and remains separately authenticated with `BRIDGE_TOKEN`

### Frontend auth flow
- `AuthProvider` checks `GET /api/auth/me` before protected app initialization
- Settings/date-system loading begins only after a valid user session exists
- Socket.IO connects only after auth succeeds
- unauthenticated users see the Login screen
- 401 responses from protected APIs clear local auth state and return to login
- local session-expiry timer mirrors the server expiry timestamp
- Topbar exposes Sign out
- no session token is stored in localStorage/sessionStorage/JavaScript state

### First user bootstrap
For a database with no auth user:

```env
AUTH_ADMIN_USERNAME=admin
AUTH_ADMIN_PASSWORD=<strong-password-with-at-least-12-characters>
```

Startup fails closed if the first auth user does not exist and `AUTH_ADMIN_PASSWORD` is missing.

After the first successful authenticated startup, remove `AUTH_ADMIN_PASSWORD` from persistent environment configuration. Existing user password hashes remain in the AMS database and are not overwritten on restart.

### Password reset
Emergency CLI reset:

```powershell
cd E:\AMS\backend
$env:AUTH_RESET_USERNAME="admin"
$env:AUTH_RESET_PASSWORD="<new-strong-password>"
npm run auth:reset-password
Remove-Item Env:AUTH_RESET_PASSWORD
Remove-Item Env:AUTH_RESET_USERNAME
```

The backend must be stopped before running the reset command because the current sql.js persistence model writes the full database image. Reset revokes stored sessions.

### Production requirements
- use HTTPS
- set `NODE_ENV=production`
- set `FRONTEND_URL` to the exact AMS frontend origin
- use `TRUST_PROXY=1` only when running behind the intended trusted single reverse proxy
- production cookies become Secure automatically
- keep browser frontend/API on the intended trusted origin
- do not expose ZKTeco port 4370 publicly
- bridge mode continues to require a strong `BRIDGE_TOKEN`

### Verification performed in source review
- all new CommonJS backend files parse successfully
- health/auth routes are mounted before the global auth gate
- every existing business route is mounted after the global auth gate
- Socket.IO authentication middleware is installed
- auth session expiry is enforced server-side and frontend-side
- password/session implementation contains no plaintext password/session-token database column
- no RBAC logic was added
- existing attendance business controllers/services were not changed
- K40/ZKTeco connector, Connection Manager, diagnostics, and sync service were not changed
- runtime `.db` files were not changed
- dependency lockfiles were not changed
- frontend global CSS/table styling was not changed

### Local verification still required
Before running the app for the first time on this branch:
1. back up `backend/data/ams.db`
2. add the first-user auth environment values to `backend/.env`
3. run backend tests
4. run frontend lint/build
5. start the app
6. verify unauthenticated API returns 401
7. sign in
8. verify normal pages and Socket.IO
9. verify Devices/K40 flows
10. sign out and confirm protected access is removed


---

## Post-merge full-system audit

Audit branch: `docs/post-merge-full-system-audit`  
Audited master merge: `08478f5821d9b9b2b1c8f0865d2ac715fae9f689`

The merged application was audited end-to-end without applying fixes. The durable finding register and phased remediation plan are in:

- `docs/FULL_SYSTEM_AUDIT.md`

Highest-priority findings:

1. employee hard delete can cascade-delete historical attendance
2. unmatched biometric punches are discarded instead of durably staged
3. sql.js full-file persistence is not crash-atomic and the runtime DB remains tracked in Git
4. Devices Pull Logs response contract does not match the frontend consumer
5. `attendance:new` uses incompatible payload shapes for manual vs device events
6. device ingestion lacks DB-level idempotency and can race between realtime/poll paths
7. Disconnect does not stop auto-sync; auto-sync preference is not persisted
8. bridge mode lacks the direct-mode K40 command-session isolation
9. 10-second fallback polling repeatedly pulls full terminal history
10. employee nullable fields, including device enroll ID, cannot reliably be cleared
11. Dashboard stats and future-hire eligibility can disagree with canonical attendance summaries
12. recurring holidays are stored but not actually applied as recurring
13. missing hire date can suppress automatic absence generation
14. authenticated username/session is not recorded in attendance mutation audits
15. master GitHub Actions run `37640012674` is red, but both jobs failed before any steps ran, consistent with runner/infrastructure failure rather than application tests

Planned remediation phases from the audit:

- Phase A — Data preservation and IoT evidence
- Phase B — IoT contract and realtime correctness
- Phase C — Device lifecycle and K40/bridge reliability
- Phase D — Employee and attendance-domain consistency
- Phase E — Holiday, leave, and report consistency
- Phase F — Scale, observability, and release confidence

No production code, database data, dependency versions, or Git history were changed during the audit.


---

## Phase A — Data preservation and IoT evidence

Implementation branch: `fix/phase-a-data-preservation-iot-evidence`  
Base: merged `master` at `08478f5821d9b9b2b1c8f0865d2ac715fae9f689`

### Scope
This phase addresses the highest-risk audit findings before any broader correctness work:

- AUD-001 employee hard delete/history loss
- AUD-002 unmatched IoT punch loss
- AUD-003 sql.js crash-safety risk
- AUD-004 tracked runtime database — local cleanup still pending
- AUD-007 device-ingest idempotency foundation

No RBAC, UI redesign, device lifecycle redesign, bridge refactor, or unrelated dependency cleanup is included.

### Implemented
- employee DELETE now archives the employee instead of deleting the employee row
- archived employees are hidden from the normal employee directory
- physical biometric cleanup still happens before archival
- historical attendance/leave/correction foreign-key references remain intact because the employee row is preserved
- archived/inactive employees are excluded from normal device punch mapping
- added `raw_device_events` durable staging with statuses:
  - pending
  - imported
  - duplicate
  - unmatched
  - unknown_state
  - error
- every device event is staged before employee mapping or duplicate suppression
- repeated full-history pulls update `seen_count` instead of creating repeated raw-event rows
- unmatched events remain retryable when mappings are fixed later
- unknown device states are quarantined rather than entering organized attendance
- terminal record UID is retained when the ZKTeco library supplies it
- device attendance rows now have a nullable `ingest_key` with a partial UNIQUE index
- concurrent/repeated ingest of the same physical event is therefore DB-idempotent
- sql.js persistence now writes a fully fsynced temporary image before replacing the live DB
- the previous complete DB image is retained as `.bak` for startup recovery
- `AMS_DB_PATH` can point tests at an isolated temporary DB
- device ingest batches explicitly flush staged/imported evidence after processing
- `*.db.tmp` and `*.db.bak` are ignored

### Runtime DB / Git safety
`backend/data/ams.db` is still tracked in Git on this branch on purpose. It must not be removed remotely before the local runtime DB is backed up.

After verification, remove it from the index locally with `git rm --cached backend/data/ams.db`; this preserves the working file because the path is already ignored. Do not rewrite Git history without separate explicit approval.

### Verification added
`backend/test/dataPreservation.test.js` uses isolated temporary databases and covers:

- employee archive preserves historical attendance
- archived employee disappears from the normal directory
- repeated raw-device staging produces one durable event with incremented seen count
- sql.js recovery can reopen the prior complete DB image after loss of the current image

### Verification status
Source review completed. GitHub CI does not run automatically for `fix/**` branches, so local verification is required before this phase is considered complete.

### Residual risk
The crash-recovery changes reduce sql.js data-loss risk but do not remove the architectural cost of full in-memory DB export. A future native SQLite migration remains preferable, but is intentionally deferred to avoid mixing a database-engine migration into this preservation phase.

### Next after Phase A verification
1. safely untrack the runtime DB locally
2. commit the index-only DB removal on this phase branch
3. re-run backend tests and frontend lint/build
4. perform a real K40 smoke test for matched and deliberately-unmatched punches
5. only then continue to Phase B — IoT contract and realtime correctness


---

## Phase B — IoT contract and realtime correctness

Implementation branch: `fix/phase-b-iot-contract-realtime`  
Base: `fix/phase-a-data-preservation-iot-evidence`

### Targeted audit findings
- AUD-005 Pull Logs response contract
- AUD-006 realtime `attendance:new` payload mismatch
- AUD-008 duplicate suppression semantics
- AUD-009 unknown ZKTeco state fallback
- AUD-017 global enroll-ID fallback risk
- AUD-029 misleading device provenance
- AUD-032 insufficient sync diagnostics
- relevant AUD-036 regression coverage

### Implemented
- manual and device attendance now use one canonical realtime attendance DTO
- `record.id` in `attendance:new` consistently means attendance-record ID
- Pull Logs now returns the top-level contract already consumed by the frontend:
  - `records`
  - `summary`
  - `employeeSummary`
  - `sync`
- compatibility `result` alias remains temporarily for older callers
- explicit pulls and background polling use the same ingest processor
- sync diagnostics now distinguish:
  - fetched
  - imported
  - duplicate/skipped
  - unmatched
  - unknown_state
  - errors
- Devices surfaces unmatched, unknown-state, and failed-import diagnostics
- polling/realtime connection failures emit UI-visible device status errors
- `duplicate_punch_interval_minutes = 0` now means no near-duplicate suppression; exact/idempotent duplicate protection remains
- non-zero duplicate interval is honored by device ingestion
- unknown ZKTeco states no longer default to check-in
- unknown states are retained in raw evidence and quarantined
- device ingestion now requires device-specific `device_user_mapping`; the unsafe global enroll-ID fallback was removed
- attendance provenance now stores explicit:
  - device_id
  - device_ip
  - device_model
  - device_serial when available
- exports label model/serial/device ID separately instead of presenting an AMS device ID as a hardware model
- realtime, polling, and Pull Logs all retain the Phase A raw-event staging/idempotency guarantees

### Regression coverage added
`backend/test/deviceIngestContracts.test.js` covers:
- duplicate interval disabled/enabled semantics
- canonical realtime DTO shape
- global employee enroll ID without a device mapping remains unmatched
- adding the device mapping reconciles the already-staged punch
- replay of the same event remains idempotent

### Verification status
Source review completed. Automated/local test execution is intentionally deferred until the user regains a convenient test window. Real K40 hardware verification is deferred because the device is currently unavailable.

### UX impact
No redesign. Existing Devices workspace is preserved. Pull Logs now shows truthful sync diagnostics instead of appearing empty after a successful backend import.

### Next
Phase C — device lifecycle and K40/bridge reliability.


---

## Phase C — Device lifecycle and K40/bridge reliability

Implementation branch: `fix/phase-c-device-lifecycle-bridge-reliability`  
Base: `fix/phase-b-iot-contract-realtime`

### Targeted audit findings
- AUD-010 aggressive full-history polling
- AUD-011 Disconnect reconnecting itself
- AUD-012 non-persisted auto-sync preference
- AUD-013 stale connector after IP/port edit
- AUD-014 bridge command/realtime isolation gap
- AUD-015 second-session K40 risk
- AUD-016 device settings mismatch
- relevant AUD-036 regression coverage

### Implemented
- added persistent `device_configs.auto_sync_enabled`
- Connect persists auto-sync enabled; Disconnect persists it disabled
- startup auto-connects only active devices whose persisted auto-sync preference is enabled
- disabling auto-sync survives restart
- Disconnect stops realtime/background sync before closing the managed connector
- changing device IP/port performs a controlled stop/disconnect, updates configuration, then reconnects/restarts managed sync when appropriate
- deactivating a device also disables persisted auto-sync
- recovery polling default changed from 10 seconds to 300 seconds with a 60-second minimum
- realtime is the primary ingest path; healthy realtime no longer opens a second full-history recovery session on every timer tick
- recovery full-history pull occurs only when realtime is unavailable/not established
- explicit Pull Logs temporarily suspends the managed realtime connection, performs the command pull as the only terminal session, then restores managed realtime when configured
- Connection Manager now uses the real Settings values for connection timeout and retry attempts
- reconnect attempts are bounded by `device_retry_attempts`
- direct adapter accepts the manager-provided timeout/attempt policy instead of running its own nested retry loop
- removed the duplicate/unwired `auto_sync_interval_minutes` control from Settings metadata
- bridge heartbeat now checks bridge-managed connection state without issuing a normal ZKTeco command through the realtime socket
- bridge metadata, user management, log pulls, clear-log, and other commands temporarily take exclusive ownership of the terminal and restore persistent realtime afterward
- bridge device info derives attendance count from `getInfo()` capacity metadata rather than the K40-fragile `getAttendanceSize()`
- bridge restart intentionally does not restore the old session; Connection Manager is expected to establish a fresh session

### Regression coverage added
`backend/test/deviceLifecycle.test.js` covers:
- persisted auto-sync enable/disable state
- disabled auto-sync cannot start a background sync loop
- manager-provided connection timeout/single-attempt policy reaches the direct adapter

Existing direct-mode command-isolation tests remain in `backend/test/deviceInfo.test.js`.

### Hardware verification deferred
Real K40 checks remain required later for:
- Connect → realtime
- explicit Pull Logs while realtime is active
- recovery after temporary terminal/network outage
- Disconnect remaining disconnected
- IP/port edit followed by reconnect
- bridge-mode metadata/users/Pull Logs during realtime
- restart/clear-log behavior

No claim of hardware success is made without those tests.

### UX impact
The existing Devices workspace is preserved. User intent is now stable: Connect opts the device into managed syncing; Disconnect opts it out until explicitly connected again.

### Next
Phase D — employee and attendance-domain consistency.


---

## Phase D — Employee and attendance-domain consistency

Implementation branch: `fix/phase-d-attendance-domain-consistency`  
Base: `fix/phase-c-device-lifecycle-bridge-reliability`

### Targeted audit findings
- AUD-018 nullable employee fields cannot be cleared
- AUD-019 Dashboard stats disagree with canonical attendance
- AUD-020 future-hire eligibility
- AUD-021 inconsistent attendance mutation validation
- AUD-022 visible settings without enforced semantics
- AUD-023 raw/report eligibility mismatch
- AUD-024 attendance audit actor missing
- relevant AUD-036 regression coverage

### Implemented
- employee updates now use explicit assignment semantics instead of `COALESCE`
- nullable employee fields can be intentionally cleared, including device enroll/device ID, department, contact fields, hire date, and shift overrides
- numeric shift overrides treat blank/null as a real clear operation
- introduced canonical `effectiveJoinDate()`: hire date when present, otherwise employee creation date
- daily summary eligibility no longer lets an earlier row-creation date override a future hire date
- Dashboard present/absent/late/on-time counts now derive from the same canonical day summary used by Records
- no-punch holidays/weekends are represented as `holiday`/`weekend`, not accidental `present`
- manual attendance create/update and day-status corrections use strict centralized contracts
- malformed/impossible dates, invalid check types, and unknown day statuses are rejected before repository writes
- attendance repository no longer silently converts an invalid check type into check-in
- attendance notes can be intentionally cleared
- unsupported attendance-policy controls are hidden from Settings rather than pretending to enforce them:
  - allow future attendance
  - attendance cutoff
  - rounding rule
  - require check-out
  - auto-approve overtime
  - enable grace-period toggle
  - max early check-in
  - minimum check-in interval
- policy is now explicit:
  - raw Punch Records are stored evidence and remain visible even if a hire date later changes
  - organized summaries/reports apply the effective join date
- immutable attendance update/delete audits now store authenticated:
  - actor user ID
  - username
  - session ID

### Regression coverage added
`backend/test/attendanceDomainConsistency.test.js` covers:
- strict create/update attendance validation
- invalid day-status rejection
- effective join-date behavior
- nullable employee field clearing
- future-hire exclusion despite earlier row creation
- authenticated actor persistence in attendance audit rows

### Verification status
Source review completed. Local automated execution remains deferred to the final consolidated verification pass.

### Next
Phase E — holiday, leave, sandwich, and export consistency.


---

## Phase E — Holiday, leave, sandwich, and report consistency

Implementation branch: `fix/phase-e-calendar-leave-report-consistency`  
Base: `fix/phase-d-attendance-domain-consistency`

### Targeted audit findings
- AUD-025 recurring holidays do not recur
- AUD-026 same-date holiday ambiguity/count distortion
- AUD-027 missing hire date suppresses automatic absence generation
- AUD-028 non-atomic auto-leave rebuild
- AUD-031 export next-day-midnight boundary
- relevant AUD-036 regression coverage

### Implemented
- introduced one canonical holiday-calendar resolver
- recurring holidays apply by month/day in later years across:
  - daily attendance
  - monthly/period summaries
  - sandwich/absence calculation
  - sandwich preview
- period holiday counts use distinct calendar dates
- same-date policy is explicit:
  - multiple differently named holidays on one date are supported
  - the date counts once for attendance/calendar calculations
  - exact duplicate name+date definitions are rejected
- holiday create/update/delete resyncs recurring occurrences around the organization’s current year
- fixed holiday-triggered sandwich resync argument ordering
- sandwich/absence calculations use organization timezone for “today”
- missing hire date now explicitly falls back to employee creation date
- `toDateKey(null)` now stays null instead of becoming the string `"null"`
- derived absence/sandwich replacement is one transaction with rollback
- rebuild now reinserts the complete calculated materialized set, fixing a hidden bug where unchanged generated rows could disappear after delete/rebuild
- auto-generated derived rows are stored as approved unpaid materialization rather than pending requests
- attendance export ranges use half-open boundaries:
  - start inclusive
  - next-day midnight exclusive
- a punch exactly at midnight is therefore assigned only to the new day

### Regression coverage added
`backend/test/calendarLeaveConsistency.test.js` covers:
- half-open single-date export bounds
- null date normalization
- recurring holiday expansion
- distinct-date counting with multiple named holidays
- transactional rollback of derived-leave replacement
- missing-hire-date absence generation from creation date

### Verification status
Source review completed. Consolidated automated execution remains deferred until the final verification window.

### Next
Phase F — scale, durability, observability, authentication throttling, runtime/CI, and integration confidence.


---

## Phase F — Scale, durability, runtime, CI, and release confidence

Implementation branch: `fix/phase-f-scale-release-confidence`  
Base: `fix/phase-e-calendar-leave-report-consistency`

### Targeted audit findings
- AUD-030 unbounded list/report payloads
- AUD-033 process-memory-only login throttling
- AUD-034 unpinned Node runtime
- AUD-035 red CI / runner infrastructure
- AUD-036 missing high-risk integration coverage

### Implemented — scale bounds
- added shared pagination helpers
- public Employees API is paginated with:
  - page
  - page_size
  - total
  - total_pages
  - previous/next flags
- Employees UI uses 50-row pages, preserves global directory KPIs, and resets to page 1 when filters change
- public raw Attendance API is paginated with total/check-in/check-out/employee counts
- Records raw-punch UI uses 250-row pages and displays totals from the backend instead of page-local counts
- Records employee/matrix browser analysis is bounded to 5,000 punches; larger result sets show an explicit warning and direct users to reports/exports
- Attendance employee metadata fetch is bounded to 5,000 employees
- explicit Pull Logs still processes every fetched terminal event for ingestion/idempotency, but the browser response is capped to the latest 2,000 records by default
- Pull Logs response now includes total/truncated/limit metadata and the Devices UI tells the user when a large device history is truncated for display
- report/monthly/export ranges are limited to 366 days by default (configurable through `REPORT_MAX_RANGE_DAYS`, bounded 31–3660)
- report/export punch volume is limited to 100,000 rows by default (configurable through `REPORT_MAX_ROWS`, bounded 1,000–1,000,000)
- oversized reports fail clearly instead of attempting an unbounded in-memory Excel/CSV build

### Implemented — persistence durability
The Phase A atomic temp/backup file protocol remains in place.

Phase F strengthens it further:
- every mutation outside a transaction is exported to disk immediately
- transaction writes remain in memory until COMMIT
- COMMIT persists the complete committed database image atomically
- ROLLBACK persists the rolled-back state if the wrapper is dirty
- the 3-second autosave remains only a safety net
- this materially narrows the crash-loss window without changing database technology during the remediation cycle

### Implemented — authentication throttle durability
- login throttle state moved from an in-process `Map` into `auth_login_attempts`
- failed-attempt/blocked-until state survives backend restart
- successful authentication clears the persisted client throttle
- stale attempts are periodically cleaned during login
- this is durable for the current single-backend-instance deployment
- multi-instance deployment is still out of scope because the current sql.js database itself is not a safe shared multi-writer store; a shared limiter/WAF or database migration is required before horizontal backend scaling

### Implemented — runtime standardization
Supported runtime contract:
- Node.js `>=22.12.0 <23`
- `.nvmrc` = `22.12.0`
- root/backend/frontend `package.json` engines aligned
- root/backend/frontend lockfile root metadata aligned
- GitHub Actions uses Node `22.12.0`
- README documents the same requirement

Reason:
- Vite 8 on this repository requires Node 22.12+ on the Node 22 line
- backend/device testing and frontend tooling should use one production major

### Implemented — CI workflow coverage
`.github/workflows/ci.yml` now runs on:
- master
- feature/**
- fix/**
- security/**
- ux/**
- pull requests to master
- manual workflow dispatch

Backend and frontend jobs have 15-minute job timeouts and use the pinned Node runtime.

### AUD-035 current status — external runner infrastructure remains unresolved
The new Phase F pushes successfully trigger AMS CI, proving the workflow branch filters are fixed.

However, inspected Phase F runs still fail before executing any step:
- backend: `steps: []`
- frontend: `steps: []`
- `runner_id: 0`
- `runner_name: ""`

This is the same runner/account/infrastructure class of failure found during the audit, not an application test failure. No application-code workaround is appropriate.

Action required later in GitHub:
- inspect Actions availability/billing/runner policy for the organization/repository
- rerun AMS CI after runner execution is restored
- require a green run on the exact merge/deployment commit

### Regression/integration coverage added in Phase F
`backend/test/phaseFReleaseConfidence.test.js` covers:
- pagination bounds/metadata
- report date-range bounds
- committed sql.js data visible on disk before process shutdown
- persisted login-throttle state across separate backend processes

`backend/test/authIntegration.test.js` starts the real AMS server against a temporary database and covers:
- health/startup
- bootstrap admin
- login
- authenticated protected API
- authenticated Socket.IO namespace handshake
- logout
- protected API rejection after logout
- Socket.IO rejection with the revoked session

Earlier remediation phases already added coverage for:
- employee history preservation
- raw IoT staging/idempotency
- device-scoped mapping reconciliation
- canonical realtime DTO
- lifecycle persistence
- nullable employee clearing
- strict attendance mutation contracts
- authenticated audit actor
- recurring holidays
- transactional derived-leave rebuild
- missing-hire-date behavior
- export midnight boundary

### Deployment smoke runbook
Added:
- `docs/DEPLOYMENT_SMOKE_TEST.md`

It contains:
- Node/runtime check
- database backup command
- backend test commands
- frontend lint/build commands
- auth/session smoke cases
- employee history preservation case
- attendance-domain cases
- holiday/leave/report cases
- pagination/scale cases
- real K40 direct-mode checks
- bridge-mode checks
- production deployment gate

### Verification status
Source-level consistency review completed.

Not claimed as verified:
- local backend test suite has not been run by the user on this full remediation chain
- frontend lint/build has not been run by the user on this full remediation chain
- GitHub CI cannot currently execute jobs because runner assignment is failing before step 1
- real K40 hardware verification remains deferred because hardware is unavailable

### Exact local verification commands when ready

```powershell
cd E:\AMS
node --version
git status
git branch --show-current

cd E:\AMS\backend
npm ci
npm test

cd E:\AMS\frontend
npm ci
npm run lint
npm run build

cd E:\AMS
npm run verify
```

Expected runtime:
- Node `v22.12.0` or another supported Node 22.x version >= 22.12.0

Then follow:
- `docs/DEPLOYMENT_SMOKE_TEST.md`

### Real K40 verification deferred
Required later:
- Connect -> realtime
- real biometric punch -> exactly one attendance row
- Pull Logs during realtime -> no duplicate/crash
- outage -> recovery
- Disconnect remains disconnected
- restart respects persisted lifecycle state
- endpoint edit reconnect
- bridge command isolation if bridge mode is used

### Branch chain
The remediation branches are intentionally cumulative:

1. `fix/phase-a-data-preservation-iot-evidence`
2. `fix/phase-b-iot-contract-realtime`
3. `fix/phase-c-device-lifecycle-bridge-reliability`
4. `fix/phase-d-attendance-domain-consistency`
5. `fix/phase-e-calendar-leave-report-consistency`
6. `fix/phase-f-scale-release-confidence`

Phase F contains all earlier remediation commits because every phase was based on the previous phase.

### Merge policy
Do not merge yet.

After local software verification and later K40 verification:
- review the phase diffs in order
- either merge the sequential phase PRs, or merge the final cumulative Phase F branch after confirming its ancestry/diff
- rerun CI on the exact candidate commit once GitHub runner execution is restored
- do not deploy until CI/software smoke tests are green and the K40-specific section has been completed

### Current remediation conclusion
Application-code remediation for audit findings A-F is implemented on the cumulative branch.

The remaining blockers are verification/operations, not another planned product phase:
1. run local backend tests
2. run frontend lint/build
3. restore GitHub Actions runner execution and obtain a green run
4. perform the deferred real-K40 smoke tests
5. only then merge/deploy


### Phase F follow-up — runtime database tracking corrected
A final branch verification found that `.gitignore` correctly ignored `backend/data/` and `*.db`, but the previously committed `backend/data/ams.db` blob was still present in Git history/current branch tracking.

Corrected on Phase F:
- removed `backend/data/ams.db` from the branch index/tree
- retained ignore rules for `backend/data/`, `*.db`, `*.db.tmp`, `*.db.bak`, `*.db-shm`, and `*.db-wal`
- backend database initialization already creates the data directory recursively when missing

Local migration requirement:
- back up the modified local database outside the repository before switching from `security/auth-baseline`
- restore the old tracked copy on the old branch only to allow a clean checkout
- switch to Phase F
- copy the backed-up live database back to `backend/data/ams.db`; it will then remain ignored/untracked


## AMS Bridge Desktop — development branch

Branch: `feature/ams-bridge-desktop-design`

This work is intentionally isolated from the Phase A-F deployment branch.

Implemented development slice:
- reusable `BridgeRuntime` extracted from the existing CLI bridge
- CLI bridge retained as a fallback and moved onto the shared runtime
- Electron Windows companion scaffold under `bridge-desktop/`
- protected bridge-key persistence through Electron `safeStorage`
- tray/minimize behavior and start-with-Windows option
- connect/reconnect/disconnect status controls
- local non-destructive K40 diagnostic
- secret-redacted desktop logs
- protocol hello metadata (protocol/app version, machine name, platform)
- authenticated `GET /api/devices/bridge/status`
- bridge-mode-only status banner on the Devices page
- bridge runtime and bridge-hub metadata tests

Verification state:
- source changes are committed on the feature branch
- backend + frontend + desktop checks have NOT yet been executed locally for this branch
- Windows installer has NOT yet been produced
- real K40 validation remains deferred until hardware is available
- do not merge this feature branch into the Phase F release branch until the new tests and desktop build pass


## Bridge MVP + cPanel release checkpoint

Branch: `feature/bridge-mvp-cpanel-ready`

This branch continues from the Attendance Records UI refresh and keeps the earlier Bridge work intact.

Implemented:
- simplified AMS Bridge desktop UX with four navigation destinations: Home, Device Test, Logs, Settings
- Home contains only bridge connection state, configured AMS server, last activity, and connect/reconnect/disconnect actions
- first launch opens Settings only when configuration is missing; configured installs open Home
- focused desktop window size and existing tray/start-with-Windows behavior retained
- cPanel startup wrapper at `backend/app.js`
- production environment template at `backend/.env.production.example`
- one-command cPanel release builder at `scripts/build-cpanel-release.ps1`
- root commands `npm run bridge:check`, `npm run bridge:installer`, and `npm run release:cpanel`
- release ZIP excludes databases, secrets, node_modules, and Git metadata
- Bridge installer is automatically bundled into `frontend/dist/downloads/` when present
- Devices page only shows the Bridge download action when the installer is actually bundled
- cPanel deployment runbook updated to the current desktop-bridge workflow

Verification still required locally:
- backend test suite after the recent auth/startup/bridge changes
- frontend lint/build
- Bridge desktop check and manual UI launch
- Windows installer build/install/uninstall test
- cPanel release ZIP generation
- real K40 validation remains deferred until hardware is available


## Current integration branch — device detail UX + release workflow

Branch: `ux/device-detail-route`

This is currently the most complete integration branch. It contains the earlier audit remediation, Bridge desktop work, cPanel release tooling, Attendance Records UI refresh, and the latest device/export UX changes.

Latest UX changes:
- `/devices` is now a clean device-selection page instead of a split list/workspace layout
- selecting a device navigates to `/devices/:deviceId`
- the dedicated device route retains Connect/Disconnect, Pull Logs, Test, Overview, Users & mappings, Activity, Edit, and Delete
- Attendance Records uses one `Export` menu instead of separate Excel and CSV buttons
- Excel remains the recommended human/reporting format; CSV remains available for integrations/imports

Latest release workflow:
- `npm run release:cpanel` now performs the full release path, including the Windows AMS Bridge installer
- `npm run release:cpanel:web-only` creates a hosted-AMS ZIP without rebuilding the Bridge installer
- the release builder installs missing backend/frontend/Bridge dependencies when needed
- generated cPanel releases continue to exclude databases, secrets, node_modules, and Git metadata
- when present, `AMS-Bridge-Setup.exe` is bundled into the hosted site under `/downloads/`

Verification required before merge/deployment:
- frontend lint/build after the device-route and Export-menu refactors
- backend test suite after recent auth/startup/bridge changes
- Bridge desktop `npm run check` and manual launch
- Windows Bridge installer build/install/uninstall
- full `npm run release:cpanel` ZIP generation
- real K40 hardware validation remains deferred until hardware is available


## Master consolidation and release gate

Merged to `master` through PR #2 at merge commit `e9472655965fa1cc4356b4e4fbec0d47a8609ba1`.

Current release posture:
- cumulative audit remediation, AMS Bridge desktop, cPanel packaging, Attendance Records refresh, dedicated device routes, and Export menu are now on `master`
- `npm run release:cpanel` runs backend/frontend verification, Bridge desktop checks, builds the Bridge installer, and produces the cPanel ZIP
- the packaged frontend path resolves correctly from `backend/src/server.js` to the sibling `frontend/dist` directory when `FRONTEND_DIST_PATH` is not explicitly set
- GitHub Actions still fails before runner assignment (`steps: []`, `runner_id: 0`); this is not test execution evidence

Remaining release verification:
- generate/commit `bridge-desktop/package-lock.json` from the local Windows checkout for reproducible Bridge installs
- run the full local verification and installer build on the merged `master`
- install/uninstall the generated Bridge installer on Windows
- generate and inspect the cPanel ZIP
- real K40 validation remains deferred until hardware is available

---

## Current checkpoint — 2026-10-11: Phase 11 Records trust and UI

**Goal:** Deliver a clear, truthful and responsive Records workspace before extending immutable attendance history or cross-installation transfer.

**Active implementation branch:** `feature/records-phase11-trust-ux`, forked from `feature/desktop-portless-foundation` at `9adcdeac712aa562ce41973e1cdb4e5d0c5ee027`. `master` and the unrelated local `deployment` file are untouched.

**Implemented (verification pending):**
- View-first Records card with wrapping tabs, a socket-connection indicator, view-specific responsive filters, accessible date labels and a preserved export menu.
- Visible Punch Details terminology and source labels (Device, Manual, Imported, Corrected, or Unknown). Underlying endpoint parameters and source values are unchanged.
- Removed browser-derived Late/On Time badges from individual punches; organized summary calculation remains backend-controlled.
- Aligned the legacy XLSX workbook sheet label to Punch Details without changing its data columns.
- Corrected the Last 3 Months preset and added focused Node tests covering month-end/leap-day behavior and provenance labels.
- Distinct Punch Details / Daily Summary loading errors with Retry, last successful result and timestamp, request-order protection, and explicit stale-filter notices.
- Disabled record edits/deletions and daily corrections when data is stale, failed, or loading. Raw data rows remain visible as **previous results**, never presented as current.

**Files changed:** `frontend/src/pages/Attendance.jsx`, `frontend/src/utils/recordsPresentation.js`, `frontend/test/recordsPresentation.test.mjs`, `frontend/package.json`, `backend/src/controllers/reportController.js`, and planning/status docs.

**Verification:** User worktree with portable Node **v22.23.3** passed frontend presentation tests **3/3**, oxlint **0 warnings/0 errors**, Vite production build (**1127 modules transformed**), backend tests **105/105**, and diff whitespace check with no errors. The earlier JSX Export expression is fixed in `8457c1c`. A follow-up review corrected the invalid-date-range refresh return in `a87067e`; a quick lint/build rerun after this edit is needed. UI viewport/manual error-injection verification and original worktree reconciliation remain pending. Npm audit warnings (frontend 2 high, backend 5 moderate/5 high/1 critical during installation on Node 24) require separate triage. No Node, browser, SQLite, Electron, or device runtime verification has run for these changes. CI must not be assumed green. User to run:
```powershell
cd E:\AMS
git fetch origin
git status --short --branch
# Switch branches only if all local changes are safely preserved.
git switch feature/records-phase11-trust-ux
node -v
npm.cmd --prefix frontend run test:records
npm.cmd --prefix frontend run lint
npm.cmd --prefix frontend run build
npm.cmd --prefix backend test
git diff --check feature/desktop-portless-foundation...HEAD
```
Expected: Node 22.12+ (under 23), 3 presentation tests passed, exit code 0 from lint/build/backend tests, and no whitespace errors.

**Manual acceptance matrix:** At approximately 390, 768, 1024, 1280 and 1440 CSS pixels, open Attendance Table, Punch Details and Daily Summary. Tabs/description must remain readable, filters and export menu accessible, and the page must have no horizontal overflow. Switch AD/BS, try Last 3 Months, department/employee filters, keyboard tab navigation, and verify XLSX/CSV downloads. Induce failures on each Records request after one successful load: preserve last good result, show retry/error, suppress destructive actions and recover cleanly. Change filters quickly to test latest-response-wins. Confirm socket reconnect indicator changes. Test desktop-development narrow-window UI without producing an EXE.

**Risks:** Static source-level review is not equivalent to a React production build or visual check. Third-party XLSX consumers relying on the former workbook sheet name `Raw Punch Log` need to adapt to `Punch Details` (no file columns changed). Existing `docs/PROJECT_STATE.md` historical audit entries may no longer describe the current authentication and desktop implementation.

**Next:** Complete Phase 11 UI/manual behavior verification and integrate overlapping original-worktree changes safely, then and only then begin Phase 12 immutable attendance change history. Phase 13 signed and insert-only transfer, Phase 14 GUI, and Phase 15 cross-installation/release hardening remain unstarted. Do not merge/deploy or build an installer before the agreed gates.


## 2026-10-11 — Phase 12 change history (isolated draft implementation)

- Base: Phase 11 feature branch; new branch: `feature/records-phase12-immutable-history`.
- Added immutable `attendance_change_events`, duplicate-safe legacy audit backfill, transactionally recorded operator changes and formatted-slot changes, authenticated bounded History endpoints, and a read-only History panel.
- Focused Phase 12 history regression passed **6/6** and frontend Records presentation regression passed **3/3** on portable Node v22.23.3. First full `verify:all` reached backend **109/111**: the two blockers were an isolated legacy actor-audit fixture that created only the pre-Phase-12 audit table, and the auth integration health waiter exhausting its ~15s startup budget under full-suite contention. The fixture now includes/asserts the immutable history row, and the auth test keeps a bounded 30s health wait with a 45s test timeout. Full rerun pending.
- Phase 11 `verify:all` had passed on Node v22.23.3 (backend 105, Desktop 25, Relay 9, frontend lint/build, Bridge build) before this branch was created.
- Original E:\\AMS working tree and temporary operator database are not modified; no production DB, transfer engine, or installer changes. Draft review and user-side Node 22 verification required before integration.


## Phase 12 operator verification, 2026-10-11

- Portable Node v22.23.3 in `E:\\AMS-phase12`, branch head `78f3c8a` at test run: backend **114/114**, frontend lint **0 issues**, Vite build **successful**, `verify:all` **passed** (Desktop 25/25; Relay 9/9; Bridge bundle successful).
- New Records visibility tests **3/3 passing**. Source reviewed but no production/operator database evidence gathered.
- Blockers before merge: browser AD/BS controls, Add Record/formatted actions, History UX, imported records read-only inspection, and original E:\\AMS worktree change reconciliation; keep PR #4 draft.

## 2026-10-11 — Phase 13.4/13.5 internal backend draft

Prior Phase 13 checkpoint green on Node 22 (127 backend tests, all frontend/Desktop/Relay/Bridge gates); additional internal insert-only Records transfer service, durable mandatory snapshot, independently readable rollback image, immutable provenance and failure-injection tests have since been committed. **These new tests are not yet run.** No exposed HTTP import route, trust-management route, or GUI. Exact source trust is not inferred from valid signatures. Source and destination local numeric IDs are never copied. Keep PR #5 draft, original AMS DB untouched, and complete cross-installation verification before any import rollout.


## 2026-10-11 — Phase 14 Records transfer UI and guarded routes (isolated draft)

- Previous Phase 13 backend suite **135/135** and `verify:all` passed on Node 22 (12 focused transfer tests, Desktop 25, Relay 9, frontend/Bridge builds); later Phase 14 changes are not yet verified.
- Branch: `feature/records-phase14-transfer-ui`, based on Phase 13; protected browser/Desktop backend controller endpoints for signed export, preview, explicit source trust and password-confirmed add-missing-only import.
- Existing Data Transfer destination now has Device data / AMS records tabs; export, AD/BS dates, employee filtering, separate file integrity and source-trust indicators, approval, import result and history.
- Added controller tests for authorization and source trust/actor attribution and explicit re-authentication; run before merge.
- No original AMS or Desktop data touched; no merge/deploy/installer produced. Visual acceptance and Node22 verification required.


## Phase 14 verification and Phase 15 safety slice — 2026-10-11

- User-run Phase 14 Node 22.23.3: 7/7 focused, **136/136 backend**, frontend lint/build, Desktop 25/25, Relay 9/9 and Bridge build all passed; `verify:all` green and Git whitespace check clean. No browser/Desktop manual transfer acceptance yet.
- Phase 15 branch `feature/records-phase15-hardening` adds required pre-import SQLite snapshot for Device Data transfers plus outcome/selection-aware import-history deduplication. Historical import rows remain untouched. New tests cover snapshot failure and repeated identical retries; these are **unverified** until next Node22 run.
- Async biometric device-log processing is not claimed to be fully transactional. Incident recovery must retain verified snapshots; no direct restore button has been enabled.
- Security advisories from npm installs require separate audit. No production DB change or branch merge.


## 2026-10-11 — Phase 15 device-transfer recovery hardening (draft, tests pending)

- Based on already verified Phase 14 draft, isolated branch `feature/records-phase15-hardening`.
- Device file import now requires a checksum-verified, independently readable SQLite snapshot before changes; repeated identical import-history outcomes deduplicate while legacy nullable rows remain unchanged.
- Offline device punches are processed in 50-event synchronous SQLite transactions with per-device locking and post-commit notifications; live K40 ingestion remains unchanged. Failures roll back the active chunk only. Earlier chunks persist and can be safely retried or manually recovered from the backup. Never describe the entire device package as atomic.
- Regression tests authored for legacy history schema upgrade, exact duplicate history, failed snapshot, chunk rollback, listener notification correctness, and retry. New tests **not yet run on Node22**. Phase 14 verified backend baseline 136/136; Phase 15 counts may increase.
- Do not merge into primary checkout or run imported files against original AMS DB until verification and explicit approval.


## 2026-10-11 — Phase 15 verified local Node22 gate

Operator PowerShell run on `E:\\AMS-phase15`, Node **v22.23.3**, disposable database: **14/14 focused tests**, **140/140 backend tests** with zero failures/skips, frontend lint (0 warnings/errors), Vite production build, **25/25 Desktop**, **9/9 Relay**, Bridge build, full `verify:all` and Git whitespace check **PASS**. This supersedes prior “new Phase 15 tests unverified” checkpoint in this file. Device-data import is atomic *per 50-record chunk*, not for a whole file; earlier committed chunks survive a later failure. The original data is untouched. Pending: Web/Desktop manual transfer smoke, physical-device checks, npm dependency security triage (root critical, backend 5 moderate/5 high/1 critical, frontend 2 high, Desktop 10 moderate, Bridge 8 moderate; Relay 0), original dirty worktree reconciliation, and explicit merge/deployment approval. Draft PR #7 remains unmerged.


## 2026-10-11 — Phase 16 acceptance and dependency triage prepared (unverified)

Dependent branch `feature/records-phase16-acceptance-gates` adds pure tested-logic UI readiness gate, non-destructive full + production npm audit collector for six project lockfiles, and a safe three-database (Web source, Web destination, portless Desktop) acceptance runbook at `docs/PHASE16_TRANSFER_ACCEPTANCE.md`. It also improves import error feedback where a lost response might occur after commit. These changes are **not yet Node22/runtime/manual accepted**. Phase 15 remains the last verified checkpoint (140 backend tests, 14 focused, 25 Desktop, 9 Relay, frontend/Bridge green). No original attendance data touched, no installer, merge or deployment. Security audits and original dirty checkout reconciliation remain blockers.


## 2026-10-11 — Phase 16 first operator gate and audit collection

In isolated `E:\\AMS-phase16`, the operator's initial complete Phase 16 `verify:all` passed on **unsupported Node v24.19.0**: backend 140/140; frontend Records unit 8/8; frontend lint/build; Desktop 25/25; Relay 9/9; Bridge build. This is **not** a supported Node22 acceptance result. Full and production-only npm audits completed for all six workspaces. **Production audit blockers:** backend 1 critical, 2 high, 5 moderate; frontend 1 high; Desktop 2 moderate; root/Relay/Bridge 0. Package identities not available in the shared console log; request the sanitized collector JSON for prioritization before any dependency upgrade. A later `npm ci` rerun was interrupted with SIGINT and supplies no new result. Windows audit process invocation has been revised to avoid DEP0190, but it remains unverified on Windows. No browser/Desktop manual transfer acceptance, branch merge, installer or live attendance changes.


## 2026-10-11 — Phase 16 supported Node22 verification PASS (operator evidence)

Operator ran full `npm run verify:all` in `E:\\AMS-phase16` on official Node **v22.23.3** (npm 10.9.9), with a temporary disposable `AMS_DB_PATH`. Results: **140/140 backend**, **8/8 frontend Records/transfer readiness**, frontend lint **0 errors/warnings** and Vite build, **25/25 Desktop**, **9/9 Relay**, and Bridge build all **passed**. Diff whitespace check passed. This supersedes the earlier Node24-only warning **for the Phase16 automated gate**. It does not clear the known production-only npm advisories (backend critical/high, frontend high, Desktop moderate) or replace synthetic manual Web/Desktop transfers. Parent and Phase16 PRs remain draft; no live data or deployed installer touched. Request the locally generated sanitized npm audit JSON for package-specific remediation.


## 2026-10-11 — exact security audit triage / targeted lockfile remediation staged

The operator provided the sanitized audit JSON. Production advisories: backend `proxy-addr` (critical), `engine.io`/`brace-expansion` (high), `body-parser`/`express`/`qs`/`exceljs`/`uuid` (moderate); frontend `axios` (high); Desktop `exceljs`/`uuid` (moderate). Root, Relay and Bridge report no production issues. `exceljs` resolves `uuid` in a version range that requires a breaking fix, so a forced override is unsafe. An isolated Node22 gated local script, `scripts/prepare-phase16-security-fixes.ps1`, was added to update compatible dependencies and lockfiles without auto-committing, then run full AMS verification and produce a new sanitized audit. **Its results are pending operator execution**. No dependency lockfiles were directly modified in the feature branch; no original data or installations touched.


## 2026-10-11 — Phase16 post-remediation supported-runtime audit confirmed, uncommitted

Operator's sanitized `ams-audit-2026-10-11T17-01-42-974Z.json` on Node v22.23.3 confirms **zero production critical/high advisories in all six workspaces** with locally modified dependency files. Backend and Desktop each retain 2 moderate (`exceljs → uuid`), marked breaking for npm automatic fixes. Backend's 3 high full-audit issues stem from development-only `nodemon → chokidar → braces`. Electron builder chains contribute dev-only moderate findings in Desktop/Bridge. All production root, frontend, Relay, Bridge advisories are zero. The same local changes passed `verify:all` (140 backend, 8 frontend Records, 25 Desktop, 9 Relay, lint/build/Bridge) and diff check. **Five changed local manifest/lockfiles remain uncommitted**: root package-lock, backend package/package-lock, frontend package/package-lock. Do not attribute their green tests to existing remote GitHub head until a narrowly scoped commit/push and CI. ExcelJS/UUID requires an explicit separate owner-reviewed disposition before release; manual transfer acceptance, original dirty worktree reconciliation and explicit merge approval still pending.


## 2026-10-12 — Cloud Relay Phase 1 (in progress, not release-ready)

- Branch: `feature/ams-cloud-relay`, based on `feature/ams-unified-platform`; `master` untouched.
- Goal: office-hosted biometric relay reachable over a named Cloudflare Tunnel; independent SQLite databases remain on every desktop.
- Added `desktop/src/gateway/cloudRelayManager.js`: binds the existing relay to `127.0.0.1:8787`, reuses persistent `cloud-relay-store.json`, exposes lifecycle status, handles failed starts and cleanup.
- Added lifecycle unit tests and an opt-in configuration flag, `cloud_relay_enabled`, with a public `cloud_relay_url` for a later UI.
- Added Electron IPC/preload start/stop integration. No UI is enabled yet. The Cloudflare tunnel process is NOT installed, configured or automatically started by these changes.
- SAFETY: cloud sharing is disabled by default, including persisted auto-start, unless `AMS_ENABLE_EXPERIMENTAL_CLOUD_RELAY=1`. This override is only for isolated synthetic tests, NOT production deployment.
- Outstanding before Phase 1 acceptance: complete browser/UI integration, external tunnel setup contract, simulated WSS cross-network checks, config/IPC tests and transport-neutral error wording.
- P0 security review before any public endpoint: authenticate first-time gateway/client identity enrollment, enforce office-side pairing authorization, limit frame/payload sizes and requests, constrain remote device write actions, and audit command ordering. Existing relay uses public-key self-registration, so a public exposure has not been approved.
- Verification: GitHub edits committed; Node tests and real network checks have NOT been run locally. Supported runtime: Node 22.12+ on the 22.x line.
- Commands: `npm --prefix desktop test`, `npm --prefix relay test`, and `npm run verify:all`, only in a clean, disposable checkout with no real device connected.
- Next: finish Phase 1 interface/transport tests; then stop for Phase 2 security design review before opening any tunnel.

### 2026-10-12 Phase 1 follow-up
- User local check of earlier revision: 32/32 Desktop tests green with Node v24.19.0 (unsupported by package engines; rerun using Node 22). Desktop npm install reported 10 moderate vulnerabilities; no automatic audit fix applied.
- Added transport-neutral remote-client messages, experimental Cloud Relay UI and independent cloud config persistence tests. Remote Desktop WSS connection no longer depends on Tailscale UI prerequisites. Added rollback attempt after unsuccessful cloud startup.
- Cloud Relay UI requires a manually configured, named Cloudflare Tunnel and `AMS_ENABLE_EXPERIMENTAL_CLOUD_RELAY=1` to enable local sharing. This is explicitly a development-only gate, not approval to expose the endpoint.
- There is NO automated Cloudflare process provisioning, no verified WebSocket tunnel, no real-device acceptance, and no production security clearance. Any public-domain configuration must wait for Phase 2 security gates.
- Repeat Node 22 desktop tests, relay tests, frontend lint/build and full verification in a disposable checkout. UI and newly added tests are not yet run; do not call this release-ready.
- Next review: remote enrollment and per-command authorization, initial identity trust, WebSocket frame limits, request concurrency/timeouts, connection lifecycle, remote data import behavior. Review Phase 2 plan BEFORE opening public relay or enabling production feature flag.

### 2026-10-12 local verification regression and fix
- User ran relay and Desktop tests on Node v24.19.0 (unsupported). Relay 8/9 passed, Desktop 30/31 passed; frontend lint and build passed. Both failed suites imported `desktop/src/gateway/remoteClient.js`, which had an accidental unescaped apostrophe in a string literal introduced by transport-neutral error text.
- Corrected the syntax regression in commit `01af609`. It still requires local retesting. Use `node --check desktop/src/gateway/remoteClient.js` as a fast preflight, then rerun relay/Desktop tests on supported Node 22; rerun full gate before public exposure.
- Do not open a public tunnel: the cloud relay remains experimental and identity enrollment, authorization, request limits, and command permissions still require Phase 2 hardening.

### 2026-10-12 verification follow-up: stale Tailscale assertion
- User reported relay suite 9/9 passing, Desktop suite 33/34; frontend lint/build had already passed. Remaining failed Desktop test expected the old `same Tailscale network` phrase after error text was intentionally made provider-neutral.
- Updated `desktop/test/remoteGatewayClient.test.js` to assert helpful transport-neutral DNS failure guidance, without changing runtime functionality. Local rerun pending; do not mark phase green until rerun on supported Node 22.

### 2026-10-12 — Tailscale cleanup (pending verification)
- User confirmed relay 9/9 and Desktop 34/34 passing before cleanup, on unsupported Node v24.19.0.
- Removed private Tailscale relay manager, corresponding unit tests, IPC/preload methods, DNS override, desktop startup plumbing, frontend setup steps, and outdated README guidance. Cloud Relay remains loopback-only and experimentally gated.
- Maintained separate local attendance databases, relay pairing/identity store, and existing signed gateway protocol.
- Removed obsolete `private_relay_enabled` from current configuration schema; old persisted file keys are ignored rather than deleting or rewriting user files.
- **Unverified after cleanup:** Node syntax, desktop tests, relay tests, frontend lint/build, and native desktop launch. Must run on Node 22. Do not expose a public tunnel. Phase 2 identity-enrollment and command authorization security review remains mandatory.
- Next phase: correct any cleanup regressions from local test output; then Phase 2 design review and hardening.

### 2026-10-12 — Cloud-only config assertion correction
- User's post-Tailscale cleanup check: relay 9/9 passed; Desktop 23/24 passed, one failure in `desktop/test/gatewayIdentity.test.js` expecting deleted `private_relay_enabled` configuration. Desktop gate stopped before frontend lint/build.
- Replaced legacy assertion with `cloud_relay_enabled`, `cloud_relay_url`, and absence of old field. Fix committed; local rerun pending. No runtime change and no public deployment.

### 2026-10-12 — Phase 1 local gate and Phase 2 security design
- User ran cleanup verification: Desktop check/tests 24/24 green, frontend build green, frontend lint zero errors and one unused-state warning. Relay 9/9 had passed in immediately prior test run. All on unsupported Node v24.19.0.
- Removed unused `cloudEnabled` frontend state in commit `8f06b2e`; lint rerun is pending.
- Phase 2 security plan (PUBLIC TUNNEL REMAINS CLOSED):
  1. Establish trust boundary: relay reaches public internet via Cloudflare; TLS/WSS is transport confidentiality, not device authorization. First-connection self-registered public keys are not proof of an approved office installation.
  2. Protect enrollment: require local gateway owner approval of remote client identity in addition to one-time pairing code. Separate gateway provisioning from remote-client enrollment; reject unapproved actor registration and impersonation.
  3. Reduce privileges: remote operations default to read-only (`devices.list`, `device.status`, `device.info`, `attendance.pull`, `users.list`); reject device connection, disconnection, test, and `users.sync` unless individually reviewed and gated. Check backend executor and gateway enforce, not just relay UI.
  4. Abuse prevention: frame/body limits, bounded connections and outstanding requests per actor/device, pairing-attempt throttles not reset by reconnect, signed-message replay checks and safe error responses.
  5. Device safety: serialize physical terminal access; enforce reasonable command timeouts and cancellation; prevent duplicate imports and preserve immutable source metadata.
  6. Revocation: invalidate authorization immediately for subsequent commands and terminate inflight operations where safe; verify offline/reconnect/restart behavior.
  7. Test in separate gates: synthetic unauthorized/enrollment/replay/DoS tests first, then real two-network tunnel testing and K40 acceptance only in approved controlled environment.
- No public Cloudflare hostname configured, no feature flag enabled for production, and no merge to master. Phase 2 is planned but not implemented.

### 2026-10-12 — Phase 2A initial identity pinning (unverified)
- User confirmed frontend lint 0 warnings/0 errors; cleanup functional baseline green on unsupported Node v24.
- Relay now refuses enrollment of a different office gateway if the persistent store already contains one and restricts initial gateway enrollment to a local socket address. This is an initial identity-pinning defense, NOT complete provisioning: Cloudflare Tunnel forwarding onto 127.0.0.1 makes remote clients appear local to the relay, so local-address checks alone do not prove office ownership. Public tunnel MUST remain closed while secure gateway pre-provisioning/owner approval is implemented.
- Remote client self-enrollment and one-time pairing are unchanged; pairing request throttling and abuse limits still outstanding. No verified security test run for this change.

### 2026-10-12 — Phase 2A identity provisioning implementation (verification pending)
- CloudRelayManager now requires the Electron installation's public identity before local relay startup. RelayServer pre-registers this gateway in persistent state and refuses unexpected gateway IDs/keys. This closes the remote-first-registration race for the cloud mode (loopback address checks alone were insufficient behind Cloudflare forwarding).
- Added gateway ownership persistence/takeover rejection tests and updated cloud lifecycle test fixtures. Existing non-cloud relay constructor retains legacy test behavior pending review; Cloud Relay always passes an approvedGatewayIdentity.
- No public tunnel enabled, production usage not authorized, and tests after this change have not yet run. Pairing abuse limits, enrollment owner approval, revocation and command permissions remain for Phase 2A/2B.

### 2026-10-12 — Phase 2A pairing lifecycle hardening (local tests pending)
- User verified earlier gateway provisioning baseline: relay 10/10 and Desktop 24/24 passed. Frontend lint already 0 warnings.
- Pairing invitation lifecycle now invalidates earlier invitations from the same gateway, limits concurrent outstanding invitation codes to three across this single-office relay, rejects a claim when the gateway is offline, and clears gateway invitations after disconnect. Added focused pairing safety tests.
- Note: this is defense-in-depth, NOT completed owner approval. Remote identity self-registration remains enabled for clients and invalid-code throttles still use client identity; attackers may create new identities. Do not expose public tunnel. Phase 2A still requires explicit gateway-side approval and admission control; Phase 2B still requires read-only permission enforcement and command limits.
- Changes are committed to the feature branch but have not yet passed the post-change local gate. Node 22 acceptance pending.

### 2026-10-12 — Phase 2A office-side pairing approval (verification pending)
- User verified Phase 2A pairing baseline: relay 12/12 and Desktop 24/24 passed on Node 24 (not supported release runtime).
- For Cloud Relay instances with an approvedGatewayIdentity, a valid pairing code now creates a pending request rather than immediately granting authorization. Office Gateway receives pairing.approval-request, and must send a signed pairing.decision before RelayStore authorization is written. Decline leaves installation unauthorized.
- Electron gateway pending_pairings, office-only IPC approval/decline, preload, and Remote Access UI wired. Remote client wait extended to two minutes. Added cloudApproval.e2e.test.js confirming authorization waits for office decision and revocation continues.
- NOTE: existing non-cloud RelayServer constructor retains legacy auto-accept semantics for tests. Never deploy such a relay on the internet. Production Cloud Relay requires preprovisioned identity.
- Remaining Phase 2A blockers: robust pairing-attempt abuse mitigation across throwaway identities and inbound connections, pending request timeout/pruning, replay and disconnect stress testing, approvals after reconnect, UI visual acceptance. Phase 2B device read-only permission enforcement and DoS limits also remain. Public tunnel stays CLOSED.
- This batch has not been tested locally. Run relay/Desktop tests plus frontend lint/build before marking gate complete, ideally supported Node 22.

### 2026-10-12 — Phase 2A pairing-abuse bounds (unverified)
- User verified preceding office-approval gate: Relay 13/13, Desktop 24/24, frontend lint zero warnings and successful production build. Tests were run using Node v24, outside declared Node 22 support.
- Added a 40-failed-attempt/10-minute global relay budget in addition to per-installation throttles; invalid claims from throwaway client IDs now count toward shared budget. At the threshold, all claims, including legitimate claims, are temporarily refused (availability tradeoff). The budget is in-memory and resets with relay restart.
- Capped pending office approvals at 10 entries and opportunistically pruned expired/disconnected approval requests; added rotating-identity attempt accounting test.
- Important: this does NOT complete public security review. Global budget is subject to denial-of-service, pending approval timeout notification is still incomplete, and socket/JSON request sizes and command privileges remain unbounded. Cloudflare Tunnel remains disabled. Verify relay and Desktop suites after this commit.

### 2026-10-12 — Phase 2B first security enforcement batch (local verification pending)
- User verified previous Phase 2A gate: relay 14/14 and Desktop 24/24 passed. Frontend lint/build were previously green; still on unsupported Node v24.19.0.
- New shared `assertReadOnlyRemoteAction` allowlist permits `devices.list`, `device.status`, `device.info`, `attendance.pull`, `users.list`. All other remote actions (`users.sync`, `device.connect`, `device.disconnect`, `device.test`) are denied by remote client, relay, and office gateway. Local device management remains unchanged.
- Relay WebSocket maxPayload is 64 KiB and relay globally caps pending forwarded commands at eight. Added unit tests for read-only policy and configured frame limit.
- Post-change test suite NOT YET RUN. Existing tests depending on formerly permitted actions might need updates to expect denial. Larger `attendance.pull` or `users.list` result payloads could exceed 64 KiB and require safe pagination/chunking before remote production use; do not infer that all real K40 data volumes work yet.
- Further work before public access: result payload sizing, per-actor command quotas, gateway-side serialized hardware operations, authenticated forwarded command checks, client-specific throttling, pending approval expiry responses, reliable mobile/WSS tests, and Node 22 release checks. Keep tunnel CLOSED.

### 2026-10-12 — Phase 2B test expectation correction (verification pending)
- User verified the new Phase 2B checkout at commit `7762678`: read-only tests and 64 KiB frame test passed, but `relay.integration.test.js` timed out. Its existing `os.exec` rejection test still waited for `REMOTE_ACTION_NOT_ALLOWED`, whereas the new stricter policy correctly returns `REMOTE_ACTION_FORBIDDEN`.
- Updated the test to expect `REMOTE_ACTION_FORBIDDEN`, and added a direct signed `users.sync` rejection assertion. Runtime security policy unchanged; this batch is unverified pending relay test rerun. Desktop and frontend gates did not execute because PowerShell correctly exited after the relay failure.

### 2026-10-12 — Phase 2B device concurrency and oversized response handling (local verification pending)
- User verified prior Phase 2B commit `3df1d72`: relay 16/16, Desktop 24/24, frontend lint 0 warnings/errors, production frontend build passed on unsupported Node v24.
- Relay now rejects overlapping remote operations against same gateway/device with `REMOTE_DEVICE_BUSY`, validates safe nonnegative device IDs, and retains existing global eight-pending-command cap. This prevents overlapping forwarded operations but does not yet serialize local physical K40 access or enforce a device queue after a gateway command timeout.
- Office gateway now returns a structured `REMOTE_RESULT_TOO_LARGE` error for oversized result payloads rather than emitting a giant signed envelope that violates relay 64 KiB inbound frame cap. **This is graceful failure, not pagination.** Bulk attendance export across remote links remains incomplete for datasets above the response limit.
- This code batch is not yet tested; rerun relay test, Desktop check and frontend gates. Pending: boundary tests for busy devices/oversize, pagination/chunking with integrity, authorization stress, Node22 and real K40 cross-network acceptance. Public tunnel remains closed.

### 2026-10-12 — Phase 2B follow-up safety batch, latest local gate pending
- User verified previous Phase 2B commit `e90b413`: Relay 16/16 and Desktop 24/24 passed. Prior frontend lint/build were green. Tests run on unsupported Node 24.
- Added an **office gateway device lock held for the entire executor lifetime**, independently of relay request timeout. This is a remote-command safeguard, not a replacement for the existing backend `syncService.withDeviceLock` or other local K40 physical-operation arbitration. Rejected invalid/forbidden forwarded actions now yield signed `command.response` failure instead of silently timing out.
- Added tests for overlapping same-device forwards, independent devices, lock release, invalid IDs, forbidden actions, oversized results and oversized progress messages. Progress frames over 16 KiB are omitted.
- Removed forbidden Test/Connect/Disconnect/Sync Users controls from the remote UI; renamed remote pull to **Pull to Office**, explicitly saying only the office database was updated.
- **Important corrected discovery:** `attendance.pull` does return a *bounded subset* of processed attendance `records` in the response, but remote UI does not import them. Office sync service imports its own local database; independent remote SQLite ingestion remains **unimplemented**. See `docs/CLOUD_RELAY_ATTENDANCE_TRANSFER.md` for safe snapshot pagination, remote deduplication and recovery requirements.
- Current commit unverified locally. Before public network exposure: Node 22 tests, relay/Desktop/frontend release gates, real K40 acceptance, penetration and abuse tests, independent-DB transfer workflow, reconnect/revocation, Cloudflare Tunnel lifecycle. Feature flag remains disabled; master untouched.

### 2026-10-12 — Independent SQLite attendance transfer v1 (new code; local gate NOT RUN)
- User verified previous Phase 2B commit `ba9960d`: Relay 16/16, Desktop 27/27, frontend lint 0 warnings/errors, production build passed (Node v24; supported Node22 still required).
- Shared remote protocol now supports read-only attendance snapshot `attendance.export.open/page/close` actions.
- Office `attendanceExportService`: immutable in-memory snapshot from already imported raw K40 events JOIN confirmed attendance+employees, one per authorized client, max 4 concurrent, up to 10,000 events / 8 MiB, page <=25 records / 24 KiB, 30-minute lifetime. No new K40 pull is triggered.
- Remote Electron `AttendanceTransfer`: verifies per-page and full snapshot hashes, metadata and event identities; stages full dataset atomically into **remote PC's own SQLite**; on explicit confirmation inserts matching employee-code punches idempotently and skips unmatched codes. Maintains durable import ledger and revalidates staging. Main IPC invokes existing sandwich/derived-attendance resync for newly inserted records and warns on post-commit resync failure.
- Frontend added **Receive records** and **Confirm local import** to remote device UI; existing **Pull to Office** remains office-only. Tests added in relay and desktop for snapshot bounds/identity/expiry, independent SQLite, local employee-code mappings, duplicate retries, tampered page/staging and interruption.
- **Not verified yet**; frontend build, lint, relay and Desktop suites must be run after this commit.
- Security/release blockers: end-to-end gateway-signed result manifests (hashes alone do not authenticate a malicious relay), source/target organization binding, robust mapping/reconciliation for conflicting employee codes, near-duplicate/timezone integration, resumable interrupted transfer, >10K history pagination, staged-transfer recovery UI, retention/cleanup, revocation stress and actual office K40 cross-network tests. Cloudflare public exposure remains disabled; do NOT merge to master until acceptance.

### 2026-10-12 — Attendance transfer final compatibility review (local tests pending)
- Reviewed actual `backend/src/services/migrations.js`: `attendance_records.source` has a CHECK constraint permitting only `device/manual/import/override`. Remote confirmed importer now uses existing `source='import'` (instead of invalid `remote_gateway`); isolated SQLite test schema mirrors that restriction.
- `AttendanceTransfer` schema statements are executed individually for `sql.js` compatibility. Completed staged-data hash is rechecked before import, and derived attendance resynchronization runs after local transaction commit; post-commit resync errors return a warning rather than falsely claiming the attendance import rolled back.
- Failed and malformed export downloads attempt to close the office snapshot. Reopening a still-live snapshot on the same approved client/device reuses the same immutable snapshot, while another device request is denied until the export closes/expires.
- **Latest unverified gate:** `npm --prefix relay test` should run 18 tests and `npm --prefix desktop run check` should run 30 tests, plus frontend lint and build. No local tool-executed proof yet; these are expected counts, not claims of success.

### 2026-10-12 — Phase 2C first revocation/recovery batch (UNVERIFIED)
- User independently verified commit `330ad19`: Relay 18/18, Desktop 30/30, frontend lint 0 warnings/errors, production build green on unsupported Node 24.
- Relay `pairing.revoke` now cancels outstanding matching client/gateway command timers and returns `GATEWAY_ACCESS_REVOKED`; subsequent late gateway progress/results are suppressed and authorization rechecked at routing time.
- Remote client rejects matching in-flight command promises on `gateway.revoked` and emits a dedicated event. Electron deletes **unconfirmed** staged transfers from that office. Previously committed attendance/ledger is preserved; access revocation cannot retract records already copied/imported.
- `AttendanceTransfer` now requires live gateway authorization before opening, every page, staging commit and confirmed import, and can recover completed `ready` staging across desktop restarts while authorized. Duplicate employee-code collisions do not qualify as matches. Added IPC/preload and UI recovery/clear-on-revoke behavior.
- Office Gateway clears socket-scoped pairing codes/pending approvals on reconnect. Remote UI surfaces post-commit derived attendance recalculation warnings.
- Tests added: relay revoke-while-forwarded/late gateway result; remote-client pending command rejection; remote SQLite revoke/import/purge, revocation during paging, recovery after restart; office Gateway stale pairing on disconnect. Latest pending local expected gate: Relay **19 tests**, Desktop **34 tests**, plus frontend lint/build.
- Attempted to independently verify in an available Node 22.16.0 container, but GitHub clone failed because the environment could not resolve github.com. **This batch has NOT been executed or locally validated yet.**
- Remaining risks: local authenticated user permissions, malicious relay/signature trust on export, offline revocation cleanup, organization/employee binding, full data-volume / physical device acceptance, and supported Node22 cross-network release gate. Never expose Cloudflare Tunnel or merge to master before those gates.

### 2026-10-12 — Phase 2C gate fix: attendance export read-only policy mismatch (UNVERIFIED)
- User ran commit `7f957f4`: 18 of 19 relay tests passed. The new in-flight revocation test waited for `command.forward` and timed out after 3 seconds; desktop/frontend checks did not execute due to the failure.
- Root cause verified in `shared/gatewayProtocol.js`: `attendance.export.open/page/close` had been appended to `REMOTE_ACTIONS` but **not** to the independently enforced `READ_ONLY_REMOTE_ACTIONS`. Relay correctly rejected the action with `REMOTE_ACTION_FORBIDDEN`; no command was forwarded.
- Fixed the read-only allowlist for all three bounded snapshot commands. Updated policy test to assert both action allowlists, and extended pre-provisioned Cloud Relay/Desktop end-to-end test to send open/page/close through real signed WebSocket transport. This preserves prohibitions on `users.sync` and device-mutating operations.
- The fix has NOT been locally verified. Rerun relay, desktop and frontend gates (expected counts: 19 relay, 35 desktop, accounting for all five added desktop test cases). Do not expose Cloudflare, and do not merge to master.

### 2026-10-12 — Phase 2C desktop revocation test harness fix (local verification pending)
- User locally tested commit `8b705a4`: relay **19/19 PASS** including actual signed attendance snapshot open/page/close and in-flight revocation. Desktop **34/35 PASS**; frontend lint/build did not run because the PowerShell gate stopped at the Desktop failure.
- Root cause: `desktop/test/remoteGatewayClient.test.js` directly assigned a `FakeWebSocket` to `client.ws`, bypassing `RemoteGatewayClient._connect()` and thus skipping the socket's actual `message` listener. Its synthetic `gateway.revoked` frame was never processed and pending command timed out. Production listener and revocation logic were not the source of the observed failure.
- Updated test to configure/start the real client connection lifecycle, receive `client.ready` and `gateway.list.result`, then send revocation through the connected fake socket. Added simultaneous second-gateway request to confirm revoking one office leaves other authorized pending requests intact.
- Runtime revocation security code unchanged. This test correction has **NOT** passed a new local run. GitHub clone into supported Node22 runner remains blocked by DNS in this environment; user verification required.

### 2026-10-12 — Phase 2C offline revocation reconciliation (LOCAL VERIFICATION PENDING)
- User verified baseline `de0d048` with **relay 19/19, Desktop 35/35, frontend lint 0 errors/warnings and production build pass**. Tests were run by the user on Node 24; supported Node 22 remains a release gate.
- RemoteGatewayClient now sets `authorizations_fresh=false` on start, disconnect, stop, and new hello. After relinking, only a full `gateway.list.result` reestablishes a fresh grant list; stale socket messages and unknown `gateway.presence` notifications cannot introduce authorized gateways.
- Desktop's attendance authorization checker requires both a live office connection and `authorizations_fresh=true`. A full grant-list refresh triggers `AttendanceTransfer.reconcileAuthorizations` to transactionally delete **unconfirmed** SQLite staging for gateways no longer granted, even when the local process was restarted while offline. Already imported attendance and ledger entries stay untouched.
- Added tests: real relay scenario where a client disconnects before owner revocation and reconnects to find no office grants; remote client stale-frame, presence-only and fresh-list behavior; separate SQLite offline-revocation reconciliation across restarted service. This batch is **not yet verified**; expected **20 relay and 37 Desktop tests**, followed by frontend lint/build.
- Still blocked: end-to-end gateway signatures/office public-key pinning, identity/organization binding and grant epochs (revoked then reapproved access can reuse old staged data), user-level authorization for local imports, near-duplicate/timezone reconciliation, large export/resume, supported Node22 packaging and cross-network K40 testing. Public Tunnel disabled, no master merge.

### 2026-10-12 — Phase 2D office-origin signed attendance export (UNVERIFIED)
- User confirmed `9e47857` baseline: relay **20/20 PASS**, desktop **37/37 PASS**, frontend lint 0 errors/warnings, production Vite build PASS. Vite emitted one non-blocking warning for an approximately 701 kB main chunk. These results predate the changes below.
- Office Gateway now exposes the SHA-256 fingerprint of its Ed25519 public identity in Settings → Device Integration → Remote Access. Relay `gateway.list.result` includes the public key **only as an untrusted candidate** for authorized clients.
- Remote Desktop now has a durable, non-secret `office-trust.json` pin store. Import setup requires the user to independently obtain the office fingerprint from the office PC and type it into Devices → remote office. Wrong fingerprint or subsequent key substitution blocks exports. There is no automatic key replacement.
- Office `command.response` signature now binds the remote client ID, device ID, request ID, action and returned payload. Relay transparently forwards that original signed response as `officeProof`. The remote client requires a valid, fresh signature from the pinned office key for successful `attendance.export.open/page/close` results, and rejects tampered/unsigned successes. Relay failures may still be relayed without office proof, but cannot be interpreted as successful data.
- Added two Desktop office-pin/signature tests, including persistence, wrong fingerprints, forged/unsigned responses, other device/client IDs, and key substitution. Updated real Relay+Gateway+Remote E2E test to pin the office key before export; source policy and packaging syntax checks updated.
- **This batch has not been executed locally.** Expected new counts: relay 20 tests, desktop 39 tests. Run the complete gate before proceeding. Supported Node22 cross-network physical-device acceptance still pending.
- Remaining blockers: user-level IPC authorization (a compromised renderer could invoke import confirmation), organization/person binding for employee codes, safer local trust rotation/recovery, complete >10k event transfer and resumable snapshots, near-duplicate/timezone checks, real office K40 test and hosted relay threat testing. Cloudflare public tunnel stays disabled; master untouched.

### 2026-10-12 — Phase 2D packaging/source-origin hardening complete in code (USER GATE PENDING)
- Fixed packaged Electron compatibility: `GatewayTrustStore` no longer imports shared protocol by repository-relative path. The application's `sharedRuntimePath('gatewayProtocol.js')` module is injected into it in Desktop main. This preserves Windows and Linux packaged layout.
- Added user-facing office fingerprint in Remote Access settings and manual out-of-band fingerprint confirmation in Remote Devices before the **Receive records** button unlocks. Fingerprint entry validates the relay-provided candidate Ed25519 public key against a fingerprint obtained **directly from office computer / a trusted independent channel**. Keys are pinned under Desktop user data, and changed keys fail closed without automatic overwrite.
- Gateway signs client/device-bound results; relay forwards `officeProof` without modifying signed fields; remote verifies `officeProof` against durable pinned office key before accepting successful export.open/page/close responses. Unit tests cover forged, unsigned, tampered and mismatched client/device results, changed keys and persistent pinning. Live signed cloud pairing/export E2E test was updated to pin actual gateway key. A relay test expects the authorized gateway list to expose the untrusted public-key candidate.
- Added backward-compatible `office_proof_verified` staging migration defaulting **0** for pre-Phase-2D transfers. Only newly received verified snapshots are staged with proof flag **1** and allowed to import; legacy hash-only staged records are not approved merely because an office key is subsequently pinned. Added a regression test.
- New batch **NOT EXECUTED locally**. Expected complete gate after this commit: relay **20** tests, Desktop **40** tests, plus frontend lint and production build. Do not claim these tests passed. Earlier commit `9e47857` passed 20/20 relay + 37/37 Desktop and production frontend build with one non-blocking 500kB chunk warning.
- Still open: user-level local IPC authorization for confirmed imports, organizational/employee identity verification, supported Node22 acceptance, revocation key epochs, real K40 and second-PC test, >10k exports, resumable transfers and abusive/compromised relay exercises. Public tunnel disabled, master untouched.

### 2026-10-12 — Phase 2E local attendance authorization and reviewed employee mapping (UNVERIFIED)
- User's last verified commit `1be22cd`: relay **20/20 pass** and Desktop **40/40 pass**. Frontend oxlint 0 warnings/errors and production Vite build succeeded; one nonfatal >500kB chunk-size advisory remained.
- Review of Desktop architecture: `DesktopApi` maintains a real authenticated session via `currentSession()`, but special attendance import IPC had bypassed that login. AMS deliberately has no RBAC (every active logged-in user has the same application access).
- Added `desktop/src/gateway/importAuthorization.js` to gate office key pinning, remote commands, attendance receive/list/review/import to an authenticated user in the trusted `ams://app/` Electron window. Session IDs are revalidated after async operations and before applying native-confirmed imports/employee approvals.
- Added native Electron confirmation on import with office ID, total staged records and reviewed employee count. A renderer-provided `confirmed: true` alone cannot commit attendance. Canceled dialogs have a non-import outcome.
- **Data integrity change:** office employee code equality by itself no longer imports punches. Added `remote_attendance_employee_approvals` table: approvals are bound to office gateway + source employee code, local employee ID, and reviewer user ID. Only active, unarchived and independently reviewed local exact-code matches are eligible. UI presents a paginated 20-code preview and per-code **Review match** (second native dialog) before **Import reviewed employees**. Unreviewed/mismatched records remain staged.
- Live and offline revocation both erase source employee approvals, even with no pending transfer, so reapproval cannot reuse old employee mappings. Existing committed punches and event ledger remain intact. Preview SQL now uses bounded pages and aggregate joins instead of thousands of individual queries for up to 10K exported events.
- Added tests for authenticated trusted renderer, session change during consent, explicit employee-code review, no automatic equal-code import, deactivated employee invalidation and authorization cleanup; existing transfer tests were adapted.
- **This new batch has not passed a local test run.** Expected gate: relay **20 tests**, Desktop **43 tests**, frontend lint and production build. Supported Node22, physical K40, Linux/Windows cross-network acceptance, full organization/role-level authorization, differing employee codes, near-duplicate/timezone and >10K transfer remain release blockers. Public Cloudflare tunnel stays disabled; do not merge into master until remaining gates.

### 2026-10-12 — Phase 2F destination duplicate safety (NEW CODE, UNVERIFIED)
- User verified Phase 2E commit `28d7d44`: Relay 20/20 pass, Desktop 43/43 pass, oxlint 0 warnings/errors, production Vite build pass (one non-blocking 700.80 kB chunk warning).
- Reviewed `backend/src/services/device/syncService.js` and `settings.js` for the existing duplicate policy. Added `desktop/src/gateway/attendanceDuplicatePolicy.js`, using SQLite wall-clock cutoff arithmetic independent of local PC OS timezone and matching the existing backward-looking same-employee/same-check-type duplicate rule.
- `AttendanceTransfer.importConfirmed` now applies exact duplicate detection followed by the destination AMS `duplicate_punch_interval_minutes` before inserting attendance. It links source-event ledger entries to the local record when a near duplicate is found; already committed records are untouched. Desktop main supplies the real configured interval via `getDuplicatePunchGapMs(getCachedSettings())` and freezes the value for the atomic import.
- Added three unit tests for window/day rollover, invalid calendar timestamps and invalid intervals, and bounded backward-only lookup. Added two independent SQLite integration cases for within-window duplicates/different punch types/retries and out-of-window fresh punches.
- **Not locally verified yet**: expected relay **20 tests**, Desktop **48 tests**, frontend lint/build. User needs to run the full gate for this batch.
- This does **not** solve mismatched office/destination configured timezones, near-duplicate policy asymmetry across out-of-order arrival, provenance/organization binding, >10,000 historical records, full Node22/Linux installer acceptance or real K40 cross-network operation. Signed office timezone provenance is a release blocker. Keep public Cloudflare tunnel off and do not merge into master.

### 2026-10-12 — Phase 2G signed timezone compatibility (NEW CODE, LOCAL GATE PENDING)
- User verified previous Phase 2F commit `957d3dd`: Relay **20/20 pass**, Desktop **48/48 pass**, frontend lint 0 warnings/errors, Vite production build pass. No oversized-chunk warning in that run.
- Office snapshot export now captures the AMS-configured IANA `source_timezone` once, rejects missing/invalid timezone, returns timezone in office-signed `attendance.export.open`, pins it throughout reopened snapshots and includes it in every signed page and page digest. The server does not re-normalize or mutate stored punch timestamps.
- Remote receiver checks the signed source timezone against its own configured IANA timezone on open and again before staging; page verification requires timezone equality and verifies its bound page hash. Source timezone is stored alongside the durable staged snapshot and checked again during local employee mapping approval, review and confirmed import. Invalid, missing or mismatched timezone fails closed. Older staged transfers receive a nullable `source_timezone` migration and cannot import without re-receiving a signed, timezone-bearing snapshot.
- Added 1 relay test for invalid office timezone; updated prior office snapshot integrity tests for pinned timezone metadata; added 2 Desktop timezone validation unit tests and 3 independent SQLite tests for mismatches, page substitution, changed destination timezone and legacy staging. JS syntax parsing via V8 succeeded for modified modules/tests; **the full runtime tests have not yet been run after these changes**.
- Expected next user gate: Relay **21 tests**, Desktop **53 tests**, frontend lint and build. Release blockers still include historical per-event K40 timezone provenance, full organization-level identity binding, supported Node22 Windows/Linux installers, real two-network K40 pilot and >10K/resumable export. Cloudflare public tunnel OFF; no merge to master.

### 2026-10-12 — Phase 2H cloud relay pilot integrity and Node22 release gate (UNVERIFIED)
- User uploaded local logs verifying `fd734ca` (Phase 2G): **relay 21/21, Desktop 53/53, frontend lint 0 warnings/errors, Vite production build succeeded**. This is the last tested baseline.
- Audit of `desktop/scripts/prepare-runtime.js` and installer builders showed that source checks do not prove that required remote attendance security modules made it into the packaged staged runtime. New `desktop/scripts/runtimeIntegrity.js` enforces presence of the critical backend attendance export/sync/migrations, shared signing protocol, relay server/store, frontend index, and Desktop trust/attendance/auth modules. The runtime manifest now includes exact SHA-256 digests/sizes of required staged files and validates them; these hashes detect staging inconsistencies but **are not publisher authentication or installer code signing**. Four Desktop unit tests exercise missing, modified and manifest-incomplete cases.
- Windows `scripts/build-desktop-release.ps1` now **fails** rather than merely warns outside Node `>=22.12.0 <23`. Linux script already required supported Node22. Added one cross-platform `npm run verify:cloud-relay:pilot` command (in `scripts/verify-cloud-relay-pilot.mjs`) to run relay/desktop/backend tests, frontend lint/build, stage Desktop runtime and recheck staged manifest. It does not build an installer, open a tunnel, deploy, or access K40 hardware.
- New `docs/CLOUD_RELAY_PILOT_ACCEPTANCE.md` specifies real two-computer, different-network office-K40 lab, office/remote SQLite count audits, pairing/fingerprint, employee review and import, duplicate/timezone negative tests, offline/online revocation, installed Windows/Ubuntu acceptance, installer SHA-256 and strict limits. Public Cloudflare tunnel and `master` remain unchanged.
- **New code has not been verified by the user yet**: expected relay 21/21, Desktop **58** tests, frontend lint/build; separately run the Node22-only pilot command with backend tests and package integrity stage, then separately build Windows/Ubuntu installers and test a real K40 on two networks. Historical per-event timezone proof, >10K history and resumable transfers remain blocked.

### 2026-10-12 — Phase 2H version gate follow-up (PENDING LOCAL TEST)
- Reviewed and corrected Windows release PowerShell Node22 regex escaping so supported Node 22 versions match properly; added a desktop regression test asserting the release script actually blocks unsupported versions. Total newly added desktop test cases = 5 (baseline 53 → expected 58). Latest Phase 2H changes still unverified. Supported Node22 runtime is required for the new one-command pilot preflight and installers.

### 2026-10-12 — Phase 2I K40 roster import, PIN editor and password-eye UX (CODE COMPLETE, UNVERIFIED)
- User requested skipping blocked Node22/`fnm` preflight and resuming feature delivery. Node22 package/installer/pilot gate is **deferred**, not waived. Last user-verified baseline was Phase 2G `fd734ca`: Relay 21/21, Desktop 53/53, frontend lint/build passed. Phase 2H package-integrity changes and this feature batch remain without local runtime verification.
- Added **Device Users → Bulk import to AMS** modal. It reads live K40 user DTOs and AMS mappings, shows selected+skipped preview with conflict reasons, and imports selected eligible terminal users to local `employees` + `device_user_mapping`. Bounded at 500 physical users; rejects duplicate/invalid IDs, already mapped users, global enrollment-ID collisions, missing names. Deterministic employee-code allocation, stale-preview token revalidation, device mutation serialization and one SQLite transaction with rollback. No K40 writes, attendance inserts, fingerprint/template changes, or replay of unmatched attendance.
- Disabled unsafe legacy `POST /devices/:deviceId/import-users` by returning HTTP 410 and requiring `GET /devices/:deviceId/import-users/preview` then `POST /devices/:deviceId/import-users/bulk`. Old physical device-user DELETE HTTP endpoint returns 405; its destructive UI action is removed. Other older employee-lifecycle hardware-user deletion services remain to be audited; do not claim a system-wide delete prohibition yet.
- Reusable show/hide password eye icon implemented in `Input`, used on login, administrator setup confirmation and K40 PIN entry. User create/edit supports optional write-only 1–8 digit `new_password`; blank on edit preserves device PIN. No existing K40 PIN is returned in sanitized DTO.
- Backend tests added for preview consistency, stale token, collision/limit validation, PIN secrecy and an independent SQLite transactional rollback/integrity case. New JS modules pass static JS syntax parsing; JSX and runtime tests have **not** yet been executed locally.
- Further roadmap saved in `docs/IOT_DEVICE_FEATURE_PHASES.md`: Phase 2J auditing remaining editable hardware capabilities and destructive paths; 2K larger resumable history; 2L supported Node22/Windows/Ubuntu packaging and two-network real K40 acceptance. Public Cloudflare tunnel OFF; no master merge.

### 2026-10-12 — Phase 2J XLSX repair / Punch Details export (CODE COMMITTED, LOCAL GATE PENDING)
- User reported Excel files that appeared damaged, disabled export while viewing Punch Details / All dates, and requested **Excel only, no CSV**.
- Audit found: (1) frontend export disabled when `period === 'all'`; (2) immediate `URL.revokeObjectURL` after `anchor.click()`, risking interrupted downloads in Firefox and slow browsers; (3) no file signature check, allowing a mislabeled server error/download; (4) no normalization of invalid XML control characters in biometric names and notes.
- Shared frontend `downloadExcel` utility verifies ZIP-based `PK\\x03\\x04` header and nonempty bytes, extracts JSON error messages from blob responses and revokes temporary URLs after a 30-second grace period. Wired into Attendance, Monthly Summary and Formatted Attendance Table. All CSV controls and export branches removed; backend rejects non-XLSX formats.
- Backend `excelExport.js` sanitizes XML-illegal characters, neutralizes formula-looking user-provided strings, generates actual ExcelJS bytes, checks ZIP signature and Content-Length, sets correct XLSX MIME and privacy headers. All three report endpoints use it. Punch Details date column separated from punch timestamp.
- Punch Details All dates now has an active Excel export action. Its server resolves actual min/max punch dates subject to existing bounded report days/rows; over-limit histories get an explicit custom-range warning, never a silently truncated workbook.
- Added backend ExcelJS workbook round-trip test (including Unicode/bad control chars), format rejection tests and UI/download integrity regression tests under `npm --prefix frontend run test:records`. Technical instructions: `docs/EXCEL_EXPORT_FIX.md`.
- **New code has not been executed by user's backend/browser tests yet.** Node22 packaging/preflight is still deferred per user request; use existing Node24 for development-only backend, frontend records tests, lint and build. Still require a real Microsoft Excel/Firefox re-download to confirm the original corruption is resolved. Cloudflare tunnel remains disabled and `master` unchanged.

### 2026-10-12 — Excel and K40 feature development gate verified
- User verified `feature/ams-cloud-relay` backend **152/152 passed**, frontend records/export **15/15 passed**, production Vite build succeeded (largest main JS chunk 480.52 kB), and oxlint reported **0 errors, 1 non-blocking warning** for unused catch parameter in `frontend/src/utils/downloadExcel.js`.
- The Excel round-trip, XLSX signature handling, K40 bulk-user preview, mapping and transactional rollback tests are included in this verified gate; actual Excel UI/Firefox download and K40 physical write checks have not been exercised.
- Corrected the remaining lint warning by removing the unused catch binding in commit `dd720de`; that tiny change has not yet been re-run locally. The user requested fast development and skipping Linux; Windows release and remaining feature phases only. Node22-supported installer and real cross-network pilot remain release gates.

### 2026-10-12 — Hosted relay + direct Windows Office sharing (CODE-COMPLETE, NOT DEPLOYED)
- User reprioritized hosted relay first, explicitly deferred operator audit logs, large >10,000 attendance transfers and Linux release. Previously verified backend 152/152, frontend 15/15 and production build; new hosted changes have not yet run complete tests.
- Standalone `relay/src/server.js` now separates local-only and explicit hosted mode. Hosted startup via `relay/src/hostedConfig.js` requires hosted mode, valid PORT, persistent writable `AMS_RELAY_DATA_DIR`, an existing Railway volume mount when on Railway, and a preapproved office installation ID + base64-encoded canonical Ed25519 public SPKI PEM. Remote internet clients cannot register themselves as the office.
- Unapproved remote clients in preprovisioned hosted mode hold public identity in WebSocket memory only until office approves pairing; approved keys/authorizations are saved to the durable JSON store. Hosted connections limited to 64; unauthenticated hello times out at 10s. No company private key or SQLite DB material is provisioned to relay.
- Added `relay/Dockerfile`, root `.dockerignore`, `railway.json`, `relay/hosted.env.example`, `docs/HOSTED_RELAY_WINDOWS.md` including full office+remote Windows setup and explicit WSS, single-replica volume and privacy caveats. The relay can see attendance payloads in transit (not end-to-end encrypted from hosting provider).
- `RemoteAccessSettings.jsx` now provides a hosted WSS office flow: copy public-only identity provisioning values, connect/disconnect office directly via outbound WSS without starting Cloudflare; share hosted address and continue existing pairing, fingerprint and approval workflow.
- Relay hosted-config tests added, including persistent identity recovery, invalid configuration, Railway mount metadata, and no durable writes for unapproved remote identities. Frontend test added for hosted Desktop UX and deployment contract; scripts updated.
- **No Railway project/service/domain deployed**: connected Railway lists only a personal workspace with zero projects. This company application should be provisioned under an MIH Group-controlled team account; office public installation key/ID also must come from the actual Desktop. Avoid inventing keys/URLs or activating public Cloudflare/WSS during code development.
- Current next gate: verify relay, Desktop, frontend records tests, lint, build on Windows using existing dev Node24; then perform supported Node22 Windows packaging and actual K40/two-network acceptance when authorized. No Linux, >10K expansion, or audit trail this phase.

### 2026-10-12 — Hosted Windows release integration continuation (CODE COMMITTED, TEST PENDING)
- Fixed office dual-role connection: one Desktop installation no longer runs hosted Gateway and remote client simultaneously under one Ed25519 identity. Added `desktop/src/gateway/relayRoles.js`, wired initial startup and runtime mode switches; new Desktop role tests.
- Protected critical relay configuration, cloud sharing, pairing, client grant listing and revocation Electron IPC with the existing trusted-frame signed-in user session gate. Added Desktop contract test.
- Hosted relay store now writes state files with owner-only permissions (including reused temporary files) and includes regression test. Railway runtime mounts may be root-owned; added `relay/hosted-entrypoint.sh` with fail-closed mount checks and privilege drop to nonroot `node` via su-exec. Existing `railway.json` still specifies a single instance and attached volume requirement.
- Updated staged Desktop runtime integrity manifest to include new role module and relay hosted configuration. Included syntax verification of both in scripts.
- Added **Windows-only** `.github/workflows/ams-windows-staging.yml` on the feature branch to automatically use Node22 Windows runner for software tests and NSIS staging installer, verify installer digest and publish short-lived Actions artifact, **not** a release or Railway deployment. Added `npm run verify:hosted:windows` fast Node24 development gate.
- Previous feature tests (backend 152/152, frontend 15/15) were user-verified before hosted-relay changes; these new hosted/Windows changes **have not yet been run to completion by the user**, and no Windows installer or public WSS has yet been verified.
- Deferrals unchanged: Linux packaging, audit logs and over-10K event support. Do not publish in personal Railway account. Continue with authorized MIH Group hosting credentials, office public provisioning identity, and two-Windows-PC K40 pilot.

### 2026-10-12 — Remote sharing pivoted back to office-hosted Cloudflare Tunnel (LATEST DIRECTION)
- User clarified that a separate Railway deployment was never requested. Railway service, Docker, env samples, hosted config tests, and related hosting guide were deleted. **Do not create a hosted server, Railway project, or Railway charges.**
- Implemented a single **Enable Remote Sharing** flow in Windows Desktop UI. User enters company Cloudflare named Tunnel public `wss://` hostname and secret token once; `cloudRelayManager` binds only `127.0.0.1:8787`; new `cloudflareTunnelManager` launches installed `cloudflared tunnel --no-autoupdate run` as a child with `TUNNEL_TOKEN` in environment, checks public `https://host/health`, tracks tunnel exit/reachability and stops it on disable/shutdown.
- New `tunnelTokenStore` encrypts the token at rest using Electron Windows `safeStorage`. Status exposes only `cloudflareTokenConfigured`, never the credential. Cloudflare process argv/logs do not include the token. Gateway configuration and remote authorization IPC remain signed-in only.
- UI shows shareable hostname and Create pairing code only when the loopback relay, Cloudflare public route, and signed office Gateway are all connected. Already-paired remote Windows PCs continue using the same WSS address and manual office fingerprint verification. Sharing attempts to restart with the encrypted token on Desktop startup.
- Removed obsolete Hosted/Railway UI and tests; added `desktop/test/cloudflareSharing.test.js` and `frontend/test/cloudflareSharing.test.mjs` covering credential secrecy, process start/stop/errors, WSS validation and one-path UI. Added `npm run verify:cloudflare:windows` (old command remains an alias), and updated runtime integrity checks to include the new modules.
- One-time external prerequisites: install the trusted `cloudflared.exe` connector on office Windows and create a named tunnel/public hostname forwarding `http://127.0.0.1:8787` in the company's Cloudflare dashboard. Written setup: `docs/CLOUDFLARE_TUNNEL_WINDOWS.md`.
- **New code is committed but not yet confirmed by full local test or real Cloudflare/K40 run.** Linux, audit trail and >10,000 records remain explicitly deferred. `master` untouched; no public relay activated by this repository update.

### 2026-10-12 — Cloudflare Windows development gate verified locally (USER-CONFIRMED)
- Windows checkout `E:\AMS-cloud-relay-test` fast-forwarded to `a091539`; user ran `npm run verify:cloudflare:windows` and reported **exit success**.
- Local relay Node suite **22/22 passed** (identity provision, paging, timezone, pairing/approval, revocation, limits, persistence).
- Desktop Node suite **67/67 passed** (cloudflared start/exit/missing binary and credential secrecy, role isolation, encrypted token, SQLite attendance staging and package integrity).
- Frontend suite **17/17 passed** (Cloudflare one-button UI, no Railway, Excel integrity, modal/presentation and attendance import-readiness).
- Frontend lint **0 warnings and 0 errors**; Vite production frontend build **passed**.
- **Exactly 106 tests passed in this fast gate.** This fast gate does *not* rerun backend's full unit suite, confirm Node22 NSIS installer, test a public Cloudflare WSS connection, or test a physical K40 across separate networks. Do not claim any of these additional gates have passed.
- Next release work: check GitHub Actions `AMS Windows Desktop Staging` installer artifact and SHA-256, provision a MIH Group-owned Cloudflare named tunnel (hostname forwards `http://127.0.0.1:8787`), install `cloudflared` on office Windows, and complete explicit owner-approved office/remote Desktop and K40 smoke test. Keep `master` untouched until validated. Railway, Linux release, audit trail and over-10K transfers remain out of scope.


## 2026-10-13 — IoT transfer and hosted-web Bridge finishing track (four phases)

Review base: feature/ams-cloud-relay at 81d77e4 (not the experimental feature/ams-quick-tunnel). Work branch: feature/ams-iot-transfer-hardening. No merge, production deployment, live K40 action, database manipulation or Cloudflare activation.

Phase 1 — Device-data export reliability (SOURCE CHANGES COMMITTED, LOCAL TESTS PENDING):
- Backend device-data export serializes the exact JSON bytes that the browser receives, rejects payloads exceeding the importer's 25 MiB limit with HTTP 413, and sends Content-Length, no-store and nosniff headers.
- Frontend device-data export keeps its object URL for 30 seconds so slow downloads can start; the helper is independently testable without Electron or a real device.
- Added 3 backend tests for export byte round-trip/limit/controller contract and 2 frontend tests for byte preservation and delayed URL cleanup. Included frontend tests in test:records.
- Source checks are not hardware verification. Test the feature branch on the operator machine before any merge. The export still intentionally runs a fresh Pull Logs, which may write new office attendance rows.
- Phase 1 acceptance: Node22 backend test suite, frontend records tests, lint and build; manually download synthetic device-data JSON and re-preview it. Do not use live DB for first acceptance.

Phase 2 — Offline device-package import trust and employee identity safety (PLANNED, NOT IMPLEMENTED):
- Existing checksum detects accidental corruption but is not a digital signature; an attacker can recompute it. Treat offline JSON device files as untrusted until authenticated source verification is designed.
- Tighten preview and commit authorization, explicit human mapping confirmation and conflict handling, and add negative tests for modified employee hints and changed previews.
- Preserve historical idempotency, mandatory independent backup, per-50-event transaction recovery and immutable physical K40 attendance.

Phase 3 — Local/device acceptance (MANUAL, NOT RUN):
- Test synthetic imports and exports on disposable databases, then office K40 read-only Device Test, Bulk Import Preview, Pull Logs, exported device package preview and XLSX file opening with explicit operator approval.
- Record independent before/after raw_device_events, attendance_records and employee/mapping counts, duplicates, timezone, corrupt/oversized package behavior, backup readability and reimport results.
- No device-user deletion, attendance clearing, fingerprint writes or live DB replacement.

Phase 4 — Hosted web/Bridge readiness (PLANNED, NOT DEPLOYED):
- The existing website-to-K40 design uses authenticated WSS from Windows AMS Bridge to the hosted AMS backend with DEVICE_TRANSPORT=bridge; it does not require Cloudflare Tunnel.
- Review bridge command authorization and device target enforcement, bounded large-history behavior and timeout/payload handling, secure WSS configuration and single-writer hosted database assumptions; add narrow regression tests and staging checklist.
- Production use still requires supported Node22 Windows installer, HTTPS/WSS-capable cPanel host, a company-owned hostname, an isolated hosting smoke test and explicit approval.
- Cloudflare/Railway, Linux, audit-log expansion and >10K peer-to-peer relay scope are deferred.

Next action: operator locally fetches this branch and executes test:backend, frontend test:records, lint and build on a disposable database and shares outcomes. Do not claim pass until actual local test output is supplied.


## 2026-10-13 — Phase 1 local test evidence and Phase 2 offline import review hardening

Phase 1 **user-confirmed** Windows testing on feature/ams-iot-transfer-hardening (submitted console output):
- Backend: 155 tests, 154 pass, 1 fail: authIntegration.test.js login->API->Socket.IO->logout; standalone backend health child never responded within the test's 30-second wait under the concurrent suite. This is an unresolved full-gate failure, NOT proof authentication is broken or that all backend tests passed. Re-run the auth integration case individually and investigate if reproducible; do not inflate test pass counts.
- Frontend records: 19/19 pass, including the new device JSON download regressions. Frontend oxlint 0 warnings/errors. Vite production frontend build pass.
- The current source branch includes more Phase 2 changes since those tests. No Phase 2 local test result has yet been supplied.

Phase 2 (SOURCE IMPLEMENTED, LOCAL VALIDATION PENDING):
- Existing device-data JSON remains SHA-256 checksum protected but unsigned and unauthenticated. Do not represent a recomputable checksum as source authentication or claim it is safe to import untrusted files.
- New device-import review helper hashes the validated source package and destination mapping preview into a change-sensitive preview token. Preview now shows the *actual destination employee name* for proposed links instead of untrusted source name hints.
- Import now fails closed before backup/mutation unless user provides: a current preview token, selected user IDs, acknowledgement of unverified source, exact typed IMPORT DEVICE DATA confirmation and an exact separate per-employee approval for every link to an existing AMS employee. Conflicts, stale names, forged/missing links, duplicate IDs, and duplicate selected IDs are blocked. After awaited independent SQLite backup verification, review is rechecked immediately before writes.
- UI defaults to no selected users and requires explicit source acknowledgement/typed confirmation; existing employee links require separate human checkbox verification. The UI no longer labels checksummed files simply File verified. Selection and confirmation clear after successful import.
- Preserves mandatory verified backups, per-50-punch transaction semantics, idempotent retries and no physical K40 mutation. Fixes an existing mapping with no package employee hint so it retains the authoritative local mapping.
- Tests: new pure review-token/approval/duplicate-identity tests and isolated database stale-identity/import case, plus adapted existing device-data import tests.
- **Not addressed yet:** true origin authentication/signature and trusted-source key management. Use the already signed Records Transfer for authenticated cross-install records; use offline K40 device-data packages only after independently checking the source. Real K40 and browser UX are not yet verified.

Next verification (only in branch checkout; avoid the original live DB):
1. node --test backend/test/deviceImportReview.test.js backend/test/deviceImportReview.integration.test.js backend/test/deviceDataTransfer.test.js
2. npm --prefix frontend run test:records
3. npm --prefix frontend run lint
4. npm --prefix frontend run build
5. node --test backend/test/authIntegration.test.js (standalone diagnosis for the preceding 30s timeout)
6. npm --prefix backend test (full gate; confirm all pass before promotion)

Phase 3 and Phase 4 remain pending; no production deployment, remote tunnel, installer publishing or branch merge authorized.


## 2026-10-13 — Phase 2 Windows gate verified; Phase 3 synthetic acceptance authored

Operator-supplied Phase 2 console evidence on `feature/ams-iot-transfer-hardening` at `d180c6e`:
- Phase 2 device-data backend focused tests **10/10 passed** (including stale identity, manual consent, conflicts, invalid source IDs, chunk recovery).
- Frontend records tests **21/21 passed**, including manual import approval and JSON download regression.
- Frontend lint **0 warnings / 0 errors**, and production Vite build passed.
- Auth integration test was run **alone** after the earlier full-suite timeout and **passed 1/1 in ~3.8 seconds**. Earlier full-suite backend result remains 154/155; standalone success suggests a possible concurrency/timing issue but does not prove the full suite now passes.

Phase 3 (SOURCE PREPARED; TESTS NOT YET RUN):
- New `backend/test/iotPhase3Acceptance.test.js` runs a synthetic device-data export in one process and import into an independent new SQLite installation: source package bytes/checksum/secret removal, 2 users / 4 punches, preview identity classes, explicit selection, imported vs unmatched/unknown counts, duplicate-safe retry, offline source settings, independent recovery SQLite integrity, tamper rejection. No device or live DB use.
- Added `docs/IOT_PHASE3_ACCEPTANCE.md`: Gate A automated synthetic tests, Gate B office-only K40 TCP reachability, Gate C explicitly authorized disposable-database hardware validation and Excel open/manual time comparison.
- Gate A remains pending the operator's local Node22 test output. Gate B/C require the office Windows computer; Phase 3 is NOT considered complete without Gate C.
- No Cloudflare, production deployment, master merge, real K40 connection or live database changes occurred through these GitHub commits.

Next action in Windows checkout:
```powershell
cd E:\AMS-cloud-relay-test
git pull --ff-only
node --test backend/test/iotPhase3Acceptance.test.js backend/test/deviceImportReview.test.js backend/test/deviceImportReview.integration.test.js backend/test/deviceDataTransfer.test.js backend/test/excelExport.test.js
```
Then review `docs/IOT_PHASE3_ACCEPTANCE.md` and perform only authorized, separately isolated K40 checks. Phase 4 hosted-Web/Bridge security review remains planned.


## 2026-10-13 — Phase 3 synthetic acceptance: operator-confirmed PASS

User ran on Windows checkout `E:\AMS-cloud-relay-test` after fast-forward to `4ba26e9`:
`node --test backend/test/iotPhase3Acceptance.test.js backend/test/deviceDataTransfer.test.js backend/test/excelExport.test.js`
Result: **9 tests, 9 passed, 0 failed**, approximately 4.1s. Specifically includes two isolated AMS installations export/preview/import/retry, device package tamper/secrets and recovery, and Excel XLSX round-trip. This is **synthetic verification only**, not proof of full physical K40 correctness.

Still pending for Phase 3: fresh office LAN reachability test at `192.168.1.201:4370`, then explicit operator-approved K40 test on a **disposable AMS_DB_PATH** with no contention from office production auto-sync, followed by manual export/download and XLSX opening checks. TCP ping success is not protocol/log-pull success. Do not connect, pull, import, or modify real K40 data without authorized isolated pilot. `master` remains untouched.

Phase 4 hosted-web Bridge readiness remains pending; Cloudflare named tunnel deferred until the company has a domain. Full backend concurrent suite previously 154/155 with health startup timeout; standalone auth integration passed. Rerun full backend suite before any release.


### 2026-10-13 — Physical K40 Phase 3 reachability verified (TCP only)

User confirmed `Test-NetConnection 192.168.1.201 -Port 4370` from office Wi-Fi source `192.168.1.82` returned `TcpTestSucceeded: True`. This is **not** a verified ZKTeco protocol handshake, successful attendance pull, proof of full device export, or physical K40 Phase 3 acceptance. The next safe gate is a stand-alone `ZKTecoDevice.connect(8000,1)` + `ping()` (which reads device time) + `disconnect()`, provided no concurrent production sync is in progress; this should not open or modify the AMS database. Hold physical pull, import and export until isolated DB pilot.


### 2026-10-13 — Physical K40 device protocol confirmed by operator

Operator ran a read-only Node check from `E:\AMS-cloud-relay-test` against `192.168.1.201:4370` on office Wi-Fi using `ZKTecoDevice.connect(8000,1)` followed by `device.ping()` and `disconnect()`. Observed `TCP connection successful`, `ZKTeco: connected to 192.168.1.201:4370 (attempt 1)`, and `K40 protocol: PASS`. This confirms the actual ZKTeco time-read handshake, **not** full attendance-log extraction or AMS ingestion. There was no AMS SQLite import and no physical device mutation in this check. Next gate: read real attendance history into process memory only, report counts rather than personal data, and disconnect. Do not deploy or merge before isolated two-installation/physical acceptance.


### 2026-10-13 — Physical K40 full-history read: operator-confirmed PASS

Operator's office Windows PC successfully used `ZKTecoDevice.connect(8000, 1)` plus `pullAttendanceLogs()` and disconnected from `192.168.1.201:4370` after the prior successful TCP and protocol checks. Reported aggregate results: **622 attendance records**, **10 unique device user IDs**, **0 unknown punch states**; output includes `Attendance read: PASS`. The script retained raw user/punch data only in process memory and did not call the AMS database ingestion path or modify device records. This verifies live device history extraction, but **not** actual K40 user inventory retrieval, installed Desktop `Device Data Transfer` export/download, database ingestion, real JSON reimport or Excel artifact. Next: read-only physical inventory via `getUsers()` and optional in-memory package validation, followed by the isolated database acceptance; do not use the live production AMS SQLite database as an import destination. `master` untouched; Phase 4 web Bridge release gate remains pending.


## 2026-10-13 — Real K40 export-format gate passed; Phase 4 hosted-Bridge hardening authored

Operator confirmation on office Wi-Fi / K40 `192.168.1.201:4370`:
- Successful device protocol handshake, read-only `getUsers()`, read-only `pullAttendanceLogs()`, and conversion into `buildDeviceDataPackage`.
- Counts: **12 physical K40 user entries**, **622 attendance logs**, **114,255 bytes** for the serialized portable JSON package, checksum/format validation **PASS**, using configured `Asia/Kathmandu`.
- The package was created *only in process memory*, and was not written as a file or imported into the live AMS database. Personal/biometric data was not printed. This is strong evidence that the actual K40 inventory/log extraction and JSON serializer work together.
- Distinguish 12 inventoried users from 10 distinct users who actually have punches. These counts are consistent; not every registered user must have attendance in history.
- **Phase 3 partial exit:** network/protocol/read and real package formatting passed; live browser download, real-file re-import on an isolated destination database, timezone and actual Excel open/manual comparison remain pending. Synthetic two-installation gate 9/9 confirmed; do not mark full real-device acceptance complete.

Phase 4 on `feature/ams-iot-transfer-hardening` (SOURCE CHANGES COMMITTED; LOCAL TESTS PENDING):
- Office Bridge runtime now enforces WSS for non-loopback hosted AMS endpoints (local `ws://localhost` test allowed), prohibits embedded URL credentials and limits client/server WebSocket messages to 32 MiB. Bridge desktop Settings blocks unsecured remote HTTP.
- Physical K40 target validation allows only RFC1918 private IPv4 and explicitly approved port(s): default `4370`. Optional office-local `AMS_BRIDGE_ALLOWED_DEVICE_IPS=192.168.1.201` pins device IP; optional `AMS_BRIDGE_ALLOWED_DEVICE_PORTS=4370,4371` permits specified alternate port. External/public, loopback, link-local, DNS and unapproved targets refuse to connect.
- Sensitive K40 mutations (`setDeviceUser`, `deleteDeviceUser`, `restartDevice`, `clearAttendanceLog`) now **fail closed by default** at the local office Bridge, even if hosted backend requests them. An authorized administrator can opt-in with office-local `AMS_BRIDGE_ALLOW_DEVICE_WRITES=true` only for a separately approved management pilot. This intentionally limits hosted device-management functionality until such approval; attendance reads and user inventory remain enabled.
- Hosted attendance-log request timeout now covers two device reader attempts (default 2×180 seconds + 25 seconds) rather than always timing out in 45 seconds. Override `DEVICE_PULL_TIMEOUT_SECONDS` consistently on backend and office Bridge if used.
- Added `backend/test/bridgeProductionSafety.test.js` covering TLS, device-write opt-in, RFC1918/port and optional IP allowlists, and timeout range; updated `docs/DEPLOYMENT_CPANEL.md`.
- This Phase 4 source is **not yet verified by operator tests or packaged installer**. No cPanel domain, public host, real hosted WSS test, Cloudflare tunnel or production deployment was created. `master` unchanged.
- Remaining release gates: focused backend Bridge tests, `npm run bridge:check`, backend full suite, supported Windows Bridge installer build and isolated HTTPS/WSS cPanel pilot, browser UI/manual permission tests; security review of fine-grained auth remains a separate decision (current AMS is intentionally auth-only, no RBAC).

Immediate validation:
```powershell
cd E:\AMS-cloud-relay-test
git pull --ff-only
node --test backend/test/bridgeRuntime.test.js backend/test/bridgeProductionSafety.test.js
npm run bridge:check
```


### 2026-10-13 — Phase 4 office Windows focused test confirmed, Bridge build dependency blocker

Operator fast-forwarded `E:\AMS-cloud-relay-test` to `2df4769` and ran `node --test backend/test/bridgeRuntime.test.js backend/test/bridgeProductionSafety.test.js`: **11/11 passed, 0 failed** (WSS enforcement, private IP/port restrictions, optional IP allowlist, write prohibition, long-history timeout, reconnection and redaction). `npm run bridge:check` passed initial source `node --check` gates but failed at `bridge-desktop/scripts/build-main.js` with **Cannot find module 'esbuild'**. Operator's current `node --version` is **v24.19.0**, outside repo's supported `>=22.12.0 <23` range. This is an **uninstalled Bridge dev dependency**/unsupported runtime blocker, not evidence of a compile failure in Phase 4 changes. Next: restore supported Node22 (possibly `E:\AMS-phase16\.local\node-toolchain\node-v22.23.3-win-x64` if available), run `npm ci --prefix bridge-desktop`, then `npm run bridge:check`. No installer build or public hosted-WSS K40 pilot verified; no production deployment or merge.


### 2026-10-13 — Windows Node22 Bridge build: operator-confirmed PASS

Operator switched to portable **Node v22.23.3** on `E:\AMS-cloud-relay-test`, installed Bridge dependencies with `npm ci --prefix bridge-desktop` (288 packages), then ran `npm run bridge:check`. All syntax checks passed and esbuild compiled `bridge-desktop/dist/main.cjs` (**229.3 KB**) successfully. The previous missing `esbuild` module error is resolved. Previously submitted Phase 4 focused Bridge tests: **11/11 pass**.

The dependency installation emitted **8 moderate npm audit advisories** and deprecated-package warnings. These remain undispositioned; do not claim security clearance or run `npm audit fix --force`. `bridge:check` produces a local application bundle **not** a signed Windows installer. Physical K40 read and in-memory export were confirmed earlier (12 user inventory, 622 logs, 114,255 JSON bytes). Hosted HTTPS/WSS integration with office Bridge, downloadable Windows installer validation, browser-to-K40 workflow, true offline JSON signer authentication and live database import have **not** been verified.

Next release-check gate: on supported Node22 in isolated checkout, run the complete backend suite serially with `npm --prefix backend test -- --test-concurrency=1` to avoid the prior full-suite startup contention. Then review frontend tests/build and Bridge advisories. No domain, Cloudflare, merge, production host or live IoT mutation required for these checks.


## 2026-10-13 — Full backend sequential gate 167/168; auth child startup isolation patch

User's Windows Node22 `npm --prefix backend test -- --test-concurrency=1` result was **168 total, 167 pass, 1 fail**. All Bridge, device-data transfer, Excel, backups, records transfer and other backend checks passed. The only failure, the auth HTTP/Socket.IO integration, stopped at the 30-second `waitForHealth` deadline **before login**. Standalone auth integration had previously passed **1/1**, so do not attribute this to a confirmed authentication API defect. Serial test execution did **not** fix the startup symptom.

A focused change to `backend/test/authIntegration.test.js` on this branch now:
- Spawns the integration's server as an ordinary isolated Node process, stripping inherited `NODE_TEST_CONTEXT` and `NODE_TEST_WORKER_ID` (the parent is itself launched by the Node test runner).
- Prints a child-start marker before loading the backend to distinguish failures to spawn JavaScript from stalls during application initialization.
- Bounds each health probe to 1 second using `AbortSignal.timeout`; the overall deadline remains **30 seconds**, so the test does not silently pass a slow/hung server.
- Adds PID, last probe status and captured subprocess output to error diagnostics. All actual login, protected API, Socket.IO auth, logout and post-logout assertions remain unchanged.

This is a **test harness reliability and diagnostic patch**, not evidence the source of the issue is conclusively diagnosed. No production authentication or device logic changed. **Not yet verified on operator Windows checkout.** Next: `cd E:\AMS-cloud-relay-test; git pull --ff-only; npm --prefix backend test -- --test-concurrency=1`. On a repeated failure, inspect `childEnteredJs`, `lastProbe` and captured stdout/stderr to determine next fix. No live K40 or production AMS database needed.


### 2026-10-13 — Formatted Records table/navbar overlap fix; Desktop EXE ready for test packaging

Operator submitted a screenshot showing the sticky first-column employee name appearing above the dashboard navbar when scrolled. Confirmed a CSS stacking collision: Topbar `z-20` tied the sticky body cells `z-20`, with sticky table heading `z-30`. Fixed on the isolated feature branch: Topbar `z-30`, formatted table heading `z-20`, employee cells `z-10`; mobile backdrop `z-40` and sidebar `z-50` remain above the top navigation. Horizontal sticky position is preserved; no attendance logic/database changes. Added `frontend/test/attendanceNavbarStacking.test.mjs` to `test:records`; connector source inspection confirmed expected ordering (30 > 20 > 10, 50 > 40 > 30), but **operator Vite build and actual desktop UI validation are still pending**.

User wants a downloadable local Windows Desktop EXE now, not any more full backend test gates. The repository already has a packaging script `scripts/build-desktop-release.ps1` and `-SkipVerify` switch to bypass the known flaky full backend auth integration while **still compiling the frontend and checking Desktop runtime**, then calling Electron builder. Suggested command (from `E:\AMS-cloud-relay-test` with supported Node 22 on PATH): `git pull --ff-only; powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-desktop-release.ps1 -SkipVerify`. Expected path `%USERPROFILE%\Documents\AMS-Releases\AMS-Desktop-Setup-0.3.5.exe` with SHA256 manifest; result **not yet verified by operator**. An installer can be built for testing without declaring the full gate passed or promoting to master.


### 2026-10-13 — User-built Windows Desktop installer PASS (0.3.5)

Operator ran `scripts/build-desktop-release.ps1 -SkipVerify` from `E:\AMS-cloud-relay-test` after fast-forward to feature commit `5b7ec02`, using **Node v22.23.3**. PowerShell log confirms:

- Desktop dependency install via lockfile completed (497 packages added); npm audit reported **10 moderate** vulnerabilities; no automatic dependency fix was executed.
- Frontend production Vite build **PASS**, including previously committed formatted Records sticky employee/nav stacking fix.
- `npm run desktop:check` **PASS** including **67/67 Desktop tests** and runtime source/safety tests.
- Runtime staging **PASS**; Electron builder generated Windows NSIS installer **`AMS-Desktop-Setup-0.3.5.exe`**. It also emitted `signing with signtool.exe` steps, but Windows Authenticode signature authenticity has **not** been independently verified.
- Release script copied installer to `C:\Users\DELL\Documents\AMS-Releases\AMS-Desktop-Setup-0.3.5.exe`, length **125,390,176 bytes**, SHA256 **`6538467DB438296574AC1DF7ABFF505CEE7E0D0568B7D2DD44BC8C7171E1BF69`**; generated adjacent `.manifest.json` file.
- Release script reports no AMS database or `.env` file included; installed app data intended to remain under `%APPDATA%\MIH Group\AMS`. This is a **test installer**, not production-clearance proof. No live database migration, in-app upgrade, installed UI screenshot review, or full physical K40 Desktop pull was verified from this build log.
- `-SkipVerify` skipped full backend test gate due to previously observed 167/168 result (one spawned auth integration startup timeout). Focused auth diagnostic patch and full suite resolution are **not yet verified**.
- Next manual acceptance: install/launch in appropriate isolated/test environment; inspect Records sticky name/navbar overlap, login, selected attendance views, and K40 read-only connection, while preserving backups of any existing live user data. No Cloudflare/domain required to run Desktop locally.


## 2026-10-13 checkpoint — Excel repair warning and formatted roster visibility

On `feature/ams-iot-transfer-hardening`, the web/desktop shared frontend and backend report generator were updated for two user-observed symptoms:

- Exported `attendance_table_*.xlsx` showed Microsoft's "We found a problem with some content" repair dialog. Hardened `safeExcelCell` to remove invalid XML controls/unpaired UTF-16 surrogates and cap text at Excel's 32,767-character limit, preserving signed duration strings. Formatted and daily attendance XLSX page setups now supply both required header/footer margins. Expanded `backend/test/excelExport.test.js`. **Actual problematic XLSX was not available for examination, so the exact malformed OOXML part is unconfirmed; Microsoft Excel open/repair acceptance is pending.** If warning persists, collect the affected XLSX plus its Excel recovery log to pinpoint the remaining part.
- Records → Attendance Table previously showed only employees who already had saved punches, which looks like a single user if only one is mapped/imported. UI now shows a separate **read-only roster of employees without punches in the chosen range**, initially expanded for up to 20, and a button to clear a lingering employee/department filter. Does not create empty attendance records or change payroll totals. Added `employeesWithoutFormattedPunches` with frontend regression tests.
- This frontend is shared by hosted web and built Windows Desktop; web requires rebuilding `frontend/dist` and restarting the Node backend for the export fix, while an installed Desktop app requires a new installer/update. No production DB, K40 write or deploy was performed.
- Changes committed, but **local Node 22 frontend lint/build, backend/frontend tests and physical Excel acceptance have not been executed** in this environment. Do not mark the issues hardware/Excel-verified until the user completes a follow-up smoke test.



## 2026-10-13 checkpoint — K40 bulk import + unmapping consistency

Feature branch `feature/ams-iot-transfer-hardening` (not merged/deployed):
- Device bulk import previously inserted only `employees` and `device_user_mapping` rows without retrying existing `raw_device_events` with `ingest_status='unmatched'`. Now it reprocesses those **locally staged** events for each newly created mapping, surfaces imported/unmatched/error counts, and lists created AMS identities. Partial reconciliation errors return explicit warnings without rolling back already committed identity rows.
- K40 attendance **only on the physical terminal** cannot be recovered by mapping alone; the bulk result now provides a user-initiated **Pull K40 attendance into Records** action, reusing the existing pull-logs endpoint. This triggers no automatic fingerprint/user changes and does not silently read device history without the operator's click.
- Device Users, Attendance/Records and Employees views subscribe to `device:users-bulk-imported` and relevant mapped/unmapped updates so lists refresh across signed-in clients.
- Unlink previously removed `device_user_mapping` but left its legacy `employees.device_enroll_id`; bulk preview could then consider that K40 ID a conflict. Shared `unlinkMappingRecord` helper now atomically removes the mapping and clears legacy enrollment only if matching the removed ID and no other device mapping for that employee requires the ID. Both the Device Users unlink route and legacy mapping delete route use this helper.
- **Data protection:** unmapping does **not** delete the AMS employee row, previously imported attendance, or physical K40 user. For an unwanted local employee, employee archival/removal is a distinct explicitly confirmed action; do not conflate unlinking with history deletion or claim old attendance vanishes.
- New regression files: `backend/test/deviceMappingCleanup.test.js`, extra `backend/test/deviceBulkImport.test.js` cases, and `frontend/test/deviceBulkImportFlow.test.mjs` added to `frontend test:records`.
- Changes were committed via GitHub connector. Full Node 22 tests, lint, web build, Cloudflare verification and live K40 read-only acceptance remain pending. No live database or K40 was modified.



## 2026-10-13 checkpoint — simplified live Records date filters

- Records → Punch Details no longer has Today/Week/Month/Last 3 Months/All Dates/Custom Range preset buttons. Only the From and To date pickers control the query. Default is today's date (or a valid incoming `?from=YYYY-MM-DD&to=YYYY-MM-DD` link), while department and employee dropdowns continue filtering immediately.
- Records → Attendance Table no longer has draft filter state or Apply/Reset. Changing either From/To date, employee or department sends the updated query without confirmation. Dates are shared between Punch Details and Attendance Table when switching tabs. When a new From crosses the old To (or vice versa), the other endpoint automatically follows it. Dates remain AD at API level with BS calendar display support.
- Shared `attendanceRangeError` validates empty, malformed, inverted and >93-day ranges before requesting the formatted table or exporting. Formatted API responses are protected from stale async results overwriting newer filters; refresh uses the same protection.
- Daily Summary retains its separate single-day picker because its endpoint is day-scoped. Manual Refresh is preserved for connectivity failures; live filter reloading does **not** depend on Socket.IO availability.
- Regression coverage in `frontend/test/attendanceLiveFilters.test.mjs`, wired into `frontend test:records`. Changes on `feature/ams-iot-transfer-hardening`, not deployed/merged. **Frontend Node22 build/lint/tests and browser screenshots still require verification in the Windows checkout.** No physical K40, DB, or attendance history modified.



## 2026-10-13 checkpoint — K40 Check Out reported as Check In

Users reported that two employees' 2026-10-13 14:08 punches appeared as `check_in` while they reportedly pressed Check Out on the physical terminal; the Attendance Table displayed "Mis-press check_in at slot out1".

**Code audit findings:**
- `backend/src/services/device/zkteco.js` historically read the `zkteco-js` `state` field and mapped `0=check_in`, `1=check_out`, `2=break_out`, `3=break_in`, `4=OT in`, `5=OT out`. This agrees with the ZKTeco punch-state protocol. The library's `type` field is verification method, not checkout status. **No evidence of an inverted state mapping was found.**
- `syncService.syncSingleRecord` previously accepted a connector-supplied `checkType` as long as the raw status was in 0–5. A contradictory value (raw `state=1` and `checkType=check_in`) could therefore be inserted. The new shared `device/punchState.js` validates the interpreted type and overtime bit against the raw status. Contradictions remain in `raw_device_events` with diagnostic `error` status and are NOT inserted into `attendance_records`. Normal manual/pull/realtime records keep their previous meaning.
- `formattedAttendanceService.cleanPunches` previously called any unexpected punch in the fixed four-slot sequence a "Mis-press". This is a **heuristic, not proof of operator error**. The wording now describes the unexpected stored type and instructs review. The server exposes read-only `raw_device_events.raw_state` on anomalies, and the UI has a "K40 Raw State" column to distinguish original device status from mapped record type. Neither layer automatically converts a check-in to a check-out or edits old attendance.
- Added `backend/test/devicePunchState.test.js`, expanded `backend/test/formattedAttendanceService.test.js`. These are committed on feature branch; local Node 22 test run, build, live K40 comparison **pending**. No K40 commands, live DB writes, backfills, or corrective edits were performed.
- **Next verification:** after pulling/building, inspect Records → Attendance Table → Exceptions/Anomalies → "K40 Raw State" for the two 14:08 punches:
  - raw `0 · Check In` with stored `check_in`: importer faithfully followed device-reported status; check K40 punch mode/function-key settings. A human-selected checkout not recorded as state 1 is a terminal configuration/operator workflow problem until proven otherwise.
  - raw `1 · Check Out` with stored `check_in`: historical mismatch needs a supervised, audited correction; inspect original event and related import path, never bulk-auto-rewrite.
  - "Not available": no raw linked device event; investigate event source/mapping before drawing conclusions.



## 2026-10-13 checkpoint — move functional Attendance Table settings to global Settings

- Reviewed Records → Attendance Table → Settings. The four controls are functional and already persisted as `system_settings` keys: `formatted_standard_check_in`, `formatted_standard_check_out`, `standard_lunch_minutes`, `formatted_correction_window_minutes`. `formattedAttendanceService.buildFormattedRecord` reads them via `getCachedSettings()` and applies them to D1/D2/D3, working-hour and anomalous punch detection. Changing them does **not** set K40 punch modes or rewrite raw attendance.
- These same four keys were already available within the main `/settings` page under Attendance Rules, making the nested Attendance settings form unnecessary and confusing. Kept the storage keys unchanged and regrouped metadata into a dedicated **Settings → Attendance Table** section, with descriptions and a link back to Records → Attendance Table.
- Deleted the nested Settings tab and duplicate `PUT /settings` handler/form in `FormattedAttendanceTable.jsx`. Records now retains only **Attendance Table** and **Exceptions / Anomalies** sub-tabs. Removed the orphan `onSettingsChanged` prop. Main Settings continues to use the existing validated UX for dirty state, save/discard and the same backend `PUT /settings` API.
- Included regression tests: `backend/test/formattedAttendanceSettingsLocation.test.js` verifies category metadata and real formula inputs, and `frontend/test/attendanceSettingsLocation.test.mjs` checks the moved navigation and absence of the duplicate form. Added frontend test to `test:records`.
- Fixed an unrelated missing `toDateStrLocal` import in `Attendance.jsx` observed during the edit (used in fallback initial date calculation).
- No DB migration, device writes, or live attendance mutations. Source verification completed; **Node22 test/build/lint and user browser acceptance are pending** (repository checkout is not mounted in this execution environment).


## 2026-10-13 — Emergency device-user import deletion removal (PR review pending)

**Base:** `feature/ams-iot-transfer-hardening` at `863951715aeb472121ef5f90a4d587e58dfd0632`. **Work branch:** `fix/ams-safe-single-user-import-20261013`. No original `E:\AMS` checkout, live SQLite database, installed Desktop executable, physical K40 or production deployment changed.

**Code:** Found that the single-device-user-to-AMS import catch block still hard-deleted a newly inserted employee if mapping creation failed. Replaced it with `commitDeviceUserImport`, which saves new AMS employee and mapping rows in one local SQLite transaction and rolls back uncommitted work on error; no employee `DELETE` is issued. This is not a physical-device user creation. Existing mapping and attendance records are not intentionally changed in this phase. Added SQL.js regression tests covering failed mapping, existing employee/history survival and a successful commit. Hardened `scripts/verify-safety-release.ps1` to reject employee hard-delete SQL in any executable backend source. README no longer advertises obsolete physical terminal user deletion.

**Verification:** Source syntax parsing passed for changed JS files. GitHub-connected source search of 60+ relevant backend files found no further executable K40 user writes/deletion or `DELETE FROM employees` matches in the inspected files; it is **not a runtime or exhaustive dynamic action test**. The new test and full Node 22 Windows release gate have **not been executed** in this environment. The existing safety remediation phase 0–3 changes remain unmerged on the active feature branch; this fix should be reviewed into that branch only after a green isolated gate.

**Remaining blockers (no change):** isolated Node 22 `verify-safety-release.ps1` result and backend/frontend/Desktop tests; protected backup of the **correct** web/demo vs installed Desktop SQLite file; stale installed backend/EXE replacement plan; manual browser/Cloudflare/desktop acceptance, Excel repair-dialog reproduction, real K40 roster/checkout investigation using authorized read-only tools, gateway pairing review, import partial-transaction semantics, CI runner availability and previous missing biometric enrollment recovery via authorized backup or re-enrollment. No whole-device data reset or record deletion is authorized.

**Next exact action:** In a clean test checkout, `git fetch origin` then `git switch fix/ams-safe-single-user-import-20261013` and run `powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\verify-safety-release.ps1` with the backend stopped. Review output before merge/installer/production restart. See `docs/SAFETY_REMEDIATION_PHASES_2026-10-13.md`.


## 2026-10-13 — Operator safety gate: 204/205 backend pass; obsolete archive test corrected (RETEST PENDING)

Operator checked out `fix/ams-safe-single-user-import-20261013` into `E:\AMS-cloud-relay-test` and executed `scripts/verify-safety-release.ps1`. The first stage reported **205 backend tests: 204 passed, 1 failed**. The single failure was `backend/test/dataPreservation.test.js` calling `employeeRepository.remove(1)`, an archive/delete method deliberately removed in the emergency safety phase. The new atomic single-user import tests **3/3 passed**. The script stopped correctly after failed backend tests; frontend regressions, lint, production build and Desktop static checks did **not** run in that invocation.

On this draft PR branch, replaced that obsolete archive test with a real Express DELETE-route-handler refusal assertion: legacy `DELETE /employees/:id` returns HTTP 405 and `EMPLOYEE_DELETE_REMOVED`, the removed repository helper remains absent, and a seeded employee, saved mapping and historical punch remain unchanged in disposable SQLite. Do **not** reintroduce `employeeRepository.remove()` to make a stale test pass. Source JavaScript parsed successfully, but **the replacement test has NOT YET RUN**. Other data-preservation tests remain unchanged.

The operator's shell printed `node --version = v24.19.0` *before* launching the script. The safety script itself conditionally prepends a portable Node 22 directory and rejects versions outside supported Node 22. Because backend tests executed, its Node version gate passed; however the console did not show which executable was selected. The script now prints the actual selected Node path/version before tests. Never treat an external `node --version` as proof of the runtime used inside the gate.

**Next:** in the same isolated **clean** worktree with the backend stopped, fetch and fast-forward the same branch, then rerun `powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\verify-safety-release.ps1`. Expect the replacement employee DELETE test to pass and the gate to proceed through frontend and Desktop checks; no green outcome is claimed until operator output is reviewed. Do not start or install old unsafe builds, operate K40, or touch production SQLite in order to test.


## 2026-10-13 — Windows safety regression gate PASSED (operator-provided evidence)

**Verified branch/commit:** `fix/ams-safe-single-user-import-20261013` at `7769a959cc4f32dd89fe70d6242bc77956993c7` (console showed fast-forward to `7769a95` before testing). **Host:** `E:\AMS-cloud-relay-test`; supported **Node `v22.23.3`** selected from `E:\AMS-phase16\.local\node-toolchain\node-v22.23.3-win-x64\node.exe`.

The operator executed `powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\verify-safety-release.ps1` and supplied the complete output. **Result: PASS** — backend **205/205**; frontend Records/safety **45/45**; lint **0 warnings / 0 errors**; Vite production build **PASS** (only an advisory about chunks over 500 kB); Desktop static checks and tests **67/67**. The corrected legacy employee DELETE refusal, preserved employee/mapping/attendance evidence, atomic device-user import rollback and the K40 read-only safety tests all passed. The script concluded `SAFETY RELEASE SOURCE TEST GATE PASSED. No K40 command was sent.` Total **317** automated tests, zero failures. This supersedes the preceding **204/205 / RETEST PENDING** entry, which is retained as historical test evidence.

**CI is still blocked before execution.** GitHub Actions run [`38438087202`](https://github.com/M-I-H-Group/Attendence-Management-System/actions/runs/38438087202) for the same commit marked failed, but all five jobs (backend, frontend, desktop, relay, bridge) have `runner_id=0`, blank `runner_name` and **zero steps**. Classify as **unrun CI**, not failed test assertions and not a green CI gate.

**Scope/limits:** The script uses disposable SQLite and never starts a deployed backend, connects to a physical K40, builds an Electron installer or opens Excel. It is not real browser clicking, database disaster recovery, Cloudflare or a physical biometric-template safety certification. The Vite bundle-size warning is a performance follow-up, not a safety-test failure.

**Next phase — preserve live evidence and operator acceptance, NO deploy/merge yet:** Confirm that old installed Web/Desktop services and any Quick Tunnel remain stopped before connecting real hardware. With services stopped, identify each actual database and make protected checksum-verified copies **without modifying originals** (web/demo and Desktop are separate); separately inventory affected K40 identities/template backups with an authorized administrator. Then test the new build on disposable DB and simulated/non-destructive device workflows, verify Excel opening, Punch Details vs Attendance Table vs Monthly Summary, all high-impact UI actions, and investigate the 2026-10-13 14:08 raw K40 status. Resolve CI runner infrastructure, collect installer provenance, and require explicit approval before merge or deployment. No previous loss of fingerprints has been reversed by source changes.


## 2026-10-13 — Phase 0 live DB discovery, evidence copy still pending

Operator ran a read-only `Test-Path` / `Get-Item` / `Get-FileHash` PowerShell inventory and reported **two existing SQLite files**:

- **Packaged Windows Desktop:** `%APPDATA%\MIH Group\AMS\data\ams.db`, 954,368 bytes, Windows local LastWriteTime 2026-10-13 **13:00:22**.
- **Cloudflare Demo:** `%LOCALAPPDATA%\AMS-Cloudflare-Demo\ams.db`, 954,368 bytes, Windows local LastWriteTime 2026-10-13 **15:48:32**.
- The test checkout `E:\AMS-cloud-relay-test\backend\data\ams.db` yielded no found-file row.
- **SHA256 hashes were not visible in the supplied terminal rendering**, possibly because PowerShell formatted mixed objects as one table. Equal sizes are not evidence of equal database contents, and neither file has yet been copied or integrity-checked in the current phase.
- Existing DB contents, identity completeness and evidence of deleted physical K40 biometric enrollment remain unverified.

**Required next safe action:** Stop/verify stopped all AMS web/demo and Desktop processes before copying either sql.js file. Create independently labeled, timestamped copies in a separate recovery folder (preferably different storage volume), compute original-before/original-after/copy SHA256 hashes and require three-way equality for each. Preserve any `.bak` images and relevant configuration as separate original evidence, but never restore, overwrite, migrate or open a live writer during the backup. Record backup paths, checksums and any failure; keep originals untouched. Authorize production rollout only after later runtime/manual/device read-only acceptance. **No backup or hardware operation has been performed by the assistant.**


## 2026-10-14 00:19 Nepal local — Four AMS recovery evidence files copied and SHA256-verified (operator log)

**Evidence folder:** `E:\AMS-Recovery-Evidence\20261014-001914`. Operator's Windows PowerShell script computed SHA256 for each existing source **before and after** the copy, checked the destination file hash equals both, and printed `Verified : True` for **all four** files. The script writes a `backup-manifest.json` in the same folder. Each file has **954,368 bytes**:

| Evidence label | Backup filename | SHA256 (full) | Result |
| --- | --- | --- | --- |
| Installed Desktop primary | `Desktop-ams.db` | `1D2449BE39CB9E8FF23757B8F42082C8E61BB84BF61EE55AF79A546546A7B09A` | Copy hash matches original before and after |
| Installed Desktop previous image | `Desktop-ams.db.bak` | `C66530A7B32330ACB0C2F741FB567D5A6A69D408BA7266F8DCB1388137E60850` | Copy hash matches original before and after |
| Cloudflare Demo primary | `Cloudflare-Demo-ams.db` | `F2AA4AEBA693B24D680AF527520326B8BC7F1DDDDB2207A524771FFBFEC58116` | Copy hash matches original before and after |
| Cloudflare Demo previous image | `Cloudflare-Demo-ams.db.bak` | `F2AA4AEBA693B24D680AF527520326B8BC7F1DDDDB2207A524771FFBFEC58116` | Copy hash matches original before and after |

**Source files:** `%APPDATA%\MIH Group\AMS\data\ams.db[.bak]` and `%LOCALAPPDATA%\AMS-Cloudflare-Demo\ams.db[.bak]`, respectively. The two primary files have different hashes despite identical sizes. The installed Desktop previous image also differs from its current primary. The Cloudflare Demo primary and its `.bak` have identical hashes. Preserve all four independently; no evidence is interchangeable with another.

**What this proves:** The operator reports successful copies with source stability and byte-for-byte hash equality, plus a written manifest. The assistant did **not** execute PowerShell or independently open these files. Confirmation that all AMS writer processes were stopped during copying is **not** present in the transcript, and SHA256 equality by itself is **not** a SQLite `integrity_check`, valid application schema check, physical biometric enrollment recovery, or proven off-disk disaster recovery.

**Next safe step:** Use an isolated read-only SQL.js/SQLite loader on the **evidence copies alone** to execute `PRAGMA integrity_check` and report table counts only; do not invoke application `initDatabase()` (it may recover/migrate/save a DB) and do not open originals via AMS. Independently verify old Web/Desktop instances cannot reach the K40; investigate affected enrollments via authorized read-only procedures. Next, safe disposable-data/browser/Desktop manual acceptance and real Excel verification. Keep draft PR #12 unmerged and no production restart/installer.


## 2026-10-14 — Offline SQL.js integrity and foreign-key validation: ALL FOUR EVIDENCE COPIES PASS

**Evidence:** Operator ran an isolated Node.js/sql.js script directly against the four **copied** files in `E:\AMS-Recovery-Evidence\20261014-001914`. The script reads each file as bytes into an in-memory `new SQL.Database(...)`, runs `PRAGMA integrity_check`, `PRAGMA foreign_key_check`, counts selected tables, and closes the in-memory handle. It did **not** call AMS's `initDatabase()`, point `AMS_DB_PATH` at live data, start a server, or communicate with K40. Every file reported `integrity: "OK"` and `foreignKeyIssues: 0`.

| Evidence copy | Integrity | FK violations | employees | attendance_records | device_user_mapping | raw_device_events |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Desktop-ams.db | OK | 0 | 4 | 402 | 4 | 622 |
| Desktop-ams.db.bak | OK | 0 | 4 | 402 | 4 | 622 |
| Cloudflare-Demo-ams.db | OK | 0 | 4 | 407 | 2 | 627 |
| Cloudflare-Demo-ams.db.bak | OK | 0 | 4 | 407 | 2 | 627 |

**Result:** 4/4 structurally readable; 0 detected SQLite integrity and declared foreign-key problems. The Demo primary has **five more attendance records**, **five more raw device events** and **two fewer device-user mappings** than the Desktop primary, despite equal employee counts. Because these are **separate AMS SQLite installations**, these count differences do **not** alone establish accidental loss, corruption, legitimate recency, matching employee identities, or which data is authoritative. Do not automatically copy, merge, import or rewrite either database. Desktop primary and prior `.bak` have distinct SHA256 hashes though equal counts, indicating some byte difference; Demo primary and Demo `.bak` SHA256 hashes were identical in the earlier hash check.

**Status:** The **hashed-backup and offline SQLite-integrity sub-gates PASS**. Still pending: verify old process shutdown/disconnection from K40 at the time of operation, make an independent external evidence copy, investigate physical K40 enrollment/template loss, assess source-of-truth and date distribution on the two **backups only**, test real Web/Desktop UI buttons with disposable data, actual Excel open, Cloudflare auth/pairing and read-only hardware acceptance, GitHub CI runner execution, and release sign-off. Do not mark incident closed or install an old build. PR #12 remains draft/unmerged.


## 2026-10-14 — Backup-only daily comparison isolates Demo surplus to October 13 (operator evidence)

An operator ran in-memory sql.js reads against `E:\AMS-Recovery-Evidence\20261014-001914\Desktop-ams.db` and `Cloudflare-Demo-ams.db`, grouped by `substr(attendance_records.check_time, 1, 10)` and `substr(raw_device_events.normalized_check_time, 1, 10)`. Only one day had differing counts:

| Date | Table | Desktop | Cloudflare Demo | Demo minus Desktop |
| --- | --- | ---: | ---: | ---: |
| `2026-10-13` | `attendance_records` | 2 | 7 | +5 |
| `2026-10-13` | `raw_device_events` | 2 | 7 | +5 |

**Overall raw-event statuses:** Desktop `imported=402`, `unmatched=220`; Demo `imported=407`, `unmatched=220`. This is a consistent **aggregate accounting difference** of +5 imported events and +5 saved attendance records in Demo, but **not record-level proof** that the same five identities or timestamps explain both differences; unchanged aggregate unmatched totals do not prove identical unmatched event sets. Two additional Desktop mapping rows remain a separate unresolved difference.

**Safety decision:** Retain both database images and their original backups without modification; do **not** copy, merge, de-duplicate, backfill, run an import, or update K40 from these counts. Next check can compare privacy-safe derived event fingerprints, raw `0/1` punch states, normalized timestamps, and mapping counts from the **copies alone**; source-generated `ingest_key` includes the local AMS `device_id` and is **not a reliable cross-installation identity**, so do not rely on it for equality across these installations. Keep the ~14:08 Check Out incident open until actual raw state has been verified. The physical K40 biometric-enrollment loss also remains unresolved.

**Previous verified gates unchanged:** 317 automated Windows safety tests passed at application commit `7769a95`, four independent hash-verified evidence copies, four offline SQLite integrity checks OK, foreign-key issues zero. CI runners, old binary disconnection, real UI, Excel, live **read-only** hardware and authorization remain pending.


## 2026-10-14 — Backup-only record fingerprint comparison: five Demo-only raw events, mapping pairs differ

Operator ran a JavaScript/sql.js comparison directly against the protected **Desktop and Demo copies** only. The cross-installation raw-event fingerprint used `enroll_id`, `device_record_id`, normalized/raw timestamps, raw `state`, and `verify_mode` (excluding installation-local `device_id`); the mapping fingerprint used `employees.employee_id` plus `device_user_mapping.device_user_id`. Neither fingerprint is an independently verified hardware identity and fingerprint collisions/representation differences remain possible.

**October 13 raw-event result:** **2 shared, 0 Desktop-only, 5 Demo-only**. These are the five Demo-only rows, all `imported` and with non-null `attendance_record_id` in the saved Demo raw-event table:

| Local event timestamp | Saved raw state | Saved check_type | Operator-provided fingerprint |
| --- | --- | --- | --- |
| 2026-10-13 14:08:27 | `0` | `check_in` | `0f3952cae1f6fd53` |
| 2026-10-13 14:08:31 | `0` | `check_in` | `2cff6da531042934` |
| 2026-10-13 14:33:20 | `0` | `check_in` | `09ad4c3d359890af` |
| 2026-10-13 14:33:22 | `0` | `check_in` | `7ced429e0b4585f2` |
| 2026-10-13 15:34:37 | `1` | `check_out` | `5bb43f6539ff1dfd` |

**Disputed 14:08 checkouts:** Under `backend/src/services/device/punchState.js`, raw K40 `0` maps to Check In, and raw `1` maps to Check Out. The two **saved** 14:08 raw-event records report `0` and were stored as `check_in`, so no importer inversion is supported **for these particular saved records**. This is still *application-captured raw evidence*, not an independently retrieved live device audit proving which terminal mode/function button employees actually pressed. Do not reinterpret either event as a checkout or modify payroll based on this alone. Read-only investigation of terminal mode settings and original punches remains pending.

**Mapping-pair result:** **0 shared pairs; 4 Desktop-only pairs and 2 Demo-only pairs** under the mapping fingerprint, which combines **local AMS employee code with device enroll ID**. This **does not establish that the underlying physical enroll IDs differ**, since employee codes might differ between installations or local mappings may have been imported independently. More diagnosis is needed, separately comparing (a) anonymized employee codes present in both databases, (b) anonymized enrollment IDs present in both databases, (c) approved employee-code/enrollment pairs and device identity. No employee, attendance or K40 record was changed.

**Gates:** All prior 317 source tests and four backed-up SQLite integrity checks remain passed; mapping identity, completeness of linked attendance, old-process isolation, runtime button matrix, actual Excel, CI runner and K40 biometric enrollment restoration remain open. Neither backup should be used to overwrite the other, and PR #12 remains draft.


## 2026-10-14 — Identity-mapping collisions and one mismatched linked punch (backup-only evidence, P0 review)

Operator supplied **cross-copy employee-code/enroll-ID comparisons using per-run HMAC pseudonyms**, plus referential comparison of five Demo-only raw events to their saved attendance rows. **2 of 4 employee codes overlap** across database employee tables; **2 enrolled K40 user IDs overlap** across their mapping rows. **No complete (employee code, enroll ID) mapping pair overlaps** (Desktop 4 / Demo 2 mappings). Within the same command/run:

- Desktop employee-code tag `92bd74cca30a` => enroll tag `2e1a62b8f5f3`; Demo **the same employee code** => `4e96da3b8928`. Desktop associates enroll `4e96da3b8928` with **different** employee-code tag `b72dc74ec221`.
- Desktop enroll `fe16ad56ab28` maps to employee-code tag `9e771290105a`; Demo **the same enroll** maps to employee-code tag `8a5fca0d70c3`.
- The tags are **ephemeral per-run pseudonyms**; cannot compare them with future independently generated tags. **Physical device serial/identity still must be verified** before declaring that a shared enrollment is the same *physical* person. The evidence demonstrates **cross-database mapping disagreement**, not that any database is automatically authoritative or that an AMS delete caused the discrepancy.

**Five additional Demo events' attendance-link checks:** all five raw rows have a linked attendance ID and match its `employee_id`. Four also match type and exact timestamp. The row for `2026-10-13 14:08:27` (`raw_state='0'`, `raw check_type='check_in'`) has **linked attendance check_type mismatch AND timestamp mismatch**; employee matches. The other `14:08:31`, `14:33:20`, `14:33:22` and `15:34:37` all match employee/type/time. No actual saved linked attendance type/time was disclosed, so the cause and current paid-hour consequence are **unknown**.

**Code inspection (read only):** `backend/src/controllers/attendanceController.js` allows authorized, reason-required manual attendance updates and writes `attendance_audit_log` with before/after snapshots via `attendanceAuditRepository.recordMutation`. `attendanceChangeRepository.appendEvent` writes the newer `attendance_change_events` ledger in the same transaction. Such a correction could explain why an immutable original raw event no longer has the same type/time as its current attendance record; **not established until the copied DB audit history is examined**. Do not rewrite the raw state or silently alter the attendance to force agreement. Raw 14:08:27 state `0` still means originally captured Check In; the live K40 key/mode selected was not observed.

**P0 protection:** block any automatic cross-installation employee matching, bulk import or attendance reconciliation by employee code or enroll ID alone until source device identity and operator-approved employee matching are verified. Do not change physical K40 enrollments, databases or payroll from the evidence. Next: use the protected **Demo backup in-memory only** to read **sanitized** linked attendance type/time plus `attendance_audit_log` and `attendance_change_events` entries for this single attendance ID, output **no raw employee IDs/codes, names, notes, reason text or device IPs**; if no audit event, distinguish possible early-record mutation, duplicate-link, or data migration and investigate without assumption. All prior source/test/backup gate results unchanged; release remains blocked.


## 2026-10-14 — October 13 14:08:27 discrepancy confirmed as audited attendance override (backup evidence)

Operator performed **read-only sql.js inspection of the protected Cloudflare Demo evidence copy** for exactly one raw-device event at `2026-10-13 14:08:27`. Evidence:

| Field | Original raw device event | Linked saved attendance row |
| --- | --- | --- |
| Timestamp | `2026-10-13 14:08:27` | `2026-10-13 14:08:00` |
| Type | `check_in` | `check_out` |
| K40 raw state | `0` (Check In) | unchanged in raw-event row |
| Attendance `source` | original device evidence | `override` |
| Employee association | identical | identical |
| Ingest key | identical | identical |

**Audit evidence:** Both `attendance_audit_log` and `attendance_change_events` contain **exactly one `update`** for the linked attendance ID, with consistent before snapshot `{time:'2026-10-13 14:08:27',type:'check_in'}` and after snapshot `{time:'2026-10-13 14:08:00',type:'check_out'}`. Both report `reasonRecorded=true`, `actorRecorded=true`. Recorded timestamps are `2026-10-13 10:03:32` and `2026-10-13 10:03:32.092`, respectively (do not compare these with punch wall-clock times without checking timezone convention). The terminal command deliberately suppressed operator names/identifiers and free-text reasons.

**Conclusion:** The previously unexplained raw/linked-attendance type-time mismatch is **explained by a logged override**, with original raw state still present; there is **no evidence from this record** that the original importer silently converted raw Check In to Check Out. **Operator authorization/accuracy is NOT established** merely because a reason/actor was recorded. The original disputed terminal key/mode use is still not proven, and any payroll consequences must be reviewed by an authorized operator. Keep this correction; do not automatically reverse or copy it.

**Still open:** Cross-installation identity-map conflicts (0 shared employee-code/enroll pairs despite some shared individual keys), whether both original writer processes were stopped during backup, physical K40 enrollment/template-loss investigation, remaining `unmatched` raw events, button-by-button runtime acceptance, Excel/Cloudflare/CI/integrity of actual deployment. Preserve both DBs and their hashed backups as independent evidence. 317/317 Windows source tests, four SHA256-verified backups, four SQLite integrity and FK checks remain passed. Draft PR #12 stays unmerged.


## 2026-10-14 — User-requested separation: AMS employee edit vs explicit K40 Add/Edit

**Operator requirement changed:** Restore K40 **Add physical user / Edit physical user** as **separate device-management actions**, while **Employees → Edit** and device-to-employee mapping edits must remain **AMS-local only**. Always warn and request explicit acknowledgement before an actual physical K40 roster change. **Physical user deletion, clear-logs, restart and old implicit Push/Sync remain removed.**

**Committed on draft safety branch `fix/ams-safe-single-user-import-20261013` (not deployed):**
- New `backend/src/services/device/deviceRosterWrite.js`: fail-closed physical roster writer with `AMS_ENABLE_K40_USER_WRITES=true` **OFF by default**, exact server-side `WRITE TO K40` confirmation, live device roster re-read, unique enrollment-ID check, allocate `max UID + 1` for new users, immutable UID/user-ID on edits, stale UID/name rejection, SDK `setUser` write and post-write roster verification. Only new standard users (role 0, no PIN/card) and **existing user name edits** are exposed. Existing PIN/role/card arguments are preserved by reading current device values; if unavailable, refuse to edit rather than write guessed defaults. Privileged account editing is refused. This does **not** claim biometric-template preservation and does not send template data.
- Direct connector `zktecoAdapter.js` and remote office Bridge `bridgeZktecoAdapter.js` / `bridgeRuntime.js` invoke that isolated helper only on explicit `setDeviceUser` action. **Bridge office process must be independently opted-in** via the same environment flag. No physical DELETE method was restored.
- `deviceUserService.writePhysicalDeviceUser`, `deviceMappingController` and `routes/deviceMappings.js` expose explicitly confirmed POST `/api/devices/:deviceId/users` and PUT `/api/devices/:deviceId/users/:deviceUserId` (both authenticated by global API auth). Calls first refuse unless flag/confirmation are set, then require device active. **No automatic AMS employee creation, mapping mutation, or local employee-edit-to-device sync** occurs. Existing physical K40 DELETE route still returns 405.
- `frontend/src/features/devices/DeviceUsersPanel.jsx` now offers **Add K40 User** and a physically separate modal, with clear hardware/device identification, warning that PIN/card/biometric templates may be affected by firmware, and typed `WRITE TO K40` confirmation before submit. `DeviceUserDetailsModal.jsx` exposes **Edit K40 user name** only for real physical user entries. The AMS Employees edit path was not changed.
- `backend/test/deviceRosterWrite.test.js` added offline fake-SDK tests for opt-in, confirmation, create, guarded name edit, collision/stale/hidden credential/admin refusals and post-write read-back failure. Static backend/frontend safety assertions updated to permit this **single explicit guarded writer** while banning physical DELETE/clear/restart and unapproved writes elsewhere. `scripts/verify-safety-release.ps1` now checks only the designated writer may call `.setUser(` and forces K40 writes **OFF** while running the full source-test gate. README was updated to describe the two distinct database targets.

**Verification actually performed in this assistant session:** GitHub source reads; `new Function()` JS **syntax parse passed** for nine affected backend files including both tests; V8 fake-device simulation exercised default-disabled (0 calls), successful create with unused UID, successful name edit keeping PIN/role/card/UID and stale-UID rejection before any SDK call. **Full Node 22 regression suite, Vite lint/build, Desktop checks, live simulator/hardware effects, and real K40 fingerprint/PIN retention have NOT been verified for these latest commits.** Previous 317-test PASS is for the *older* source commit and must **not** be attributed to this new feature.

**STOP-SHIP SAFETY:** do not enable the `AMS_ENABLE_K40_USER_WRITES` flag, merge/release/install the new code, contact the real production K40 with a write, or use an enrolled production user for testing until a supervised **sacrificial device/user** test confirms SDK `setUser` preserves fingerprint templates/PIN/card and the office/Bridge path reliably returns the updated roster. The earlier physical enrollment-loss incident and cross-installation mapping conflicts remain unresolved. No production application, SQLite file or K40 hardware was touched by these source edits.

## 2026-10-14 — Operator Windows K40 Add/Edit safety gate PASS: 325 of 325 tests

**Actual Windows operator evidence from pasted PowerShell log:** In `E:\AMS-cloud-relay-test`, an initial clean `git status --short`, `git fetch origin`, and `git pull --ff-only origin fix/ams-safe-single-user-import-20261013` fast-forwarded source from `7769a95` to **`863e593`** (the code-and-doc revision under review). The script `scripts/verify-safety-release.ps1` automatically used **Node v22.23.3**, configured a **temporary SQLite** path and `AMS_ENABLE_K40_USER_WRITES=false`. It explicitly did not start the AMS server or issue commands to the K40.

**FULL Windows gate results at checkout `863e593`:**
- **Backend Node tests 213/213 PASS**, including eight new fake-K40 `deviceRosterWrite.test.js` scenarios: default-OFF; typed confirmation; unused UID allocation; name-only edit preserving UID/enrollment/PIN/privilege/card SDK arguments; stale UID/name/duplicate/hidden credentials/privileged refusals; padded ID collision; masked PIN refusal; readback failure with no destructive rollback.
- **Frontend tests 45/45 PASS**, including the separation of explicit warned K40 Add/Edit from local-only Employees → Edit and absence of physical delete/legacy push controls.
- **Frontend oxlint 0 warnings, 0 errors.**
- **Vite 8.2.1 production frontend build PASS**, with a non-blocking warning about a JavaScript chunk over 500 kB.
- **Desktop syntax checks and 67/67 Desktop Node tests PASS.**
- **Total: 325 tests passed, zero failed.** Gate ended `SAFETY RELEASE SOURCE TEST GATE PASSED. No K40 command was sent.`

**Interpretation:** Current requested separate K40 Add/Edit **code and automated fake-device safety tests now pass**. This replaces the previously pending full-Node22-suite checkpoint for that code revision; do not treat the preexisting 317-test result as the latest. **Still NOT proved:** actual browser/Desktop interaction correctness, physical K40 firmware `setUser` safety and fingerprint-template retention, office Bridge live connection, Microsoft Excel acceptance, CI job execution, installation/update and production release. `AMS_ENABLE_K40_USER_WRITES` must remain **OFF** until an authorized isolated sacrificial terminal/user test, real biometric verification and release decision. The installed older AMS software was not rebuilt or deployed here. Original AMS databases, backup evidence and physical K40 were not operated on or altered by this test run. Identity mapping discrepancy across installed Desktop/Demo remains STOP-SHIP for automatic cross-install transfers.


## 2026-10-14 — Operator-requested default-available K40 Add/Edit with warning on Save

The operator explicitly requested that the existing `Devices → Device Users → Add K40 User` and `Edit K40 user name` controls should **always be available by default**, and a visible confirmation warning should appear **on Save**. The earlier added global flag `AMS_ENABLE_K40_USER_WRITES` is deliberately **removed from production code and release scripts**. This supersedes earlier draft entries asserting the flag is mandatory or physical writes are always default-OFF.

**Committed code:**
- `backend/src/services/device/deviceRosterWrite.js` no longer checks an environment flag. Every SDK `setUser` call still requires an explicit strict-boolean `confirm_device_write === true` in the request, validated within the direct/office-Bridge isolated physical-device command. The active-device, unique ID, stale-user UID/name, unchanged existing ID, PIN/card/role safety and post-write roster checks remain.
- `backend/src/services/device/deviceUserService.js` checks `confirm_device_write === true` **before opening device connector**; physical changes are still completely separate from AMS Employees edits, AMS mapping edits, and automatic sync.
- `frontend/src/features/devices/DeviceUsersPanel.jsx`: form Add/Edit buttons are normally available for connected active devices. Save first opens a **second explicit ConfirmDialog** naming physical K40, user ID and requested change; `Cancel` does not send any HTTP write; only `Confirm K40 Add` / `Confirm K40 Edit` sends the POST/PUT with boolean confirmation. The new form itself also warns about possible firmware biometric effects. The old typed `WRITE TO K40` input is removed. No physical delete/clear/restart is restored.
- `backend/test/deviceRosterWrite.test.js`, `backend/test/criticalSafetyActions.test.js`, `frontend/test/safetyActions.test.mjs`, `scripts/verify-safety-release.ps1` and README updated to assert **warning-on-save with no environment opt-in**, retain the one allowed isolated `.setUser` path and prohibit deletion and automated local-employee pushes.

**Verification status at writing:** GitHub code committed on **unmerged draft PR #12**; previous **325/325 Windows safety gate passed on the *prior* flag-gated version** at code revision `863e593`, NOT on this newer no-flag revision. Repeat full isolated Windows source gate against latest PR head before claiming current automated tests are green; physical K40/biometric/installed Desktop acceptance remains UNTESTED. The original physical biometric loss remains unresolved; a warning and `getUsers` confirmation alone do **not** establish that `setUser` preserves templates. Do not test on existing production enrollments without verified biometric recovery. No live K40, production DB or installed binary was touched by these GitHub source edits.


## 2026-10-14 — Default-available K40 Add/Edit warning-on-Save revision: Windows 325/325 PASS

**Operator execution evidence:** In `E:\AMS-cloud-relay-test`, `git status --short` emitted no changes; a `git pull --ff-only origin fix/ams-safe-single-user-import-20261013` fast-forwarded `863e593` to **`2dc4a6a`**. The user then ran `powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\verify-safety-release.ps1`, using portable **Node v22.23.3**. It printed `SAFETY RELEASE SOURCE TEST GATE PASSED. No K40 command was sent.`

**Full current-source results at `2dc4a6a`:** backend **213 PASS / 0 fail**, frontend **45 PASS / 0 fail**, Desktop **67 PASS / 0 fail**, total **325/325 PASS**; frontend `oxlint` **0 errors, 0 warnings**; Vite 8.2.1 production frontend build **successful**. A Vite >500 kB minified chunk advisory is nonblocking. Tests exercised the **default-available, explicitly confirmed hardware write workflow**, including unconfirmed/incorrectly typed request denial, simulated new UID allocation, simulated profile name edit preserving UID/PIN/role/card SDK arguments, duplicate/stale/hidden PIN failures, and frontend static assertions for Cancel/Confirm dialog. This replaces the previous statement that `2dc4a6a` had not been retested.

**Important scope boundary:** This was an offline/temp-SQLite/mock/source safety-gate pass. It did **not** start an AMS application instance, verify actual clicks in a browser/Electron, run physical K40 Add/Edit, observe fingerprint-template retention, open XLSX in Microsoft Excel, validate live office Bridge or CI runners, merge the PR, or deploy an installer. Actual `zkteco-js setUser` fingerprint-side effects are **unknown**; use only a backed-up sacrificial identity/terminal for supervised physical testing. The Desktop and Cloudflare Demo employee-code/device-enrollment mapping conflicts remain unresolved, and no production DB or biometric enrollment was changed by this run. Keep PR #12 draft/unmerged.


## 2026-10-14 — Physically isolated browser/API acceptance scaffold committed (not yet executed)

**Operator agreed to next phase (“okay then”).** Created an isolated source-controlled acceptance environment on unmerged safety PR #12 that never uses the installed Desktop executable or original AMS SQLite; actual Windows runtime testing still needs execution. The previous 325/325 Windows suite pass applies to the code *before* these new acceptance files.

**New files:** `backend/src/config/acceptanceIsolation.js` enforces acceptance-only `NODE_ENV=test`, mock-only device transport, per-run uniquely named child of OS temp dir and SQLite `ams.db`, exact loopback frontend origin, protected paths, authenticated test admin, and rejects unintended flags/locations; `backend/src/services/device/connectors/mockZktecoAdapter.js` stores fake physical users strictly in memory; `backend/test/acceptanceIsolation.test.js` asserts fail-closed startup constraints. `scripts/start-isolated-ams-acceptance.ps1` launches the browser-facing app on 127.0.0.1:15991 with a fresh disposable DB and one-time generated login; `scripts/run-isolated-ams-api-tests.mjs` spawns an actual local HTTP backend and tests 20+ safety/authorization/device/employee action checks on its fake connector.

**Changed:** `backend/src/server.js` validates the mode *before database imports*, binds acceptance-only to 127.0.0.1, suppresses auto device connect and daily background reconciliation; registry selects mock connector first in this verified mode; `deviceDiagnostics.js` simulates Test Connection rather than opening a real socket; obsolete route comment corrected. Normal production startup behavior outside explicit isolated mode unchanged. No source called the real K40, no installed exe was launched, no DB migrated/merged/altered, no physical enrollment write.

**Current status:** New backend and runner syntax/source checks passed; **new 325+ backend source tests and runtime HTTP script have not yet executed on the operator's Node22 checkout**. Operator commands are in `docs/REMAINING_WORK_AND_RELEASE_PLAN.md`. A successful future HTTP test will validate real backend endpoint behavior on disposable SQLite/mock K40, but **not actual browser visual clicks**. The hardware fingerprint-template regression hazard and installed Desktop/Demo cross-DB identity conflicts remain major independent release blockers.


## 2026-10-14 — First isolated HTTP acceptance run failed at backend readiness; diagnostic fix committed

**Actual operator PowerShell log:** `git status --short` had no changes; `git pull --ff-only origin fix/ams-safe-single-user-import-20261013` said "Already up to date". Running `node scripts/run-isolated-ams-api-tests.mjs` then emitted **`FAILED isolated AMS HTTP acceptance: Isolated backend failed to start.`**, with **no captured backend stdout or stderr** and **zero PASS assertions**. This means the harness's readiness polling did not observe an `/api/health` 200; it does **not** establish why or prove an employee, device, or K40 feature is defective. No backend exception/OS spawn detail appeared. The 325 earlier Windows source tests remained valid for their earlier revision, but this new runtime test is **FAIL / BLOCKED**, not pass.

**GitHub-only remediation:** `backend/src/config/acceptanceIsolation.js` now canonicalizes the Windows OS-temp root and compares path casing safely (`fs.realpathSync` can change drive/user/temp path capitalization, although the exact operator-side cause is not proved). It **continues** to demand one newly created OS-temp database folder, reject symlinks/unexpected files/incorrect origin and require mock transport + loopback. `scripts/run-isolated-ams-api-tests.mjs` now streams isolated backend stdout/stderr to PowerShell, reports child process launch or exit failures, prints periodic readiness status and last HTTP error, and allows additional Windows antivirus/cold-start latency before a specific timeout. It still launches no real K40 SDK device. Both changes require a rerun on the operator's Windows checkout; **no confirmed green status yet**.

**Next operator action:** clean pull on the same safety branch, then rerun the single `run-isolated-ams-api-tests.mjs` command and review the now-visible child backend diagnostics. Do **not** start real AMS/old Desktop instances, enable real hardware writes or perform source import/merge while investigating this. Draft PR #12 stays unmerged; physical K40 and original SQLite evidence remain untouched.

## 2026-10-14 — Second HTTP readiness failure: in-process real-server runner committed

**Operator evidence at checked-out revision `82026b5`:** Node v22.23.3 started `scripts/run-isolated-ams-api-tests.mjs` with a newly created OS-temp SQLite and requested loopback port `63514`. Health polls returned `connect ECONNREFUSED 127.0.0.1:63514` for **all 150 attempts**; the spawned child remained alive (`exit=null; signal=null`) but emitted **NO stdout or stderr**; the runner then terminated only that child using SIGTERM. No HTTP acceptance test assertion ran, so this is still **FAIL/BLOCKED**, not pass. No evidence explains why the child hung before printing initial server logs. This does not prove the physical device was ever contacted.

**Remediation now committed (not yet operator-tested):** Removed the Windows child-process launch from `scripts/run-isolated-ams-api-tests.mjs`. It now **requires the real AMS `backend/src/server.js` in the same Node process**, after setting all verified acceptance-only environmental guards; explicitly calls exported `startServer()` and uses genuine `fetch` HTTP against the real server bound to 127.0.0.1 on a random port. `server.js` accepts `AMS_ACCEPTANCE_EMBEDDED=true` **only when the already-verified isolated mode is active**; ordinary backend/Desktop/hosted startup auto-runs as before. Added startup stage logs before temporary SQLite init, migrations, temporary login and bind, so a hang/error can be attributed to a specific stage. Runtime process closes its mock connector/Socket.IO/HTTP listener on completion and cleans only its newly created OS-temp DB. `backend/test/acceptanceIsolation.test.js` now contains static guards against reintroducing Windows `spawn()` in this acceptance runner.

**Verification of this patch:** Source syntax V8 parsed for `server.js` and new ESM runner; **real Windows Node22 HTTP run and complete current source gate still PENDING**. Crucially, the new approach eliminates reliance on the silent spawned-child readiness path but does not by itself prove backend startup will succeed. Production data, physical K40 and Desktop installer remain untouched, draft PR #12 unmerged.

## 2026-11-24 — Calendar consistency fix (isolated branch, acceptance pending)

Source review at master `19f85ef` reproduced incorrect BS labels on all 49 dated rows in a user-provided export (23 distinct AD dates); AD weekday labels were correct. Implemented shared civil-date calendar, verified 2082/2083 month data overrides, consistent forward/reverse conversion and month ranges; added calendar regression coverage. See [calendar fix notes](CALENDAR_CONSISTENCY_2026-11-24.md). Direct candidate V8 arithmetic checks passed (47849 round trips plus anchors); full Node/FE/actual Excel/installed acceptance pending. Branch `fix/ams-calendar-consistency-20261124`; no production data/hardware/schema touched. Existing raw AD records remain untouched; review historical BS-filtered exports and re-export after verified release. Future calendar rows remain provisional. Next: run focused and full checks, then manual browser/export acceptance before merge/deployment.

Calendar follow-up on the same branch: strengthened date-only range validation, centralized formatted export labels and month report defaults; documented duration-total verification and the difference between punch-slot completeness, actual elapsed working time and policy-adjusted working hours. Direct V8 focused checks passed; no payroll formula change, runtime acceptance remains pending.

### CI verification blocker
GitHub Actions for master (run 45408774783) and fix commit 3192671 (run 45409289831) reported failure across all five jobs with no recorded steps. Fetching job logs returned BlobNotFound (404). No test execution or specific regression can be established from these runs. Local Node and frontend checks plus isolated browser/export acceptance remain required before merge. Invalid Gregorian ranges now return a date-validation error rather than incorrectly reporting the 93-day range limit.

## 2026-11-25 — Calendar fix Windows verification / merge review

Tested app HEAD `286a6d3` on fix/ams-calendar-consistency-20261124, Windows Node22.23.3. Operator logs: backend 230/230 (includes 5 focused calendar tests), frontend 45/45, lint 0/0, Vite build pass, real isolated HTTP 27/27 (old runner cleanup hang remains). Connected Windows run: new calendar acceptance script 19/19, exit 0; 24 synthetic punches, six API/XLSX date triples, daily and total hours, month boundaries, BS monthly report vs explicit AD range and invalid date rejection passed. This checkpoint preserves the exact tested script and records results; no application source changes. See [calendar fix notes](CALENDAR_CONSISTENCY_2026-11-24.md). Browser clicks/Excel desktop/packaged acceptance and CI remain unverified, npm audit findings need triage (backend 5 moderate/1 high, frontend 2 high). No production data/hardware changes. Next: owner review merge and separately approve rollout; consider standalone AD/BS converter UI using existing shared calendar, no new dependency.

## 2026-11-25 — Standalone AD/BS converter follow-up

Branch `feat/ams-date-converter-20261125` based on calendar PR #14 HEAD `4000617` (stacked review; master unchanged). Scope: Settings → Regional adds a read-only, client-side converter using shared calendar, native AD input, Nepali digit input/BS picker, bilingual dates/weekdays, copy controls, Nepal-local today and warnings for non-verified years. No API calls, new packages, saved settings mutation, attendance or payroll changes. Added three converter tests to frontend test:records; actual Windows lint/build/browser and clipboard verification pending until separate checkout is available. Keep correctness PR #14 separate; merge dependency first. No live device/database actions.

## 2026-11-25 — Combined calendar update verification

PR #15 consolidated into PR #14 by fast-forwarding the original fix branch to feature revision `663aa2e76262896bf26176b310e5c3a9bac07f3f`; redundant PR #15 is closed, all commits retained. A fresh detached worktree `E:\AMS-combined-check` on Windows Node v22.23.3 ran `npm ci --prefix backend`, `npm ci --prefix frontend`, `npm run verify`, and `node --test scripts/run-isolated-calendar-acceptance.mjs` in sequence. Entire command exited 0. Backend 230/230, frontend 48/48 (includes three converter tests), lint 0 warnings/0 errors, Vite build passed (1140 modules), calendar HTTP/XLSX acceptance 19/19 (24 synthetic punches, six real API/XLSX rows, correct BS/AD/weekdays, hours/totals and month boundaries). Earlier general HTTP acceptance 27/27 on the calendar revision remains prior evidence, not a new run. Only disposable databases/mock transport used. No production deployment or data changes. GitHub Actions runs 45591235444 and 45591224896 reported failure; PR run jobs had no recorded steps, so CI is unverified rather than a passing gate. npm audit still reports backend five moderate/one high, frontend two high findings; separate triage pending. Actual browser interaction, system clipboard, Excel desktop, installed release and live hardware remain unverified. Based on passing local automated checks and owner authorization, proceed with source merge only; deployment requires separate backup/rollout verification. This checkpoint changes documentation only, not application code.

## 2026-11-25 — Stabilization phases 1–2, first safety patch

Branch `fix/ams-stabilization-20261125` from master `43a603b`. Audit priorities: database uncertain-commit handling, invalid/duplicate slot mappings, anomaly preservation, monthly report validation, separate actual vs policy-adjusted hours, ingestion timezone/dedup, historical payroll/leave, concurrent edits, global AD/BS UX, dependency and CI follow-up.

Scope: retain sql.js and existing salary formulas; fail closed on persistence error, suppress export while transaction open, restore dirty state on rollback, free statements on exceptions, avoid automatic retry/exit flush after failure, prefer existing backup over uncertain temp in missing-primary recovery; health/business API readiness and startup guard. No automatic recovery when only temp remains. Validate resolved punch IDs and strictly increasing timestamps (Auto included); invalid saved mappings remain reviewable and excluded from completed totals, new invalid mappings rejected, full Auto reset remains available, original auto anomalies preserved. Fix invalid monthly date error path. Tests added; verification pending on isolated Windows checkout. No production data, device, settings, schema or dependency changes. Native SQLite migration, full recovery/locking protocol, readiness under fault injection, classification/half-day payroll policy, leave reconciliation and concurrent edit handling remain separate work. No EXE work.

Follow-up: any leftover .tmp now blocks startup rather than risking truncation of ambiguous commit evidence. Existing database quick_check must pass; previous backup can be restored when primary is absent and no temp exists. API acceptance adds duplicate/reversed/mixed mapping rejection, valid mapping/reset and invalid monthly range checks. Manual recovery decisions remain operator-owned.

Verification at fd44eec: Windows focused 29/29 and real calendar HTTP/XLSX 22/22 passed; full backend 232/233, sole failure an imprecise 300-character source assertion matching the later COMMIT block, not actual rollback behavior. Replace it with branch-scoped assertion and retain actual SQL rollback test; add interrupted-file startup tests and real HTTP fail-closed fault acceptance. Full rerun required.

Verified milestone at `8b8ccae` (application code `fd44eec`, later changes are tests/docs): clean detached `E:\AMS-combined-check`, Windows Node 22.23.3. Full backend `node --test` 234/234, zero failures/skips; isolated calendar HTTP/XLSX acceptance 24/24, exit 0. Valid mappings/reset and four invalid mapping variants exercised over real HTTP; six API and Excel rows and totals preserved. Actual sql.js rollback/persistence tests, interrupted .tmp with/without primary preservation, and synthetic final disk fault verified. Fault makes health and business API 503, with no automatic retry and durable bytes unchanged. Focused 29/29 earlier included in final backend count. Initial full run 232/233 failed brittle source assertion, replaced with precise guard assertion plus behavioral coverage. Full combined npm verify was blocked by local approval; frontend sources/dependencies unchanged and previously tested built assets served, but no new frontend test/lint/build run. No deployment, physical device interaction or live DB mutation. Remaining: single-writer OS-level lock, real filesystem fault/crash/restart matrix, native SQLite evaluation, first failing request outcome messaging, payroll/session policy decisions, ingestion and lost-update fixes, global AD/BS and coverage. Do not claim phases 1–2 complete or merge automatically. Keep one active draft PR on this branch.

## 2026-11-25 — Stabilization next milestone: database writer ownership

Keep PR #16 and existing sql.js engine. Add exclusive local writer marker before recovery/load, canonical parent paths and refusal of linked database files; no time/PID-based automatic stale-lock removal. Clean exit releases only the exact owned marker; abnormal exit/failed persistence retains it. Prevent accidental temp truncation with exclusive create; concurrent initialization shares one wrapper. Add real multi-process tests (concurrent writer, clean shutdown/restart, forced termination and hard-link refusal), recovery runbook. All tests pending. No production DB or hardware changes. This is a cooperative atomic filesystem marker, not a kernel-held lock/lease; old AMS binaries and external writers cannot be protected. Native SQLite and classification policies remain evaluation items; no EXE work.

### Verified writer ownership milestone

Windows isolated checkout `E:\AMS-combined-check`, application revision `fa29d97`, Node v22.23.3. Full backend `node --test`: 237/237, no failures/skips (includes three new writer tests). Real HTTP/XLSX acceptance: 24/24, exit 0; mapping validation, 24 synthetic punches, six API/XLSX rows, injected persistence fault and unchanged durable bytes verified again. Concurrent process refusal, concurrent initialization, clean restart, forced kill and retained ownership marker, and hard-linked file refusal exercised in separate Node processes. Recovery runbook: `docs/AMS_DATABASE_RECOVERY.md`. No live database access or deployment. Writer protection is an atomic cooperative marker, not an OS-held lock; forced shutdown may require manual recovery, older/uncooperative writers and network filesystems are not protected. No new frontend source changes; prior built assets served; fresh frontend tests/lint/build not rerun.

### Native SQLite feasibility (evaluation only)

Real Windows Node 22.23.3 `node:sqlite` (SQLite 3.51.3) opened an offline copy of a synthetic sql.js database created using the actual migrations. All 20 original schema-table counts matched (many tables empty), quick_check passed; a synthetic probe table seeded with 1,000 records gained 50 committed rows, rolled-back row did not persist; closing and reopening the native copy with sql.js yielded 1,050 rows and integrity_check ok. 323,584-byte native file; one local sample of 50 individual writes: sql.js snapshot persistence 973 ms, native SQLite DELETE journal/FULL synchronous 592 ms. Native reused a prepared insert while sql.js used its wrapper prepare per write; not a controlled benchmark or production performance guarantee. Native returns null-prototype result objects, number changes and ERR_SQLITE_ERROR for uniqueness failure; installed Node emits experimental warning. No dependencies/engine changes. Before adopting: adapter contract for run/get/all/exec/pragma, error mapping, multi-statement migrations, foreign-key behavior, safe native backup API, transaction semantics, crash tests, actual copy compatibility and performance. Evaluate better-sqlite3 versus built-in SQLite before choosing; do not change live storage without explicit approval.

### Reproduced cross-report classification mismatch

Real migrated disposable SQLite database, 2026-11-16, default 09:00 general shift and 10:00 formatted shift, four synthetic employees. All punches regular. Daily summary / formatted attendance / monthly period service results:

| Synthetic scenario | Daily status / actual hours | Formatted label / adjusted hours | Monthly category |
|---|---|---|---|
| 10:00 IN only | present / 0 | Needs review / null | late |
| 18:00 OUT only | absent / 0 | Needs review / null | unpaid |
| 10:00 IN, 15:00 OUT | half_day / 5 | Needs review / null | late |
| 10:00 IN, 11:00 OUT, 12:00 IN, 14:00 OUT | present / 3 | Full day / 3h00 | late |

`attendanceDayService.js` fallback marks any IN present below half-day threshold; `attendancePeriodService.js` passes first_check_in Boolean and lateness, not calculated half-day/completeness, to `classifyDay`; `sandwichSync.js` treats any regular punch date as evidence of presence, including OUT-only. Formatted table uses separate standard shift and four-slot logic. Recommended next milestone: centralize evidence/completeness and actual session duration without changing payroll outcomes first, surface unresolved contradictions, then agree on effective shift, short/partial days, absence vs missing evidence, explicit corrections and half-day deduction policy. Do not silently convert incomplete records to unpaid days. No classification code or company policy changed here.

### Next stabilization milestone — shared attendance evidence and correction contract

Add read-only `attendanceEvidence.js`: strict civil timestamps, same-day regular punch evidence, dedup/session pairing shared with existing punch-session engine, deterministic issues, paired seconds separate from policy-adjusted D1/D2/D3/E and existing monthly hours. Daily and formatted services expose identical raw evidence for the same stored regular punches; daily captures evidence before absent/holiday branches. Monthly flags historical incomplete/short/half-day contradictions and approved-leave overlaps (advisory only, not added deductions; explicit corrections/today excluded). Restore missing `day_status_correction` field from existing saved corrections: monthly classification now honors its documented precedence, so historical reports for explicitly corrected days may change; no new half-day deduction rule or automatic recalculation. Monthly API/UI details and appended monthly export review fields; formatted Excel layout and formula unchanged, UI labels raw paired minutes separately. No schema, dependency, hardware, or live data change. Added pure/TZ and migrated disposable SQLite tests. Verification pending. Remaining: reconcile effective shift and auto classification/leave rules with company, overnight policy, device dedup/timezone, concurrency and calendar UX. Do not merge/deploy automatically.

At 251d062: Windows full backend process exited 0, observed new cross-service and TZ tests passing; output retrieval failed after connection interruption (final count not yet retrieved). Follow-up adds safe AD fallback to review display, bounds UI review list to 50, sizes appended monthly workbook columns and extends isolated HTTP/XLSX acceptance for review and correction. Full verification pending on latest revision.

Verified at `4a4f916` in clean isolated `E:\AMS-combined-check`, Windows Node 22.23.3: full `npm run verify` succeeded (241/241 backend, 48/48 frontend tests, no skips, 0 lint warnings/errors on 76 files, Vite build 1140 modules); `node --test scripts/run-isolated-calendar-acceptance.mjs` 27/27 checks, exit 0. Fresh disposable SQLite and loopback mock-only HTTP, 25 synthetic punches; original six formatted XLSX rows/totals preserved; daily and formatted evidence match, monthly review count/details and reopened Monthly Summary/Daily Breakdown workbook columns match, explicit half_day correction reaches monthly summary and removes its advisory flag without altering evidence. Actual database fault check still returns HTTP 503 and leaves durable bytes unchanged. Pure TZ tests passed for Asia/Kathmandu, America/New_York, UTC, including civil clock arithmetic across DST; this is wall-clock arithmetic, not an overnight/actual timezone-instant migration. No schema/dependency/live DB/hardware changes or deployment. Browser visual/manual acceptance pending; existing monthly export consumers must be checked for appended columns. Restored correction precedence can alter historical classifications for explicitly corrected days; existing auto half-day classification, shift mismatch, sandwich policy and payroll arithmetic remain unresolved (advisory review only). Next: device ingestion dedup/timezone and lost-update hardening; settle effective shift and classification policies before changing payroll behavior. Keep PR #16 draft.

### Device ingestion milestone — regular/overtime identity, timestamps and atomic event writes

Keep PR #16. Source-inspected installed zkteco-js SDK: packed terminal clock decoded with host-local `new Date(y,m,d,h,m,s)`; history uses Date.toString(). Preserve existing valid normalized timestamp ingest keys. Accept explicit ISO instants and SDK GMT clock strings; strict calendar validation and configured timezone, reject unsupported/ambiguous time and SDK wall-clock disagreement rather than shifting old records or guessing. Direct Date values serialized to SDK clock strings at adapter boundary. Offline validation uses the same normalization before import; existing packages with ambiguous timestamps may now be refused. No historical timestamp migration. Near dedup uses civil UTC-encoded arithmetic and employee/type/overtime, closest preceding record; existing one-sided window retained. Manual exact duplicate checks distinguish overtime too. Live/realtime event staging, attendance insert and linkage committed in one synchronous transaction; offline existing bounded chunks use internal helper; validation errors staged in live path, unexpected SQL errors abort and roll back current event, prior committed prefix remains. No physical writes, schema or dependency changes. Add real SQLite trigger-induced linkage failure, idempotent retry and cross-TZ tests. Remaining: verify actual device clock and legacy import history, connection lifecycle/status, downstream leave recalculation and concurrent edits. Tests pending; no merge/deploy.

Initial isolated Windows full backend run at `6e609c7`: 242/243 passed, including new device-ingest safety tests. Sole failure: prior static test mandated skipping dedup on invalid timestamps. Replace that expectation with early staged-error guard; invalid events now never create attendance. Bound Intl formatter cache to one timezone for bulk throughput. Rerun pending.

Verified at `857ea8b` on isolated Windows checkout `E:\AMS-combined-check` (Node 22.23.3): full backend `node --test` 243/243, no failures/skips; isolated calendar/evidence HTTP/XLSX acceptance 27/27, exit 0. New tests include three host timezones, midnight civil window, explicit ISO/offset timestamps, SDK clock disagreement, invalid-time staging, distinct regular and overtime records, near-duplicate linkage, replay, real SQLite trigger failure and atomic retry with no premature attendance event. Previous offline chunk rollback and retry tests pass. Combined PowerShell npm verification was blocked by fresh local approval, so frontend 48/48, lint and build remain evidence from `4a4f916` (frontend unchanged); current isolated acceptance serves that build. No live hardware or production DB access. SDK source confirms local Date construction; actual terminal/host timezone agreement remains unverified. Existing valid ingest keys preserved; historical offset-ambiguous packages may require review rather than automatic import. Existing backward-only near-duplicate policy retained; out-of-order events, legacy timestamp provenance, current mapping vs historical enrollment and realtime decoder payload contract need further audit. Live single-event commits preserve committed prefix after unexpected error; complete-pull status/warnings, connection lifecycle and downstream leave resync still require work. No payroll, schema or dependency changes. Keep draft PR #16; no merge or deployment. Next milestone: inspect realtime connection/sync status and stale operation handling, then protect concurrent attendance/settings edits.

### Connection lifecycle milestone (verification pending)

Connection manager fences async handshakes, heartbeat and socket callbacks by entry ownership; Disconnect drains outstanding handshake/cleanup before a new connect, failed connectors cleaned, retry uses one shared connect pipeline, stale callbacks cannot retire new entries. Live pulls re-read queued endpoint/activation, only restore if saved settings unchanged, realtime callbacks fenced by active stream and config, polling failures expose error status and committed prefix rather than claiming realtime health. HTTP partial event count additive. No hardware tests or production changes. Full regression and deterministic simulated races pending. Remaining: all operation types share a lifecycle policy (including bridge remote cancellation), explicit partial-success UX and leave reconciliation, attendance concurrency. No merge/deploy.

Follow-up: deterministic fake-connector lifecycle regression (disconnect during handshake, stale heartbeat/socket, cancelled stream callback, listener ownership). Formatted slot mapping accepts additive `expected_selection_values` precondition: current UI sends its displayed mapping snapshot, mismatch HTTP 409/no mutation; old API clients remain compatible and may omit it. Add-punch then mapping failure now explicitly warns punch saved and refreshes rather than implying full failure. Device pull UI reports committed prefix on failure. This protects the current formatted slot workflow, not all punch/settings/day-status edits; those remain pending. No new schema or permission model. Full verification pending.

At `05b4a9b` combined Windows verification exited 0, HTTP/XLSX 28/28 including stale mapping 409; final full counts to be recorded after follow-up. Device page now applies connection and sync events independently (progress/error cannot fabricate online status); unit test in existing devicePullConnection suite. Pull endpoint/model/activation revalidated after device read, stale reads rejected before ingestion; manual pull cancellation/restore races exercised in fake-connector test. Full rerun pending. No hardware or live DB actions.

Verified at `87d83f9` on isolated Windows checkout `E:\AMS-combined-check`: complete `npm run verify` and `node --test scripts/run-isolated-calendar-acceptance.mjs` exit 0, 244/244 backend, 49/49 frontend, 28/28 real HTTP/XLSX acceptance checks, zero lint warnings/errors (76 files), production build 1140 modules. Deterministic fake connector tests exercise disconnect during handshake, stale heartbeat/socket events, cancelled realtime callback, disconnect preference during pull, endpoint change during read; actual migrated temporary SQLite only. HTTP stale mapping 409 preserves newer saved mapping. Frontend status reducer distinguishes physical connectivity and sync events; no actual browser interaction performed. Existing raw records and export totals verified again. No physical K40, live AMS database or production actions. Limits: precondition is additive/optional for legacy clients; current formatted mapping UI protected, not every punch/day-status/settings mutation. Snapshot comparison covers mapping values, not every underlying punch version. Add-punch plus mapping remains separate operations; clearer partial-success feedback, not atomic. Pull guards cover endpoint changes before ingestion and restoration, not all overlapping lifecycle/processing changes or bridge transports; leave refresh and full partial-sync diagnostics still need work. Dashboard status display, actual clock/SDK behavior, browser/physical acceptance, native storage evaluation and payroll policy unresolved. Next: finish optimistic concurrency for punch edits/day status/settings and then global AD/BS and coverage UX. Keep PR #16 draft; no merge/deploy.

### Concurrent editing milestone (pending verification)

Continue PR #16. Add optional value-snapshot preconditions to individual punch update/delete, ID-based bulk delete, day-status corrections and changed settings keys. Current browser callers capture original snapshots on edit/confirmation; conflicts return 409 before mutations/audit events, refresh attendance UI; settings keeps unsaved draft and rejects conflict, submits only changed fields. Bulk confirms exact snapshot list, not mutable selection. Legacy clients may omit preconditions; range-based bulk deletion not protected by snapshots. Value snapshots detect current-state differences, not intervening edits that restore identical values. Day correction keeps original target date; regular-to-overtime changes release regular slot selection. Settings API strict read no silent default response, internal legacy fallback retained. Add isolated HTTP regressions for stale record updates/deletes, correction and independent/conflicting settings patches. No schema, payroll policy, hardware or live data changes. Full verification pending; no merge/deploy.

Verified at `35e0188` in isolated Windows checkout `E:\AMS-combined-check`: full `npm run verify` and isolated calendar HTTP/XLSX acceptance exit 0, 244/244 backend, 50/50 frontend tests, 31/31 real HTTP/XLSX checks, 0 lint warnings/errors (77 files), production build 1141 modules. Initial combined run stopped at old frontend source assertion expecting full settings payload; updated assertion and added functional settings patch/snapshot test, then reran all. Real API checks: stale individual punch update/delete and ID-based bulk-delete preserve newer note, stale day correction preserves half_day, independent settings patches coexist and conflicting multi-field patch rejected without partial change. Existing 28 acceptance checks retained. No live database/device actions, merge or deployment. Value preconditions optional for legacy API clients and do not detect ABA changes (values restored to identical state); bulk range delete and other administrative mutations outside current scope. New test covers single selected record in bulk conflict; mixed multi-record bulk conflict, regular-to-overtime release and clearing notes need focused behavioral regression. Browser interaction/manual UX, settings conflict draft reconciliation, automatic leave resync failure diagnostics, broader device lifecycle and payroll policy remain open. Strict settings API read only; internal fallback unchanged. Next milestone: browser-local global AD/BS display preference and date-preserving filters, followed by month coverage; do not alter payroll formulas or live settings. Keep draft PR #16.

### Scoped calendar UX milestone (verification pending)

Browser-local AD/BS display override via accessible header buttons, existing organization setting remains default and export policy; Regional Settings can clear override. No settings API mutation on switching. Resolve initial preference before date-dependent pages mount. Monthly Summary stores one AD range and derives month selector labels; switching calendars does not reset/reload that interval. Explicit month selection and Full month action change range deliberately; add Full month of From date to existing Punch Details and formatted filters. Primary dates in punch details/matrix and monthly raw log follow display calendar; dual-date formatted table and established Excel layouts remain unchanged by design. Holidays/Leave use shared date formatting. No payroll, database, device, schema or dependency changes. Coverage and full browser audit separate, no scope expansion. Tests added for preference, calendar boundaries, display-derived month. Existing out-of-range BS picker handling and other date formatting surfaces not exhaustively audited. Full verification pending. Keep PR #16 draft.

Verified at `ad98be7` in isolated Windows checkout `E:\AMS-combined-check`: complete `npm run verify` and isolated calendar HTTP/XLSX acceptance exit 0, 244/244 backend, 53/53 frontend tests, 31/31 real HTTP/XLSX checks, 0 lint warnings/errors (79 files), fresh production build 1142 modules. Three new frontend tests cover storage/default/override reset, exact Kartik/Mangsir and Gregorian leap-month boundaries, and canonical range/display separation plus wiring assertions. No actual browser click-through or persistence/reload interaction exercised; HTTP acceptance confirms existing six date triples, dual-date XLSX layout, totals and prior safety regressions, not header interaction. The checkout command initially timed out; read-only Git reconciliation confirmed exact intended HEAD and clean worktree before running tests. Organization export policy remains unchanged; browser display switch is not an export format selector. Formatted table retains both date columns by design. Other hardcoded dates, historical/out-of-supported-range BS pickers, actual organization timezone versus browser today and date format settings still merit a bounded audit. No backend, schema, dependency, payroll, device or live data changes. Attendance coverage/holiday reconciliation remains pending, not added in this milestone. User explicitly requested scope discipline: next review existing coverage and release readiness, no new modules or architecture changes without approval. Keep PR #16 draft; no merge/deploy.

### Bounded coverage and release-readiness milestone (verification pending)

Add read-only calendar coverage to existing monthly period loop/API/UI, no fabricated attendance rows, new route, schema or policy. Requested vs elapsed/future dates, exclusive holiday vs weekend counts, eligible current active employees after hire date, regular punch evidence vs no regular evidence with saved correction/approved historical manual leave vs unexplained, unavailable count. Past working employee-days without regular evidence or explanation are advisory only; OT-only not regular; today and nonworking days excluded from missing total. Existing aggregates/classification/export layout unchanged. Monthly report refuses incomplete explicit date ranges and hides stale/failed report data; cancel obsolete requests, disable export until matching report loaded. Formatted table points to coverage. Real HTTP synthetic coverage and partial-range tests added. Browser visual and live hardware acceptance not performed. Remaining release blockers documented after verification; no merge/deploy or scope expansion.

Verified at `6514feb` in isolated Windows checkout `E:\AMS-combined-check`: complete `npm run verify` plus isolated calendar HTTP/XLSX acceptance exited 0. Backend 244/244, frontend 54/54, 33/33 real HTTP/XLSX acceptance checks, no lint warnings/errors (79 files), fresh production build (1142 modules). Coverage acceptance: full Mangsir requested 29 days and elapsed/future counts, identical BS/AD interval coverage, incomplete explicit range refused by report and XLSX APIs. Synthetic 2026-11-02 through 11-08: four working days, two holidays including a Saturday overlap, one other weekend; one regular-punch day, one approved manual leave working day and two unexplained missing-regular employee-days; every daily evidence category reconciles to eligible employees. 25 synthetic punches, original six formatted XLSX date triples/totals and previous concurrency and persistence checks retained. Frontend scoped-request check is static source contract coverage, not a real browser race test. Coverage uses current active employees/hire dates, not historical employment or policy snapshots; OT-only is not regular evidence, no automatic deduction. No payroll formula, schema, dependency, device or production data changes in this milestone.

### Release gate — freeze feature scope

Draft PR #16 mergeable with no reported conflicts at `6514feb` but unstable, 49 changed files and 23 commits at that point; GitHub Actions runs `45613256876` and `45613245417` failed, first run shows zero steps across all five jobs (backend/frontend/desktop/relay/bridge), cause unverified. Local success does not clear CI. Master remains `43a603b`. Do not merge or deploy automatically. Core stabilization implementation is now sufficient for a release review; stop expanding features. Required before release: (1) isolated browser acceptance: login, Records full month AD/BS switch and reload, verify identical selected range, inspect coverage/failed report behavior, two-session conflicting edits, export and open workbook; (2) read-only actual K40 acceptance in agreed window, confirm terminal and host timezone, connect/pull/read evidence on isolated DB; no roster writes, deletions or resets; (3) verify real database backup and staged upgrade/recovery, compare historical salary reports and explicitly corrected days against operator expectations; (4) investigate CI zero-step failure and review previously observed dependency audit findings (no force upgrades); (5) review known limits (automatic payroll/leave classification, historical eligibility, legacy optional conflict guards, partial recalculation, native writer recovery and uncooperative writers) and decide accepted risks with owner before merge. No new module, native engine migration, broad redesign or EXE work. Browser and physical acceptance not performed in this milestone; keep PR draft.

### Release acceptance review (no feature expansion)

At `37c9d76`, PR #16 is open/draft/mergeable/unstable, master unchanged `43a603b`, 24 commits ahead, 49 files changed; comparison with tested `6514feb` shows only PROJECT_STATE.md changed. No dependency or lockfile changes relative to master (frontend package script adds calendar tests only), CI workflow unchanged. Latest CI run 45613669512: all five jobs failed with zero recorded steps and empty runner names; logs endpoint not accessible via current connection. Cause remains unknown. Fresh browser preflight and production-only npm audit blocked by Windows local approval; no browser/physical/backup acceptance or new audit performed. Static review confirmed employee/device DELETE routes still explicitly refuse deletion, and acceptance registry always selects mock under verified isolation. Found integration regression: acceptanceIsolation whitelist did not include newly introduced `ams.db.writer.lock`, so mock connector creation after DB initialization would reject the temporary root. Allow exact writer marker filename only; require regular single-link files, keep all other isolation checks. Extend existing test to acquire actual writer marker and create mock connector, refuse unexpected files and directory marker. Application DB writer unchanged. New focused/full Windows verification pending. Do not merge until full acceptance and owner risk review; no live device, database, dependency or deployment changes.

Release verification at `5ef6b6b` (application guard fix `fc1b871`): isolated Windows Node 22.23.3, focused isolation 5/5 (included in backend total). First general HTTP suite passed all 27 assertions but timed out after 45s because teardown omitted syncService.shutdown; fix test harness to stop existing auto-sync before connection shutdown, set nonzero exit on cleanup failure. Rerun 27/27, normal exit 0 in ~6s, simulated device connection/roster, confirmed mock add/edit, unconfirmed operations/duplicate enrollments refused, prohibited device/employee deletes refused and employee preserved. Complete npm verify rerun 244/244 backend, 54/54 frontend, 0 lint warnings/errors, 1142-module production build; calendar HTTP/XLSX 33/33 exit 0. Total 358 checks across suites (5 focused tests already counted). No hardware or live DB writes. Host browser preflight confirmed Microsoft Edge installed, no Playwright/Puppeteer packages resolvable from isolated checkout, host TZ Asia/Katmandu (alias for Kathmandu); browser interaction still unrun. No new browser dependencies installed.

Read-only production dependency audit `npm audit --omit=dev --json` on backend and frontend completed, both audit exit 1. Backend: 1 high (body-parser <1.20.9 compressed-body DoS, GHSA-27r3-jxmh-p828), 3 moderate entries (qs stringify DoS GHSA-6pq8-jhm2-2vcw, uuid buffer-bound issue GHSA-w5hq-g745-h8pq and dependent exceljs). Frontend: 1 high package entry follow-redirects, credentials on redirects (GHSA-q3jh-wrc6-jgq8, GHSA-8r9p-f939-6h3c, GHSA-mrwp-f3q8-3g9p). Advisory counts are package entries, not independent exploit counts; actual AMS reachability not established. Audit suggests non-major fixes available for body-parser/qs/follow-redirects and a major-version downgrade for exceljs; do not blindly force fix. Review targeted lockfile-only updates and actual dependency paths in a bounded security patch before exposing remotely. No dependency versions changed. CI remains a gate (latest observed run at prior docs head had no assigned runner or steps). Physical read-only test in approved window, historical report reconciliation and backup/upgrade verification outstanding. Do not merge or deploy; keep draft and feature freeze. Manual browser acceptance can use existing scripts/start-isolated-ams-acceptance.ps1 on a free loopback port with its printed temporary credentials, never the running live server.

### Release security patch

Npm resolver-generated lockfile-only changes on clean isolated Windows checkout based on `c287029`: body-parser 1.20.8 → 1.20.9, qs 6.16.0 → 6.16.2, follow-redirects 1.16.0 → 1.16.3. Exact local diffs contain only version, resolved URL and integrity changes for those three packages; package manifests and source unchanged. Fresh npm ci backend/frontend, npm run verify, 27 general simulated HTTP and 33 calendar/Excel acceptance checks completed with exit 0. Backend 244/244, frontend verification and build passed (1142 modules); full output retrieval interrupted after run, last unchanged frontend suite contained 54 tests. Production-only audit after reinstall: backend 0 high/critical, 2 moderate package entries (exceljs and uuid); frontend 0 findings. Both previous high entries and qs moderate entry cleared. Full-install audit still reports backend 4 moderate and frontend 1 high, including development dependencies; those require separate assessment before developer/CI exposure. Retain ExcelJS 4.4.0: audit proposes breaking downgrade to 3.4.0, not authorized; actual reachability of UUID advisory not established. No force audit fix, overrides or unrelated upgrades. No live DB, hardware, merge or deployment. Browser acceptance, CI runner failure, read-only K40, backup and historical payroll comparison remain release gates. Feature freeze stays in effect.

### Isolated browser acceptance — 2026-11-26

Real headless Microsoft Edge via CDP, separate temporary browser profile, fresh disposable SQLite, actual production frontend served by actual loopback AMS backend with mock-only acceptance guard. Local source HEAD c287029 plus two dirty lockfiles verified against exact blobs of PR head 331d580 (docs-only remaining difference); no source/lockfile edit during this check. Initial browser harness timed out waiting for login. Diagnostic verified HTTP root and both built assets 200 with correct MIME, anonymous auth 401, actual sign-in form rendered after correcting loopback resolver exclusions. Full subsequent job 7e0639c1d918fb94cb5ecafba7619469b13d7b00310ee1bc1a438fa0f0de33a7 exited 0, 13/13 assertions, no stderr or uncaught browser JS exceptions. Verified revision identity, actual login form, BS Kartik range and coverage, AD switch preserves canonical range, coverage details expands, real browser XLSX download opens with expected worksheet and filename range, injected 503 hides stale data/disables export, display preference persists across reload, formatted range and Punch Details survive AD/BS switches, organization default remains BS, sign out. Backend disconnected sockets and closed connections; cleanup script removed only its own temporary folders, external cleanup attestation unavailable. Actual browser acceptance for these workflows passed; no screenshots, visual/accessibility inspection, browser two-session edits, or full device-page click-through performed (conflict/device behavior separately verified through HTTP). No physical K40 or live DB touched. CI latest observed run 45620451376 still zero steps and empty runner on all five jobs. Remaining bounded gates: physical read-only acceptance in agreed idle window, real backup/staged upgrade and historical payroll comparison, CI diagnosis and residual dependency risk review. No application feature changes, merge or deployment.
