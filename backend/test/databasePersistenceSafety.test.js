const test = require('node:test');
const assert = require('node:assert/strict');
const initSqlJs = require('sql.js');
const { DatabaseWrapper } = require('../src/config/database');

test('explicit save never exports an open transaction; rollback leaves durable bytes unchanged', async () => {
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  let bytes;
  let writes = 0;
  const wrapper = new DatabaseWrapper(db, buffer => { bytes = buffer; writes++; });
  try {
    wrapper.exec('CREATE TABLE example (id INTEGER)');
    assert.equal(writes, 1);
    wrapper.exec('BEGIN');
    wrapper.prepare('INSERT INTO example VALUES (?)').run(1);
    wrapper.save();
    assert.equal(writes, 1);
    wrapper.exec('ROLLBACK');
    wrapper.save();
    assert.equal(writes, 1);
    assert.equal(wrapper.prepare('SELECT COUNT(*) AS n FROM example').get().n, 0);
    wrapper.exec('BEGIN');
    wrapper.prepare('INSERT INTO example VALUES (?)').run(2);
    wrapper.exec('COMMIT');
    assert.equal(writes, 2);
    const reopened = new SQL.Database(bytes);
    try { assert.equal(reopened.exec('SELECT id FROM example')[0].values[0][0], 2); }
    finally { reopened.close(); }
  } finally { db.close(); }
});

test('persistence failure after a real SQL commit fails closed without retry or further reads/writes', async () => {
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  let writes = 0;
  let fail = false;
  let bytes;
  const wrapper = new DatabaseWrapper(db, buffer => {
    writes++;
    if (fail) throw new Error('Injected disk failure');
    bytes = buffer;
  });
  try {
    wrapper.exec('CREATE TABLE example (id INTEGER)');
    const prepared = wrapper.prepare('SELECT id FROM example');
    wrapper.exec('BEGIN');
    wrapper.prepare('INSERT INTO example VALUES (?)').run(7);
    fail = true;
    assert.throws(() => wrapper.exec('COMMIT'), { code: 'AMS_DATABASE_UNAVAILABLE', statusCode: 503 });
    assert.equal(wrapper.isAvailable(), false);
    assert.equal(db.exec('SELECT id FROM example')[0].values[0][0], 7);
    assert.throws(() => prepared.all(), { code: 'AMS_DATABASE_UNAVAILABLE' });
    assert.throws(() => wrapper.prepare('INSERT INTO example VALUES (8)').run(), { code: 'AMS_DATABASE_UNAVAILABLE' });
    assert.throws(() => wrapper.exec('ROLLBACK'), { code: 'AMS_DATABASE_UNAVAILABLE' });
    assert.throws(() => wrapper.save(), { code: 'AMS_DATABASE_UNAVAILABLE' });
    assert.equal(writes, 2);
    const reopened = new SQL.Database(bytes);
    try { assert.equal(reopened.exec('SELECT COUNT(*) FROM example')[0].values[0][0], 0); }
    finally { reopened.close(); }
  } finally { db.close(); }
});
