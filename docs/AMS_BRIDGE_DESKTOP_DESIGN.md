# AMS Bridge Desktop App — Product & Technical Design

Status: design phase only. No production bridge/backend behavior is changed by this document.

## 1. Goal

Create a small Windows companion application named **AMS Bridge** that lets a normal office user connect the hosted AMS website to one or more ZKTeco devices reachable from that Windows PC's LAN/Wi-Fi.

The app must remove the need to:
- open PowerShell
- run `npm run bridge`
- edit source code
- manually manage environment variables
- expose the biometric device to the public internet

The desktop app is **not** a second Attendance Management System. It is a secure transport and diagnostics companion.

## 2. Core architecture

```text
Remote/local browser users
          |
          v
  Hosted AMS (cPanel)
          |
          | HTTPS / WSS
          v
  AMS Bridge desktop app
     on office Windows PC
          |
          | office LAN / Wi-Fi
          v
      ZKTeco K40
```

All normal AMS workflows remain cloud/server-owned:
- authentication
- employees
- attendance persistence
- reporting
- holidays / leave
- device configuration
- audit/history

The desktop app owns only:
- secure bridge connection to AMS
- local device connectivity
- command forwarding
- local connection diagnostics
- local bridge logs/status

## 3. One control path

Normal device operations should continue through one path even when the operator is physically in the office:

```text
Browser -> Hosted AMS -> AMS Bridge -> K40
```

This avoids competing direct/realtime sessions against the same biometric terminal.

The desktop app may provide **local diagnostics** such as:
- Test device reachability
- Read basic device metadata
- Check local IP/port
- Verify LAN reachability

Those diagnostics must not create attendance records or become an alternate attendance database.

## 4. Remote-user behavior

Remote users do not install AMS Bridge.

Example:

```text
HR at home -----------\
Manager elsewhere -----+--> Hosted AMS --> Office Bridge PC --> K40
Office browser --------/
```

As long as the authorized bridge PC is online and can reach the device, authenticated AMS users can use supported device features from the website.

If the bridge PC is offline:
- hosted AMS remains available
- historical attendance remains available
- reports/employees/settings remain available
- only live device operations are unavailable

The website should report **Office Bridge Offline** distinctly from **Device Offline**.

## 5. Desktop application UX

### 5.1 First launch

First-run setup should contain only the information needed to connect the PC to AMS:

```text
AMS Bridge

AMS Server
[ https://ams.example.com                    ]

Bridge Key
[ ****************************************** ]

[ Save & Connect ]
```

The user should not need to enter a device IP here unless running local diagnostics. Device definitions remain managed by AMS.

### 5.2 Main screen

Suggested desktop layout:

```text
+--------------------------------------------------+
| AMS Bridge                                  [—][x]|
+--------------------------------------------------+
| Cloud                                            |
|  ● Connected                                     |
|  https://ams.example.com                         |
|                                                  |
| Office Network                                   |
|  ● Available                                     |
|                                                  |
| Devices                                          |
|  ● Reception K40        192.168.1.201   Reachable|
|  ○ Main Gate K40        192.168.1.202   Offline  |
|                                                  |
| Last bridge activity: 11:42 AM                   |
|                                                  |
| [ Test Devices ] [ Reconnect ] [ Open Logs ]     |
|                                                  |
| ☑ Start AMS Bridge with Windows                  |
+--------------------------------------------------+
```

### 5.3 System tray

After setup, closing the window should normally minimize the app to the Windows system tray instead of stopping the bridge.

Tray states:
- Green: cloud connected
- Amber: reconnecting / partial connectivity
- Red: bridge disconnected
- Gray: manually stopped

Tray menu:
- Open AMS Bridge
- Reconnect
- Test Devices
- Open Logs
- Start with Windows
- Exit

### 5.4 Setup / settings

Settings should include:
- AMS server URL
- bridge key
- start with Windows
- minimize to tray
- optional diagnostics logging
- reset connection

The bridge key should be masked in the UI.

