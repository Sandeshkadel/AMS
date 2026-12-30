# AMS cPanel Deployment

This is the supported simple deployment path for the current AMS release.

## Architecture

The hosted AMS runs on cPanel. Biometric devices remain on the office LAN/Wi-Fi.

```text
Browser users
     |
     v
Hosted AMS on cPanel
     |
     | secure WSS
     v
AMS Bridge Windows app
     |
     | office LAN / Wi-Fi
     v
ZKTeco device
```

Do not expose ZKTeco port 4370 to the public internet.

## 1. Build one cPanel release ZIP

From the repository root on Windows:

```powershell
cd E:\AMS
npm run release:cpanel
```

The command:
- runs the AMS verification gate
- builds the production frontend
- builds the Windows AMS Bridge installer
- copies only production backend files
- excludes `.env`, databases, `node_modules`, and Git metadata
- includes `backend/app.js` for cPanel/Passenger startup
- bundles the Bridge installer into the hosted frontend
- writes a deployment README and release manifest
- creates a ZIP under `Documents\AMS-Releases`
- leaves the local AMS database untouched

The Bridge installer is bundled as:

```text
frontend/dist/downloads/AMS-Bridge-Setup.exe
```

If you intentionally want a website-only ZIP without rebuilding the Windows Bridge installer:

```powershell
npm run release:cpanel:web-only
```

The installer download is available from the hosted AMS at:

```text
https://YOUR-AMS-DOMAIN/downloads/AMS-Bridge-Setup.exe
```

## 2. Upload to cPanel

Upload the generated ZIP and extract it, for example:

```text
/home/CPANEL_USER/ams
```

Keep the live database outside that directory:

```text
/home/CPANEL_USER/ams-data/ams.db
```

This prevents future code uploads from replacing attendance data.

## 3. cPanel Node application

Recommended application root:

```text
/home/CPANEL_USER/ams/backend
```

Startup file:

```text
app.js
```

Production Node requirement:

```text
>=22.12.0 <23
```

Install backend production dependencies:

```bash
cd /home/CPANEL_USER/ams/backend
npm ci --omit=dev
```

The frontend is already built into the release ZIP. Do not run Vite in production.

## 4. Production environment

Use the included `backend/.env.production.example` as a reference, but configure real values through cPanel environment variables.

Required baseline:

```env
NODE_ENV=production
FRONTEND_URL=https://ams.example.com
SERVE_FRONTEND=true
AMS_DB_PATH=/home/CPANEL_USER/ams-data/ams.db

AUTH_SESSION_HOURS=12
TRUST_PROXY=1

DEVICE_TRANSPORT=bridge
BRIDGE_PATH=/device-bridge
BRIDGE_TOKEN=<long-random-secret>
```

When the production database contains no authentication user yet, temporarily set:

```env
AUTH_ADMIN_USERNAME=admin
AUTH_ADMIN_PASSWORD=<password-with-at-least-8-characters>
```

After the first successful authenticated startup, remove `AUTH_ADMIN_PASSWORD` from the persistent environment.

The Bridge key is different from the normal AMS login password. Keep the Bridge key long (24+ characters).

## 5. Database

For a new deployment:

```bash
mkdir -p /home/CPANEL_USER/ams-data
```

For a migration from the local system:
1. stop the local backend
2. make a fresh verified backup of `backend/data/ams.db`
3. upload a copy to `/home/CPANEL_USER/ams-data/ams.db`
4. keep the local backup

The current sql.js persistence model is a single-writer design. Run one production AMS backend writer against this database.

## 6. AMS Bridge Windows app

Install `AMS-Bridge-Setup.exe` on one Windows PC that can reach the biometric terminal.

The app has four simple sections:
- **Home** — bridge connection status and connect/reconnect controls
- **Device Test** — local non-destructive K40 reachability test
- **Logs** — troubleshooting only
- **Settings** — AMS URL, Bridge key, auto-connect, start with Windows

Normal use should happen almost entirely on **Home**. Once configured, enable **Start AMS Bridge with Windows** and leave it in the tray.

Use:

```text
AMS server: https://ams.example.com
Bridge key: the same BRIDGE_TOKEN configured on cPanel
```

