const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CloudflareTunnelManager, publicTunnelUrl } = require('../src/gateway/cloudflareTunnelManager');
const { TunnelTokenStore } = require('../src/gateway/tunnelTokenStore');

function fakeChild() {
  const process = new EventEmitter();
  process.kill = () => { process.killed = true; };
  return process;
}
const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.' + 'x'.repeat(90);

test('Cloudflare named tunnel URL validation refuses credentials, local hosts and insecure schemes', () => {
  assert.equal(publicTunnelUrl('wss://attendance.example.com'), 'wss://attendance.example.com');
  for (const value of [
    'ws://attendance.example.com','wss://localhost','wss://127.0.0.1',
    'wss://example.com:8080','wss://person:secret@example.com',
    'wss://example.com/a', 'wss://example.com/?token=a',
    'https://example.com',
  ]) assert.throws(() => publicTunnelUrl(value));
});

test('Cloudflare tunnel runs without exposing its token in argv or status', async () => {
  let seen;
  const child = fakeChild();
  let reachable = false;
  const manager = new CloudflareTunnelManager({
    spawnImpl(file, args, opts) { seen = { file, args, opts }; return child; },
    probeImpl: async () => reachable,
  });
  try {
    const status = await manager.start({ token: TOKEN, publicUrl: 'wss://attendance.example.com' });
    assert.equal(seen.file, 'cloudflared');
    assert.deepEqual(seen.args, ['tunnel', '--no-autoupdate', 'run']);
    assert.equal(seen.opts.env.TUNNEL_TOKEN, TOKEN);
    assert.equal(JSON.stringify(seen.args).includes(TOKEN), false);
    assert.equal(JSON.stringify(status).includes(TOKEN), false);
    assert.equal(status.state, 'connecting');
    reachable = true;
    assert.equal((await manager.check()).state, 'connected');
    assert.equal(manager.getStatus().running, true);
  } finally { await manager.stop(); }
  assert.equal(child.killed, true);
  assert.equal(manager.getStatus().state, 'stopped');
});

test('Cloudflare tunnel exit fails closed and cannot falsely report reachable public route', async () => {
  const child = fakeChild();
  const manager = new CloudflareTunnelManager({
    spawnImpl() { return child; }, probeImpl: async () => true,
  });
  await manager.start({ token: TOKEN, publicUrl: 'wss://attendance.example.com' });
  child.emit('exit', 1);
  assert.equal(manager.getStatus().running, false);
  assert.equal(manager.getStatus().state, 'error');
  await manager.stop();
});

test('missing cloudflared executable rejects enable with an actionable error', async () => {
  const child = fakeChild();
  const manager = new CloudflareTunnelManager({
    spawnImpl() { return child; },
    probeImpl: async () => {
      const missing = new Error('spawn cloudflared ENOENT');
      missing.code = 'ENOENT';
      child.emit('error', missing);
      return false;
    },
  });
  await assert.rejects(
    manager.start({ token: TOKEN, publicUrl: 'wss://attendance.example.com' }),
    /cloudflared is not installed or not available in PATH/,
  );
  assert.equal(manager.getStatus().running, false);
  assert.equal(manager.getStatus().state, 'error');
});

test('Cloudflare token is saved encrypted and never stored in plain config', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-cloudflare-secret-'));
  const filePath = path.join(dir, 'cloudflare-token.enc.json');
  try {
    const store = new TunnelTokenStore({
      filePath,
      protect: (value) => Buffer.from(value.split('').reverse().join(''), 'utf8'),
      unprotect: (buf) => Buffer.from(buf).toString().split('').reverse().join(''),
    });
    assert.equal(store.hasToken(), false);
    assert.throws(() => store.save('a'), /complete Cloudflare/);
    store.save(TOKEN);
    assert.equal(store.hasToken(), true);
    assert.equal(store.read(), TOKEN);
    assert.equal(fs.readFileSync(filePath, 'utf8').includes(TOKEN), false);
    store.clear();
    assert.equal(store.hasToken(), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Desktop cloud sharing uses authenticated IPC and local loopback only', () => {
  const main = fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf8');
  assert.match(main, /cloudflareTunnelManager\.start\(\{ token, publicUrl: url \}\)/);
  assert.match(main, /requireAttendanceUser\(event\)/);
  assert.match(main, /tunnelTokenStore\.save\(newToken\)/);
  assert.doesNotMatch(main, /AMS_ENABLE_EXPERIMENTAL_CLOUD_RELAY/);
  const relay = fs.readFileSync(path.join(__dirname, '../src/gateway/cloudRelayManager.js'), 'utf8');
  assert.match(relay, /host: LOCAL_HOST/);
  assert.match(relay, /LOCAL_HOST = '127\.0\.0\.1'/);
});