## 6. Security model

### Bridge identity

The existing server-side bridge authentication should remain the source of truth.

The desktop app stores:
- AMS URL
- bridge token
- non-sensitive preferences

The bridge token must:
- be at least 24 characters
- never be written to logs
- never be displayed after save except as a masked value
- be stored using Windows-protected credential storage rather than plain-text config before production release

### Network exposure

Do not expose:
- K40 port 4370
- private device IPs to the public internet as reachable endpoints
- an inbound port on the office PC

The app initiates an outbound secure WebSocket connection to AMS.

Production requires:
- `https://` for the AMS site
- `wss://` for the bridge connection

## 7. Reuse existing bridge protocol

The desktop app should reuse the existing bridge command protocol already implemented by:
- `backend/src/bridgeAgent.js`
- `backend/src/services/device/bridgeHub.js`
- `backend/src/services/device/zkteco.js`

The implementation should **extract/reuse** the bridge runtime instead of copying and independently evolving the protocol.

Target architecture:

```text
shared bridge runtime
       |
       +--> existing CLI bridge (development / fallback)
       |
       +--> Windows desktop bridge UI
```

The existing CLI should remain available as a troubleshooting fallback.

## 8. Desktop technology recommendation

Use a small **Electron** Windows application for the first release.

Reason:
- the current bridge is already Node.js
- it already uses `ws` and `zkteco-js`
- Electron lets us reuse the existing JavaScript bridge/device stack
- avoids rewriting the ZKTeco protocol layer in another language
- supports Windows installer packaging, system tray behavior, startup-on-login, IPC, and local settings

The desktop app should remain isolated from the main frontend React application. It does not need React for the MVP; a small HTML/CSS renderer is enough and reduces moving parts.

## 9. Process isolation

The UI renderer must not directly control devices.

Recommended process split:

```text
Electron renderer
    |
    | restricted IPC
    v
Electron main process
    |
    v
Bridge runtime
    |
    v
ZKTeco adapter
```

Security defaults:
- `contextIsolation: true`
- `nodeIntegration: false`
- limited preload API
- no arbitrary shell execution from renderer
- no remote module
- validate URL/settings before persistence
- redact bridge secret from logs

## 10. Configuration storage

Suggested local state:

```text
%APPDATA%\MIH Group\AMS Bridge\
    config.json
    logs\
```

Before production release:
- store the bridge token with Windows Credential Manager / DPAPI
- keep only non-secret preferences in JSON

No AMS attendance database is stored by the bridge app.

## 11. Local diagnostics

The app should support a diagnostic-only screen:

```text
Device diagnostics

IP Address  [192.168.1.201]
Port        [4370]

[ Test Connection ]

Result:
✓ TCP / device handshake
✓ ZKTeco session established
Device time: ...
Latency: ...
```

This is only for troubleshooting and should not:
- import attendance
- edit device users
- clear logs
- restart the terminal

Those remain AMS-controlled operations.

## 12. Logs

Logs should be user-readable and secret-safe.

Examples:
- Connected to AMS
- Bridge authentication rejected
- Reconnecting in 5 seconds
- Command received: getDeviceInfo
- Reception K40 reachable
- Reception K40 timed out
- Bridge disconnected

Never log:
- bridge token
- user passwords
- device passwords
- session cookies
- raw authentication headers

Provide:
- Copy diagnostics
- Open log folder
- Clear local logs

## 13. Download from AMS website

The hosted AMS should eventually expose a simple **Device Bridge** page.

Suggested UI:

```text
Device Bridge

Connect office biometric devices to this AMS installation.

Windows 10/11
[ Download AMS Bridge ]

Version: 1.x.x

Setup:
1. Install AMS Bridge on a PC connected to the same LAN/Wi-Fi as the device.
2. Open the app.
3. Enter this AMS server address.
4. Enter the bridge key supplied by your AMS administrator.
5. Click Connect.
```

The website should **not** embed the bridge secret in a public installer URL.

