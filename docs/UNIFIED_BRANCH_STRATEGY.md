# AMS: One codebase for three platforms

**Stable:** `master` (not yet updated with pending features). **Unified draft:** `feature/ams-unified-platform` ([PR #10](https://github.com/M-I-H-Group/Attendence-Management-System/pull/10)).

Windows Desktop `.exe`, Ubuntu x64 `.deb` / `.AppImage` and Web bundles share the attendance application and source repository; build commands differ, not permanent branches.

| Platform | Build command | Host |
| --- | --- | --- |
| Windows | `npm run release:desktop` | Windows/PowerShell with Node 22 |
| Ubuntu | `npm run release:linux` | Ubuntu x86_64 with Node 22 |
| Web | `npm run release:web` | Existing PowerShell packaging host |

**Do not confuse one codebase with one attendance database.** Desktop installs keep local SQLite records. Git and installers do not synchronize them.

## Integration and branch cleanup

The unified branch descends from the latest Ubuntu work, which descends from the newer Desktop foundation, formatted attendance UI, and Records Phase 11–16. The previous phase branch tips are full ancestors; their commits remain in Git after the PRs are closed and their remote branch pointers deleted.

**Preserve `feature/desktop-v1-foundation`.** Its Git ancestry has 4 old commits outside the unified head. Do not delete it without a separate review proving those changes are obsolete. Also preserve `master` and the unified working branch.

Use `scripts/prune-superseded-branches.ps1` from a **clean unified checkout** to preview ancestor branches. Deletion requires `-Apply` and typing the exact confirmation. This never deletes local files, resets Git, edits a SQLite DB, or updates the installed application. An already checked-out local branch remains locally, but you must switch that checkout to the unified branch before pulling further.

## Acceptance before promoting to master

- Run `npm run verify:all` on Node 22 with an isolated AMS_DB_PATH and complete manual Records/attendance/transfer validation.
- Audit production npm dependencies: the remediation changes were green **locally** but were not committed to the remote unified head; critical/high findings are not cleared here.
- Resolve GitHub CI runner errors; current jobs fail before useful logs. Verify native Ubuntu .deb/AppImage build, launch, filesystem persistence and upgrade behavior.
- Validate K40 real-time connectivity on Ubuntu only in an approved test window. Development Desktop may auto-connect to configured devices; use synthetic data and disconnect real devices for tests.
- Independently back up MIH Group Windows production SQLite data before any installer rollout. Do not touch `E:\AMS` dirty working tree or `%APPDATA%\MIH Group\AMS` as part of branch housekeeping.

**Do not merge PR #10 into master or deploy it until those gates pass.**
