const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const databaseModule = path.resolve(__dirname, '../src/config/database.js');

function launch(dbPath, code) {
  return spawnSync(process.execPath, ['-e', code], {
    env: { ...process.env, AMS_DB_PATH: dbPath, NODE_ENV: 'test' },
    encoding: 'utf8', timeout: 10000,
  });
}
const initialize = `const { initDatabase } = require(${JSON.stringify(databaseModule)});\n`;
const contender = initialize + `
initDatabase().then(db => {
  db.prepare('INSERT INTO example VALUES (?)').run(2);
}).catch(error => { console.error(error.code || error.message); process.exitCode = 1; });
`;

async function startHolder(dbPath) {
  const child = spawn(process.execPath, ['-e', initialize + `
    (async () => {
      const [db, same] = await Promise.all([initDatabase(), initDatabase()]);
      if (db !== same) throw new Error('Concurrent initialization differs');
      db.exec('CREATE TABLE example (value INTEGER)');
      db.prepare('INSERT INTO example VALUES (?)').run(1);
      process.stdout.write('HOLDER_READY\\n');
      process.stdin.resume();
      process.stdin.once('end', () => process.exit(0));
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `], { env: { ...process.env, AMS_DB_PATH: dbPath, NODE_ENV: 'test' }, stdio: ['pipe','pipe','pipe'] });
  let output = '', stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Holder startup timed out: ' + stderr)), 10000);
      child.stdout.on('data', chunk => {
        output += chunk;
        if (output.includes('HOLDER_READY')) { clearTimeout(timer); resolve(); }
      });
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('exit', code => { clearTimeout(timer); reject(new Error('Holder exited ' + code + ': ' + stderr)); });
    });
    return child;
  } catch (error) { child.kill(); throw error; }
}

test('concurrent process cannot overwrite the active snapshot; clean shutdown releases ownership', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-writer-'));
  const dbPath = path.join(dir, 'ams.db');
  let holder;
  try {
    holder = await startHolder(dbPath);
    const before = fs.readFileSync(dbPath);
    const marker = fs.readFileSync(dbPath + '.writer.lock');
    const refused = launch(dbPath, contender);
    assert.equal(refused.status, 1, refused.stderr);
    assert.match(refused.stderr, /AMS_DATABASE_WRITER_LOCKED/);
    assert.deepEqual(fs.readFileSync(dbPath), before);
    assert.deepEqual(fs.readFileSync(dbPath + '.writer.lock'), marker);
    const exited = once(holder, 'exit');
    holder.stdin.end();
    assert.equal((await exited)[0], 0);
    holder = null;
    assert.equal(fs.existsSync(dbPath + '.writer.lock'), false);
    const next = launch(dbPath, contender);
    assert.equal(next.status, 0, next.stderr);
    assert.equal(fs.existsSync(dbPath + '.writer.lock'), false);
    const check = launch(dbPath, initialize + `
      initDatabase().then(db => {
        require('node:assert/strict').deepEqual(db.prepare('SELECT value FROM example ORDER BY value').all(), [{value:1},{value:2}]);
      }).catch(error => { console.error(error); process.exitCode=1; });
    `);
    assert.equal(check.status, 0, check.stderr);
  } finally {
    if (holder && holder.exitCode === null && holder.signalCode === null) { const exited=once(holder,'exit'); holder.kill(); await exited; }
    fs.rmSync(dir,{recursive:true,force:true});
  }
});

test('abrupt termination retains marker and refuses a new writer without changing database bytes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ams-writer-crash-'));
  const dbPath = path.join(dir, 'ams.db');
  let holder;
  try {
    holder = await startHolder(dbPath);
    const before = fs.readFileSync(dbPath);
    const marker = fs.readFileSync(dbPath + '.writer.lock');
    const exited = once(holder, 'exit');
    holder.kill('SIGKILL');
    await exited;
    holder = null;
    const refused = launch(dbPath, contender);
    assert.equal(refused.status, 1, refused.stderr);
    assert.match(refused.stderr, /AMS_DATABASE_WRITER_LOCKED/);
    assert.deepEqual(fs.readFileSync(dbPath), before);
    assert.deepEqual(fs.readFileSync(dbPath + '.writer.lock'), marker);
  } finally {
    if (holder && holder.exitCode === null && holder.signalCode === null) { const exited=once(holder,'exit'); holder.kill(); await exited; }
    fs.rmSync(dir,{recursive:true,force:true});
  }
});

test('hard-linked database aliases are refused before snapshot changes', () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ams-writer-alias-'));
  const dbPath=path.join(dir,'ams.db');
  try {
    const seeded=launch(dbPath,initialize+`initDatabase().then(db=>db.exec('CREATE TABLE example (value INTEGER)')).catch(error=>{console.error(error);process.exitCode=1;});`);
    assert.equal(seeded.status,0,seeded.stderr);
    const before=fs.readFileSync(dbPath);
    fs.linkSync(dbPath,path.join(dir,'alias.db'));
    const refused=launch(dbPath,contender);
    assert.equal(refused.status,1,refused.stderr);
    assert.match(refused.stderr,/Unsafe database file or alias/);
    assert.deepEqual(fs.readFileSync(dbPath),before);
    assert.equal(fs.existsSync(dbPath+'.writer.lock'),false);
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});
