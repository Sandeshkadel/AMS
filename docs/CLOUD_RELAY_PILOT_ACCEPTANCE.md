# AMS cloud relay — Phase 2H pilot acceptance

**Status:** Software preflight added to `feature/ams-cloud-relay`; actual installers, public-network connectivity, and physical ZKTeco K40 acceptance remain **unverified**. Do not enable a public tunnel, merge to `master`, or authorize production data transfers solely because the automated tests pass.

## 1. Supported software and installer gate

On an **isolated** checkout of the feature branch, install a supported **Node.js >=22.12.0, <23** runtime (Node 24 is outside the project's declared supported range). Install dependencies from lockfiles as appropriate, then run:

```powershell
node -v
git status --short
npm run verify:cloud-relay:pilot
```

The command checks relay syntax/integration/security, Desktop syntax/SQLite-security suites, backend tests, frontend lint/build, stages the Desktop runtime, validates the required bundle inventory and hashes, and rejects missing/newly modified runtime files. It **does not** package an installer or run a K40.

Windows installer (separate gate on Windows):

```powershell
npm run release:desktop
```

The Windows release script now **refuses** unsupported Node versions rather than merely warning. Inspect the freshly generated Windows `AMS-Desktop-Setup-*.exe` and SHA-256 manifest. Do not send or deploy a release that contains `.env` or a live `ams.db`.

Ubuntu x64 installer (separate gate on actual Ubuntu x64 with Node 22):

```bash
npm run release:linux
```

Verify both `.deb` and `.AppImage` packages, their freshly generated manifests, and a clean first launch. Windows packaging is **not** evidence that the Linux package works and vice versa.

The package manifest's file hashes are a **build consistency check**, not a replacement for code signing or for authenticating an untrusted installer publisher.

## 2. Controlled lab environment

Use **two distinct AMS Desktop installations**, each with an **independent disposable SQLite DB** and test identities, plus a real K40 accessible only from the office LAN. Backup the office test DB and remote DB and record their initial attendance counts. Never publish the K40's TCP/UDP ports, or forward direct ZKTeco traffic to the Internet.

1. Office PC: connects to the actual K40 on the same trusted LAN. Confirm local discovery/status/attendance pull works and record the K40's wall-clock time, timezone assumption, firmware/model/serial, and representative punch samples.
2. Remote PC: connect it to a **different physical network** (not the office Wi-Fi, VPN, or Tailscale). It must not be able to connect directly to the private K40 address.
3. Relay: a separately reviewed **WSS** staging endpoint with secure key/state persistence, log redaction and strict access controls. Existing Cloudflare public exposure is currently disabled; configure a real cross-network staging endpoint **only after explicit deployment approval and review**. Local loopback relay tests do not prove remote WSS operation.
4. Test user identities: deliberately include one verified matching employee and one unmatched/different person with a coincidentally matching code. Use a non-production device or controlled test punches wherever possible.

## 3. Acceptance sequence

- **Pairing:** office starts a pairing invitation; remote claims it; office explicitly approves. Check a wrong/expired invitation and rejected client. Separately compare the office identity fingerprint from the actual office Desktop before pinning on the remote PC.
- **Read-only access:** remote lists device status/info and sees office live progress. `users.sync`, `device.connect`, `device.disconnect` and other K40-writing commands must remain blocked.
- **Office pull vs remote copy:** `Pull to Office` changes **only** office DB. `Receive records` downloads previously imported office attendance to **remote staging only**; remote attendance counts must remain unchanged until a local signed-in user individually reviews employees and confirms native import.
- **Integrity & reconciliation:** verify missing/unreviewed employees remain staged; replay same snapshot and confirm duplicate ledger behavior; a conflicting name/ID cannot be auto-imported just because a code matches. Confirm near-duplicate settings, check-in/out types, and the reported import counts against both SQLite DBs.
- **Timezones:** compare configured AMS IANA timezone on both PCs and verify real K40 timestamp interpretation against punch samples. Deliberately mismatch destination timezone and confirm receive/review/import fails closed; restore and verify again. Historical office punches created before provenance tracking are **not** proven by the currently signed timezone alone.
- **Connection failure:** interrupt WSS mid-page, expire pairing/snapshot, restart both apps, revoke the remote client while online and while offline, reconnect and confirm the authoritative refreshed grant list prevents continued access. Failed/incomplete transfers must never modify `attendance_records`.
- **Boundaries:** test a near-limit synthetic snapshot and a history exceeding 10,000 rows; the current exporter must explicitly reject oversize history rather than silently truncating or dropping rows. Persisted page resume for interrupted transfers is not implemented.
- **Installed artifacts:** repeat key checks on the **actual packaged Windows and Ubuntu builds**, not only `npm start`, including restart, OS firewall, and database path persistence.

Record the starting and ending **office vs remote** attendance counts, source-event count, local import ledger counts, exception/error codes, installer SHA-256 digests, Node version, and exact git commit. Do not collect or share private installation keys or employees' real biometric information in test logs.

## 4. Release decision

The pilot is **blocked** until supported Node 22 checks, installer checks, a controlled real-K40 session, and end-to-end WSS across two networks pass. The current tests cannot establish historic per-event timezone correctness, organization-level identity, safe transfer of >10,000 history events, or full production deployment security.

A test WSS gateway is not a production-ready publicly accessible relay. Explicit deployment authorization, infrastructure review, backup/recovery procedures, and real operator acceptance are required before any production merge or public Cloudflare hostname is enabled.
