const test = require('node:test');
const assert = require('node:assert/strict');
const {
  performDeviceRosterWrite,
} = require('../src/services/device/deviceRosterWrite');

function fakeZk(initial = []) {
  const users = initial.map(user => ({ ...user }));
  const calls = [];
  return {
    calls, users,
    async getUsers() { return { data: users.map(user => ({ ...user })) }; },
    async setUser(uid, userId, name, password, role, cardno) {
      calls.push({ uid, userId, name, password, role, cardno });
      const idx = users.findIndex(user => String(user.userId) === String(userId));
      const value = { uid, userId, name, password, role, cardno };
      if (idx === -1) users.push(value);
      else users[idx] = value;
      return true;
    },
  };
}

test('K40 physical Add/Edit can be requested by default, but not saved without confirmed warning', async () => {
  const zk = fakeZk();
  await assert.rejects(
    performDeviceRosterWrite(zk, {
      mode: 'create', device_user_id: '15', name: 'Test',
    }),
    /confirmation/
  );
  assert.equal(zk.calls.length, 0);
});

test('the backend refuses an unconfirmed or incorrectly typed hardware request', async () => {
  const zk = fakeZk();
  for (const confirm_device_write of [undefined, false, 'true', 1]) {
    await assert.rejects(performDeviceRosterWrite(zk, {
      mode: 'create', device_user_id: '15', name: 'Test',
      confirm_device_write,
    }), /confirmation/);
  }
  assert.equal(zk.calls.length, 0);
});

test('creating K40 user uses unused internal UID and leaves existing users unchanged', async () => {
    const zk = fakeZk([
      { uid: 3, userId: '19', name: 'Current', password: '4321', role: 0, cardno: 555 },
      { uid: 8, userId: '21', name: 'Second', password: '', role: 0, cardno: 0 },
    ]);
    const result = await performDeviceRosterWrite(zk, {
      mode: 'create', device_user_id: '22', name: 'New Person',
      confirm_device_write: true,
    });
    assert.deepEqual(zk.calls, [
      { uid: 9, userId: '22', name: 'New Person', password: '', role: 0, cardno: 0 },
    ]);
    assert.equal(result.verified, true);
    assert.equal(zk.users.length, 3);
    assert.equal(zk.users[0].password, '4321');
});

test('physical name edit preserves exact internal UID, enrollment, PIN, privilege and card', async () => {
    const zk = fakeZk([
      { uid: 8, userId: '21', name: 'Before', password: '8574', role: 0, cardno: 126 },
    ]);
    const result = await performDeviceRosterWrite(zk, {
      mode: 'edit', device_user_id: '21', name: 'After',
      expected_uid: 8, expected_name: 'Before', confirm_device_write: true,
    });
    assert.equal(result.action, 'updated');
    assert.deepEqual(zk.calls, [
      { uid: 8, userId: '21', name: 'After', password: '8574', role: 0, cardno: 126 },
    ]);
});

test('stale UID/name, duplicate enrollment, hidden PIN/card and privileged user edits refuse before setUser', async () => {
    const tests = [
      { users: [{ uid: 2, userId: '30', name: 'Saved', password: '', role: 0, cardno: 0 }],
        payload: { mode: 'create', device_user_id: '30', name: 'Collision' } },
      { users: [{ uid: 2, userId: '30', name: 'Saved', password: '', role: 0, cardno: 0 }],
        payload: { mode: 'edit', device_user_id: '30', name: 'Edited', expected_uid: 77, expected_name: 'Saved' } },
      { users: [{ uid: 2, userId: '30', name: 'Saved', password: '', role: 0, cardno: 0 }],
        payload: { mode: 'edit', device_user_id: '30', name: 'Edited', expected_uid: 2, expected_name: 'Old name' } },
      { users: [{ uid: 2, userId: '30', name: 'Saved', role: 0, cardno: 0 }],
        payload: { mode: 'edit', device_user_id: '30', name: 'Edited', expected_uid: 2, expected_name: 'Saved' } },
      { users: [{ uid: 2, userId: '30', name: 'Saved', password: '', role: 0 }],
        payload: { mode: 'edit', device_user_id: '30', name: 'Edited', expected_uid: 2, expected_name: 'Saved' } },
      { users: [{ uid: 2, userId: '30', name: 'Admin', password: '', role: 14, cardno: 0 }],
        payload: { mode: 'edit', device_user_id: '30', name: 'Edited', expected_uid: 2, expected_name: 'Admin' } },
    ];
    for (const { users, payload } of tests) {
      const zk = fakeZk(users);
      await assert.rejects(performDeviceRosterWrite(zk, {
        ...payload, confirm_device_write: true,
      }));
      assert.equal(zk.calls.length, 0);
    }
});

test('padded K40 enrollment IDs cannot collide with their canonical number', async () => {
    const zk = fakeZk([
      { uid: 5, userId: '0021', name: 'Existing', password: '', role: 0, cardno: 0 },
    ]);
    await assert.rejects(performDeviceRosterWrite(zk, {
      mode: 'create', device_user_id: '21', name: 'Different',
      confirm_device_write: true,
    }), /already exists/);
    assert.equal(zk.calls.length, 0);
});

test('masked device PIN must never be overwritten by a guessed update', async () => {
    const zk = fakeZk([
      { uid: 5, userId: '21', name: 'Existing', password: '********', role: 0, cardno: 0 },
    ]);
    await assert.rejects(performDeviceRosterWrite(zk, {
      mode: 'edit', device_user_id: '21', name: 'Different',
      expected_uid: 5, expected_name: 'Existing', confirm_device_write: true,
    }), /masked PIN/);
    assert.equal(zk.calls.length, 0);
});

test('a failed readback is reported, without destructive rollback', async () => {
    const zk = {
      calls: 0,
      async getUsers() { return { data: [] }; },
      async setUser() { this.calls++; return true; },
    };
    await assert.rejects(performDeviceRosterWrite(zk, {
      mode: 'create', device_user_id: '2', name: 'Test',
      confirm_device_write: true,
    }), /could not be independently verified/);
    assert.equal(zk.calls, 1);
    assert.equal(typeof zk.deleteUser, 'undefined');
});