Remote users do not install the Bridge app.

### Phase 4 pilot safety defaults

The office Bridge establishes **outbound** connections to the hosted AMS; **never**
forward or expose physical K40 TCP/UDP port 4370 to the internet.

- **TLS is mandatory away from localhost.** Office Bridge Settings accepts
  `https://YOUR-AMS-DOMAIN`; the desktop client connects over `wss://`
  with its bearer token. Local development may use `http://localhost`
  and `ws://localhost` only. Do not bypass HTTPS validation by using a
  LAN IP or an unsecured public hostname.
- **Private LAN device targets only.** Commands to the office K40 are restricted
  to RFC1918 IPv4 ranges (10/8, 172.16/12, 192.168/16), never public IPs,
  localhost, link-local or DNS hostnames.
- **Optional exact-IP pinning:** on the office Windows computer, configure
  the environment variable `AMS_BRIDGE_ALLOWED_DEVICE_IPS=192.168.1.201`
  before launching AMS Bridge. Multiple approved device IPs may be
  comma-separated. Restart the Bridge process to apply changes.
  This permits only the named device IPs, including in Device Test.
- **K40 command port pinned:** default is **4370 only**. For terminals
  intentionally configured to use another port, specify the office-local
  environment variable `AMS_BRIDGE_ALLOWED_DEVICE_PORTS=4370,4371` with
  precisely approved ports, then restart the Bridge process.
- **Physical device writes disabled by default.** `setDeviceUser`,
  `deleteDeviceUser`, `restartDevice`, and `clearAttendanceLog` are
  blocked by the office Bridge, even if the hosted server requests them.
  Only a separately authorized device-management pilot may set the
  office-local environment variable `AMS_BRIDGE_ALLOW_DEVICE_WRITES=true`
  and restart the Bridge process. Do not enable it for the initial attendance
  read-only hosted pilot. Device inventory and attendance log retrieval work
  with writes disabled.
- **Bounded Bridge messages:** up to 32 MiB WebSocket payload each. Large
  attendance histories may be rejected explicitly rather than overflowing
  memory; production-scale batch pagination has not been validated.
- **Attendance pull timeout:** derived from two bounded K40 read attempts
  controlled by `DEVICE_PULL_TIMEOUT_SECONDS` (default 180 seconds), plus
  handshake overhead, instead of the previous 45-second response deadline.
  Slow-device and long-history tests are still required. If overriding
  `DEVICE_PULL_TIMEOUT_SECONDS`, configure matching limits on the hosted
  backend and office Bridge; they run as separate processes/computers.
- **No RBAC:** AMS currently grants the same business access to all logged-in
  users. Keep host enrollment, Bridge tokens, authenticated device access and
  administrative operations restricted operationally. Do not treat a single
  shared Bridge bearer token as fine-grained user authorization.
- **Credential handling:** `BRIDGE_TOKEN` and the office Bridge key must
  match, be at least 24 characters, and be kept confidential. The Windows
  Bridge stores the key with Windows protected credential storage. Do not
  include token strings or attendance packages in logs or Git commits.

## 7. Required hosting capabilities

Before production cutover, confirm the cPanel host provides:
- Node.js 22
- persistent writable home-directory storage
- HTTPS
- WebSocket upgrade/proxy support
- one effective AMS database writer

WebSockets are required by both browser Socket.IO and the AMS Bridge connection.

## 8. Smoke test

After deployment:

1. open `https://YOUR-AMS-DOMAIN/api/health`
2. log in through the AMS UI
3. open Employees and Attendance
4. open Devices
5. confirm the page reports **Office Bridge offline** before the Bridge app connects
6. install/start AMS Bridge on the office PC
7. confirm Devices reports **Office Bridge connected**
8. restart the cPanel application and confirm login/data remain available
9. when K40 hardware is available, run Test Connection and then the hardware smoke tests

## CLI fallback

The command-line bridge remains available for development/troubleshooting:

```powershell
cd E:\AMS\backend
$env:BRIDGE_ENV_FILE=".env.bridge"
npm run bridge
```

The Windows desktop app and CLI share the same bridge runtime.
