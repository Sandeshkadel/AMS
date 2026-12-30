# Calendar consistency fix — 2026-11-24

Baseline: master 19f85efa363fbfecffbf6c4f03874be11056f4be. User-provided formatted attendance export: 49 dated rows, 23 distinct Gregorian dates, all 49 BS labels one day ahead, all 49 English weekday labels correct. No personal workbook data committed.

## Root cause
Backend and frontend duplicated a compressed BS month table. In 2083 Ashwin was 30 instead of 31 days, Mangsir 30 instead of 29, and Poush/Magh also differed. The legacy 2082 row likewise disagreed with published anchors. Separate cumulative arithmetic and guessed Gregorian month/day inversion allowed round-trip failures (e.g. 2024-04-12 -> 2080-12-29 -> 2024-04-11).

Published reference calendar anchors:
- https://www.hamropatro.com/en/calendar/2083/8 (Mangsir 1 = 2026-11-17; November 24 = Mangsir 8)
- https://www.hamropatro.com/calendar/2083/7 (Kartik 1 = 2026-10-18)
- https://www.hamropatro.com/en/calendar/2083/9 (Poush 1 = 2026-12-16)
- https://khatain.com/en/knowledge/nepali-calendar-2083 (year month lengths)
- https://www.hamropatro.com/en/calendar/2082/1, https://www.hamropatro.com/en/calendar/2082/6, https://www.hamropatro.com/en/calendar/2082/8 (2025-04-14, 2025-09-17, 2025-11-17)
- https://converter.thenepal.io/nepali-calendar-2082/ (2082 month lengths)
- https://www.hamropatro.com/en/calendar/2081/1 (2024-04-13)

## Implementation
Single dependency-free ESM calendar in backend/src/utils/calendar.mjs, with thin existing CJS/ESM entry points. It retains legacy table data outside verified overrides, precomputes one month-start index, uses UTC civil-day arithmetic for date strings, validates input, and uses the same index for both conversion directions and BS month ranges. Date objects retain existing local civil-date semantics; this is not a broader device timestamp or organization timezone migration. Frontend picker prevents unsupported year navigation. Existing release scripts copy backend/src; Vite bundles the shared module and explicitly allows the file in dev. Node 22.12+ is required by the project and supports require(ESM).

Existing Gregorian attendance dates, punches, device events, DB schema, employee identities and salary rules are unchanged. Do not shift stored dates or manually edit previous reports. Re-export after deployment; review historical BS-filtered reports and dates previously entered using the old picker against original evidence, especially around month boundaries. No automatic historical correction.

## Verification
Direct V8 execution of candidate core: 47849 supported date round trips, contiguous month boundaries, 17 reference anchors, all 23 distinct workbook dates, invalid input and weekday checks passed. This is arithmetic consistency, not verification of every legacy or future calendar date against official publications. Dates after 2083 remain provisional; verify official calendar year updates before payroll use. Legacy historical data outside verified anchors remains unverified. The contiguous index also eliminates inconsistent future month starts in legacy arithmetic; no guarantee future calendar dates are official.

Added backend/test/bikramSambat.test.js; full Node test suite, Vite lint/build/dev, actual UI/export and packaged runtime acceptance remain unrun in this review.
Run from clean isolated checkout on Node 22:
- node --test backend/test/bikramSambat.test.js
- npm --prefix backend test
- npm --prefix frontend run test:records
- npm --prefix frontend run lint
- npm --prefix frontend run build
- Repeat focused test under TZ=UTC, Asia/Kathmandu and America/Los_Angeles (PowerShell: $env:TZ = 'Asia/Kathmandu'; node --test backend/test/bikramSambat.test.js; Remove-Item Env:TZ).
- Verify actual picker, BS filter, Records table, monthly reports and regenerated Excel for Oct 18 / Nov 16 / Nov 17 / Nov 24 / Dec 16; test without real hardware or production DB. Do not assume older exports or deployed versions were fixed.

Separate open risk: date-only conversion is now consistent, but browser/host "today", absolute timestamp -> organization-local date, sync near-duplicate windows and historic payroll calculations require separate audit. No global calendar API, device or data migration in this fix.

## Follow-up checks from the same export (no payroll policy change)
- VERIFIED: sums of all seven duration columns (D1/D2/D3/E, both working-hour columns and Total Diff) exactly matched the workbook total row.
- VERIFIED: 38 Full day, 10 Needs review, 1 In progress rows. Two Full day rows have less than four reported working hours excluding lunch. Full day is the four-slot selection mode, not an earned full-day payroll decision. The existing reference formula intentionally separates extra time (E) from deficit-adjusted scheduled hours, so displayed Working Hour (Excl. Lunch) is not actual elapsed punch-session time; all 38 complete rows differ from the arithmetic sum of actual sessions. Example anonymized: punches 10:12/13:43/14:11/14:16 give 3h36m actual vs 3h34m reported. Existing tests explicitly preserve the reference formula. Do not silently alter salary calculations; review labeling and business rules, then add separate actual vs policy-adjusted values if approved.
- VERIFIED: Date.parse normalizes impossible dates such as February 30; shared civil-day validation now rejects impossible API range dates through daySpan. Formatted range uses shared addDays. Formatted export recomputes BS and weekday labels from canonical AD date rather than trusting stale labels. Monthly report defaults now use organization timezone (not host local date); report weekday uses the shared helper.
- Direct V8 execution of actual patched pagination and formatted projection (mocked dependency imports only): stale-label correction, invalid day rejection and valid leap day passed. Report source syntax parsed. Added regression tests; real DB/API/export/browser/Node22 suite remain pending.
- Other open risks: host/browser timezone today semantics outside report defaults, actual device timestamp interpretation, previously selected BS dates, duplicate punches, and full-day payroll eligibility. Audit those separately; no data rewrite.

