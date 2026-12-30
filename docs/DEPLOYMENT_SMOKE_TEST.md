# Deployment Smoke Test

This checklist is the release gate after the Phase A-F audit remediation branches are merged into a testable branch. It is intentionally split into software-only checks and real K40 checks.

## 1. Preconditions

- Use Node.js 22.12.0 or newer on the Node 22 line.
- Back up the live/local AMS database before first startup on the remediated code.
- Do not run two AMS backend processes against the same sql.js database file.
- Do not expose ZKTeco port 4370 to the public internet.

PowerShell:

```powershell
cd E:\AMS
node --version
git status
git branch --show-current
Copy-Item .\backend\data\ams.db ".\backend\data\ams.backup.$(Get-Date -Format 'yyyyMMdd-HHmmss').db"
```

Expected:
- Node prints `v22.12.0` or another supported `v22.x`.
- working tree contains no unexpected local changes before testing.
- backup file is created successfully.

## 2. Automated software verification

Backend:

```powershell
cd E:\AMS\backend
npm ci
npm test
```

Expected:
- npm install completes without an engine mismatch.
- all Node test files pass, including:
  - data preservation
  - device ingest contracts
  - device lifecycle
  - employee/attendance consistency
  - recurring holiday/leave consistency
  - Phase F durability/throttle/pagination
  - HTTP + Socket.IO auth integration

Frontend:

```powershell
cd E:\AMS\frontend
npm ci
npm run lint
npm run build
```

Expected:
- lint exits with no errors.
- production build completes successfully.

Root convenience gate:

```powershell
cd E:\AMS
npm run verify
```

## 3. Authentication smoke test

Start the backend and frontend normally.

Verify:
1. unauthenticated protected API requests return HTTP 401.
2. valid login succeeds.
3. Dashboard and normal protected pages load.
4. browser Socket.IO connects after login.
5. logout returns to Login.
6. protected API calls return 401 after logout.
7. refreshing after logout does not restore access.
8. repeated failed logins eventually return 429.
9. restart the backend while a client is rate-limited and confirm the throttle remains active until its window expires.

## 4. Data-preservation smoke test

Using a disposable/test employee:
1. create employee.
2. create one manual attendance record.
3. archive/delete the employee through the UI.
4. confirm the attendance row still exists in raw/history/report evidence.
5. confirm the employee is absent from the normal active directory.

Do not perform this test on an employee whose production identity must remain untouched.

## 5. Attendance-domain smoke test

Verify:
- invalid manual date/time is rejected.
- invalid attendance type is rejected.
- an attendance note can be cleared.
- employee department/device enrollment/shift override fields can be cleared.
- a future hire date excludes the employee before the hire date.
- Dashboard counts match the Records day summary.
- holiday/weekend no-punch days are not counted as ordinary present days.
- attendance update/delete requires an override reason.
- audit rows include authenticated username/session identity.

## 6. Holiday / leave / report smoke test

Verify:
- a recurring holiday created in one year appears as a holiday on the same month/day in the following year.
- two differently named holidays may share one date, but an exact duplicate name+date is rejected.
- an employee without a hire date uses creation date for absence eligibility.
- regenerating automatic absence/sandwich rows does not lose unchanged rows.
- a one-day raw export excludes a punch exactly at the following day's 00:00:00.
- oversized report ranges are rejected with a clear message instead of attempting an unbounded export.

## 7. Pagination / scale smoke test

Verify:
- Employees directory shows total counts and Previous/Next pagination.
- Records raw-punch view shows total counts and Previous/Next pagination.
- changing filters returns to page 1.
- the employee/matrix browser analysis warns when more than 5,000 punches match.
- Pull Logs clearly says when only the latest bounded portion of a very large terminal log set is displayed.

## 8. Real K40 verification — deferred until hardware is available

Perform only when the physical K40 is accessible.

Direct mode:
1. Connect -> status becomes online/realtime.
2. create a real biometric punch -> one attendance row appears.
3. explicit Pull Logs while realtime is active -> no terminal crash/timeout and no duplicate row.
4. temporarily interrupt network/device -> recovery polling reconnects without opening competing sessions.
5. Disconnect -> device stays disconnected across recovery intervals and backend restart.
6. Connect again -> managed sync resumes.
7. edit IP/port on a test configuration -> old connector is closed and new endpoint is used.

Bridge mode, if used:
1. bridge reports connected/realtime.
2. Overview/device-user reads work while realtime is enabled.
3. Pull Logs works and restores realtime afterward.
4. user create/edit/delete operations do not corrupt the realtime stream.
5. restart/clear-log commands behave as expected.

## 9. Production/deployment gate

Before deployment:
- `NODE_ENV=production`
- HTTPS enabled
- exact `FRONTEND_URL` configured
- `TRUST_PROXY=1` only behind the intended single trusted reverse proxy
- strong `BRIDGE_TOKEN` if bridge mode is enabled
- `AUTH_ADMIN_PASSWORD` removed from persistent environment after initial bootstrap
- runtime database path is backed up and not tracked in Git
- CI is green on the exact commit being deployed

Do not merge/deploy solely on source review. Complete the software checks above and the K40 section when hardware access is restored.
