# AMS — isolated runtime acceptance (2026-10-14)

**Status: First isolated HTTP startup attempt FAILED before all assertions; Windows readiness diagnostics have been patched; rerun PENDING. Browser/Desktop action acceptance UNTESTED.** Branch `fix/ams-safe-single-user-import-20261013` / draft PR #12. This phase **must not open original Desktop/Demo databases or a socket to the real K40**. Source safety gate 325/325 PASS at the earlier `2dc4a6a` revision; current isolated-runtime additions require a fresh run.

## Strict safety separation

The acceptance mode launches only if `AMS_ACCEPTANCE_ISOLATED=true`, `NODE_ENV=test`, `DEVICE_TRANSPORT=mock`, a newly generated `ams-acceptance-isolated-*` folder directly under system temp, and exact `AMS_DB_PATH=<folder>/ams.db`. It binds the backend to `127.0.0.1` only, uses a generated temporary login and simulates device Test Connection **without accessing any IP**. The in-memory mock K40 is not hardware and contains an obviously simulated initial user. The launcher defaults to port 15991; do not reuse live 5001. Paths or mode outside this contract cause startup refusal. Opening the actual K40, running old Desktop EXE, altering production SQLite, or deploying/merging is **not** part of this phase.

## Automated backend integration (actual HTTP, NOT browser clicks)

```powershell
cd E:\AMS-cloud-relay-test
git status --short
git pull --ff-only origin fix/ams-safe-single-user-import-20261013
& "E:\AMS-phase16\.local\node-toolchain\node-v22.23.3-win-x64\node.exe" .\scripts\run-isolated-ams-api-tests.mjs
```

Script starts a temporary authenticated backend, checks:
- Unauthenticated access blocked; temporary login succeeds; logout blocks subsequent access.
- AMS employee created in disposable SQLite; local Edit works.
- Simulated device config, Connect, Test Connection and Device Users work, reporting simulated status.
- `POST /devices/:id/users` with **no confirmation** fails, and mock roster remains unchanged.
- Confirmed Add succeeds in mock only, an existing enrollment collision is rejected.
- `PUT /devices/:id/users/:userId` without confirmation fails; confirmed edit updates mock name.
- Editing an AMS employee does not change K40 mock roster or linkage.
- Physical K40 Delete User, AMS employee Delete, AMS device hard-delete all return 405.
- Original employee still exists after all prohibited delete requests.

**Record the complete command output.** Source code was syntax-reviewed but this integration script has **not yet been executed on Windows**.

## Manual Web UI click matrix (requires a real operator browser session)

Run in a separate PowerShell session *after a successful new frontend build*:

```powershell
cd E:\AMS-cloud-relay-test
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-isolated-ams-acceptance.ps1
```

Open the printed `http://127.0.0.1:15991` and log in using the generated one-time credentials. Do **not** open Cloudflare Tunnel, do **not** import any actual AMS SQLite, and do **not** insert your real K40 into a production service. Inside the isolated app, any valid IPv4 configuration resolves to the simulator; use documentation-only `192.0.2.123` to make the intent explicit.

| Area and action | Observable evidence required | Result |
| --- | --- | --- |
| Login with generated account, then logout | Logged-in employee/devices pages; cannot access after logout | UNTESTED |
| Devices → Add SIMULATED K40, Test Connection, Connect | Simulated device added, mock handshake response; **no real socket** | UNTESTED |
| Devices → Device Users → Add K40 User → Save → Cancel | Warning names device/ID, Cancel leaves mock roster unchanged | UNTESTED |
| Devices → Device Users → Add K40 User → Save → Confirm | One new mock user, no AMS employee created automatically | UNTESTED |
| Devices → Device Users → View → Edit K40 user name → Save → Cancel | Same mock name and UID after cancellation | UNTESTED |
| Devices → Device Users → View → Edit K40 user name → Save → Confirm | New mock name, unchanged UID; AMS employee unchanged | UNTESTED |
| Employees → Add / Edit | Only disposable AMS employee rows change; mock device roster unchanged | UNTESTED |
| Device Users → Link / Unlink / Import to AMS | Only local AMS mapping/import effect, attendance preserved, no physical roster mutation | UNTESTED |
| Device Pull Logs | Returns zero simulated punches; never physical K40 records | UNTESTED |
| Legacy employee/device/physical-user Delete | No such dangerous action exposed; API tests must show HTTP 405 | UNTESTED |
| Settings Save/Discard, Attendance Table, Punch Details | Persist only disposable data; correctly render changes/no unapproved punch reinterpretation | UNTESTED |
| Excel export | Opens actual XLSX in installed Microsoft Excel without repair and matches displayed data | UNTESTED |
| Other 20-area browser/Desktop matrix | Follow `docs/REMAINING_WORK_AND_RELEASE_PLAN.md`; every actionable button PASS/FAIL with observed result | UNTESTED |

**Stop immediately** if any test reports a real hardware handshake, a non-loopback listener, a path outside `ams-acceptance-isolated-*`, an old production binary being launched, or an unexpected destructive operation. Save a screenshot and failed request details without copying employee biometrics.

## Release blockers (independent)

Passing all tests above **does not verify physical K40 fingerprint-template retention after `setUser`**, actual Desktop Electron click behavior, cloud/Bridge remote production configuration, Excel on real Office, or the conflicting Desktop-vs-Demo employee enrollment mappings. Do not merge/deploy production based on simulated checks alone.


## 2026-10-14 — Actual first HTTP run and diagnostic follow-up

The operator ran `git pull --ff-only` (already up to date) and `node scripts/run-isolated-ams-api-tests.mjs`; result: `FAILED isolated AMS HTTP acceptance: Isolated backend failed to start.`, with no child log or HTTP test PASS lines. This is an **unresolved isolated-backend readiness failure**, not evidence of a malfunction in the real K40 or installed AMS. No production database or hardware contacted.

**Committed repair:** OS-temp path comparisons accept Windows realpath casing differences while still enforcing containment; runner now echoes the isolated child server's startup stdout/stderr, spawn/exit status, last HTTP health error, and progress with a longer Windows cold-start grace period. Source JS parse passed, but **the actual Windows runtime script has not yet been rerun with these changes**.

Next: clean pull the draft safety branch, run `& "E:\AMS-phase16\.local\node-toolchain\node-v22.23.3-win-x64\node.exe" .\scripts\run-isolated-ams-api-tests.mjs` from `E:\AMS-cloud-relay-test`, and retain all console lines. If an HTTP assertion later fails, do not mark the matrix PASS; fix it on disposable DB/mock only. Never change, connect or push live physical K40 as a debugging step.

## 2026-10-14 — Third iteration: in-process HTTP server avoids silent Windows child

Second operator run using the prior child-process launch saw **150/150 localhost polls refused**, while child PID remained alive and emitted **no** logs. No HTTP checks ran. Added an acceptance-only `server.js` entrypoint usable in-process; runner now loads real server and awaits startup itself, with logs for module import, disposable SQLite, migrations, temporary login and actual 127.0.0.1 binding. It then sends the same real authenticated HTTP requests through localhost, closes the listener and deletes only its newly generated temp DB. Browser/physical hardware/production databases are not involved.

**Required status:** operator must retest on Windows; syntax checks alone cannot mark it green. Any observed hang in requiring the backend will now be visible after the `[acceptance] requiring real AMS server module` log, rather than being silently hidden in a child process. Detailed checklist statuses remain UNTESTED.
