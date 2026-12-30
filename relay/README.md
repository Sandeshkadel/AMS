# AMS Device Relay

The relay is the provider-independent routing service for AMS Desktop Remote Access.

It does **not** contain the AMS attendance database and it does **not** proxy arbitrary office-network traffic. Its responsibilities are limited to:

- registering public installation identities
- tracking online Gateway presence
- issuing short-lived pairing codes
- persisting Gateway-to-client authorization metadata
- routing allowlisted biometric-device commands and their responses
- rejecting stale signatures, replayed nonces and unsupported actions

## Runtime

Node.js 22 is the release baseline.

```powershell
npm run relay:install
npm run relay:check
npm run relay:dev
```

By default the relay listens only on:

```text
127.0.0.1:8787
```

Environment variables:

```text
HOST=127.0.0.1
PORT=8787
AMS_RELAY_STORE=/persistent/path/relay-store.json
```

For internet deployment, keep the Node service behind a TLS-capable reverse proxy/load balancer and expose it to Desktop clients as a `wss://` URL. The Desktop configuration rejects plain `ws://` except for localhost development.

The same listener exposes a non-sensitive health check:

```text
GET /health
{"status":"ok","service":"ams-device-relay"}
```

## Persistent data

The relay store contains only:

- Gateway installation IDs + public keys
- remote-client installation IDs + public keys
- authorization relationships between paired installations

Pairing codes are held only in memory and expire after ten minutes.

If an existing relay store is unreadable, corrupt, or has an invalid schema, the
relay fails startup instead of silently replacing authorization state with an
empty store. Preserve the failed file for diagnosis and restore a known-good
backup; do not delete it as an automatic recovery step.

Attendance records, employee records, passwords, private keys and local AMS databases are not persisted by the relay.

## Network boundary

Never expose biometric terminal port 4370 to the internet.

The office AMS Desktop opens an outbound WebSocket connection to this relay. The remote Desktop talks to the relay. The relay forwards only the actions listed in `shared/gatewayProtocol.js`.

## Deployment checks

Before using a public relay:

1. terminate TLS and use a valid `wss://` hostname
2. persist `AMS_RELAY_STORE` outside an ephemeral container filesystem
3. restrict the Node listener to the reverse proxy/private interface where possible
4. monitor connection/error logs
5. configure the host health check to `GET /health`
6. back up the small relay metadata store and test restoration
7. keep the K40 itself LAN-only
