# Attendance Management System

MIH Group Pvt Ltd attendance management platform with employee management, attendance records, reports, AD/BS date support, Socket.IO updates, and ZKTeco biometric-device integration.

## Stack

### Backend

- Node.js / CommonJS
- Express 4
- Socket.IO
- sql.js / SQLite file persistence
- ZKTeco integration through `zkteco-js`
- ExcelJS exports

### Frontend

- React 19
- Vite
- Tailwind CSS 4
- Motion for React
- Axios
- Socket.IO client
- Recharts

## One codebase: Windows, Ubuntu and Web

All platforms use this repository's attendance logic, UI and schema. `master` remains the stable target; the draft unified integration branch is `feature/ams-unified-platform`.

| Platform | Build command | Host |
|---|---|---|
| Windows desktop `.exe` | `npm run release:desktop` | Windows + PowerShell |
| Ubuntu `.deb` / `.AppImage` | `npm run release:linux` | Ubuntu x86_64 |
| Web bundle | `npm run release:web` | Windows + PowerShell packaging script |

One codebase **does not mean one shared database**: installed Desktop apps keep local SQLite data. Neither Git branch maintenance nor building installers migrates office attendance data. Ubuntu support and Phase 16 transfer acceptance are still unverified for production.

See [`docs/UNIFIED_BRANCH_STRATEGY.md`](docs/UNIFIED_BRANCH_STRATEGY.md) and [`docs/UBUNTU_DESKTOP.md`](docs/UBUNTU_DESKTOP.md).

## Development

### Runtime requirement

Use Node.js 22.12.0 or newer on the Node 22 line. Node 23+ is not part of the supported runtime contract for this release.

```powershell
node --version
# expected: v22.12.0 or another v22.x >= 22.12.0
```

The repository also pins `.nvmrc` to `22.12.0`, and CI uses the same version.

Install all packages from the repository root:

```powershell
cd E:\AMS
npm run install:all
```

Run backend and frontend together:

```powershell
npm run dev
```

Defaults:

- frontend: `http://localhost:5174`
- backend: `http://localhost:5001`
- health: `http://localhost:5001/api/health`

## Biometric devices

The Devices screen separates:

1. **Test Connection** — non-destructive IP/port + ZKTeco handshake
2. **Connect** — establishes managed device connectivity
3. **Overview** — reads live device metadata
4. **Users & Mappings** — reads physical user ID, UID, name, privilege, card number and AMS mapping state
5. **Attendance logs** — existing attendance import/sync workflow

Device-user management distinguishes **AMS-local** actions from **explicit physical K40** actions. It supports:

- inspect physical K40 users and safely view reconciliation status
- link/unlink an existing AMS employee **in the AMS database only**
- import a physical user identity as a new **local AMS employee and mapping** (never biometric templates)
- review mapped, device-only, AMS-only and name-mismatch records
- realtime browser refresh through Socket.IO

**Two separate workflows (safety branch, NOT deployed):** `Employees → Edit` and `Device Users → Link/Unlink` only alter the AMS database. `Devices → Device Users → Add K40 User` / `Edit K40 user name` explicitly target the **physical terminal**, using a separate form and an explicit **Cancel / Confirm K40 Add or Edit warning when Save is clicked**. Neither physical action creates/edits an AMS employee or mapping automatically. For physical edits, only the displayed name can be changed; the user ID/internal UID are immutable and the connector must re-read and preserve existing PIN/role/card fields. If those fields are unavailable, a write is refused instead of guessing.

**Available by default in updated source:** No `AMS_ENABLE_K40_USER_WRITES` setting or backend restart is needed to show Add/Edit or enable the confirmed workflow. Clicking Save opens a separate warning; Cancel performs no physical write, and Confirm sends the backend an explicit `confirm_device_write=true` acknowledgment that is validated again at the device connector (including office Bridge). The K40 must be online, active, and reachable, and the server refuses duplicate/stale IDs or edits that cannot preserve credential fields. **Real hardware safety remains unverified:** a successful roster re-read does not prove fingerprint templates survived a firmware `setUser` call. Test only on a sacrificial backed-up user/terminal first, never an irreplaceable real enrollment. The existing installed Desktop `.exe` has not been updated automatically.

