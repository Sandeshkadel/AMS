const test = require('node:test');
const assert = require('node:assert/strict');
const { requireDesktopSession, assertSameDesktopSession } = require('../src/gateway/importAuthorization');

function fixture() {
  const sender = { id: 41 };
  const win = { webContents: sender };
  const event = { sender, senderFrame: { url: 'ams://app/devices' } };
  const session = { sessionId: 12, user: { id: 3, username: 'staff' } };
  const api = { currentSession: () => session };
  return { event, win, api, session, sender };
}

test('attendance Electron IPC requires the legitimate AMS Desktop window and authenticated user', () => {
  const f = fixture();
  assert.deepEqual(requireDesktopSession(f.api, f.event, f.win), {
    sessionId: 12, user: f.session.user,
  });
  assert.throws(() => requireDesktopSession(f.api, { ...f.event, sender: { id: 99 } }, f.win),
    (error) => error.code === 'UNTRUSTED_RENDERER');
  assert.throws(() => requireDesktopSession(f.api,
    { ...f.event, senderFrame: { url: 'https://attacker.example/' } }, f.win),
  (error) => error.code === 'UNTRUSTED_RENDERER');
  assert.throws(() => requireDesktopSession({ currentSession: () => null }, f.event, f.win),
    (error) => error.code === 'AUTH_REQUIRED');
});

test('attendance confirmation fails closed if user logs out or session changes during dialog', () => {
  const f = fixture();
  const original = requireDesktopSession(f.api, f.event, f.win);
  assert.doesNotThrow(() => assertSameDesktopSession(f.api, original));
  assert.throws(() => assertSameDesktopSession({ currentSession: () => null }, original),
    (error) => error.code === 'AUTH_SESSION_CHANGED');
  assert.throws(() => assertSameDesktopSession({
    currentSession: () => ({ sessionId: 13, user: { id: 3 } }),
  }, original), (error) => error.code === 'AUTH_SESSION_CHANGED');
  assert.throws(() => assertSameDesktopSession({
    currentSession: () => ({ sessionId: 12, user: { id: 4 } }),
  }, original), (error) => error.code === 'AUTH_SESSION_CHANGED');
});
