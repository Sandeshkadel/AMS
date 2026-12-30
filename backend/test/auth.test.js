const test = require('node:test');
const assert = require('node:assert/strict');

const {
  normalizeUsername,
  validateNewPassword,
  hashPassword,
  verifyPassword,
  parseCookieHeader,
  buildSessionCookie,
  buildClearSessionCookie,
  hashSessionToken,
} = require('../src/services/authService');
const {
  authenticate,
  authenticateSocket,
  enforceTrustedOrigin,
} = require('../src/middlewares/auth');


test('new authentication passwords accept 8 characters and reject shorter values', () => {
  assert.equal(validateNewPassword('12345678'), '12345678');
  assert.throws(() => validateNewPassword('1234567'), /between 8 and 256 characters/i);
});

test('authentication passwords are scrypt-hashed and verified without plaintext storage', async () => {
  const password = 'Correct Horse Battery 123!';
  const hash = await hashPassword(password);

  assert.match(hash, /^scrypt\$/);
  assert.equal(hash.includes(password), false);
  assert.equal(await verifyPassword(password, hash), true);
  assert.equal(await verifyPassword('wrong password', hash), false);
});

test('invalid password hashes still fail safely', async () => {
  assert.equal(await verifyPassword('anything', ''), false);
  assert.equal(await verifyPassword('anything', 'not-a-valid-hash'), false);
});

test('auth cookie defaults to HttpOnly and SameSite Lax', () => {
  const previousSameSite = process.env.AUTH_COOKIE_SAME_SITE;
  delete process.env.AUTH_COOKIE_SAME_SITE;
  try {
    const cookie = buildSessionCookie('token-value');
    const clear = buildClearSessionCookie();
    assert.match(cookie, /ams_session=/);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Lax/);
    assert.match(cookie, /Path=\//);
    assert.match(clear, /Max-Age=0/);
  } finally {
    if (previousSameSite === undefined) delete process.env.AUTH_COOKIE_SAME_SITE;
    else process.env.AUTH_COOKIE_SAME_SITE = previousSameSite;
  }
});

test('cross-site auth cookies use SameSite None and always require Secure', () => {
  const previousSameSite = process.env.AUTH_COOKIE_SAME_SITE;
  const previousSecure = process.env.AUTH_COOKIE_SECURE;
  process.env.AUTH_COOKIE_SAME_SITE = 'none';
  process.env.AUTH_COOKIE_SECURE = 'false';
  try {
    const cookie = buildSessionCookie('token-value');
    const clear = buildClearSessionCookie();
    assert.match(cookie, /SameSite=None/);
    assert.match(cookie, /Secure/);
    assert.match(clear, /SameSite=None/);
    assert.match(clear, /Secure/);
  } finally {
    if (previousSameSite === undefined) delete process.env.AUTH_COOKIE_SAME_SITE;
    else process.env.AUTH_COOKIE_SAME_SITE = previousSameSite;
    if (previousSecure === undefined) delete process.env.AUTH_COOKIE_SECURE;
    else process.env.AUTH_COOKIE_SECURE = previousSecure;
  }
});

test('cookie parsing and session token hashing are deterministic', () => {
  assert.deepEqual(parseCookieHeader('a=1; ams_session=abc%20123'), {
    a: '1',
    ams_session: 'abc 123',
  });
  assert.equal(hashSessionToken('same-token'), hashSessionToken('same-token'));
  assert.notEqual(hashSessionToken('same-token'), hashSessionToken('other-token'));
});

test('username normalization is case-insensitive', () => {
  assert.equal(normalizeUsername('  Admin.User  '), 'admin.user');
});

test('HTTP authentication rejects requests without a session cookie', () => {
  const req = { headers: {} };
  let statusCode = null;
  let body = null;
  let nextCalled = false;

  const res = {
    status(code) {
      statusCode = code;
      return this;
    },
    json(value) {
      body = value;
      return this;
    },
  };

  authenticate(req, res, () => {
    nextCalled = true;
  });

  assert.equal(nextCalled, false);
  assert.equal(statusCode, 401);
  assert.equal(body.code, 'AUTH_REQUIRED');
});

test('mutating browser requests require the configured frontend origin', () => {
  const previous = process.env.FRONTEND_URL;
  process.env.FRONTEND_URL = 'http://localhost:5174';

  const makeRes = () => {
    const result = { statusCode: null, body: null };
    result.status = function status(code) {
      this.statusCode = code;
      return this;
    };
    result.json = function json(value) {
      this.body = value;
      return this;
    };
    return result;
  };

  try {
    let nextCalled = false;
    const allowedReq = {
      method: 'POST',
      get(name) {
        return String(name).toLowerCase() === 'origin' ? 'http://localhost:5174' : undefined;
      },
    };
    const allowedRes = makeRes();
    enforceTrustedOrigin(allowedReq, allowedRes, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, true);

    nextCalled = false;
    const deniedReq = {
      method: 'POST',
      get(name) {
        return String(name).toLowerCase() === 'origin' ? 'https://attacker.example' : undefined;
      },
    };
    const deniedRes = makeRes();
    enforceTrustedOrigin(deniedReq, deniedRes, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, false);
    assert.equal(deniedRes.statusCode, 403);
    assert.equal(deniedRes.body.code, 'ORIGIN_NOT_ALLOWED');
  } finally {
    if (previous === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = previous;
  }
});


test('Socket.IO authentication rejects handshakes without a session cookie', () => {
  const socket = {
    request: { headers: {} },
    data: {},
  };

  let received = null;
  authenticateSocket(socket, (error) => {
    received = error;
  });

  assert.ok(received instanceof Error);
  assert.equal(received.data.code, 'AUTH_REQUIRED');
  assert.equal(socket.data.user, undefined);
});
