import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('Office Remote Access offers one Cloudflare setup instead of Railway', () => {
  const source = fs.readFileSync(path.join(root, 'src/features/devices/RemoteAccessSettings.jsx'), 'utf8');
  assert.match(source, /Enable Remote Sharing/);
  assert.match(source, /cloudRelayStart\(\{ publicUrl: cloudUrl\.trim\(\), token: cloudflareToken\.trim\(\) \}\)/);
  assert.match(source, /cloudflareTokenConfigured/);
  assert.match(source, /sharingReady &&/);
  assert.match(source, /Create pairing code/);
  assert.doesNotMatch(source, /Railway|Hosted relay \(recommended\)|your-relay\.up\.railway/);
});

test('Remote sharing token never appears in connection status or GitHub tracked environment', () => {
  const main = fs.readFileSync(path.resolve(root, '../desktop/src/main.js'), 'utf8');
  const store = fs.readFileSync(path.resolve(root, '../desktop/src/gateway/tunnelTokenStore.js'), 'utf8');
  assert.match(main, /safeStorage\.encryptString/);
  assert.match(main, /cloudflareTokenConfigured: tunnelTokenStore\?\.hasToken/);
  assert.doesNotMatch(main, /TUNNEL_TOKEN:\s*request/);
  assert.match(store, /encrypted: protectedBytes\.toString\('base64'\)/);
  assert.equal(fs.existsSync(path.resolve(root, '../railway.json')), false);
});
