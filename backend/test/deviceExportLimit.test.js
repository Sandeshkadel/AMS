const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  buildDeviceDataPackage,
  serializeDeviceDataPackage,
  validateDeviceDataPackage,
} = require('../src/services/device/deviceDataTransferService');

test('exported device JSON is exactly the importable bytes, including Unicode', () => {
  const pkg = buildDeviceDataPackage({
    source: { transfer_key: 'office-source', name: 'Front Door' },
    users: [{ device_user_id: '17', name: 'नेपाली कर्मचारी' }],
    attendance: [{ enrollId: '17', checkTime: '2026-10-13T04:30:00.000Z', inOutMode: 0 }],
    timezone: 'Asia/Kathmandu',
  });
  const bytes = serializeDeviceDataPackage(pkg);
  assert.equal(bytes.toString('utf8'), JSON.stringify(pkg));
  assert.doesNotThrow(() => validateDeviceDataPackage(JSON.parse(bytes.toString('utf8'))));
  assert.equal(bytes.length, Buffer.byteLength(JSON.stringify(pkg), 'utf8'));
});

test('device exporter refuses a file larger than the receiving importer accepts', () => {
  const pkg = buildDeviceDataPackage({
    source: { transfer_key: 'office-source' },
    users: [{ device_user_id: '17', name: 'Example User' }],
  });
  const bytes = serializeDeviceDataPackage(pkg);
  assert.throws(
    () => serializeDeviceDataPackage(pkg, bytes.length - 1),
    (error) => error.statusCode === 413 && error.code === 'DEVICE_DATA_EXPORT_TOO_LARGE'
  );
  assert.equal(serializeDeviceDataPackage(pkg, bytes.length).length, bytes.length);
});

test('device export controller sets no-store and sends checked bytes instead of pretty oversized JSON', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/controllers/deviceController.js'), 'utf8');
  assert.match(source, /serializeDeviceDataPackage\(packageData\)/);
  assert.match(source, /res\.setHeader\('Cache-Control', 'no-store'\)/);
  assert.match(source, /res\.setHeader\('Content-Length', String\(bytes\.length\)\)/);
  assert.match(source, /res\.send\(bytes\)/);
});
