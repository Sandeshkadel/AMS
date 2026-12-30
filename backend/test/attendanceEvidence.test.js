
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { assessRegularPunches } = require('../src/services/attendanceEvidence');

const date = '2025-08-04';
const records = (entries) => entries.map(([clock, type]) => ({
  check_time: date + ' ' + clock + ':00', check_type: type === 'in' ? 'check_in' : 'check_out',
}));

test('shared evidence separates balanced sessions from attendance credit', () => {
  const input = records([['13:30','in'],['18:00','out'],['10:00','in'],['13:00','out']]);
  const before = JSON.stringify(input);
  const result = assessRegularPunches(input, { date });
  assert.equal(result.state,'balanced');
  assert.equal(result.paired_seconds,27000);
  assert.equal(result.paired_session_count,2);
  assert.equal(JSON.stringify(input),before);
  assert.equal(assessRegularPunches([], { date }).state,'no_punches');
  assert.equal(assessRegularPunches(records([['10:00','in'],['15:00','out']]), { date }).paired_seconds,18000);
});
test('incomplete, ambiguous, duplicated and invalid evidence is never called balanced', () => {
  for (const [entries,code,seconds] of [
    [[['10:00','in']],'missing_checkout',0],
    [[['18:00','out']],'orphan_checkout',0],
    [[['10:00','in'],['11:00','in'],['13:00','out']],'repeated_checkin',0],
    [[['10:00','in'],['10:00','out']],'simultaneous_punches',null],
    [[['25:00','in']],'invalid_timestamp',null],
    [[['10:00','in'],['13:00','out'],['14:00','in']],'missing_checkout',10800],
  ]) {
    const evidence = assessRegularPunches(records(entries), { date });
    assert.equal(evidence.state,'needs_review');
    assert.ok(evidence.issue_codes.includes(code),code);
    assert.equal(evidence.paired_seconds,seconds);
  }
  const duplicate = assessRegularPunches(records([['10:00','in'],['10:01','in'],['13:00','out']]), { date,minGapMs:120000 });
  assert.ok(duplicate.issue_codes.includes('duplicate_suppressed'));
  assert.equal(duplicate.paired_seconds,10800);
  const invalidDate = assessRegularPunches([{check_time:'2025-02-30 10:00:00',check_type:'check_in'}],{date});
  assert.equal(invalidDate.paired_seconds,null);
  assert.equal(assessRegularPunches([{...records([['10:00','in']])[0],is_overtime:1}],{date}).state,'no_punches');
});
test('civil paired time is independent of host timezone, including DST transitions', () => {
  const modulePath = path.resolve(__dirname,'../src/services/attendanceEvidence.js');
  const code = `const {assessRegularPunches}=require(${JSON.stringify(modulePath)});console.log(JSON.stringify(assessRegularPunches([{check_time:'2025-03-09 01:30:00',check_type:'check_in'},{check_time:'2025-03-09 03:30:00',check_type:'check_out'}],{date:'2025-03-09'})));`;
  for (const TZ of ['Asia/Kathmandu','America/New_York','UTC']) {
    const result = spawnSync(process.execPath,['-e',code],{env:{...process.env,TZ},encoding:'utf8',timeout:5000});
    assert.equal(result.status,0,result.stderr);
    assert.equal(JSON.parse(result.stdout).paired_seconds,7200);
  }
});
test('real migrated SQLite: daily and formatted evidence agree; monthly exposes contradictions and honors saved corrections', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'ams-evidence-'));
  process.env.AMS_DB_PATH = path.join(root,'test.db');
  try {
    const {initDatabase}=require('../src/config/database');
    const db=await initDatabase();
    require('../src/services/migrations').runMigrations();
    const cases = [
      ['in-only',[['10:00','in']]],
      ['out-only',[['18:00','out']]],
      ['half',[['10:00','in'],['15:00','out']]],
      ['short',[['10:00','in'],['11:00','out'],['12:00','in'],['14:00','out']]],
      ['normal',[['10:00','in'],['13:00','out'],['13:30','in'],['18:00','out']]],
      ['corrected',[],'half_day'],
      ['away',[['10:00','in'],['18:00','out']],'absent'],
    ];
    db.exec('BEGIN');
    for (const [name,punches,correction] of cases) {
      const id=db.prepare('INSERT INTO employees(employee_id,first_name,last_name,hire_date) VALUES(?,?,?,?)').run(name,'Synthetic',name,date).lastInsertRowid;
      for (const p of records(punches)) db.prepare('INSERT INTO attendance_records(employee_id,check_time,check_type,source) VALUES(?,?,?,?)').run(id,p.check_time,p.check_type,'manual');
      if (correction) db.prepare('INSERT INTO attendance_day_status(employee_id,date,status,note) VALUES(?,?,?,?)').run(id,date,correction,'Approved test correction');
    }
    db.exec('COMMIT');
    const day=await require('../src/services/attendanceDayService').buildDaySummary(date);
    const formatted=require('../src/services/formattedAttendanceService').getFormattedAttendance({from:date,to:date});
    const period=await require('../src/services/attendancePeriodService').buildAttendancePeriod({startDate:date,endDate:date});
    for (const row of formatted.records) assert.deepEqual(row.regular_evidence,day.summary.find(d=>d.emp_code===row.emp_code).regular_evidence,row.emp_code);
    const detail = name => period.daily_breakdown.find(d=>d.emp_code===name);
    const summary = name => period.summary.find(d=>d.emp_code===name);
    assert.equal(detail('in-only').row.regular_evidence.paired_seconds,0);
    assert.ok(detail('in-only').review_reasons.length);
    assert.ok(detail('out-only').review_reasons.length);
    assert.equal(detail('half').row.workday.workedMinutes,270);
    assert.equal(detail('half').row.workday.differenceMinutes,-180);
    assert.equal(detail('half').category,'present');
    assert.equal(detail('short').row.workday.state,'ok');
    assert.equal(detail('short').row.workday.workedMinutes,150);
    assert.equal(detail('short').row.workday.differenceMinutes,-300);
    assert.deepEqual(detail('short').review_reasons,[]);
    assert.equal(summary('short').review_days,0);
    assert.equal(summary('short').worked_minutes,150);
    assert.equal(summary('short').difference_minutes,-300);
    assert.equal(summary('short').regular_hours,2.5);
    assert.equal(summary('normal').worked_minutes,450);
    assert.equal(summary('normal').difference_minutes,0);
    assert.equal(summary('normal').regular_hours,7.5);
    assert.equal(detail('corrected').row.day_status_correction,'half_day');
    assert.equal(detail('corrected').category,'half_day');
    assert.equal(summary('corrected').half_day_days,1);
    assert.equal(detail('away').category,'unpaid');
    assert.deepEqual(detail('away').review_reasons,[]);
    assert.equal(formatted.records.find(row=>row.emp_code==='normal').working_hour_excl,'7h 30m');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM attendance_records').get().n,14);
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
});
