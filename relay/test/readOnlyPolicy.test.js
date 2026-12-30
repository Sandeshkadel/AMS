const test = require('node:test');
const assert = require('node:assert/strict');
const protocol = require('../src/protocol');
const { RelayServer } = require('../src/server');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('remote device operations have an explicit read-only allowlist', () => {
  for (const action of ['devices.list','device.status','device.info','attendance.pull',
    'attendance.export.open','attendance.export.page','attendance.export.close','users.list']) {
    assert.equal(protocol.assertReadOnlyRemoteAction(action), action);
    assert.equal(protocol.assertAllowedRemoteAction(action), action);
  }
  for (const action of ['users.sync','device.connect','device.disconnect','device.test','unknown']) {
    assert.throws(() => protocol.assertReadOnlyRemoteAction(action), (error) => error.code === 'REMOTE_ACTION_FORBIDDEN');
  }
});

test('WebSocket relay limits inbound message size to 64 KiB', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-remote-limits-'));
  const relay = new RelayServer({host:'127.0.0.1',port:0,storePath:path.join(root,'store.json')});
  try {
    await relay.start();
    assert.equal(relay.wss.options.maxPayload, 64 * 1024);
  } finally {
    await relay.stop();
    fs.rmSync(root,{recursive:true,force:true});
  }
});
