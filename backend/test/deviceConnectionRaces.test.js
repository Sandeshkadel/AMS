const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve=yes; reject=no; });
  return {promise,resolve,reject};
}

test('connection and realtime lifecycle fences stale handshakes, heartbeats and callbacks', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'ams-connection-race-'));
  process.env.AMS_DB_PATH=path.join(root,'test.db');
  process.env.DEVICE_TRANSPORT='direct';
  const {initDatabase}=require('../src/config/database');
  const db=await initDatabase();
  require('../src/services/migrations').runMigrations();
  const manager=require('../src/services/device/connectionManager');
  const sync=require('../src/services/device/syncService');
  const registry=require('../src/services/device/connectors/registry');
  const created=[];
  const gates=[];
  const streamGates=[];
  const readGates=[];
  class FakeConnector {
    constructor(config) {
      this.config=config;
      this.socket=new EventEmitter();
      this.socket.readyState='open';
      // Simulate an SDK-owned close listener; AMS must still attach its own.
      this.socket.on('close',()=>{});
      this.socket.on('error',()=>{});
      this.closed=0;
      this.stopped=0;
      this.pingGate=null;
      created.push(this);
    }
    async connect() { const gate=gates.shift(); if(gate) {gate.started.resolve(); await gate.wait.promise;} }
    async disconnect() {this.closed++;}
    getSocket(){return this.socket;}
    async ping(){if(this.pingGate) await this.pingGate.promise;}
    async startRealTimeLogs(cb){this.callback=cb;const gate=streamGates.shift();if(gate){gate.started.resolve();await gate.wait.promise;}}
    stopRealTimeLogs(){this.stopped++;}
    async pullAttendanceLogsFresh(){const gate=readGates.shift();if(gate){gate.started.resolve();await gate.wait.promise;}return [];}
  }
  registry.registerModel('SyntheticLifecycle',FakeConnector);
  const id=db.prepare("INSERT INTO device_configs(name,ip_address,model,is_active,auto_sync_enabled) VALUES ('Synthetic','192.0.2.25','SyntheticLifecycle',1,1)").run().lastInsertRowid;
  const statusEvents=[];
  const unsubscribe=manager.subscribeEvents((name,event)=>{if(name==='device:status')statusEvents.push(event.status)});
  try {
    const gate={started:deferred(),wait:deferred()};gates.push(gate);
    const connecting=manager.connect(id);
    const cancelled=assert.rejects(connecting,{code:'DEVICE_CONNECTION_CANCELLED'});
    await gate.started.promise;
    const closing=manager.disconnect(id);
    await assert.rejects(manager.connect(id),{code:'DEVICE_CONNECTION_CANCELLED'});
    gate.wait.resolve();
    await cancelled;
    await closing;
    assert.equal(manager.getStatus(id).online,false);
    assert.equal(created[0].closed,1);
    assert.ok(!statusEvents.includes('connected'));
    assert.equal(manager.connectPromises.size,0);
    assert.equal(manager.disconnectPromises.size,0);

    await manager.connect(id);
    const old=manager.get(id), oldConnector=old.connector;
    assert.equal(oldConnector.socket.listenerCount('close'),2);
    old.failedPings=1;
    oldConnector.pingGate=deferred();
    const ping=manager._heartbeat(id);
    await manager.disconnect(id);
    await manager.connect(id);
    const replacement=manager.get(id);
    oldConnector.pingGate.reject(new Error('Old ping failure'));
    await ping;
    oldConnector.socket.emit('close');
    assert.equal(manager.get(id),replacement);
    assert.equal(manager.getStatus(id).online,true);
    assert.equal(oldConnector.socket.listenerCount('close'),1);

    const stream={started:deferred(),wait:deferred()};streamGates.push(stream);
    const starting=sync.startAutoSync(id,{skipInitialRecovery:true});
    await stream.started.promise;
    const callback=replacement.connector.callback;
    sync.stopAutoSync(id);
    stream.wait.resolve();
    await starting;
    callback({enrollId:'17',checkTime:'2026-10-08T03:15:00Z',checkType:'check_in',inOutMode:0});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(sync.getAutoSyncStatus(id).active,false);
    assert.equal(replacement.streaming,false);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM raw_device_events').get().n,0);

    replacement.connector.socket.emit('close');
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(manager.getStatus(id).online,false);
    await manager.disconnect(id);
    assert.equal(manager.get(id),undefined);
    assert.ok(!replacement.reconnectTimer);

    // A manual Pull may temporarily close the managed connection; a newer
    // explicit Disconnect must win over the old pull's restore decision.
    await manager.connect(id);
    const read={started:deferred(),wait:deferred()};readGates.push(read);
    const pull=sync.pullLogsFromDevice(id);
    await read.started.promise;
    db.prepare('UPDATE device_configs SET auto_sync_enabled=0 WHERE id=?').run(id);
    await manager.disconnect(id);
    read.wait.resolve();
    assert.equal((await pull).success,true);
    assert.equal(manager.getStatus(id).online,false);
    assert.equal(sync.getAutoSyncStatus(id).active,false);

    const obsolete={started:deferred(),wait:deferred()};readGates.push(obsolete);
    const oldPull=sync.pullLogsFromDevice(id);
    const rejected=assert.rejects(oldPull,{code:'DEVICE_OPERATION_CANCELLED',statusCode:409});
    await obsolete.started.promise;
    db.prepare('UPDATE device_configs SET ip_address=? WHERE id=?').run('192.0.2.26',id);
    obsolete.wait.resolve();
    await rejected;
    assert.equal(manager.getStatus(id).online,false);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM raw_device_events').get().n,0);
  } finally {
    sync.stopAutoSync(id);
    unsubscribe();
    await manager.shutdown();
    fs.rmSync(root,{recursive:true,force:true});
  }
});
