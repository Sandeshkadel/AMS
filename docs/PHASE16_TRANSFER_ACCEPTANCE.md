# AMS Phase 16 — transfer acceptance and dependency audit

**Status (2026-10-11):** Phase 16 automated verification **PASS on supported Node v22.23.3**: backend 140/140, frontend Records 8/8, frontend lint/build, Desktop 25/25, Relay 9/9, Bridge build and diff check. Twelve earlier full/production npm audits completed. **Verified local remediation clears critical/high production advisories, but its five-file commit/push, moderate disposition and manual Web/Desktop acceptance still pending.**
**Branch:** `feature/records-phase16-acceptance-gates`, based on Phase 15's user-verified
140/140 backend, 25/25 Desktop, 9/9 Relay, clean frontend/Bridge gates.
**Not a merge, installer or deployment authorization.**

## 1. Safety boundary

- Preserve the dirty original `E:\AMS` worktree, its `backend\data\ams.db` (678 known saved punches) and
  `%APPDATA%\MIH Group\AMS\data\ams.db` (383 known saved punches). Do **not** point
  acceptance runs at either file. Do not reset/stash/clean the original checkout.
- Use only a separate `E:\AMS-phase16` worktree and its ignored `.local\acceptance\<RunId>` folder.
- Never send or commit operator credentials, signed real attendance packages or complete `.env` files.
- The real data files are not needed for acceptance: create only synthetic employees/punches.
- Every offline device import is **transaction-atomic per 50 punches**, not atomic for a whole file.
  A failed later batch preserves earlier successful chunks; never perform an automatic backup restore.

## 2. Pull the isolated branch and run automated gate

PowerShell, Node **22.23.3** recommended:

```powershell
cd E:\AMS-phase15
git fetch origin

# Only when this worktree doesn't already exist:
if (-not (Test-Path E:\AMS-phase16)) {
  git worktree add --track -b feature/records-phase16-acceptance-gates E:\AMS-phase16 origin/feature/records-phase16-acceptance-gates
}

cd E:\AMS-phase16
git pull --ff-only
node -v

npm.cmd ci
npm.cmd ci --prefix backend
npm.cmd ci --prefix frontend
npm.cmd ci --prefix desktop
npm.cmd ci --prefix relay
npm.cmd ci --prefix bridge-desktop

# Phase 16 now includes transfer-readiness tests in the full verification.
npm.cmd run verify:all
if ($LASTEXITCODE -ne 0) { throw "AMS verification failed; stop before manual acceptance." }

git diff --check feature/records-phase15-hardening...HEAD
if ($LASTEXITCODE -ne 0) { throw "AMS diff check failed." }
```

## 3. Collect read-only security audits

```powershell
cd E:\AMS-phase16
node scripts/audit-ams-dependencies.mjs
```

The audit utility runs `npm audit --json` and `npm audit --json --omit=dev` separately
for root, backend, frontend, desktop, relay and bridge-desktop. It writes **sanitized**
results to the **ignored** `.local\security-audit\ams-audit-*.json`. A nonzero result
means a registry query failed, not that dependencies were updated. Dependency
advisories require review by *package, affected version, direct/transitive dependency,
whether it is in production runtime, fix availability and behavior change*.
Record a mitigation or a bounded upgrade plan. Do not run `npm audit fix --force`.

The prior `npm ci` output reported root critical (1); backend 5 moderate/5 high/1 critical;
frontend 2 high; Desktop 10 moderate; Relay 0; Bridge 8 moderate. Those counts are
observations, **not** yet confirmed reachable vulnerabilities or release clearance.

### Actual production-only audit findings (2026-10-11)

| Workspace | Critical | High | Moderate |
| --- | ---: | ---: | ---: |
| Root | 0 | 0 | 0 |
| Backend | **1** | **2** | 5 |
| Frontend | 0 | **1** | 0 |
| Desktop | 0 | 0 | 2 |
| Relay | 0 | 0 | 0 |
| Bridge Desktop | 0 | 0 | 0 |

Full dependency tree audits: root **1 critical**, backend **1 critical / 5 high / 5 moderate**, frontend **2 high**, Desktop **10 moderate**, Relay **0**, Bridge **8 moderate**. These counts come from the user's actual audit collector output; they do not identify which code paths are exploitable.

