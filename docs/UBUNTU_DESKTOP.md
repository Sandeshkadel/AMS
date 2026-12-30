# Ubuntu Desktop packaging — x86_64 preview

This feature branch adds **.deb** and **AppImage** packaging to the existing AMS Electron Desktop app. Windows packaging and attendance calculations are unchanged. These changes have not been validated on a real Ubuntu office PC.

## Build on Ubuntu 64-bit

Requires Node.js >=22.12.0 and <23, npm, git and internet access for Electron/dependencies. Use a fresh checkout of **feature/ams-unified-platform**, based on the Phase 16 draft.

```bash
git clone https://github.com/M-I-H-Group/Attendence-Management-System.git
cd Attendence-Management-System
git switch feature/ams-unified-platform
node -v
uname -m
npm run release:linux
```

Requires `uname -m` to return **x86_64**. The build installs missing backend, frontend and desktop dependencies from their lockfiles, runs `verify:desktop`, stages the application without .env/database files, and creates:

- `desktop/release/AMS-Desktop-0.3.5-linux-x64.deb` (recommended for Ubuntu)
- `desktop/release/AMS-Desktop-0.3.5-linux-x64.AppImage` (portable)
- `desktop/release/AMS-Desktop-0.3.5-linux-x64.manifest.json` (SHA-256 checksums)

The **AMS Ubuntu Desktop Package** GitHub Actions workflow also triggers on pushes to `feature/ams-unified-platform`. When the run succeeds, download **AMS-Ubuntu-x64** from the run's Artifacts section. Manual `Run workflow` dispatch may not appear until the workflow is present on the repository's default branch. This is a draft artifact, not a published production release.

**Current blocker (2026-10-12):** The first Ubuntu packaging run failed before any job steps were reported and the job log could not be retrieved. No Linux package has been confirmed built; use the local Ubuntu build command above until GitHub Actions is repaired.

## Install and launch

```bash
sudo apt install ./AMS-Desktop-0.3.5-linux-x64.deb
```

Alternatively, run the AppImage without installation:

```bash
chmod +x ./AMS-Desktop-0.3.5-linux-x64.AppImage
./AMS-Desktop-0.3.5-linux-x64.AppImage
```

Ubuntu 24.04 may need `sudo apt install libfuse2t64` to launch some AppImages; prefer the .deb first. Do not install both formats simultaneously for initial acceptance.

## Database persistence and upgrades

Packaged Ubuntu uses the same installation-independent location for both package formats:

- Default: `~/.config/mih-group/ams/data/ams.db`
- With XDG_CONFIG_HOME set: `$XDG_CONFIG_HOME/mih-group/ams/data/ams.db`
- Backups are stored in the adjacent `backups/` directory.

**Windows production data is unchanged:** `%APPDATA%\MIH Group\AMS\data\ams.db`. Do not copy the live Windows office SQLite database into Linux without a separately reviewed migration. The installer excludes application `.env` files and source database files. Upgrades target the same Linux data folder and trigger the existing version-based backup policy, but always keep an independent offline backup before installing a newer version.

## Release acceptance checklist

1. Create a new Ubuntu **disposable user profile** with synthetic employees/punches and verify admin setup, Records, AD/BS, reports and signed Records transfer.
2. Test today = In progress vs past = Needs review, review-only filter, half-day slot mapping, Manage / Add Manual Time, dialog scroll restoration and exports.
3. Check AppImage/.deb startup, file permissions, persistence after restart, upgrades, uninstall/reinstall and rollback from an independently backed-up database.
4. Verify **ZKTeco K40 LAN and real-time auto-sync on Ubuntu separately**, during an approved office testing window. Windows K40 success is not proof of Linux device compatibility.
5. Complete Phase 16 manual acceptance and dependency/security advisory disposition. GitHub Actions may need separate troubleshooting.

**Do not roll out to MIH Group production or merge the draft until these checks pass.**
