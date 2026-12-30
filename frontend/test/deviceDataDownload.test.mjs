import test from 'node:test';
import assert from 'node:assert/strict';
import { downloadDeviceData, REVOKE_DELAY_MS } from '../src/utils/downloadDeviceData.js';

function harness({ throws = false } = {}) {
  const events = [];
  let savedBlob;
  let deferred;
  const link = {
    click() {
      events.push('click');
      if (throws) throw new Error('Browser denied download');
    },
    remove() { events.push('remove'); },
  };
  return {
    events,
    link,
    get savedBlob() { return savedBlob; },
    get deferred() { return deferred; },
    documentRef: {
      createElement(tag) {
        assert.equal(tag, 'a');
        return link;
      },
      body: { appendChild(value) { assert.equal(value, link); events.push('append'); } },
    },
    urlApi: {
      createObjectURL(blob) { savedBlob = blob; events.push('create'); return 'blob:ams-test'; },
      revokeObjectURL(url) { assert.equal(url, 'blob:ams-test'); events.push('revoke'); },
    },
    defer(fn, delay) { deferred = { fn, delay }; },
  };
}

test('device-data export saves original JSON bytes and delays cleanup until browser captures the file', async () => {
  const h = harness();
  const json = '{"name":"मिह समूह","count":2}';
  const bytes = new TextEncoder().encode(json);
  downloadDeviceData(bytes, 'office.ams-device-data.json', h);

  assert.equal(h.link.download, 'office.ams-device-data.json');
  assert.equal(h.link.href, 'blob:ams-test');
  assert.equal(await h.savedBlob.text(), json);
  assert.equal(h.savedBlob.type, 'application/vnd.mih.ams-device-data+json');
  assert.deepEqual(h.events, ['create', 'append', 'click', 'remove']);
  assert.equal(h.deferred.delay, REVOKE_DELAY_MS);
  h.deferred.fn();
  assert.deepEqual(h.events, ['create', 'append', 'click', 'remove', 'revoke']);
});

test('failed browser click still removes link and schedules URL cleanup', () => {
  const h = harness({ throws: true });
  assert.throws(() => downloadDeviceData('{"safe":true}', 'safe.json', h), /denied/);
  assert.deepEqual(h.events, ['create', 'append', 'click', 'remove']);
  assert.equal(h.deferred.delay, 30000);
  h.deferred.fn();
  assert.equal(h.events.at(-1), 'revoke');
});