- Sanitized complete report is local-only under `.local/security-audit/ams-audit-2026-10-11T15-29-23-510Z.json`. **Package names/ranges are not available in the shared log**; use the sanitized report for specific upgrades and do not guess.
- Prior audit collector emitted Windows Node DEP0190 due to `spawnSync` with `shell: true` and separate argv. A subsequent branch commit uses a fixed `cmd.exe` invocation instead; **the Windows fix is not yet tested**.
- **Do not proceed to production release while critical/high production findings lack explicit, evidence-based disposition**. Audit and classify first; do not blindly run `npm audit fix --force`.

### Preliminary lockfile/code-path review (audit JSON still required)

This is **not** the output of `npm audit`: package versions below were checked
directly in the Phase 16 GitHub lockfiles, then compared with independently
published advisories. It cannot assign the console's critical/high audit counts
to particular packages without the local sanitized audit JSON.

| Package | Verified locked version | AMS use and required next check |
| --- | --- | --- |
| `exceljs` (backend and Desktop) | `4.4.0` | The backend report controller calls `new ExcelJS.Workbook()` and `xlsx.writeBuffer()` to **export** reports. No ExcelJS workbook-read path was found in the examined backend reports/export-related source. Still evaluate untrusted values rendered in exports and any future workbook parsing. CVE-2026-78207 describes prototype pollution in note serialization; CVE-2026-78206 describes archive decompression on workbook reads. The installed version is in the reported affected range. |
| `axios` (frontend) | `1.19.0` | Direct browser HTTP client; upstream has September 2026 high-severity advisories affecting some Axios versions, including HTTP/2-specific cases where browser-only usage is materially different. Check exact npm audit advisory IDs and patch ranges before choosing a safe lockfile update. |

