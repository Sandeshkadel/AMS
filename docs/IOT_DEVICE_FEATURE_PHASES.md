# AMS IoT/K40 feature phases

Updated: 2026-10-12. Branch: `feature/ams-cloud-relay`. The new changes described below are **code-complete but not yet verified by the user's local automated gate or on a real K40**.

## Scope / data protection

The K40 is a biometric terminal with firmware-defined capabilities, **not a general-purpose editable SQL database**. AMS can safely offer controls only for fields supported by its device connector. The IoT user editor supports the terminal user identifier, display name, privilege/role, card number, and a write-only replacement PIN. It never reads or returns an existing PIN to the browser. Fingerprint/face template editing is **not implemented**; do not guess device support.

Hardware punch and attendance histories are **read-only** in these workflows: no clearing logs, deleting on-device attendance, rewriting timestamps, or modifying biometric templates. Bulk import copies device **user roster** into **local AMS employee/mapping tables**; it does not import physical templates and does not rewrite attendance. To bring historical punches from the device into the office AMS DB use the existing **Pull to Office** operation, which is separate from user import.

A direct K40-user deletion endpoint is disabled in the current Device Users workflow; the UI no longer offers deletion there. Other older employee-lifecycle device-deletion paths must be audited before claiming an application-wide delete ban. The new features do not use any device delete command.

## Phase 2I — Bulk roster import + password visibility (IMPLEMENTED, UNVERIFIED)

- Devices → connected device → **Device Users → Bulk import to AMS** reads a live physical-user roster and AMS mappings, previews users with conflict reasons, lets the operator select users and explicitly imports the selected subset.
- The backend caps previews at 500 physical users; skips duplicates, already linked users, invalid IDs, blank names, and employee enrollment IDs used elsewhere. Employee IDs are allocated deterministically and revalidated against a fresh read of the device and database on commit; changed previews are rejected.
- Selected users and mappings are created in one local SQLite transaction. Any constraint error rolls back the batch. No biometric/device writes or attendance inserts; importing a roster doesn't automatically reprocess unrelated attendance.
- Login password and setup confirmation get a reusable accessible **eye icon**. Device create/edit includes an optional write-only numeric PIN (1–8 digits); an empty PIN means no change. Existing device PINs never appear in the UI.
- Device user ID/name/privilege/card editing already existed and remains available. Terminal read-back after writes is retained.

## Phase 2J — Safe management of remaining supported device attributes (NEXT)

- Audit actual K40 model and `zkteco-js` capabilities, and distinguish settings supported by hardware from guessed SQL/database fields.
- Add real-hardware verification for PIN updates, card/role/name changes, user ID changes and associated mappings.
- Audit every *other* older destructive device API path; if policy requires no physical-user deletion anywhere, enforce it centrally with tests.
- Add an operator activity audit trail for who changed terminal user details, without ever logging secrets.
- Clearly separate **device settings** from local AMS configuration and immutable hardware attendance. Confirm if changing device clock/timezone should be supported; it can affect attendance meaning and requires explicit policy.

## Phase 2K — Large histories / recovery (PLANNED)

- Current office attendance snapshots are limited to 10,000 records and 8 MiB; larger history is intentionally rejected, not silently truncated.
- Add ordered time/window cursor pagination, durable resumed transfer across WSS interruptions, signed manifest chunks, and per-office employee provenance.
- Preserve exact duplicate checks, local employee review and signed source timezone validation.

## Phase 2L — Release gates deferred per request (REQUIRED BEFORE REAL USE)

- **Node.js >=22.12.0 and <23** Windows/Ubuntu installer acceptance (`fnm` is currently not installed in the user's Windows session; no need to fix this to develop more features).
- Backend/relay/Desktop/frontend gate for all changes and package integrity staging on Node 22.
- Real K40 test on office LAN and second AMS Desktop on a different network through a reviewed WSS staging endpoint. Capture before/after **independent SQLite** attendance counts and test fingerprints, pairing, manual employee review, revocation and timezones.
- Production organization binding, audit logs, full security review and rollout decision.
- Until those checks pass: **do not publicly expose Cloudflare, delete hardware attendance, deploy production remote commands, or merge experimental work into `master`**.

## Verification while release Node22 setup is deferred

For development-only feedback using the currently installed Node 24, check the branch with:

```powershell
npm --prefix backend test
npm --prefix relay test
npm --prefix desktop run check
npm --prefix frontend run lint
npm --prefix frontend run build
```

These checks can catch feature regressions; passing them under Node 24 **does not** satisfy the supported Node22 release/packaging gate. No installers or public tunnels are required during feature development.

## Revised priority — 2026-10-12: hosted WSS first, Windows-only release

- **Hosted relay — CODE IMPLEMENTED, NOT DEPLOYED:** `relay/src/hostedConfig.js` enforces a persistent Railway volume and an office-approved Ed25519 public key. `railway.json`, `relay/Dockerfile`, and `relay/hosted.env.example` define a single-instance service. Desktop Remote Access now lets the office configure the shared hosted WSS address without running Cloudflare on the office PC. Unapproved remote hello identities are kept ephemeral, and connection/authentication resources are bounded.
- **Hosting location:** Connected Railway currently exposes only a personal workspace, with no MIH Group team project. Do not publish this company's service in that personal workspace without ownership and billing approval. Installation ID and public SPKI key must be copied from the actual office Desktop; do not copy or expose private keys.
- **Current remaining work:** supported Node22 Windows installer/package validation; controlled real K40 two-Windows-PC WSS acceptance; optionally connect a MIH Group-owned Railway service and activate WSS only after the safety gate.
- **Deferred by user:** operator audit trail, source history >10,000, resumable paginated export, Linux packaging. They are not part of the immediate Windows Desktop hosted-relay release target. Do not describe them as implemented.
- Deployment instructions: `docs/HOSTED_RELAY_WINDOWS.md`. Public relay access remains disabled.

## Cloudflare Tunnel direction (latest; supersedes prior Railway-hosting plan)

- **Cloudflare Tunnel is the chosen Windows-only remote-sharing architecture.** The office runs a loopback-only local relay and a managed `cloudflared` child process. No Railway project, hosted relay container, public K40 4370, or Linux Desktop is required.
- On Office AMS Desktop, **Enable Remote Sharing** accepts a named tunnel WSS hostname and one-time token, stores the token using Electron `safeStorage`, launches both services, checks public route availability and shows the pairing controls when the signed Gateway is connected.
- The office computer and AMS Desktop must remain running. Disable stops the connector. The encrypted token can be reused; auto-start retries on AMS Desktop restart when sharing was enabled.
- Railway service/Docker/config/test artifacts were removed from the feature branch. Protocol improvements (preapproved office identity, explicit approval, bounded sessions and relay store integrity) remain.
- Instructions are in `docs/CLOUDFLARE_TUNNEL_WINDOWS.md`. Development gate: `npm run verify:cloudflare:windows`. Windows installer CI still uses Node22 without requiring Node22 to be installed on the developer's machine.
- **Not yet verified:** local software suite for the latest Cloudflare changes, live named Tunnel availability, and two independent Windows PCs with K40 in different networks. Do not claim production deployment or real attendance import completion.
