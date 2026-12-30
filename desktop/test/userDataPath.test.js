const test = require('node:test');
const assert = require('node:assert/strict');
const { getPackagedUserDataPath } = require('../src/userDataPath');

test('Windows installed data path stays compatible', () => {
  const root = 'C:\\Users\\Office\\AppData\\Roaming';
  assert.equal(
    getPackagedUserDataPath('win32', root),
    'C:\\Users\\Office\\AppData\\Roaming\\MIH Group\\AMS'
  );
});

test('Ubuntu packaged database location is stable with XDG overrides', () => {
  assert.equal(
    getPackagedUserDataPath('linux', '/home/office/.config'),
    '/home/office/.config/mih-group/ams'
  );
  assert.equal(
    getPackagedUserDataPath('linux', '/home/office/custom-config'),
    '/home/office/custom-config/mih-group/ams'
  );
});

test('other platforms retain current defaults and invalid paths fail closed', () => {
  assert.equal(getPackagedUserDataPath('darwin', '/Users/office/Library/Application Support'), null);
  assert.throws(() => getPackagedUserDataPath('linux', ''), /valid application data directory/);
});
