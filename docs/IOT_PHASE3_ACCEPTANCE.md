# AMS Phase 3 — IoT transfer acceptance (2026-10-13)

**Branch:** `feature/ams-iot-transfer-hardening`. **Status:** synthetic gate committed, operator validation pending; physical K40 acceptance NOT performed. No production merge/deployment authorization.

## Safety boundary

- The source K40 endpoint previously confirmed from the office is `192.168.1.201:4370`; this may change and must be checked again on office Wi-Fi.
- No Cloudflare, Railway, public port 4370, tunneling, device restarts, clear-log, firmware updates, fingerprint enrollment, device-user writes or attendance deletion.
- Preserve `E:\AMS`, `E:\AMS-phase16`, the installed Desktop application's database and all original production databases. Do **not** use them as test destinations.
- Synthetic acceptance uses unique OS-temp folders and two independent `AMS_DB_PATH` values. No K40 connection is made by the automated test.
- K40 full Pull Logs reads the device but **writes new attendance/raw-event rows to the AMS database running the command**, so physical Pull Logs must only be tried in a separately configured disposable database after explicit operator approval. If production auto-sync is in use, coordinate a downtime window before any additional K40 connection.

## Gate A — automated synthetic acceptance

In a clean checkout of this feature branch on supported Node 22:

```powershell
cd E:\AMS-cloud-relay-test
git pull --ff-only
node --test backend/test/iotPhase3Acceptance.test.js backend/test/deviceImportReview.test.js backend/test/deviceImportReview.integration.test.js backend/test/deviceDataTransfer.test.js backend/test/excelExport.test.js
```

Expected synthetic assertions:
- Source creates checksum-protected device JSON within importer size limits and strips terminal password; an independent destination reads the same file and shows two users / four sample punches.
- Destination reviewer explicitly approves selected IDs and source-warning acknowledgement; import creates one mapped employee, two valid attendance punches, one unmatched punch and one unknown-state event.
- Imported source is marked offline with auto-sync disabled; retry creates zero new punches, preserves existing raw events, and handles duplicates.
- Independent pre-import SQLite backups are integrity checked; a tampered file is rejected; Excel tests reopen a genuine XLSX and check dangerous spreadsheet values.
- The test creates only temporary synthetic data and cleans it afterward. It **does not validate live K40 firmware, transport, historical timezone, or browser download UX**.

## Gate B — non-mutating K40 reachability check

Only from the office PC that can reach the K40, run:

```powershell
Test-NetConnection 192.168.1.201 -Port 4370
```

Expect `TcpTestSucceeded : True`. A successful TCP handshake only establishes network reachability, **not** that AMS can download 100% of device history. If false, confirm current terminal IP, Wi-Fi network and port before attempting AMS operations. Do not change DHCP/IP during this acceptance check.

## Gate C — explicitly approved physical K40 pilot

This step is **pending operator approval** and must not be run automatically:

1. Identify the office K40 and confirm terminal date/time, configured AMS IANA timezone and physical punch sample (date/user/in-out). Arrange the test so the existing production autosync does not contend with the pilot.
2. Make a verified separate copy/snapshot of any live AMS database and obtain permission for a short test window. Start a *disposable* AMS instance with `AMS_DB_PATH` pointing to a newly created test database, not a live database. Disable automatic device sync in the pilot until intentional.
3. On the isolated pilot, use Devices → non-destructive Test Connection, then list K40 users and check Bulk Import Preview (no terminal writes). Record physical user count, preview mappings, and any redacted error codes; no real user identity/file in GitHub logs.
4. With approval, execute one Pull Logs on the disposable AMS. Compare count reported by K40 / connector with raw staged events, imported punches, unmatched and unknown-state counts. Make a second pull and require idempotent attendance counts, allowing raw event seen counters to change.
5. Export Device Data from the same disposable office instance (it intentionally performs another fresh Pull Logs). Confirm downloaded file size ≤25 MiB, checksum preview, user and punch totals, and lack of terminal PINs/fingerprints.
6. On a second disposable AMS database, preview file, manually verify any existing employee matches against independent records, type `IMPORT DEVICE DATA`, and import a limited selection. Verify separate pre-import backup and duplicate-safe retry.
7. Generate Attendance XLSX and Monthly Summary XLSX and open saved files in Excel/LibreOffice. Compare raw punch timestamp, timezone, expected employee mapping and summary formulas with physical punch samples.

**Record before/after counts**: users, device mappings, raw device events, attendance records, duplicate/unmatched/unknown-state, device-reported record count, export package bytes, Excel open status, and source timezone. Store any sensitive evidence only on approved operator storage.

## Exit criteria / remaining blockers

- Gate A passing alone proves synthetic behavior, not physical-device accuracy.
- Physical K40, actual downloaded export/import on two isolated databases, timezone and Excel opening must be user-confirmed. Do not mark Phase 3 complete until those occur.
- Prior full backend run: 154/155, one auth integration child health timeout; standalone auth integration later passed 1/1. Re-run full backend gate (consider a serial run if the timing problem recurs). Do not claim a clean full backend gate from the focused tests.
- Phase 4 is a separate hosted-Web/Windows Bridge security and reliability gate. Production cPanel must be approved and configured later; this phase does not require a domain or Cloudflare.
