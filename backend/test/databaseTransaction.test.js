const test = require('node:test');
const assert = require('node:assert/strict');
const initSqlJs = require('sql.js');
const { DatabaseWrapper } = require('../src/config/database');

test('DatabaseWrapper.transaction batches disk persistence to one write and rolls back on error', async () => {
  const SQL = await initSqlJs();
  const sqlDb = new SQL.Database();
  let persistCalls = 0;
  const wrapper = new DatabaseWrapper(sqlDb, () => {
    persistCalls += 1;
  });

  wrapper.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL)');
  const baselineCalls = persistCalls;

  wrapper.transaction(() => {
    const insert = wrapper.prepare('INSERT INTO items (name) VALUES (?)');
    insert.run('one');
    insert.run('two');
    insert.run('three');
    assert.equal(persistCalls, baselineCalls, 'must not persist mid-transaction');
  });

  assert.equal(persistCalls, baselineCalls + 1, 'must persist exactly once on commit');
  assert.equal(wrapper.prepare('SELECT COUNT(*) AS n FROM items').get().n, 3);

  assert.throws(() => {
    wrapper.transaction(() => {
      wrapper.prepare('INSERT INTO items (name) VALUES (?)').run('rolled-back');
      throw new Error('simulated failure');
    });
  }, /simulated failure/);

  assert.equal(persistCalls, baselineCalls + 1, 'must not persist on rollback');
  assert.equal(wrapper.prepare('SELECT COUNT(*) AS n FROM items').get().n, 3);
  sqlDb.close();
});
