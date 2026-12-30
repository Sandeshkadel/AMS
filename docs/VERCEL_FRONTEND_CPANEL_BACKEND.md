# Vercel frontend + persistent AMS backend + office ZKTeco Bridge

## Architecture

~~~text
Browser
  | HTTPS API + Socket.IO
  v
Vercel React frontend
  | VITE_API_BASE_URL
  v
Persistent Node.js / Express backend + durable SQLite file
  | authenticated WSS /device-bridge
  v
AMS Bridge on the office Windows PC
  | private office LAN TCP
  v
ZKTeco terminal (IP address, usually TCP port 4370)
~~~

Never publish or port-forward the biometric terminal's TCP 4370 port to the public internet. The office Bridge makes an outbound WSS connection to the backend and reaches the private IP locally.

## 1. Host the full backend

Use a persistent Node.js host such as the cPanel Node application described in DEPLOYMENT_CPANEL.md. The required runtime is Node.js >=22.12.0 and <23. Keep one backend process writing to the sql.js database.

Keep the database outside the code directory, for example:

~~~text
/home/CPANEL_USER/ams-data/ams.db
~~~

If an existing AMS database contains saved attendance history, stop its current writer, make and verify a backup, then copy that database to the persistent host. Do not start with an empty database over the old one and do not upload the only copy.

## 2. Configure the backend

For a Vercel-hosted frontend and a separate API hostname, configure:

~~~env
NODE_ENV=production
SERVE_FRONTEND=false
FRONTEND_URL=https://mih-ams-attendance.vercel.app
AMS_DB_PATH=/home/CPANEL_USER/ams-data/ams.db
TRUST_PROXY=1
AUTH_SESSION_HOURS=12
AUTH_COOKIE_SAME_SITE=none
AUTH_COOKIE_SECURE=true

DEVICE_TRANSPORT=bridge
BRIDGE_PATH=/device-bridge
BRIDGE_TOKEN=<same-long-random-secret-used-by-the-office-bridge>
~~~

Replace FRONTEND_URL with the exact browser origin if a custom frontend domain is used. Do not include a trailing path. FRONTEND_URL is the CORS and trusted-origin allowlist.

SameSite=None is needed only because the Vercel frontend and the separately hosted API are cross-site. The backend enforces Secure for these cookies. If the frontend and backend are served from the same site, keep AUTH_COOKIE_SAME_SITE=lax.

Bootstrap an admin account only if the restored SQLite database has no auth_users account. Set AUTH_ADMIN_USERNAME and AUTH_ADMIN_PASSWORD temporarily in the backend environment; the backend hashes the password. Remove the bootstrap password after the first successful initialization. The Vercel Supabase-only login identity is a separate store and is not automatically transferred into the SQLite backend.

## 3. Point Vercel at the backend

In Vercel -> Project mih-ams-attendance -> Settings -> Environment Variables, add:

~~~env
VITE_API_BASE_URL=https://YOUR-BACKEND-HOST/api
~~~

Set it for Production (and Preview only when a separate preview backend exists). Use the public HTTPS origin of the persistent Express backend, followed by /api. Redeploy the frontend after changing this build-time variable.

The existing Axios and Socket.IO clients both derive their destination from VITE_API_BASE_URL. With this variable set, login, session checks, business APIs and Socket.IO connect to the real backend. The current Vercel /api placeholder is bypassed. Do not set this to the Vercel frontend URL.

## 4. Connect the ZKTeco device

1. On the office network, read the terminal's current IPv4 address from its network settings and confirm the TCP communication port. Port 4370 is a common default but can be changed on the terminal.
2. Install the AMS Bridge Windows app on an office PC that can reach that device.
3. In the Bridge app, configure the backend HTTPS URL and the same BRIDGE_TOKEN used by the backend. Enable the Bridge and leave it running.
4. Optionally pin the device on the office PC with AMS_BRIDGE_ALLOWED_DEVICE_IPS=<confirmed-private-ip> and AMS_BRIDGE_ALLOWED_DEVICE_PORTS=4370. The Bridge defaults to port 4370 and denies non-private IPv4 targets. Restart the Bridge after changing these environment variables.
5. In AMS -> Devices, add or edit the device with its confirmed IP and port. Use Test Connection first. A successful test is a non-destructive connection and ZKTeco protocol handshake.
6. Open Device Overview to inspect endpoint, connection type/status, Bridge details, device model/name, firmware, platform, operating system, vendor, MAC address, attendance-record count, device clock and last heartbeat. Fields not supplied by a particular model/firmware are shown as not reported. Device users and attendance history are separate read operations.

Keep hardware attendance logs read-only. Use the explicit Pull Logs workflow only when the operator has approved importing device history into the active AMS database and a verified database backup exists.

## 5. Acceptance checks

- GET /api/health is healthy on the backend host.
- Login, GET /api/auth/me, logout, and password change use the backend's SQLite auth/session store.
- Employees, departments, attendance, leave, holidays, settings, reports and device lists return real persisted data.
- Socket.IO connects with the same authenticated session.
- Devices -> Test Connection confirms the configured private IP and port through the office Bridge.
- Device Overview displays the values the terminal actually reports.
- One read-only attendance pull is compared against the device's record count and a known sample before routine sync is enabled.

## Current rollout boundary

The Supabase schema connected to the Vercel auth-only deployment is not the AMS business database. This project still needs the real SQLite database file and a persistent backend hostname before production can return employee/attendance/device records. Physical connectivity also cannot be validated from a cloud build: the Bridge must be running on the office LAN and the current device IP must be confirmed there.
