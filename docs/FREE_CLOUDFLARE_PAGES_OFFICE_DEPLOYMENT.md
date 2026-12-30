# Free MIH Group AMS deployment — Cloudflare Pages + office PC

This is the supported **no-cPanel, no-paid-VPS** deployment target for the business attendance system.

## Actual failure being fixed

The previous Vercel API catch-all returned HTTP 503 for every business API request. The linked Supabase database contained only authentication tables, not AMS employees, attendance, devices, settings, leave, or report data. The Vercel Hobby team is also not an appropriate free production plan for this internal company system: Vercel's Hobby terms limit the plan to personal or non-commercial use.

## Free architecture

```text
Browser
  | HTTPS / same-origin /api/*
  v
Cloudflare Pages (React/Vite) + Pages Function proxy
  | HTTPS through Cloudflare Tunnel
  v
Always-on MIH Group office Windows PC
  | Express API + persistent SQLite
  +---- private LAN ---- biometric terminal 192.168.1.201:4370
```

- Cloudflare Pages serves the static frontend on `mih-ams-attendance.pages.dev`.
- A Pages Function proxies `/api/*` and `/api/socket.io` to the office PC.
- The office backend validates login against its SQLite `auth_users` and `auth_sessions` tables. It does not call the old Vercel/Supabase auth endpoint.
- Only the API on the office PC's loopback address is reachable by cloudflared. The biometric device remains private on the office LAN.
- The database stays on the office PC's persistent disk. It is not stored in an ephemeral serverless filesystem.

## Cloudflare Pages project settings

Create one Pages project in the Cloudflare dashboard and connect the GitHub repository `M-I-H-Group/Attendence-Management-System`.

Set:

| Setting | Value |
|---|---|
| Project name | `mih-ams-attendance` |
| Production branch | `feat/attendance-accuracy-timeline` for initial validation; change to `master` after PR #18 is merged |
| Root directory | `frontend` |
| Build command | `npm ci && npm run build` |
| Build output directory | `dist` |
| Production site URL | `https://mih-ams-attendance.pages.dev` |

The Pages Functions code lives in `frontend/functions/api/[[path]].js`. The public `_routes.json` limits Function invocations to API paths so ordinary static asset requests remain static.

After the office launcher prints its public HTTPS URL, add this Pages Production environment variable:

```text
AMS_BACKEND_URL=https://<the-printed-cloudflare-tunnel-host>
```

Do not add `/api` to the value. Then redeploy the Pages project.

## Office Windows PC setup

1. Confirm the biometric terminal/router DHCP reservation is `192.168.1.201`. Confirm the terminal's actual communication port; the configured default is `4370`.
2. Install Node.js 22.12.x and ensure PowerShell, npm and winget are available.
3. Check out the repository at `feat/attendance-accuracy-timeline`.
4. Copy `backend/.env.office.example` to `backend/.env`. Keep `FRONTEND_URL=https://mih-ams-attendance.pages.dev`. Set `AUTH_ADMIN_PASSWORD` to the existing SQLite admin password if the database contains a local admin account; if this is a new database, choose a new password of at least 8 characters.
5. Run `./scripts/start-office-ams.ps1`. On its first run it creates the environment file and stops so you can review it. Run it again after setting the password.
6. The launcher starts the existing Express backend on `127.0.0.1:5001`, reuses `backend/data/ams.db` if present (otherwise a persistent AppData database), and creates a Cloudflare Quick Tunnel. It prints the HTTPS origin to configure as `AMS_BACKEND_URL`.
7. Keep the PowerShell process open while the system is in use. Verify `https://mih-ams-attendance.pages.dev/api/health`, then log in and check Dashboard, Employees, Attendance, Devices, Settings and Reports.

### Admin login and existing data

The old Vercel/Supabase admin account is not automatically a user in the office SQLite database. If a pre-existing `backend/data/ams.db` contains the original business records and an `auth_users` account, the backend preserves and uses that local account; enter its existing password in the environment file only if the launcher asks for the bootstrap value. If the database is new or has no user, `AUTH_ADMIN_PASSWORD` initializes the local `admin` account on first start.

The Supabase project inspected during diagnosis has no business tables or attendance history. Do not assume it contains records to restore. Do not replace a real SQLite database with a fresh empty one. The launcher prefers an existing `backend/data/ams.db`, otherwise a persistent AppData path; it stops if only a likely `ams.db.bak` backup is detected. Set `AMS_DB_PATH` to a verified existing database when needed.

## Device address and security

The Devices form and backend default are set to `192.168.1.201:4370`. On startup, the backend changes only the old placeholder address `192.168.1.72` to `.201`, creates a default terminal only if there are no devices, and preserves other explicitly configured addresses.

The office API binds to `127.0.0.1`. Cloudflare Tunnel is its only external ingress. Do not open, port-forward, or expose the biometric terminal's port `4370` to the internet. The actual physical terminal address must be set in the device or reserved in the router; changing the software default does not reconfigure the terminal.

## What is free, and its limits

Cloudflare Pages static asset delivery is free. Pages Functions use the Workers Free request quota, currently 100,000 requests per day across the account; the Pages build allowance is 500 builds per month. These quotas can be reached; static assets do not consume Pages Functions invocations.

Cloudflare Quick Tunnels do not require a Cloudflare account or domain, but their URL is temporary and stops working when the `cloudflared` process stops. Cloudflare marks Quick Tunnels as testing/development only. For a stable business hostname, use a Named Tunnel and an existing company domain added to Cloudflare DNS. The free tunnel does not remove the need for the office computer, electricity, network, and internet to remain available.

## Diagnostics

- Office API: `http://127.0.0.1:5001/api/health`
- Quick Tunnel API: `https://<printed-host>/api/health`
- Production API: `https://mih-ams-attendance.pages.dev/api/health`
- Database/logs: `%LOCALAPPDATA%\MIH Group\AMS\`

A missing/offline office API returns a specific 503 error. Once Pages is configured with the live tunnel URL and the office backend is online, dashboard API calls should succeed; the application does not hide failure warnings or substitute fake attendance data.
