# AMS Bridge Desktop

Windows companion application for connecting a hosted AMS installation to ZKTeco biometric devices reachable from the office PC.

## Current status

Development checkpoint only. Do not distribute this build to production users yet.

Implemented:
- Electron desktop shell
- AMS server + bridge-key setup
- Windows-protected bridge-key storage via Electron `safeStorage`
- connect / disconnect / reconnect
- automatic reconnect through the existing bridge runtime
- system tray behavior
- optional start with Windows
- local non-destructive K40 connection diagnostic
- secret-redacted local activity logs
- bridge app identity/version handshake
- hosted AMS bridge-status endpoint and Devices-page banner
- shared runtime used by both CLI bridge and desktop app

Still required before a public installer:
- local Node/Electron build verification
- package-lock creation and commit
- Windows install/uninstall test
- real K40 test when hardware is available
- installer signing decision
- hosted download page/artifact publishing

## Build prerequisites

Use Node.js 22.12.0 or another supported Node 22.x release.

```powershell
cd E:\AMS\bridge-desktop
node --version
npm install
npm run build:main
```

## Run in development

The hosted/local AMS backend must be configured with bridge mode and a matching bridge key.

```env
DEVICE_TRANSPORT=bridge
BRIDGE_TOKEN=<at-least-24-character-secret>
```

Then:

```powershell
cd E:\AMS\bridge-desktop
npm start
```

First launch:
1. enter the AMS website/server URL
2. enter the same bridge key configured on the AMS backend
3. keep **Connect automatically** enabled
4. optionally enable **Start AMS Bridge with Windows**
5. choose **Save & Connect**

For a local development backend:

```text
AMS server: http://localhost:5001
```

The desktop app derives:

```text
ws://localhost:5001/device-bridge
```

For production:

```text
AMS server: https://ams.example.com
bridge:     wss://ams.example.com/device-bridge
```

## Local device diagnostic

The desktop app can test a K40 IP/port directly from the office PC.

This diagnostic:
- opens a temporary ZKTeco session
- confirms handshake/reachability
- reads basic device metadata when available
- disconnects immediately

It does **not**:
- import attendance
- modify users
- clear logs
- restart the device
- create a second AMS database

Normal device operations still follow:

```text
Browser -> AMS -> Bridge -> K40
```

## Build Windows installer

After development verification:

```powershell
cd E:\AMS\bridge-desktop
npm run dist:win
```

Expected artifact pattern:

```text
bridge-desktop\release\AMS-Bridge-Setup-0.1.0.exe
```

Generated `dist/` and `release/` folders are ignored by Git.

## Security

- The bridge token is never embedded in the installer.
- The renderer has `nodeIntegration: false`, `contextIsolation: true`, and sandboxing enabled.
- The renderer communicates through a narrow preload IPC API.
- The saved bridge key uses Electron `safeStorage` instead of plain-text JSON.
- Logs redact bearer credentials and the current bridge key.
- The office PC opens an outbound WebSocket connection; do not expose K40 port 4370 publicly.

## Fallback

The original CLI remains supported:

```powershell
cd E:\AMS\backend
$env:BRIDGE_ENV_FILE=".env.bridge"
npm run bridge
```

Both CLI and desktop now use the same `BridgeRuntime`.
