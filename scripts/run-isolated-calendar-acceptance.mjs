// Integration test: actual HTTP backend, disposable SQLite, MOCK K40 only.
// No external network, physical device, previously installed app, or original DB.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const root = mkdtempSync(join(tmpdir(), 'ams-acceptance-isolated-'));
const password = randomBytes(32).toString('base64url');
const require = createRequire(import.meta.url);
let runtime, port, cookie = '';
let started = false;
let passed = 0;
let previousEnvironment = null;

async function getFreePort() {
  const server = net.createServer();
  await new Promise((yes, no) => {
    server.once('error', no);
    server.listen(0, '127.0.0.1', yes);
  });
  const value = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return value;
}

function check(label, condition) {
  assert.ok(condition, label);
  console.log('PASS ' + label);
  passed++;
}

async function call(method, route, body, auth = true) {
  const headers = { Origin: 'http://127.0.0.1:' + port };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (auth && cookie) headers.Cookie = cookie;
  const response = await fetch('http://127.0.0.1:' + port + route, {
    method, headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  let data;
  try { data = await response.json(); } catch (_) { data = null; }
  return { status: response.status, data, response };
}

try {
  port = await getFreePort();
  // Change only these acceptance settings; do not rewrite the host's full
  // Windows process environment or any installed AMS configuration.
  const env = {
    NODE_ENV: 'test',
    AMS_ACCEPTANCE_ISOLATED: 'true',
    AMS_ACCEPTANCE_ROOT: root,
    AMS_DB_PATH: join(root, 'ams.db'),
    DEVICE_TRANSPORT: 'mock',
    SERVE_FRONTEND: 'true',
    FRONTEND_DIST_PATH: join(repo, 'frontend', 'dist'),
    TRUST_PROXY: '',
    FRONTEND_URL: 'http://127.0.0.1:' + port,
    PORT: String(port),
    AUTH_ADMIN_USERNAME: 'acceptance-admin',
    AUTH_ADMIN_PASSWORD: password,
  };

  // Load the actual AMS server in this same Node process, with strict
  // acceptance flags already applied. It still opens a real 127.0.0.1 HTTP
  // socket and executes every HTTP request, but no Windows child-process
  // startup can hang before emitting its first diagnostic log.
  env.AMS_ACCEPTANCE_EMBEDDED = 'true';
  previousEnvironment = new Map(Object.keys(env).map(key => [key, process.env[key]]));
  for (const [key, value] of Object.entries(env)) process.env[key] = value;
  console.log('Starting isolated mock AMS HTTP service IN PROCESS: Node ' + process.version +
    ', temporary SQLite under OS temp, 127.0.0.1:' + port + '.');
  console.log('[acceptance] requiring real AMS server module');
  runtime = require(join(repo, 'backend', 'src', 'server.js'));
  console.log('[acceptance] server loaded; starting isolated database + HTTP');
  await runtime.startServer();
  started = runtime.server.listening;
  check('Real isolated backend HTTP listener is running on 127.0.0.1',
    started && runtime.server.address()?.address === '127.0.0.1');
  const response = await fetch('http://127.0.0.1:' + port + '/api/health', {
    signal: AbortSignal.timeout(10000),
  });
  check('Real isolated /api/health returns HTTP 200', response.status === 200);

  const uiResponse = await fetch('http://127.0.0.1:' + port + '/', {
    signal: AbortSignal.timeout(10000),
  });
  const uiBody = await uiResponse.text();
  check('Built AMS frontend is actually served by isolated backend',
    uiResponse.status === 200 &&
    uiBody.toLowerCase().includes('<html') && uiBody.toLowerCase().includes('<script'));

  const denied = await call('GET', '/api/employees', undefined, false);
  check('Unauthenticated AMS employee access denied', denied.status === 401);

  const login = await call('POST', '/api/auth/login', {
    username: 'acceptance-admin', password,
  }, false);
  cookie = String(login.response.headers.get('set-cookie') || '').split(';')[0];
  check('Temporary test account authenticates through real HTTP session', login.status === 200 && cookie.includes('='));

  const initial = await call('GET', '/api/employees');
  check('Temporary AMS database starts with no employees', initial.status === 200 && initial.data?.employees?.length === 0);

  const employee = await call('POST', '/api/employees', {
    employee_id: 'CAL-TEST-001', first_name: 'Calendar', last_name: 'Test', hire_date: '2026-10-01',
  });
  const employeeId = employee.data?.employee?.id;
  check('Synthetic employee created', employee.status === 201 && Number(employeeId) > 0);
  const settings = await call('PUT', '/api/settings', { date_system: 'BS', formatted_standard_check_in: '10:00', formatted_standard_check_out: '18:00', standard_lunch_minutes: 30 });
  check('BS and standard shift settings saved', settings.status === 200 && settings.data?.settings?.date_system === 'BS');
  const expected = [
    ['2026-10-18','2083/07/01','Sunday'],
    ['2026-11-16','2083/07/30','Monday'],
    ['2026-11-17','2083/08/01','Tuesday'],
    ['2026-11-24','2083/08/08','Tuesday'],
    ['2026-12-15','2083/08/29','Tuesday'],
    ['2026-12-16','2083/09/01','Wednesday'],
  ];
  for (const [date] of expected) {
    for (const [clock, type] of [['10:00','check_in'],['13:00','check_out'],['13:30','check_in'],['18:00','check_out']]) {
      const result = await call('POST','/api/attendance',{employee_id:employeeId, check_time:date+' '+clock+':00', check_type:type, override_reason:'Synthetic calendar acceptance test'});
      assert.equal(result.status,201, 'Create punch '+date+' '+clock+': '+JSON.stringify(result.data));
    }
  }
  check('24 synthetic punches saved through real HTTP', true);
  const params = 'from=2026-10-18&to=2026-12-16&employee_id='+employeeId;
  const formatted = await call('GET','/api/attendance/formatted?'+params);
  check('Formatted attendance returns six rows', formatted.status===200 && formatted.data?.records?.length===6);
  for (const [ad,bs,day] of expected) {
    const row=formatted.data.records.find(x=>x.date===ad);
    assert.ok(row,ad);
    assert.equal(row.date_bs,bs,ad);
    assert.equal(row.day,day,ad);
    assert.equal(row.selection_note,'Full day',ad);
    assert.equal(row.working_hour_excl,'7h 30m',ad);
    assert.equal(row.working_hour_incl,'8h 00m',ad);
    console.log('VERIFIED API '+ad+' '+bs+' '+day+' '+row.working_hour_excl);
  }
  check('All six API date triples, four-punch statuses and durations match',true);
  const dayRow = formatted.data.records.find(row => row.date === '2026-10-18');
  const slots = dayRow.selected_slots;
  const mapping = { employee_id: employeeId, date: dayRow.date, ...slots };
  for (const invalidMapping of [
    { ...mapping, in2: slots.check_in },
    { ...mapping, check_in: slots.in2, out1: slots.out2, in2: slots.check_in, out2: slots.out1 },
    { ...mapping, check_in: slots.in2, in2: 0, out2: 0 },
    { ...mapping, check_in: -1, in2: slots.check_in },
  ]) {
    const rejected = await call('PUT','/api/attendance/formatted/selection',invalidMapping);
    assert.equal(rejected.status,400,JSON.stringify(rejected.data));
  }
  const unchanged=await call('GET','/api/attendance/formatted?from=2026-10-18&to=2026-10-18&employee_id='+employeeId);
  assert.deepEqual(unchanged.data.records[0].selected_slots,slots);
  assert.equal(unchanged.data.records[0].selection_manual,false);
  check('Invalid manual and mixed Auto mappings rejected without altering saved punches or mappings',true);
  const expectedSelection = dayRow.selection_values;
  const goodMapping=await call('PUT','/api/attendance/formatted/selection',{...mapping,expected_selection_values:expectedSelection});
  assert.equal(goodMapping.status,200,JSON.stringify(goodMapping.data));
  const staleMapping=await call('PUT','/api/attendance/formatted/selection',{...mapping,check_in:-1,out1:-1,in2:-1,out2:-1,expected_selection_values:expectedSelection});
  assert.equal(staleMapping.status,409,JSON.stringify(staleMapping.data));
  assert.equal(staleMapping.data.code,'ATTENDANCE_MAPPING_CONFLICT');
  const afterConflict=await call('GET','/api/attendance/formatted?from=2026-10-18&to=2026-10-18&employee_id='+employeeId);
  assert.deepEqual(afterConflict.data.records[0].selection_values,goodMapping.data.record.selection_values);
  check('Stale slot mapping rejected with HTTP 409; newer mapping unchanged',true);
  const reset=await call('PUT','/api/attendance/formatted/selection',{employee_id:employeeId,date:dayRow.date,check_in:-1,out1:-1,in2:-1,out2:-1});
  assert.equal(reset.status,200,JSON.stringify(reset.data));
  assert.equal(reset.data.record.selection_manual,false);
  check('Valid mapping and reset to Auto succeed',true);
  const badMonthly=await call('GET','/api/reports/monthly-summary?startDate=2026-02-30&endDate=2026-03-01');
  check('Invalid monthly range returns HTTP 400',badMonthly.status===400);
  const monthly=await call('GET','/api/reports/monthly-summary?year=2083&month=8');
  // Current/future periods are clipped to organization today.
  const today = require(join(repo,'backend','src','services','settings.js')).todayInTimezone(settings.data.settings.timezone);
  const last = today < '2026-12-15' ? today : '2026-12-15';
  const elapsedDays = Math.max(0, (Date.parse(last)-Date.parse('2026-11-17'))/86400000+1);
  const explicit = await call('GET','/api/reports/monthly-summary?startDate=2026-11-17&endDate=2026-12-15');
  assert.equal(monthly.status,200,JSON.stringify(monthly.data));
  assert.equal(explicit.status,200,JSON.stringify(explicit.data));
  assert.equal(monthly.data.date_system,'BS');
  assert.equal(monthly.data.days_in_month,elapsedDays);
  assert.deepEqual(monthly.data.summary,explicit.data.summary);
  assert.deepEqual(monthly.data.raw_punch_log,explicit.data.raw_punch_log);
  check('BS month report matches explicit AD range with elapsed-day clipping ('+elapsedDays+' days)',true);
  assert.equal(explicit.data.coverage.requested_days,29);
  assert.equal(explicit.data.coverage.future_days,29-elapsedDays);
  assert.equal(explicit.data.coverage.days.length,elapsedDays);
  assert.deepEqual(monthly.data.coverage,explicit.data.coverage);
  const partialRange=await call('GET','/api/reports/monthly-summary?startDate=2026-11-17');
  assert.equal(partialRange.status,400);
  const partialExport=await call('GET','/api/reports/export-monthly?startDate=2026-11-17&format=xlsx');
  assert.equal(partialExport.status,400);
  check('Monthly coverage preserves requested/elapsed boundaries and refuses incomplete ranges',true);
  const monthRows=await call('GET','/api/attendance/formatted?from=2026-11-17&to=2026-12-15&employee_id='+employeeId);
  assert.deepEqual(monthRows.data.records.map(x=>x.date).sort(),['2026-11-17','2026-11-24','2026-12-15']);
  check('Mangsir filter includes both boundaries and excludes adjacent month',true);
  const invalid=await call('GET','/api/attendance/formatted?from=2026-02-30&to=2026-03-01');
  check('Impossible date rejected by real API',invalid.status===400);
  const file = await fetch('http://127.0.0.1:'+port+'/api/reports/export-formatted-attendance?startDate=2026-10-18&endDate=2026-12-16&employee_id='+employeeId+'&format=xlsx',{headers:{Cookie:cookie,Origin:'http://127.0.0.1:'+port},signal:AbortSignal.timeout(10000)});
  check('Real Excel response is XLSX',file.status===200 && file.headers.get('content-type')?.includes('spreadsheetml'));
  const bytes=Buffer.from(await file.arrayBuffer());
  const ExcelJS=require(join(repo,'backend','node_modules','exceljs'));
  const workbook=new ExcelJS.Workbook();
  await workbook.xlsx.load(bytes);
  const sheet=workbook.getWorksheet('Attendance Table');
  assert.ok(sheet);
  check('Generated XLSX opens with expected worksheet',sheet.rowCount===8);
  const rows=new Map();
  sheet.eachRow((row,i)=>{if(i>1 && row.getCell(1).value!=='TOTAL')rows.set(row.getCell(4).value,row)});
  for(const [ad,bs,day] of expected){
    const display=ad.split('-').reverse().join('/');
    const row=rows.get(display);
    assert.ok(row,display);
    assert.equal(row.getCell(6).value,bs,display);
    assert.equal(row.getCell(7).value,day,display);
    assert.equal(row.getCell(5).value,'Full day');
    assert.equal(row.getCell(16).value,'7h 30m');
    assert.equal(row.getCell(17).value,'8h 00m');
    console.log('VERIFIED XLSX '+display+' '+bs+' '+day);
  }
  check('All six XLSX date triples and durations match API and expected values',rows.size===6);
  const total=sheet.getRow(8);
  assert.equal(total.getCell(1).value,'TOTAL');
  assert.equal(total.getCell(16).value,'45h 00m');
  assert.equal(total.getCell(17).value,'48h 00m');
  check('XLSX totals 45h excl and 48h incl lunch',true);

  // Separate past day outside the six-row fixture; confirm review, correction
  // precedence and the appended monthly report fields through real HTTP.
  const evidenceDate = '2026-11-02';
  const added=await call('POST','/api/attendance',{employee_id:employeeId,check_time:evidenceDate+' 10:00:00',check_type:'check_in',override_reason:'Synthetic incomplete evidence'});
  assert.equal(added.status,201,JSON.stringify(added.data));
  const daily=await call('GET','/api/attendance/summary?date='+evidenceDate);
  const rawEvidence=daily.data.summary.find(row=>row.employee_id===employeeId).regular_evidence;
  const formattedEvidence=await call('GET','/api/attendance/formatted?from='+evidenceDate+'&to='+evidenceDate+'&employee_id='+employeeId);
  assert.deepEqual(formattedEvidence.data.records[0].regular_evidence,rawEvidence);
  assert.equal(rawEvidence.state,'needs_review');
  assert.equal(rawEvidence.paired_seconds,0);
  check('Real daily and formatted API expose identical incomplete punch evidence',true);
  const evidenceRange='startDate='+evidenceDate+'&endDate='+evidenceDate;
  const reviewed=await call('GET','/api/reports/monthly-summary?'+evidenceRange);
  assert.equal(reviewed.status,200);
  assert.equal(reviewed.data.summary.find(row=>row.employee_id===employeeId).review_days,1);
  assert.ok(reviewed.data.review_details.some(row=>row.employee_id===employeeId && row.date===evidenceDate && row.reasons.some(reason=>reason.includes('following check-out'))));
  const monthlyFile=await fetch('http://127.0.0.1:'+port+'/api/reports/export-monthly?'+evidenceRange+'&format=xlsx&data=organized',{headers:{Cookie:cookie,Origin:'http://127.0.0.1:'+port},signal:AbortSignal.timeout(10000)});
  assert.equal(monthlyFile.status,200);
  const monthlyBook=new ExcelJS.Workbook();
  await monthlyBook.xlsx.load(Buffer.from(await monthlyFile.arrayBuffer()));
  const monthlySheet=monthlyBook.getWorksheet('Monthly Summary');
  const dailySheet=monthlyBook.getWorksheet('Daily Breakdown');
  assert.equal(monthlySheet.getRow(1).getCell(21).value,'Review Days');
  assert.equal(monthlySheet.getRow(2).getCell(21).value,1);
  assert.equal(dailySheet.getRow(1).getCell(16).value,'Paired Regular Hours');
  assert.equal(dailySheet.getRow(2).getCell(16).value,'0.00h');
  assert.match(String(dailySheet.getRow(2).getCell(17).value),/following check-out/);
  check('Monthly API and actual XLSX show matching review reasons and paired hours',true);
  const correction=await call('PUT','/api/attendance/day-status',{employee_id:employeeId,date:evidenceDate,status:'half_day',note:'Synthetic approved correction'});
  assert.equal(correction.status,200,JSON.stringify(correction.data));
  const corrected=await call('GET','/api/reports/monthly-summary?'+evidenceRange);
  assert.equal(corrected.data.summary.find(row=>row.employee_id===employeeId).half_day_days,1);
  assert.equal(corrected.data.summary.find(row=>row.employee_id===employeeId).review_days,0);
  const correctedDaily=await call('GET','/api/attendance/summary?date='+evidenceDate);
  assert.equal(correctedDaily.data.summary.find(row=>row.employee_id===employeeId).day_status_correction,'half_day');
  assert.deepEqual(correctedDaily.data.summary.find(row=>row.employee_id===employeeId).regular_evidence,rawEvidence);
  check('Explicit day correction reaches monthly classification without rewriting raw evidence',true);
  // Past dates deliberately outside the original workbook checks.
  const databaseForCoverage=require(join(repo,'backend','src','config','database.js')).getDb();
  const coverageSettings=await call('PUT','/api/settings',{weekend_days:'0,6'});
  assert.equal(coverageSettings.status,200);
  databaseForCoverage.prepare("INSERT INTO holidays (name,date) VALUES (?,?)").run('Synthetic weekday holiday','2026-11-03');
  databaseForCoverage.prepare("INSERT INTO holidays (name,date) VALUES (?,?)").run('Synthetic overlapping weekend holiday','2026-11-07');
  databaseForCoverage.prepare("INSERT INTO leave_requests (employee_id,start_date,end_date,status,auto_generated) VALUES (?,?,?,'approved',0)").run(employeeId,'2026-11-04','2026-11-04');
  const cov=await call('GET','/api/reports/monthly-summary?startDate=2026-11-02&endDate=2026-11-08');
  assert.equal(cov.status,200,JSON.stringify(cov.data));
  const covDays=cov.data.coverage.days;
  assert.equal(cov.data.coverage.requested_days,7);
  assert.equal(cov.data.holiday_count,2);
  assert.equal(cov.data.coverage.weekend_only_days,1);
  assert.equal(cov.data.total_working_days,4);
  assert.equal(covDays.find(d=>d.date==='2026-11-02').with_regular_punches,1);
  assert.equal(covDays.find(d=>d.date==='2026-11-04').without_regular_explained,1);
  assert.equal(covDays.find(d=>d.date==='2026-11-07').kind,'holiday');
  assert.equal(covDays.find(d=>d.date==='2026-11-08').kind,'weekend');
  assert.equal(cov.data.coverage.missing_regular_employee_days,2);
  for(const day of covDays) assert.equal(day.eligible_employees,day.with_regular_punches+day.without_regular_explained+day.without_regular_unexplained+day.unavailable);
  check('Coverage distinguishes holiday/weekend overlap, manual leave, regular evidence and missing working-day punches',true);
  // Simulate two operators using their original snapshots against real HTTP.
  const snapshot = { id: added.data.record.id, check_time: added.data.record.check_time, check_type: 'check_in', is_overtime: 0, notes: added.data.record.notes || '' };
  const changedPunch = await call('PUT','/api/attendance/'+snapshot.id,{expected_record:snapshot,notes:'Newer operator note',override_reason:'Synthetic first edit'});
  assert.equal(changedPunch.status,200,JSON.stringify(changedPunch.data));
  const stalePunch = await call('PUT','/api/attendance/'+snapshot.id,{expected_record:snapshot,notes:'Stale overwrite',override_reason:'Synthetic second edit'});
  assert.equal(stalePunch.status,409);
  assert.equal(stalePunch.data.code,'ATTENDANCE_RECORD_CONFLICT');
  const staleDelete = await call('DELETE','/api/attendance/'+snapshot.id,{expected_record:snapshot,override_reason:'Synthetic stale deletion'});
  assert.equal(staleDelete.status,409);
  const bulkConflict = await call('POST','/api/attendance/bulk-delete',{ids:[snapshot.id],expected_records:[snapshot],override_reason:'Synthetic stale bulk deletion'});
  assert.equal(bulkConflict.status,409);
  const recordState=await call('GET','/api/attendance?date='+evidenceDate+'&employee_id='+employeeId);
  assert.equal(recordState.data.records.find(row=>row.id===snapshot.id).notes,'Newer operator note');
  check('Stale punch edit, deletion and bulk deletion preserve newer record',true);
  const staleDay=await call('PUT','/api/attendance/day-status',{employee_id:employeeId,date:evidenceDate,status:'absent',expected_day_status:{status:null,note:null}});
  assert.equal(staleDay.status,409);
  assert.equal(staleDay.data.code,'DAY_STATUS_CONFLICT');
  const dayAfterConflict=await call('GET','/api/attendance/summary?date='+evidenceDate);
  assert.equal(dayAfterConflict.data.summary.find(row=>row.employee_id===employeeId).day_status_correction,'half_day');
  check('Stale day correction rejected without changing newer correction',true);
  const originalSettings=(await call('GET','/api/settings')).data.settings;
  const s1=await call('PUT','/api/settings',{company_name:'Synthetic updated company',expected_settings:{company_name:originalSettings.company_name}});
  assert.equal(s1.status,200);
  const s2=await call('PUT','/api/settings',{company_address:'Synthetic independent edit',expected_settings:{company_address:originalSettings.company_address}});
  assert.equal(s2.status,200);
  assert.equal(s2.data.settings.company_name,'Synthetic updated company');
  const staleSettings=await call('PUT','/api/settings',{company_name:'Stale name',company_address:'Must not partially save',expected_settings:{company_name:originalSettings.company_name,company_address:'Synthetic independent edit'}});
  assert.equal(staleSettings.status,409);
  assert.equal(staleSettings.data.code,'SETTINGS_CONFLICT');
  const finalSettings=(await call('GET','/api/settings')).data.settings;
  assert.equal(finalSettings.company_name,'Synthetic updated company');
  assert.equal(finalSettings.company_address,'Synthetic independent edit');
  check('Independent settings patches coexist; conflicting patch rejected atomically',true);
  check('Logout succeeds',(await call('POST','/api/auth/logout')).status===204);
  // Deliberate final fault on this disposable database only, never production.
  const database = require(join(repo, 'backend', 'src', 'config', 'database.js'));
  assert.equal(database.getDatabasePath(), join(root, 'ams.db'));
  const durableBeforeFault = readFileSync(database.getDatabasePath());
  const wrapper = database.getDb();
  let faultWrites = 0;
  wrapper._persist = () => { faultWrites++; throw new Error('Synthetic disk fault'); };
  assert.throws(() => wrapper.exec('CREATE TABLE acceptance_fault_test (id INTEGER)'), { code: 'AMS_DATABASE_UNAVAILABLE' });
  const unavailable = await call('GET','/api/health',undefined,false);
  const blockedApi = await call('GET','/api/employees',undefined,false);
  check('Persistence failure produces HTTP 503 on health and business API',unavailable.status===503 && blockedApi.status===503);
  assert.deepEqual(readFileSync(database.getDatabasePath()), durableBeforeFault);
  assert.equal(faultWrites,1);
  check('Failed commit is not automatically retried or written to durable database',true);
  console.log('CALENDAR ACCEPTANCE PASSED: '+passed+' checks; 25 punches, six original calendar API/XLSX rows plus monthly evidence and correction verification.');
 } catch (error) {
  console.error('\nFAILED isolated AMS HTTP acceptance:', error.stack || error.message);
  process.exitCode = 1;
} finally {
  if (runtime) {
    try {
      const connectionManager = require(join(repo, 'backend', 'src', 'services', 'device', 'connectionManager.js'));
      await connectionManager.shutdown();
    } catch (error) {
      console.warn('Mock connection cleanup:', error.message);
    }
    if (runtime.server?.listening) {
      await Promise.race([
        new Promise(resolve => runtime.io.close(resolve)),
        new Promise(resolve => setTimeout(resolve, 3000)),
      ]);
    }
  }
  if (runtime) {
    const database = require(join(repo, 'backend', 'src', 'config', 'database.js'));
    if (database.isDatabaseAvailable()) database.saveDatabase();
  }
  if (previousEnvironment) {
    for (const [key, value] of previousEnvironment) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  // This directory was created by this run; cleanup never touches an existing DB.
  if (root.startsWith(join(tmpdir(), 'ams-acceptance-isolated-')) &&
      root.slice(0, -1).includes(sep)) {
    rmSync(root, { recursive: true, force: true });
  }
}

// Standalone acceptance process only: do not linger on unrelated handles.
process.exit(process.exitCode || 0);