Advisory references: [NVD CVE-2026-78207](https://nvd.nist.gov/vuln/detail/CVE-2026-78207),
[CVE-2026-78206](https://opencve.alliance.unm.edu/cve/CVE-2026-78206),
[Axios upstream security advisories](https://github.com/axios/axios/security/advisories).

**No dependency update was applied.** Do not substitute unknown third-party
ExcelJS forks as an automatic fix. Review the precise `fix_available`,
`breaking_fix`, `range`, `affected_via` values from the generated local
audit report first. A write-only report path may reduce exposure to an
upload/decompression issue, but is not evidence that all ExcelJS advisories are harmless.

### Exact production advisories from operator's sanitized audit JSON

Received sanitized audit generated `2026-10-11T15:27:51.904Z`, Node24.
Its findings are lockfile/registry advisory data, not an exploit reproduction.

| Workspace | Advisory | Severity | Automatic fix semver-major? |
| --- | --- | --- | --- |
| Backend | `proxy-addr` | **critical** | No |
| Backend | `brace-expansion` | **high** | No |
| Backend | `engine.io` | **high** | No |
| Backend | `body-parser`, `express`, `qs` | moderate | No |
| Backend | `exceljs`, `uuid` | moderate | **Yes** |
| Frontend | `axios` | **high** | No |
| Desktop | `exceljs`, `uuid` | moderate | **Yes** |

Dev-only issues additionally include root `shell-quote` (critical),
backend `nodemon/chokidar/braces` (high), frontend `source-map-js`
(high), and Desktop/Bridge Electron builder dependencies (moderate).
They are not part of production-only npm audit counts.

**Safe operator remediation experiment (isolated branch only):**

```powershell
cd E:\AMS-phase16
git pull --ff-only
$nodeDir = 'E:\AMS-phase16\.local\node-toolchain\node-v22.23.3-win-x64'
if (-not (Test-Path "$nodeDir\node.exe")) { throw 'Portable Node22 is missing' }
$env:PATH = "$nodeDir;$env:PATH"
node -v
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\prepare-phase16-security-fixes.ps1
```

The script insists on the isolated clean Phase16 branch and supported Node22.
It updates **lockfiles and selected direct package declarations**, using npm's
registry solver. It does not mutate the original E:\AMS checkout, restore
attendance databases, commit, merge, install any EXE or ship anything. It uses
a new `AMS_DB_PATH` under the Windows temporary directory for the full regression
suite, then writes a **new** sanitized audit report. Local package changes
remain uncommitted for inspection. If critical/high production findings persist,
the script stops with a blocking error and retains all evidence.

Expected upgrades include backend `express@4.22.3` /
`socket.io@4.8.4`, resolved `proxy-addr@2.0.8` and
`engine.io>=6.6.10`, patched `brace-expansion` across its
multiple supported major series, and frontend `axios@1.20.0`.
The actual resolver results and security status **must** be observed, not assumed.
Root `shell-quote` and frontend dev `source-map-js` are updated within
permitted ranges if npm can resolve them.

**Leave ExcelJS/UUID untouched for now.** ExcelJS 4.4.0 declares
`uuid:^8.3.0`; npm reports its fixes as breaking. Forcing a transitive
`uuid>=11.1.1` override can break report output and isn't authorized by
the current tests. Develop a separate tested solution and explicit decision,
not a blanket `npm audit fix --force`.

### Verified post-remediation audit: LOCAL uncommitted lockfiles (2026-10-11)

The operator supplied `ams-audit-2026-10-11T17-01-42-974Z.json`,
generated on supported **Node v22.23.3** from five modified local dependency
files. This report is **not** from the current GitHub PR head: the five modified
manifests/lockfiles have **not been committed or pushed** as of this checkpoint.

| Workspace | All-dependencies results | Production-only results |
| --- | --- | --- |
| Root | 0 findings | 0 |
| Backend | **3 high** (`nodemon`, `chokidar`, `braces`), **2 moderate** (`exceljs`, `uuid`) | 2 moderate (`exceljs`, `uuid`), **0 critical/high** |
| Frontend | 0 | 0 |
| Desktop | 10 moderate (8 packaging/tooling-chain + `exceljs`/`uuid`) | 2 moderate (`exceljs`, `uuid`), **0 critical/high** |
| Relay | 0 | 0 |
| Bridge | 8 moderate (packaging/tooling-chain) | 0 |

The backend high advisory cascade originates in the *development-only*
`nodemon → chokidar → braces` chain. npm marks its automatic remediation
as semver-major, and it is absent from the production-only tree. The remaining
production advisory cascade originates in `exceljs@4.4.0 → uuid@8.3.2`;
npm marks both as semver-major fixes and there is no automatically safe
replacement. Desktop `electron-builder`/packaging advisories are likewise
development-only according to the reported production audit.

The operator also verified the **local** five-file remediation candidate on
Node 22 with `npm ci` (root/backend/frontend), then `verify:all`: backend
140/140, Records frontend 8/8, Desktop 25/25, Relay 9/9, lint and frontend
build, Bridge build all passed; `git diff --check` passed. **No test suite
covers every Electron installer and manual UI route.**

Next security change is a **restricted commit of exactly five already-tested
local files** (`package-lock.json`, `backend/package.json`,
`backend/package-lock.json`, `frontend/package.json`,
`frontend/package-lock.json`) after status review and supported Node 22
recheck, followed by post-push CI and manual acceptance.

Before deployment, explicitly document an owner-reviewed decision to
(a) retain ExcelJS/UUID moderate advisories with concrete exposure controls
and scheduled replacement, or (b) implement and test a supported report
writer/replacement separately. Do **not** force a UUID major override or
upgrade Electron packaging tools as part of this already-green patch.

### Supported runtime follow-up

The initial Phase 16 run used unsupported Node v24.19.0. A follow-up run with the official portable **Node v22.23.3** completed successfully: 140/140 backend, 8/8 frontend Records, 25/25 Desktop, 9/9 Relay, lint/build and Bridge build, plus clean diff. The supported-runtime verification requirement is now satisfied; manual transfer walkthrough and critical/high advisory remediation are **not** satisfied.

The operator started a second `npm ci` run on Node24 and cancelled it (SIGINT), so that attempt supplies **no new test result**.

## 4. Web manual acceptance — two isolated installations, serially

Run the following **from E:\AMS-phase16 only**. Both databases are in a newly generated
ignored `.local\acceptance\<RunId>` subfolder; there is no defaulting to
`backend\data\ams.db`.

**Disposable authentication bootstrap (Phase 16 acceptance only):** The
backend requires `AUTH_ADMIN_PASSWORD` on the first startup for a fresh
database. The acceptance launcher now prompts securely for a new, temporary
admin password (8–256 chars) for *each* source/destination process and forces
test username `admin`. It sets the variable only in the temporary
PowerShell/backend process; it never writes `backend/.env` or echoes the
password. Do **not** use an existing office/installed AMS admin password.
A previous startup that failed at "Authentication setup required" may have
already created an empty disposable database. Reuse its printed `RunId`
with `-Side Source -RunId <value>` rather than generating another database.
The bootstrap is **create-once**: a new password typed for an existing
database does not reset its existing admin account.

**Terminal A — source backend**

```powershell
cd E:\AMS-phase16
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/ams-acceptance-backend.ps1 -Side Source
```

Copy the printed ten-character **RunId** (not a password). Keep Terminal A open.

**Terminal B — frontend**

```powershell
cd E:\AMS-phase16
npm.cmd --prefix frontend run dev
```

Open `http://localhost:5174`. Sign in as `admin` to the disposable **source** installation using the temporary
strong test password entered in Terminal A; do not reuse office credentials.

1. Create two *synthetic* employees, e.g. `ACC-SOURCE-01` and `ACC-SOURCE-02`,
   in the same department, and add 2–4 synthetic punches on one date (2026-10-08
   is fine). Record the exact timestamps.
2. Open existing **Data Transfer**. Confirm **Device data** and **AMS records** are
   tabs, not duplicate sidebar pages. Check the Device tab can show its empty
   device state without triggering a real K40 operation.
3. Switch to **AMS records**. Verify export date From/To (AD and BS global setting),
   select at least one employee and export the signed `.ams-records` file.
   The file should be downloaded locally; keep it confidential, do not commit it.
4. Inspect the exported metadata through the UI, not a public upload service:
   ensure it does not contain passwords, fingerprint templates, device secrets,
   employee email/phone, or source-only numeric record IDs. Retain the fingerprint
   for independent comparison with the receiving UI.

Stop **Terminal A** using Ctrl+C. Leave Terminal B running.

**Terminal A — destination backend**

```powershell
cd E:\AMS-phase16
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/ams-acceptance-backend.ps1 -Side Destination -RunId <printed-10-hex-RunId>
```

Use the actual printed RunId **without** angle brackets. Reload the frontend; the
old source login cookie must not authorize destination operations. Create/login
the destination's **separate test admin**.

5. Optionally create `ACC-SOURCE-01` with the **same name/department** and
   manually insert the exact same punch. This intentionally tests
   `semantic_duplicate`. Add one destination-only correction if available.
6. Choose the source `.ams-records` file. The preview must show
   **signature valid** but **source not trusted**. Automatic import must not be
   enabled. Change one byte of a *copy* of the file to verify tampered JSON is
   rejected; leave the original unaltered.
7. Compare the displayed **full source fingerprint** with the independently
   recorded source fingerprint. Enter `TRUST SOURCE` and the destination test
   admin password. Wrong password or fingerprint must fail without creating
   records. Approve only the correct source.
8. Re-preview and review new employees, duplicate punches, any conflicts and
   warnings. Explicitly approve each new employee, accept warnings, enter an
   import reason, exact fingerprint, `IMPORT RECORDS`, and current password.
   The button must be disabled until all conditions are satisfied.
9. Import. Check new counts, previous local corrections preserved, audit history
   recorded, and the `View imported records` link.
10. Choose the **same package** again. It should be classified as already
    imported with **no new punches**, not a second write. Check Recent Imports.
11. Check both date systems (AD/BS), both tabs and no horizontal overflow at
    **390, 768, 1024 and 1440 px**. Inspect file-picker errors and longer
    employee names. This must also be checked using keyboard focus.
12. Reopen **Device data** and verify its controls still behave normally
    without importing from a real biometric terminal.

A genuine source/destination key change, known blocked source, employee mismatch,
or altered-origin UID is a **blocked** workflow, never an auto-overwrite.

## 5. Portless Desktop manual acceptance — third disposable database

Stop the Web backend (Terminal A). Stop any already-running **development** Desktop
instance. **Do not open or update the installed Desktop app.**

```powershell
cd E:\AMS-phase16
$dir = Join-Path (Resolve-Path ".local\acceptance\<RunId>").Path "desktop.db"
$env:AMS_DB_PATH = $dir
$env:NODE_ENV = "development"
npm.cmd run desktop:dev
```

Replace `<RunId>` with the same ten-character value. The development Electron
runtime honors `AMS_DB_PATH`; the production packaged runtime uses its own user-data
directory. Confirm its startup reports the temporary database path. Create/login a
**new disposable Desktop test admin**. In the native window, check the same
Data Transfer tabs; import the signed source file after fingerprint verification
and password confirmation, then confirm History and preserved date formatting.
Never use the production Desktop DB to test imported packages.

## 6. Exit criteria

- [x] Phase 16 tests and full Node22 `verify:all` pass (operator's Node v22.23.3 log).
- [x] Root + five application full/production audits obtained; local five-file remediation candidate clears all production critical/high advisories (commit/push/CI still pending).
- [ ] Residual moderate ExcelJS/UUID and development-only advisories disposition documented and approved.
- [ ] Synthetic source -> destination Web transfer passes all controls.
- [ ] Native development Desktop import/history passes on isolated DB.
- [ ] AD/BS, four viewport widths, keyboard interaction and both transfer tabs
      manually accepted.
- [ ] No contact/credentials/device biometric secrets in export files or logs.
- [ ] Original dirty `E:\AMS` changes reconciled deliberately and verified
      prior to any PR base-chain merge.
- [ ] Explicit owner authorization before merge or installer production.

**No unattended source approval, no automatic overwrites, and no release until
these boxes are checked.**

## 2026-10-12 — Attendance Table UI corrections (manual verification pending)

- **Date-first sorting:** default Date (AD) descending, rather than grouping all rows by employee. Column sorting is still available; Reset restores newest-first dates.
- **Needs review only:** toggle filters the backend's existing `incomplete` day rows without modifying punches, calculations, or the attendance summary. Export continues to include **all** formatted records in the selected date range; the interface explicitly says so when review filtering is enabled.
- **Manage → Add Manual Time:** show only one active dialog, present the add form above the Manage dialog, return to Manage on cancel, and close the stale Manage context after a successful addition.
- **Scroll/focus resilience:** shared Modal now uses a body-level portal and reference-counted document scroll lock. Add focused tests in `frontend/test/formattedTableView.test.mjs` and `frontend/test/modalScrollLock.test.mjs`, wired into `test:records`.
- **Verification required:** rerun `npm run verify:all` on supported Node 22, then manually inspect date ordering, review toggle, modal open/cancel/save/close, page scroll restoration and keyboard interaction on the **disposable** Phase 16 databases. Continue the previously documented native Desktop and responsive viewport acceptance. No live office data, installer rollout or branch merge authorized.

## 2026-10-12 — Open business-day review policy (manual verification pending)

- The **current date in the configured AMS timezone** stays **In progress** when not all slots are filled; future-dated partial days show **Upcoming**. Only past incomplete days show **Needs review**.
- The API retains the underlying `incomplete` calculation state (for hours/totals/reconciliation), exposes `needs_review` and `in_progress`, and counts needs-review/in-progress/upcoming separately in the summary. These are derived response values; no attendance records are mutated.
- **Needs review only** now uses the server-derived `needs_review` value. Amber highlighting is reserved for actionable review rows; active day partial rows are blue. Export reflects the same server-side status.
- The crossed-circle on a time slot marks that slot **Unused** for the formatted calculation; restore returns to **Auto**. Excluding In 2 + Out 2 with Check-in + Out 1 filled gives a first-half attendance mapping; excluding Check-in + Out 1 with In 2 + Out 2 filled gives a second-half mapping. It does **not** apply for or approve half-day leave.
- **Verification required** on isolated data: run Node22 `verify:all`, inspect today's partial rows versus yesterday's incomplete rows, check AD/BS display, confirm Needs Review Only counts, and verify both half-day slot mappings and restore behavior. No original database changes, merge or installer deployment authorized.