### Installer hosting

Preferred first release:
- build a signed/unsigned Windows installer artifact locally
- upload the versioned installer to a protected/public downloads directory on the AMS host
- expose a stable website download URL such as:
  `/downloads/AMS-Bridge-Setup.exe`

Later:
- version metadata endpoint
- checksum display
- optional update notification
- code signing

The installer itself must never contain the production bridge token.

## 14. Installer behavior

Installer name:

```text
AMS-Bridge-Setup-x.y.z.exe
```

Install target:
- current user by default
- Start Menu shortcut
- optional Desktop shortcut
- optional start-on-login

Uninstall must:
- remove the application
- leave diagnostic logs/config only if explicitly chosen or document cleanup behavior

No administrator privileges should be required unless Windows packaging constraints force them.

## 15. Versioning

Bridge app version is independent from AMS server version but must declare protocol compatibility.

Example:
- AMS server: 1.0
- Bridge app: 1.0.0
- bridge protocol: 1

The bridge handshake should eventually identify:
- app version
- protocol version
- machine label
- operating system

The server can then show:

```text
Office Bridge
Connected
PC: OFFICE-PC
Version: 1.0.0
Last seen: now
```

## 16. MVP scope

Version 1 should contain only:

1. first-run AMS URL + bridge key
2. save configuration
3. connect/disconnect
4. automatic reconnect
5. connection status
6. system tray
7. start with Windows
8. local Test Device diagnostic
9. basic logs
10. existing bridge protocol/device actions
11. Windows installer
12. download link/page in AMS

Not in V1:
- offline attendance database
- offline AMS website
- VPN/tunnel management
- automatic router configuration
- user/RBAC management
- remote desktop
- arbitrary network scanning
- automatic firmware updates

## 17. Failure-state UX

### Cloud unavailable
Show:
`AMS server unavailable — reconnecting automatically.`

### Invalid bridge token
Show:
`Bridge authorization failed. Check the bridge key.`

Do not retry aggressively on authentication failure.

### Device unavailable
Show:
`AMS is connected, but the device is not reachable from this PC.`

### PC changes Wi-Fi
Re-test local device connectivity after the network changes.

### App update required
Future:
`This AMS server requires a newer bridge version.`

## 18. Development phases

### Phase 1 — Desktop shell
- Electron project
- first-run setup
- local config
- status model
- tray
- logs
- no production protocol changes

### Phase 2 — Shared bridge runtime
- refactor existing CLI bridge into reusable runtime
- CLI remains functional
- desktop app uses the same runtime
- add protocol/runtime tests

### Phase 3 — Device diagnostics
- safe local Test Connection
- device list supplied from AMS or diagnostic manual IP
- no destructive local actions

### Phase 4 — Installer
- Windows installer build
- release checksum
- clean install/uninstall test
- start-with-Windows behavior

### Phase 5 — AMS website distribution
- Device Bridge page
- download button
- bridge status display
- installer version display
- deployment docs

### Phase 6 — Production verification
- hosted AMS WebSocket test
- desktop bridge auth test
- reconnect test
- real K40 test when hardware is available
- remote browser -> AMS -> bridge -> K40 validation

## 19. Acceptance criteria

The first production-ready bridge app is complete when:

- a non-developer can install it without Node.js or source code
- setup takes only AMS URL + bridge key
- the app reconnects automatically after internet loss
- closing the window can leave the bridge running in the tray
- the bridge can start automatically with Windows
- no secret appears in logs
- local device testing works
- the existing CLI bridge still works
- the hosted AMS can distinguish bridge offline from device offline
- an authenticated remote browser can perform existing AMS device operations through the bridge
- the installer can be downloaded from the AMS website
- uninstall does not damage AMS server data
- no public K40/router port is required

## 20. Key constraint

This companion app must make the bridge easier to operate, not make the architecture more complex.

If a proposed feature creates a second source of truth, a second attendance database, or a second independent device-control workflow, it should be rejected from V1.