**Still prohibited:** physical K40 Delete User, clear attendance, reset/restart, legacy Push to Device or automatic employee sync. Old employee/device hard DELETE endpoints return 405. Device Deactivate/Reactivate is AMS-only and preserves mappings/history. See [emergency safety phases](docs/archive/SAFETY_REMEDIATION_PHASES_2026-10-13.md).

Device passwords are not returned to the browser.

## Device transport modes

### Direct

Default for an AMS backend that can reach the device on the office Wi-Fi/network:

```env
DEVICE_TRANSPORT=direct
```

### Office bridge

Use when the backend is hosted remotely, including cPanel:

```env
DEVICE_TRANSPORT=bridge
BRIDGE_TOKEN=<long-random-secret>
```

Run the outbound bridge from a Windows computer that can reach the ZKTeco terminal:

```powershell
cd E:\AMS\backend
$env:BRIDGE_ENV_FILE=".env.bridge"
npm run bridge
```

See [docs/DEPLOYMENT_CPANEL.md](docs/DEPLOYMENT_CPANEL.md) for the complete cPanel and bridge runbook.

Do **not** expose biometric port 4370 directly to the public internet.

## Share the AMS web app with a Cloudflare Quick Tunnel (Windows demo)

Use this when you want someone on **another Wi-Fi network** to open the AMS **website** in their browser. This is different from the experimental Desktop relay/named-tunnel feature below. A Quick Tunnel creates a new, temporary `https://...trycloudflare.com` link each time; **no domain or email allowlist is needed**. Visitors can reach the login page with the link, but still need an AMS username/password.

**One-time setup:** install [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) if necessary (`winget install -e --id Cloudflare.cloudflared`). Build the frontend once with `npm run build` so the backend can serve it. Keep your test server settings in `backend/.env` (loaded automatically when the backend starts from that directory); for example:

```env
NODE_ENV=production
PORT=5001
SERVE_FRONTEND=true
DEVICE_TRANSPORT=direct
AMS_DB_PATH=C:/Users/DELL/AppData/Local/AMS-Cloudflare-Demo/ams.db
AUTH_ADMIN_USERNAME=admin
```

The database path above is **only an example for the isolated Windows demo**; point it at your existing demo database if you already initialized one, to preserve the account and login password. Do not switch it to your live Desktop AMS database. Do not put `AUTH_ADMIN_PASSWORD` in the persistent file after the admin account is created. `backend/.env` and database files must stay private and untracked in Git.

**Every time you want to share AMS:**

**PowerShell window 1 — start Cloudflare and copy the new HTTPS URL:**

```powershell
cloudflared tunnel --url http://localhost:5001
```

> **Note:** If this PC already has a named-tunnel config at `~/.cloudflared/config.yml` (which ends with `http_status:404`), pass an empty config file so Quick Tunnel routes to `http://localhost:5001` instead:
> ```powershell
> cloudflared tunnel --config empty.yml --url http://localhost:5001
> ```

**PowerShell window 2 — start the AMS backend from your Windows test checkout:**

```powershell
cd E:\AMS-cloud-relay-test

$env:FRONTEND_URL = Read-Host "Paste Cloudflare HTTPS URL"

npm --prefix backend start
```

Paste the **exact** `https://...trycloudflare.com` URL from window 1, without adding a path or using placeholder text. This is necessary because the backend validates browser origins. The above setting lasts only for that PowerShell session; `backend/.env` holds the other reusable settings, so you do **not** need to recreate the file or reset the password each time. Both windows and your office PC must stay running for the link to work. To verify the server locally, browse `http://localhost:5001/api/health`. If a new terminal cannot find `npm`, activate the supported Node 22 installation first.

**Sharing and device safety:** anyone with the URL can open the login page; **only authenticated users** can use normal AMS APIs. The current AMS has no separate read-only roles, so a person you give login credentials to can change AMS employee records, mappings, attendance and imports. The feature branch retains explicitly confirmed **physical K40 Add/Name-Edit writes**, while physical K40 deletion remains removed. Every authenticated AMS user has application-level access, so sharing credentials can also allow these confirmed hardware actions when the backend can reach the device. Keep remote access restricted to trusted operators. For a real K40, the office PC must be able to reach the private device IP on the LAN; do **not** forward TCP port 4370 or expose the device directly. Keep this **test/demo only** until public exposure and device writes are security-reviewed. Do not share administrator credentials with untrusted people.

