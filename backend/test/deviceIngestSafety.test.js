const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { normalizeDeviceTimestamp, civilWindowStart } = require('../src/services/device/deviceTimestamp');

test('explicit device timestamps and civil duplicate windows do not depend on host timezone', () => {
  const mod = path.resolve(__dirname,'../src/services/device/deviceTimestamp.js');
  const script = 'const m=require('+JSON.stringify(mod)+');console.log(JSON.stringify([m.normalizeDeviceTimestamp("2026-10-08T03:15:00.000Z","Asia/Kathmandu"),m.civilWindowStart("2026-10-08 00:01:00",120000)]))';
  for (const TZ of ['Asia/Kathmandu','UTC','America/New_York']) {
    const r = spawnSync(process.execPath,['-e',script],{env:{...process.env,TZ},encoding:'utf8',timeout:5000});
    assert.equal(r.status,0,r.stderr);
    assert.deepEqual(JSON.parse(r.stdout),[{value:'2026-10-08 09:00:00',error:null},'2026-10-07 23:59:00']);
  }
  assert.equal(normalizeDeviceTimestamp('Thu Oct 08 2026 09:00:00 GMT+0545 (Nepal Time)').value,'2026-10-08 09:00:00');
  assert.match(normalizeDeviceTimestamp('Thu Oct 08 2026 09:00:00 GMT+0000 (UTC)').error,/disagree/);
  assert.equal(normalizeDeviceTimestamp('2026-10-08T09:00:00+05:45').value,'2026-10-08 09:00:00');
  for (const value of ['2026-10-08 09:00:00','2026-02-30T09:00:00Z','bad',null]) assert.ok(normalizeDeviceTimestamp(value).error);
  assert.ok(normalizeDeviceTimestamp('2026-10-08T09:00:00Z','invalid-zone').error);
});

test('real migrated SQLite: regular/overtime dedup, error staging, replay and live linkage rollback', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'ams-ingest-safety-'));
  process.env.AMS_DB_PATH=path.join(root,'test.db');
  try {
    const {initDatabase}=require('../src/config/database');
    const db=await initDatabase();
    require('../src/services/migrations').runMigrations();
    const deviceId=db.prepare("INSERT INTO device_configs(name,ip_address,port,transfer_key,connection_mode) VALUES ('Synthetic','0.0.0.0',4370,'ingest-safety','offline')").run().lastInsertRowid;
    const employeeId=db.prepare("INSERT INTO employees(employee_id,first_name,last_name) VALUES ('SYN-01','Synthetic','Person')").run().lastInsertRowid;
    db.prepare("INSERT INTO device_user_mapping(device_id,employee_id,device_user_id) VALUES (?,?,17)").run(deviceId,employeeId);
    const device=db.prepare('SELECT * FROM device_configs WHERE id=?').get(deviceId);
    const {syncSingleRecord,processDeviceLogs,subscribeEvents}=require('../src/services/device/syncService');
    const events=require('../src/repositories/deviceEventRepository');
    const attendance=require('../src/repositories/attendanceRepository');
    const settings={timezone:'Asia/Kathmandu',duplicate_punch_interval_minutes:'2'};
    const event=(uid,time,state=0)=>({enrollId:'17',deviceRecordId:uid,checkTime:time,inOutMode:state,checkType:'check_in',isOvertime:state===4,verifyMode:1});
    const ingest=record=>syncSingleRecord(record,device,settings.timezone,settings);
    const regular=ingest(event(1,'2026-10-08T03:15:00Z'));
    assert.equal(regular.status,'imported');
    assert.equal(regular.normalizedCheckTime,'2026-10-08 09:00:00');
    const overtime=ingest(event(2,'2026-10-08T03:15:00Z',4));
    assert.equal(overtime.status,'imported');
    const nearRegular=ingest(event(3,'2026-10-08T03:16:00Z'));
    assert.notEqual(nearRegular.attendanceRecordId,regular.attendanceRecordId);
    assert.equal(nearRegular.status,'imported');
    const nearOvertime=ingest(event(4,'2026-10-08T03:16:00Z',4));
    assert.notEqual(nearOvertime.attendanceRecordId,overtime.attendanceRecordId);
    assert.equal(nearOvertime.status,'imported');
    const far=ingest(event(5,'2026-10-08T03:18:00Z'));
    assert.equal(far.status,'imported');
    assert.equal(ingest(event(1,'2026-10-08T03:15:00Z')).status,'duplicate');
    assert.equal(attendance.findExactDuplicate(employeeId,'2026-10-08 09:00:00','check_in',null,1).id,overtime.attendanceRecordId);
    const malformed=ingest(event(6,'2026-02-30T03:15:00Z'));
    assert.equal(malformed.status,'error');
    assert.equal(events.getByKey(malformed.ingestKey).normalized_check_time,null);
    assert.equal(events.getByKey(malformed.ingestKey).ingest_status,'error');
    assert.notEqual(ingest(event(6,'another invalid date')).ingestKey,malformed.ingestKey);
    const failed=event(7,'2026-10-08T04:00:00Z');
    const key=events.createIngestKey(failed,device,'2026-10-08 09:45:00');
    const count=table=>db.prepare('SELECT COUNT(*) AS n FROM '+table).get().n;
    const before=[count('attendance_records'),count('raw_device_events')];
    // Actual SQLite trigger aborts the link update AFTER attendance insertion.
    db.exec("CREATE TRIGGER test_fail_link BEFORE UPDATE OF ingest_status ON raw_device_events WHEN NEW.ingest_status='imported' BEGIN SELECT RAISE(ABORT,'synthetic link failure'); END;");
    let emitted=0;
    const unsubscribe=subscribeEvents(name=>{if(name==='attendance:new')emitted++});
    try {
      await assert.rejects(()=>processDeviceLogs([failed],device,settings),/synthetic link failure/);
      assert.deepEqual([count('attendance_records'),count('raw_device_events')],before);
      assert.equal(events.getByKey(key),null);
      assert.equal(emitted,0);
      db.exec('DROP TRIGGER test_fail_link');
      const retry=await processDeviceLogs([failed],device,settings);
      assert.equal(retry.sync.imported,1);
      assert.equal(emitted,1);
      assert.equal(events.getByKey(key).ingest_status,'imported');
    } finally {unsubscribe()}
  } finally {fs.rmSync(root,{recursive:true,force:true})}
});
