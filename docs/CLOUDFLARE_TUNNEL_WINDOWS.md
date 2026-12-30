# AMS remote K40 sharing — Cloudflare Tunnel (Windows only)

## What the office needs, once

1. Install **Cloudflare's `cloudflared` Windows connector** on the *office PC*. In PowerShell:
   `winget install --id Cloudflare.cloudflared --exact`. Restart AMS after installing so it sees `cloudflared.exe` in PATH.
2. In your company's Cloudflare account, create one **remotely managed named Tunnel** under **Networking → Tunnels**. Keep it managed by MIH Group.
3. In the tunnel's **Published application** route, set a stable hostname you control, such as `attendance.example.com`, and its **Service URL to `http://127.0.0.1:8787`** (HTTP/WebSocket upgrade supported). Do not open router ports or publish K40 TCP/4370.
4. Copy the tunnel's **token only** (the long `eyJ...` value from the `cloudflared tunnel run --token` command). Treat it like a password. **Do not** run `cloudflared service install` as well; AMS itself manages the connector while open, so there should not be two competing connectors started by this instruction.
5. On office AMS Desktop, sign in, open **Devices → Remote Access → Share this office PC**, enter `wss://attendance.example.com`, paste the token, and click **Enable Remote Sharing**. It starts the office loopback-only relay and a child `cloudflared` process, with the token passed only through the child environment. The token is encrypted on the Windows PC using Electron `safeStorage` and is never returned to the frontend once saved.
6. Wait until **Ready to share**. AMS only displays the sharable address and office pairing controls after the public `https://hostname/health` response matches the AMS relay and the signed office Gateway is connected.
7. On the remote Windows AMS Desktop, choose **Connect to the office PC**, use the same `wss://` hostname, claim the 8-digit pairing code, and have the office operator **Approve** that installation. Independently verify the office Ed25519 fingerprint before importing attendance. The office owns the LAN K40; each Windows PC owns **its own SQLite attendance database**.

## Daily use

- **Enable Remote Sharing** starts local relay, tunnel, and authenticated office Gateway. After initial setup, the encrypted token can be reused without pasting it again. The configured sharing automatically attempts to restart when AMS Desktop starts. This is **not** a Windows background service: the office PC and AMS Desktop must remain running and online.
- **Disable Remote Sharing** stops the managed tunnel and local relay and disables the office Gateway. It keeps the encrypted token for re-enabling later. Remote client authorizations may remain saved; revoke unwanted remote installations through the Paired PCs section before disabling.
- Connection status is truthful: an active local listener isn't enough to show Ready. If the Cloudflare hostname is misrouted or the connector cannot start, a warning is shown. One online health check does **not** prove a complete cross-network attendance transfer.
- Remote attendance transfer remains bounded to at most 10,000 entries/8 MiB in this phase, uses signed paged snapshots, local employee review, and office/source timezone verification. No biometric templates are transferred and no hardware attendance is rewritten.
- Cloudflare or the office-side tunnel can observe some relayed traffic in transit. Signed office responses detect tampering but WSS by itself does not provide cryptographic confidentiality from the Cloudflare proxy. Use a company-controlled Cloudflare account with suitable data processing controls.

## Troubleshooting

- If AMS reports **cloudflared is not installed or not available in PATH**: install the official Windows binary from Cloudflare and restart AMS. Verify `cloudflared --version` in PowerShell.
- If the tunnel stays **Connecting**: verify the tunnel's published service is exactly `http://127.0.0.1:8787`, its public hostname matches the WSS address, and the office firewall permits outbound Cloudflare connections.
- If AMS reports **Office gateway connecting**: make sure the local relay is running and the signed office identity is registered in its local persistent store. Do not delete `cloud-relay-store.json` or `gateway-identity.json` to resolve a mismatch.
- If the remote PC cannot connect: use a fully qualified `wss://` hostname without a path, check the public health URL from a different network, and confirm the Cloudflare route does not require interactive browser-only Access login.
- Never post the tunnel token, private Ed25519 key, passwords, or attendance database in GitHub issues or support messages.

## Fast development verification

```powershell
cd E:\AMS-cloud-relay-test
git switch feature/ams-cloud-relay
git pull --ff-only
npm run verify:cloudflare:windows
```

This is the **Cloudflare-only** Windows development gate, covering relay, Desktop, frontend tests, lint and build. GitHub Actions also builds a Windows NSIS staging installer using Node 22. Neither test proves physical K40 operation or successful cross-network Cloudflare WSS transport.

Deferred at user request: Linux packaging, operator audit logs, and >10k attendance expansion. No Railway service is used.
