import test from 'node:test';
import assert from 'node:assert/strict';
import { promisify } from 'node:util';
import { scrypt as nodeScrypt } from 'node:crypto';
import handler from '../api/auth/[action].js';

const scrypt = promisify(nodeScrypt);

async function storedHash(password) {
  const salt = 'unit-test-salt-123456';
  const derived = await scrypt(password, salt, 64, {
    N: 16384,
    r: 8,
    p: 1,
    maxmem: 64 * 1024 * 1024,
  });
  return ['scrypt', '16384', '8', '1', salt, Buffer.from(derived).toString('base64url')].join('$');
}

function responseRecorder() {
  return {
    statusCode: 200,
    headers: {},
    body: '',
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value;
    },
    end(value = '') {
      this.body = value;
    },
  };
}

function request(body) {
  return {
    method: 'POST',
    url: '/api/auth/change-password',
    query: { action: 'change-password' },
    headers: {
      cookie: 'ams_session=unit-test-session-token-1234567890',
      'user-agent': 'AMS password route test',
    },
    body,
  };
}

test('password change verifies the current password and submits a new scrypt hash', async () => {
  const originalEnv = {
    url: process.env.AMS_SUPABASE_URL,
    key: process.env.AMS_SUPABASE_ANON_KEY,
    gate: process.env.AMS_AUTH_GATE_SECRET,
    fetch: globalThis.fetch,
  };
  const currentPassword = 'Correct-current-password-123!';
  const currentHash = await storedHash(currentPassword);
  const calls = [];

  process.env.AMS_SUPABASE_URL = 'https://unit-test.supabase.co';
  process.env.AMS_SUPABASE_ANON_KEY = 'unit-test-anon-key';
  process.env.AMS_AUTH_GATE_SECRET = 'unit-test-gate-secret-longer-than-thirty-two-characters';

  globalThis.fetch = async (url, init) => {
    const rpcName = String(url).split('/').pop();
    const args = JSON.parse(init.body || '{}');
    calls.push({ rpcName, args });

    let data;
    if (rpcName === 'ams_auth_get_session') {
      data = { ok: true, user: { id: 7, username: 'admin' } };
    } else if (rpcName === 'ams_auth_get_user') {
      data = {
        ok: true,
        id: 7,
        username: 'admin',
        is_active: true,
        password_hash: currentHash,
      };
    } else if (rpcName === 'ams_auth_update_password') {
      data = { ok: true, message: 'Password updated successfully.' };
    } else {
      throw new Error('Unexpected RPC: ' + rpcName);
    }

    return new Response(JSON.stringify(data), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  try {
    const res = responseRecorder();
    await handler(request({
      currentPassword,
      newPassword: 'New-secure-password-456!',
    }), res);

    assert.equal(res.statusCode, 200);
    assert.equal(JSON.parse(res.body).message, 'Password updated successfully.');
    assert.deepEqual(calls.map((call) => call.rpcName), [
      'ams_auth_get_session',
      'ams_auth_get_user',
      'ams_auth_update_password',
    ]);

    const updateArgs = calls[2].args;
    assert.equal(updateArgs.p_token, 'unit-test-session-token-1234567890');
    assert.equal(updateArgs.p_gate_secret, process.env.AMS_AUTH_GATE_SECRET);

    const parts = String(updateArgs.p_new_hash || '').split('$');
    assert.equal(parts.length, 6);
    assert.deepEqual(parts.slice(0, 4), ['scrypt', '16384', '8', '1']);
    assert.equal(parts[4].length, 22);
    assert.match(parts[4], /^[A-Za-z0-9_-]+$/);
    assert.equal(parts[5].length, 86);
    assert.match(parts[5], /^[A-Za-z0-9_-]+$/);
    assert.notEqual(updateArgs.p_new_hash, currentHash);
    assert.equal(updateArgs.p_new_hash.includes('New-secure-password-456!'), false);
  } finally {
    globalThis.fetch = originalEnv.fetch;
    if (originalEnv.url === undefined) delete process.env.AMS_SUPABASE_URL;
    else process.env.AMS_SUPABASE_URL = originalEnv.url;
    if (originalEnv.key === undefined) delete process.env.AMS_SUPABASE_ANON_KEY;
    else process.env.AMS_SUPABASE_ANON_KEY = originalEnv.key;
    if (originalEnv.gate === undefined) delete process.env.AMS_AUTH_GATE_SECRET;
    else process.env.AMS_AUTH_GATE_SECRET = originalEnv.gate;
  }
});

test('password change refuses an incorrect current password without updating the account', async () => {
  const originalEnv = {
    url: process.env.AMS_SUPABASE_URL,
    key: process.env.AMS_SUPABASE_ANON_KEY,
    gate: process.env.AMS_AUTH_GATE_SECRET,
    fetch: globalThis.fetch,
  };
  const currentHash = await storedHash('Correct-current-password-123!');
  const calls = [];

  process.env.AMS_SUPABASE_URL = 'https://unit-test.supabase.co';
  process.env.AMS_SUPABASE_ANON_KEY = 'unit-test-anon-key';
  process.env.AMS_AUTH_GATE_SECRET = 'unit-test-gate-secret-longer-than-thirty-two-characters';

  globalThis.fetch = async (url, init) => {
    const rpcName = String(url).split('/').pop();
    calls.push(rpcName);
    const data = rpcName === 'ams_auth_get_session'
      ? { ok: true, user: { id: 7, username: 'admin' } }
      : {
          ok: true,
          id: 7,
          username: 'admin',
          is_active: true,
          password_hash: currentHash,
        };
    return new Response(JSON.stringify(data), { status: 200 });
  };

  try {
    const res = responseRecorder();
    await handler(request({
      currentPassword: 'not-the-current-password',
      newPassword: 'New-secure-password-456!',
    }), res);

    assert.equal(res.statusCode, 403);
    assert.equal(JSON.parse(res.body).code, 'INVALID_CURRENT_PASSWORD');
    assert.deepEqual(calls, ['ams_auth_get_session', 'ams_auth_get_user']);
  } finally {
    globalThis.fetch = originalEnv.fetch;
    if (originalEnv.url === undefined) delete process.env.AMS_SUPABASE_URL;
    else process.env.AMS_SUPABASE_URL = originalEnv.url;
    if (originalEnv.key === undefined) delete process.env.AMS_SUPABASE_ANON_KEY;
    else process.env.AMS_SUPABASE_ANON_KEY = originalEnv.key;
    if (originalEnv.gate === undefined) delete process.env.AMS_AUTH_GATE_SECRET;
    else process.env.AMS_AUTH_GATE_SECRET = originalEnv.gate;
  }
});
