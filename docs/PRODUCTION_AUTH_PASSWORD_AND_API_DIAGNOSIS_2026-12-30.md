# Production AMS authentication and business API diagnosis — 30 December 2026

## Password-change incident

The production Vercel authentication handler at `frontend/api/auth/[action].js` calls the Supabase RPC `public.ams_auth_update_password` after it validates the current password and creates a Node.js scrypt hash.

The previous database function validated the hash with an over-escaped regular expression. A valid hash serialized by the production code is:

`scrypt$16384$8$1$<22-character-base64url-salt>$<86-character-base64url-key>`

The previous expression used four literal backslashes before each dollar separator. PostgreSQL's regex engine did not match the valid serialization. The RPC therefore rejected a correctly generated hash and the frontend could not complete the password update.

The production function has been replaced with structural validation:
- exactly six `$`-separated fields
- fixed scrypt parameters `16384 / 8 / 1`
- 22-character Base64URL salt
- 86-character Base64URL derived key
- current authenticated session required
- current session retained, other sessions for that user revoked
- SECURITY DEFINER and the locked-down search path retained

The function change was applied to Supabase project `kkoiekirkbqgxdfjjbnd`. SQL validation checks confirm a conforming hash is accepted and malformed parameter sets, short salts and extra fields are rejected.

A frontend regression test now exercises the Vercel password-change handler with mocked Supabase RPC responses. It verifies the exact RPC sequence, generated hash shape, success response and rejection of an incorrect current password.

## Attendance/dashboard incident

The visible attendance-data warning is not an independent page defect. The deployed file `frontend/api/[...path].js` returns HTTP 503 for every non-authentication API path. The frontend API client defaults to same-origin `/api`, and the production Vercel project does not have `VITE_API_BASE_URL` configured.

Consequently, dashboard requests for attendance statistics, daily summary, attendance records, settings, the seven-day trend and device status all hit the same 503 placeholder. The global banner is raised by the Axios response interceptor when one of these business API requests fails.

The Vercel-connected Supabase project currently contains only:
- `ams_auth_users`
- `ams_auth_sessions`
- `ams_auth_login_attempts`
- `ams_auth_private_config`

It does not contain the AMS employee, department, attendance, leave, holiday, device, settings or reporting tables. The business implementation is the Express backend in `backend/src`, with sql.js/SQLite persistence and Socket.IO. Its deployment requires one persistent Node.js process and a durable database file. The office biometric terminal additionally needs the office-side AMS Bridge for private-LAN connectivity.

## Requirements to restore all business pages

1. Deploy the Express backend to a persistent Node.js host (the repository's supported cPanel deployment is documented in `docs/DEPLOYMENT_CPANEL.md`).
2. Restore the existing `ams.db` from a verified backup. Do not create a fresh empty production database in place of the saved attendance database.
3. Configure the backend's production environment, including the exact Vercel frontend origin, persistent `AMS_DB_PATH`, HTTPS cookies, and Bridge settings.
4. Set Vercel Production `VITE_API_BASE_URL` to the backend HTTPS API origin ending in `/api`, then redeploy the frontend.
5. Run authenticated health checks for login, `/auth/me`, password change, employee and department lists, attendance records, settings, reports, and devices; verify Socket.IO separately.
6. Install and configure the office Bridge on a PC that reaches the biometric device. Confirm its actual private IP and port on the office LAN before testing.

Until the persistent API host and the existing database are connected, the frontend cannot legitimately display the saved business data. The application must not replace failed responses with fake zero counts or empty success responses.