## Desktop remote device access (experimental)

AMS Desktop keeps an independent local SQLite database on each computer. The office PC can run a relay bound to `127.0.0.1:8787`. A separately configured named Cloudflare Tunnel may forward a stable HTTPS/WSS hostname to this relay. Remote PCs use the `wss://` address and an eight-digit pairing code.

This feature is NOT production-ready. It is disabled by default and requires `AMS_ENABLE_EXPERIMENTAL_CLOUD_RELAY=1` for isolated development only. Do not publish the relay before the security review. AMS does not install or manage Cloudflare Tunnel automatically. The office PC must remain online.

On this experimental branch, a remote AMS Desktop can request a bounded, read-only office attendance snapshot with **Receive records**, verify and stage it in its **own SQLite database**, then review each office-to-local employee identity and explicitly confirm import; matching employee codes alone are never enough for automatic import. **Before receiving records, a remote user must independently compare the office's Ed25519 fingerprint shown under Settings → Device Integration → Remote Access, then pin it on the remote Devices screen.** Attendance-export success responses are verified against the pinned office signature. New transfers also require the office-signed IANA timezone to match the receiving Desktop's configured AMS timezone; previous staging with no signed timezone must be re-received. Historical K40 timezone provenance still needs hardware validation. **Pull to Office** affects the office database only. The snapshot uses 25-record pages and rejects histories over 10,000 events rather than truncating; larger exports, employee identity reconciliation, signed export manifests, interrupted-transfer resume and real K40 acceptance are pending. See [`docs/CLOUD_RELAY_ATTENDANCE_TRANSFER.md`](docs/CLOUD_RELAY_ATTENDANCE_TRANSFER.md).

## Excel-only attendance exports — experimental feature branch

Attendance, Punch Details, Monthly Summary and Formatted Attendance Table now offer **Excel (.xlsx)** export only. Punch Details exports use the currently selected **From** and **To** dates; the backend rejects oversized ranges instead of returning truncated data. The download verifies XLSX ZIP bytes before saving, waits before releasing the temporary URL (important for Firefox), and displays server errors instead of downloading JSON as a corrupted workbook. See [Excel export repair and testing](docs/EXCEL_EXPORT_FIX.md). These changes still require local tests and a real Excel open check.

## K40 roster management — experimental feature branch

On the connected office Desktop, **Devices → Device Users → Bulk import to AMS** previews terminal users, lets you select eligible people, and creates local AMS employees and mappings. It may reconcile **previously staged unmatched AMS attendance**, but never changes the physical K40 roster. Attendance still on the terminal requires a separate operator-initiated **Pull K40 attendance into Records** action.

**Device safety status:** Physical K40 **Delete User**, terminal restart, clear-log, and legacy bulk biometric sync remain **disabled/removed** (legacy DELETE endpoints return `405`). Explicitly confirmed physical K40 **Add User** and **Name-Edit** writes remain available via `confirm_device_write=true` (see *Biometric devices* above), and **Device Deactivate/Reactivate** preserves mappings and history. Employee and mapping edits remain AMS-only and do not silently push to K40. Older installed AMS builds are not updated automatically. See [safety remediation phases](docs/archive/SAFETY_REMEDIATION_PHASES_2026-10-13.md).

For what remains planned (hardware capabilities, historical transfer limits, Node22 packaging and real pilot), see [IoT device feature phases](docs/IOT_DEVICE_FEATURE_PHASES.md). Before any release, stop the old AMS backend, then run `powershell -NoProfile -ExecutionPolicy Bypass -File .\\scripts\\verify-safety-release.ps1` in the updated Windows checkout. This uses an isolated temporary SQLite database. Latest CI runners have intermittently failed before executing steps; no post-remediation green release gate is established.

## Windows remote K40 sharing with Cloudflare Tunnel

On the office Windows AMS Desktop open **Devices → Remote Access → Share this office PC** and choose **Enable Remote Sharing**. The first time, paste your company-owned Cloudflare named Tunnel token and a `wss://` public hostname whose origin is `http://127.0.0.1:8787`. AMS starts a loopback-only signed relay and the outbound `cloudflared` connector, stores the token encrypted using Windows safeStorage, checks the public route, and shows a sharing address plus office-approved pairing controls when ready. The remote Windows PC uses the same WSS URL, its own identity and its own SQLite database.

