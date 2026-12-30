# Records Visibility, Manual Actions and Date Controls — recovery plan

## Observations (source review, not a claim about an unseen operator database)
1. The Records workspace previously defaulted to the **Formatted Attendance / Attendance Table** and **today only**. That view groups `attendance_records` by employee/date and omits employees with no punches. Old punches were hidden by the default filter.
2. `employees` and `attendance_records` are different data. Importing an employee profile alone does not create punches. Device file import links staff through `device_user_mapping` before staging/processing logs. Logs can be `imported`, `duplicate`, `unmatched`, `unknown_state` or `error`. Do not fabricate attendance to fill blank rows.
3. The global `Add Record` action and Formatted toolbar `+ Manual Attendance` create the same kind of manual punch. Contextual row/slot actions are *not* redundant because they prefill an employee/date/slot.
4. Formatted Attendance duplicated AD From/To and BS From/To controls, despite the global `DateSystemContext`.

## Safe implementation order
- [x] Default Records to Punch Details across all dates, paginated newest-first (250 per page); preserve explicit bookmarked view/date URLs.
- [x] Add a visible All Dates preset; explain date/employee filtering and empty imports, offer a link to Data Transfer and safe filter reset. Don't run an unbounded browser-wide query.
- [x] Remove duplicate **toolbar** Manual Attendance. Keep Add Record (single punch), Bulk Mark (multiple employees/times), and contextual missing-punch/slot editing.
- [x] Render **one From and one To** date field in Formatted Attendance, using the global AD/BS setting, while storing the API date range in AD `YYYY-MM-DD`. Reuse date-input behavior for contextual create/edit.
- [x] Ensure contextual manual creation submits a real audit reason required by Phase 12; absent-slot typed time opens the contextual form rather than silently POSTing without a reason.
- [x] Add test coverage for historical punch discovery, employee-without-punch separation and paginated queries.
- [x] Add an **optional read-only** local DB inspector; do not open a real database unless the operator explicitly supplies its path.

## Verification and remaining gates
- [x] Supported Node v22.23.3 verified in the isolated `E:\\AMS-phase12` worktree: backend 114/114 passed, frontend lint 0 warnings/0 errors, frontend Vite production build passed, full `npm run verify:all` passed (Desktop 25/25, Relay 9/9, Bridge build passed).
- [ ] In a fresh, disposable `AMS_DB_PATH`: import/create an employee **with zero punches**; verify no fabricated attendance; add a backdated punch and confirm default Records/Punch Details shows it.
- [ ] Verify filters Today and All Dates, employee/department selection, pagination; use the `View imported records` deep link from Data Transfer and ensure its explicit date range is respected.
- [ ] Check Formatted empty state distinguishes no punches from a filter; test 93-day max range; ensure contextual Add Time and Change Time work with audit reason; test AD/BS switch via Settings.
- [ ] Read-only diagnosis on *an explicitly chosen existing local DB*, if desired: `node backend/scripts/diagnose-records.js "<path to existing test.db>"`. This does not write/migrate the DB and prints aggregate counts only. Never share credentials or actual employee details in reports.
- [ ] Preserve user uncommitted changes in original `E:\\AMS`. Do not merge unfinished Phase 11/12 until all project gates and import/records UI checks pass.

## Decision tree for missing attendance
- **Punched rows exist but older than today:** Default Punch Details All Dates now surfaces recent saved data; explicit date navigation still works.
- **Employees > 0, saved punches = 0:** Employee-only imports are not attendance imports. Check the original device data package/file: punches count and selected user counts.
- **Staged unmatched > 0:** Resolve device-scoped user mapping, then reprocess staged unmatched punches through the supported application workflow; no global enroll-ID fallback.
- **Unknown state/errors > 0:** Investigate device punch state, timestamps and sync errors; never silently coerce unsupported states.
- **Saved punches > 0 but UI empty for All Dates with no filters:** Treat as a real regression: inspect authenticated `GET /api/attendance?page=1&page_size=250` response, the frontend console, and the correct AMS DB path; do not change data to disguise it.
- **All dates shows punches but Formatted is empty:** Its date range is at most 93 days and it requires actual punches in that window; change the range before concluding data was lost.
