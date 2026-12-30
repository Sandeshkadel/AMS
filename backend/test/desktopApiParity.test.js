const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
process.env.AMS_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ams-dapi-parity-')), 'app.db');

const { initDatabase } = require('../src/config/database');
const { runMigrations } = require('../src/services/migrations');
const { DesktopApi } = require('../src/services/desktopApi');

test('DesktopApi dispatches through shared Express router and preserves 405 safety guards', async () => {
  await initDatabase();
  runMigrations();
  const api = new DesktopApi();

  assert.equal((await api.request({ method: 'GET', url: '/health' })).status, 200);
  assert.equal((await api.request({ method: 'GET', url: '/departments' })).status, 401);

  const setup = await api.request({
    method: 'POST',
    url: '/desktop/setup-admin',
    data: { username: 'admin', password: 'ParityTestPassword123' },
  });
  assert.equal(setup.status, 201);

  const depts = await api.request({ method: 'GET', url: '/departments' });
  assert.equal(depts.status, 200);

  const pullGet = await api.request({ method: 'GET', url: '/devices/1/pull-logs' });
  assert.equal(pullGet.status, 405);

  const delDev = await api.request({ method: 'DELETE', url: '/devices/1' });
  assert.equal(delDev.status, 405);
  assert.equal(delDev.data.code, 'DEVICE_DELETION_REMOVED');

  const delEmp = await api.request({ method: 'DELETE', url: '/employees/1' });
  assert.equal(delEmp.status, 405);
  assert.equal(delEmp.data.code, 'EMPLOYEE_DELETE_REMOVED');

  const delDevUser = await api.request({ method: 'DELETE', url: '/devices/1/users/1' });
  assert.equal(delDevUser.status, 405);
  assert.equal(delDevUser.data.code, 'DEVICE_USER_DELETE_DISABLED');

  const missing = await api.request({ method: 'GET', url: '/does-not-exist' });
  assert.equal(missing.status, 404);
  assert.equal(missing.data.code, 'DESKTOP_API_NOT_FOUND');
});