**No Railway hosting, Linux packaging or public K40 port needed.** The office PC must stay on and AMS Desktop must remain running. Existing signed attendance transfer limits and manual identity review remain in place. See [Cloudflare Tunnel — Windows setup](docs/CLOUDFLARE_TUNNEL_WINDOWS.md). The latest changes still need software tests, Windows installer build and a real two-network K40 pilot before production rollout.

## Experimental cloud relay pilot verification

For the cloud relay Desktop feature, after installing dependencies using the package lockfiles, use **Node.js >=22.12.0, <23** and run:

```powershell
node -v
npm run verify:cloud-relay:pilot
```

This runs relay, Desktop and backend tests, frontend lint/build, and validates staged Desktop runtime integrity. For Windows installers, use the Windows-only GitHub Actions staging workflow or run `npm run release:desktop` on supported Node 22. No public tunnel or remote WSS service is launched by the preflight command.

A real two-computer, two-network K40 pilot remains mandatory before deployment: [cloud relay pilot acceptance](docs/CLOUD_RELAY_PILOT_ACCEPTANCE.md). Do not merge this experimental branch into `master` or expose a public Cloudflare hostname just because software checks are green.

## Verification

Backend:

```powershell
cd E:\AMS\backend
npm ci
npm test
```

Frontend:

```powershell
cd E:\AMS\frontend
npm ci
npm run lint
npm run build
```

Full software verification after dependencies are installed:

```powershell
cd E:\AMS
npm run verify:all
```

This runs the backend tests, frontend lint/build, Desktop checks/tests, relay
checks/tests, and the Bridge syntax/bundle check. It does not build an installer
or replace the real two-network/K40 smoke test.

CI runs the same five component gates on master, feature, fix, security, and UX
branches, on pull requests to master, and through manual workflow dispatch.

## Authentication and security baseline

The normal AMS HTTP API and browser Socket.IO interface require an authenticated server-side session.

Authentication uses:

- `scrypt` password hashing through Node.js crypto
- a random opaque session token in an `HttpOnly`, `SameSite=Lax` cookie
- only a SHA-256 hash of the session token stored in SQLite
- `Secure` cookies automatically in production
- login throttling
- configured-origin checks for mutating browser requests
- authenticated Socket.IO handshakes
- baseline security headers
- the existing `BRIDGE_TOKEN` for the separate office bridge channel

This project intentionally does not implement RBAC. Every authenticated AMS user has the same application access.

### First authenticated startup

Before starting a database that does not yet contain an authentication user, set a strong password in `backend/.env`:

```env
AUTH_ADMIN_USERNAME=admin
AUTH_ADMIN_PASSWORD=<unique-password-with-at-least-8-characters>
```

The bootstrap values create the first user only. They do not overwrite an existing user's password on later startups.

After the first successful authenticated startup, remove `AUTH_ADMIN_PASSWORD` from the persistent environment/configuration; the password hash is already stored in the AMS database.

### Reset the authentication password

Stop the backend before running this emergency reset. The project uses an in-memory `sql.js` database image, so two Node processes must not write `ams.db` at the same time.

From PowerShell:

```powershell
cd E:\AMS\backend
$env:AUTH_RESET_USERNAME="admin"
$env:AUTH_RESET_PASSWORD="<new-strong-password>"
npm run auth:reset-password
Remove-Item Env:AUTH_RESET_PASSWORD
Remove-Item Env:AUTH_RESET_USERNAME
```

Resetting the password revokes existing browser sessions.

For production, use HTTPS, configure `FRONTEND_URL` to the real AMS origin, and keep the browser frontend and API on the intended trusted origin.

## Remaining work and release safety checklist

Before resuming feature work or starting a backend/installed Desktop against a real K40, follow the [prioritized remaining work and release plan](docs/REMAINING_WORK_AND_RELEASE_PLAN.md). It tracks outstanding fixes, CI/Windows verification, read-only device guarantees, backups, Excel and transfer acceptance, per-button testing and deployment gates. A GitHub commit is not a tested installer.

## Repository safety

Runtime database files should not be committed. Treat `backend/data` and `*.db` files as private operational data.

The application code and Git history are the final source of truth. See `docs/PROJECT_STATE.md` when present for the latest audited architecture notes.
