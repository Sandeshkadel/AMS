# Attendance calculation, repair and rollout

## Shared attendance rule

The attendance calculation is based on the full chronological device event stream. It is not based on the legacy four display slots.

- Regular office window: 10:00–18:00.
- Full-day target: 450 credited minutes (7h 30m).
- Free lunch allowance: up to 30 minutes, applied once to the qualifying lunch break.
- Late arrival: minutes from 10:00 to the first accepted IN are deducted.
- Early departure: minutes from the last accepted OUT to 18:00 are deducted.
- Other away time: all OUT-to-IN intervals inside the office window are totalled; the free lunch allowance is subtracted once, and the remaining away time is deducted.
- Before-shift and after-shift events remain in the underlying record but do not increase credited minutes. An OUT after 18:00 is displayed on the timeline at 18:00; its original device timestamp is retained and shown in the event details.
- A valid short day is a negative difference, not an invalid sequence.
- A day with invalid order, duplicate same-second event, future event or a missing past-day OUT is excluded from completed totals and marked Needs fix.
- Today's records remain provisional and are excluded from completed range totals.

The day calculation is:

\`worked = max(0, required - late - early - max(0, totalAway - freeLunchUsed))\`

\`difference = worked - required\`

For an ordinary full day, required is 450 minutes. The standard day therefore reports 7h 30m worked and a 0m difference.

## Half-day policy

Automatic afternoon half-day is enabled by default to match the original request. The first valid IN at or after 13:00 is classified as an afternoon half-day. Its credited window starts at 14:00 and ends at 18:00; the target is 225 minutes. An employee who arrives before 14:00 on an HR-approved half-day is still measured from 14:00. HR can also explicitly mark a day as half-day, absent, leave or credited duty. The automatic half-day switch is in Settings so HR can disable automatic classification if the organisation chooses the HR-only policy.

## Punch repair and audit

The Records screen shows all punches in order, with red IN and blue OUT markers. HR can edit an individual event, add a missed event, or use Fix whole day to submit the complete corrected sequence. Whole-day correction checks the saved snapshot, validates the new chronology and writes all changes in one transaction. A correction reason is required. The raw K40 device event remains in the raw event log; it is not rewritten by a manual correction.

A repeated identical button press inside the configured two-minute window remains visible as an ignored event. It is not silently deleted from the raw source. Real close-together IN/OUT events are not dropped by ingestion.

## SMTP

Set \`AMS_SMTP_ENCRYPTION_KEY\` on the persistent backend host to a random secret of at least 24 characters before saving SMTP credentials. The password is encrypted at rest and is never returned from the Settings API. Configure SMTP in Settings → Notifications and use Send test email before enabling alerts.

SMTP settings are stored in the app's \`system_settings\` SQLite table. Back up the database and keep the encryption key stable. Changing or losing the key makes the stored SMTP password unreadable; re-enter the password after key rotation.

## Database status and Vercel boundary

The current backend uses \`sql.js\` with a durable SQLite file. The default file is \`backend/data/ams.db\`; \`AMS_DB_PATH\` can point to another absolute path on a persistent host. SQLite does not have a database username or password, so there is no database ID/password to provide for the current engine.

The Vercel project created for this branch builds the React frontend only. Vercel's static frontend deployment does not host this app's persistent Express/Socket.IO server, local SQLite file, or ZKTeco device bridge. The preview can be used to review the UI, but its attendance API and login are not connected. Do not enter production attendance data into this frontend preview.

A full hosted deployment needs a persistent backend host and persistent database. If a managed PostgreSQL provider is selected, the existing SQLite repository layer and SQLite-specific migrations must be migrated and tested before the application is pointed at it. The existing Supabase project connected to this account belongs to another application and is intentionally not reused.

## Backend first login

On a new empty database, the backend creates the initial login only when \`AUTH_ADMIN_PASSWORD\` is supplied before the first startup. The username defaults to \`admin\` or can be set with \`AUTH_ADMIN_USERNAME\`. Passwords must be at least eight characters. The repository does not contain a default password. Set a private password in the backend host's environment, start the backend once, and then change it through the application's account-management process.

## Vercel preview environment

The Vercel project is \`mih-ams-attendance-preview\`, linked to this repository, with \`frontend/\` as the root directory. It is intended for preview builds from \`feat/attendance-accuracy-timeline\`; the production branch remains \`master\`. Configure \`VITE_API_BASE_URL\` only after a persistent backend URL exists. The value must include the API prefix, for example \`https://attendance-api.example.com/api\`. Configure that backend's \`FRONTEND_URL\` to include the deployed frontend origin.

## Go-live checks

1. Choose the production half-day policy and its effective date.
2. Provision a dedicated persistent database for AMS; do not reuse another application's database.
3. Migrate the backend database layer and verify every existing data migration before switching from SQLite.
4. Deploy the Express backend and Socket.IO service to a persistent host.
5. Configure \`AMS_DB_PATH\` for the present SQLite deployment, or use the migrated PostgreSQL connection once the migration is complete.
6. Set \`AUTH_ADMIN_USERNAME\`, \`AUTH_ADMIN_PASSWORD\`, \`AMS_SMTP_ENCRYPTION_KEY\`, and the allowed frontend origin on the backend host.
7. Configure SMTP and send a test email.
8. Connect the office bridge/device network, then validate a test employee's full IN/OUT sequence.
9. Compare historical reports against the new calculator before using the new totals for payroll.