### CI verification blocker
GitHub Actions for master (run 45408774783) and fix commit 3192671 (run 45409289831) reported failure across all five jobs with no recorded steps. Fetching job logs returned BlobNotFound (404). No test execution or specific regression can be established from these runs. Local Node and frontend checks plus isolated browser/export acceptance remain required before merge. Invalid Gregorian ranges now return a date-validation error rather than incorrectly reporting the 93-day range limit.

## 2026-11-25 — Windows acceptance verified (supersedes earlier pending test status)

Tested application revision: `286a6d33557f80b989c4b08194bc6670e5063dc3`, isolated Windows checkout, Node v22.23.3. Operator terminal evidence: focused calendar 5/5 (also included in backend total), backend 230/230, frontend 45/45, lint 0 errors/0 warnings, Vite build passed; existing isolated HTTP acceptance 27/27 assertions passed (runner printed all connections closed but did not exit promptly). Dependency installation succeeded; npm reported backend 5 moderate/1 high and frontend 2 high audit findings. Package-level details and exploitability remain uninvestigated; no forced audit fix.

New reusable `scripts/run-isolated-calendar-acceptance.mjs` executed directly on the isolated Windows checkout via Node test runner: **19/19 named acceptance checks passed**, exit 0, 24 synthetic punches, six real HTTP attendance rows, six XLSX rows parsed using ExcelJS. No real device connection, existing database or production configuration used. All AD/BS/weekday triples, complete punch status and 7h30/8h daily hours matched; XLSX total 45h/48h. Mangsir selection includes Nov 17 through Dec 15, excludes neighboring months; current-month summary matches the equivalent AD range and intentionally clips to organization today (9 elapsed days on the test date). An initial test incorrectly expected the full 29-day month for the elapsed-period report; corrected the test, not the business rule. Invalid Feb 30 request returned HTTP 400. The new runner exited successfully. Existing runner cleanup hang is a separate open issue.

Re-run from an isolated checkout after npm ci and frontend build:
```powershell
node --test scripts/run-isolated-calendar-acceptance.mjs
```

**Nepali date workflow:** Settings date system BS enables existing BS date pickers and Nepali calendar month selection. Attendance persists canonical AD dates; BS and weekday are derived. Backend: require('./backend/src/utils/bikramSambat') exposes adToBs('2026-11-24') -> '2083-08-08' and bsToAd('2083-08-08') -> '2026-11-24'. Frontend imports the same implementation through frontend/src/utils/bikramSambat.js. A standalone two-way converter with copyable dates and weekday could be added to Settings as a small separate UI enhancement if desired, without new dependencies or duplicate logic; not implemented in this change. Future/unverified calendar years require published data verification.

**Remaining:** actual browser interaction, Microsoft Excel application opening, multi-timezone host runs, installed package acceptance, GitHub CI infrastructure, security advisory triage, historical BS selections and provisional calendar data. The code in the follow-up commit is only the tested acceptance script and documentation; application source remains the tested revision. Do not automatically shift historical AD dates, merge without owner review, or deploy to live AMS/device.

## 2026-11-25 — Combined calendar update verification

PR #15 consolidated into PR #14 by fast-forwarding the original fix branch to feature revision `663aa2e76262896bf26176b310e5c3a9bac07f3f`; redundant PR #15 is closed, all commits retained. A fresh detached worktree `E:\AMS-combined-check` on Windows Node v22.23.3 ran `npm ci --prefix backend`, `npm ci --prefix frontend`, `npm run verify`, and `node --test scripts/run-isolated-calendar-acceptance.mjs` in sequence. Entire command exited 0. Backend 230/230, frontend 48/48 (includes three converter tests), lint 0 warnings/0 errors, Vite build passed (1140 modules), calendar HTTP/XLSX acceptance 19/19 (24 synthetic punches, six real API/XLSX rows, correct BS/AD/weekdays, hours/totals and month boundaries). Earlier general HTTP acceptance 27/27 on the calendar revision remains prior evidence, not a new run. Only disposable databases/mock transport used. No production deployment or data changes. GitHub Actions runs 45591235444 and 45591224896 reported failure; PR run jobs had no recorded steps, so CI is unverified rather than a passing gate. npm audit still reports backend five moderate/one high, frontend two high findings; separate triage pending. Actual browser interaction, system clipboard, Excel desktop, installed release and live hardware remain unverified. Based on passing local automated checks and owner authorization, proceed with source merge only; deployment requires separate backup/rollout verification. This checkpoint changes documentation only, not application code.
