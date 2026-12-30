import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import scrypt from "npm:scrypt-js@3.0.1";

const URL_VALUE = Deno.env.get("SUPABASE_URL") || "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
if (!URL_VALUE || !SERVICE_KEY) throw new Error("Supabase server credentials are unavailable.");
const db = createClient(URL_VALUE, SERVICE_KEY, { auth: { autoRefreshToken: false, persistSession: false } });
const COOKIE_NAME = Deno.env.get("AUTH_COOKIE_NAME") || "ams_session";
const SESSION_HOURS = Math.min(168, Math.max(1, Number(Deno.env.get("AUTH_SESSION_HOURS") || "12")));
const enc = new TextEncoder();

const DEFAULT_SETTINGS: Record<string,string> = {
 company_name:"MIH Group Pvt Ltd",company_address:"",company_phone:"",company_email:"",
 timezone:"Asia/Kathmandu",date_format:"YYYY-MM-DD",date_system:"AD",first_day_of_week:"0",
 shift_start:"10:00",shift_end:"18:00",grace_period_minutes:"0",late_threshold_minutes:"0",
 overtime_threshold_hours:"8",weekend_days:"0,6",working_hours_full_day:"7.5",working_hours_half_day:"3.75",
 enable_grace_period:"false",enable_overtime_tracking:"true",enable_split_shift_punching:"true",
 max_daily_punch_sessions:"0",half_day_cutoff_time:"13:00",half_day_start_time:"14:00",
 automatic_half_day_enabled:"true",half_day_lunch_allowance_minutes:"15",max_early_check_in_minutes:"30",
 min_check_in_interval_hours:"1",leave_types:"sick,casual,annual,maternity,paternity,unpaid,other",
 annual_leave_days_per_year:"20",sick_leave_days_per_year:"12",casual_leave_days_per_year:"5",
 carry_forward_leave:"false",max_consecutive_leave_days:"30",require_leave_approval:"true",
 sandwich_leave_enabled:"true",sandwich_holiday_max_days:"2",sandwich_include_weekends:"true",
 sandwich_include_holidays:"true",sandwich_detect_absences:"true",require_check_out:"true",
 auto_approve_overtime:"false",attendance_cutoff_days:"7",allow_future_attendance:"false",
 rounding_rule:"none",duplicate_punch_interval_minutes:"0",attendance_hours_mode:"every_valid_pair",
 formatted_standard_check_in:"10:00",formatted_standard_check_out:"18:00",standard_lunch_minutes:"30",
 formatted_correction_window_minutes:"10",double_press_window_minutes:"2",auto_sync_interval_minutes:"0",
 sync_interval_seconds:"300",default_device_model:"ZKTeco K40 Pro",connection_timeout_seconds:"8",
 device_retry_attempts:"2",email_notifications_enabled:"false",notify_on_invalid_punch:"true",
 notify_on_late_arrival:"false",notify_on_absent:"false",notify_on_leave_request:"true",
 notify_admin_on_device_offline:"false",attendance_rate_excellent:"90",attendance_rate_good:"75"
};
const GROUPS = [
 {id:"company",label:"Organization"},
 {id:"work_schedule",label:"Work Schedule"},
 {id:"attendance_rules",label:"Attendance Rules"},
 {id:"formatted_attendance",label:"Attendance Calculation"},
 {id:"leave",label:"Leave & Sandwich"},
 {id:"device",label:"Device Integration"},
 {id:"notification",label:"Notifications"},
 {id:"regional",label:"Regional"},
 {id:"rating",label:"Attendance Rating"}
];
function groupOf(k:string):string {
 if (["company_name","company_address","company_phone","company_email"].includes(k)) return "company";
 if (["shift_start","shift_end","grace_period_minutes","late_threshold_minutes","overtime_threshold_hours","weekend_days","working_hours_full_day","working_hours_half_day","enable_grace_period"].includes(k)) return "work_schedule";
 if (["require_check_out","auto_approve_overtime","attendance_cutoff_days","allow_future_attendance","rounding_rule","duplicate_punch_interval_minutes","enable_overtime_tracking","enable_split_shift_punching","max_daily_punch_sessions"].includes(k)) return "attendance_rules";
 if (k.startsWith("formatted_") || ["standard_lunch_minutes","attendance_hours_mode","double_press_window_minutes"].includes(k)) return "formatted_attendance";
 if (k.includes("leave") || k.includes("sandwich") || k.includes("holiday") || k.includes("weekends")) return "leave";
 if (k.includes("device") || k.includes("sync") || k.includes("connection") || k.includes("retry")) return "device";
 if (k.startsWith("notify_") || k.includes("notification") || k.startsWith("email_")) return "notification";
 if (["timezone","date_format","date_system","first_day_of_week"].includes(k)) return "regional";
 return "rating";
}
const META = Object.fromEntries(Object.keys(DEFAULT_SETTINGS).map((key)=>[key,{group:groupOf(key),label:key.replace(/_/g," "),type:"text"}]));
function b64e(bytes:Uint8Array):string { let s=""; for(const b of bytes)s+=String.fromCharCode(b); return btoa(s).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/g,""); }
function b64d(value:string):Uint8Array { const s=value.replace(/-/g,"+").replace(/_/g,"/"); const raw=atob(s+"=".repeat((4-s.length%4)%4)); return Uint8Array.from(raw,c=>c.charCodeAt(0)); }
function derive(password:string,salt:string,n=16384,r=8,p=1):Promise<Uint8Array> {
 return scrypt.scrypt(enc.encode(password),enc.encode(salt),n,r,p,64);
}
async function verifyPassword(password:string,stored:string):Promise<boolean> {
 const parts=String(stored||"").split("$");
 if(parts.length!==6||parts[0]!=="scrypt"||password.length>256){await derive(password.slice(0,256),"ams-auth-dummy-salt-v1");return false;}
 const n=Number(parts[1]),r=Number(parts[2]),p=Number(parts[3]);
 const expected=b64d(parts[5]);
 if(!Number.isInteger(n)||!Number.isInteger(r)||!Number.isInteger(p)||n<1024||n>32768||r<1||r>16||p<1||p>4||expected.length!==64){await derive(password.slice(0,256),"ams-auth-dummy-salt-v1");return false;}
 const actual=await derive(password,parts[4],n,r,p);
 let diff=0; for(let i=0;i<64;i++)diff|=expected[i]^actual[i]; return diff===0;
}
async function hashPassword(password:string):Promise<string> {
 if(password.length<8||password.length>256)throw err("Password must be between 8 and 256 characters.",400);
 const salt=b64e(crypto.getRandomValues(new Uint8Array(16)));
 return ["scrypt","16384","8","1",salt,b64e(await derive(password,salt))].join("$");
}
async function sha256(v:string):Promise<string> { const d=new Uint8Array(await crypto.subtle.digest("SHA-256",enc.encode(v))); return Array.from(d).map(x=>x.toString(16).padStart(2,"0")).join(""); }
function bytea(hex:string):string{return "\\x"+hex;}
function err(message:string,status=400,code?:string):Error & {status:number;code?:string} { const e=new Error(message) as Error & {status:number;code?:string}; e.status=status;e.code=code;return e; }
function json(status:number,payload:unknown,headers:HeadersInit={}):Response { const h=new Headers(headers);h.set("Content-Type","application/json; charset=utf-8");h.set("Cache-Control","no-store");h.set("X-Content-Type-Options","nosniff");return new Response(status===204?null:JSON.stringify(payload),{status,headers:h}); }
function cookies(header:string|null):Record<string,string>{const out:Record<string,string>={};for(const p of (header||"").split(";")){const i=p.indexOf("=");if(i>0){const k=p.slice(0,i).trim();try{out[k]=decodeURIComponent(p.slice(i+1).trim());}catch{out[k]=p.slice(i+1).trim();}}}return out;}
function cookie(token:string):string{return COOKIE_NAME+"="+encodeURIComponent(token)+"; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age="+String(SESSION_HOURS*3600);}
function clearCookie():string{return COOKIE_NAME+"=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0";}
function ip(req:Request):string{return (req.headers.get("cf-connecting-ip")||req.headers.get("x-forwarded-for")||"unknown").split(",")[0].trim().slice(0,128);}
function result<T>(r:{data:T|null,error:any}):T {if(r.error)throw err(r.error.message||"Database operation failed.",500,r.error.code);return r.data as T;}
function paging(url:URL,def=250,max=5000){const page=Math.max(1,Number(url.searchParams.get("page")||1)||1);const size=Math.min(max,Math.max(1,Number(url.searchParams.get("page_size")||url.searchParams.get("limit")||def)||def));return {page,size,from:(page-1)*size,to:page*size-1};}
function meta(page:number,size:number,total:number){return {page,page_size:size,total,total_pages:Math.ceil(total/size)};}
function dateBounds(date:string){if(!/^\d{4}-\d{2}-\d{2}$/.test(date))throw err("Invalid date.",400,"INVALID_DATE");const d=new Date(date+"T00:00:00+05:45");if(Number.isNaN(d.getTime()))throw err("Invalid date.",400,"INVALID_DATE");return {from:d.toISOString(),to:new Date(d.getTime()+86400000).toISOString()};}
function today():string{return new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kathmandu",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());}
function allowedOrigin(origin:string):boolean {
 return !origin || origin==="https://mih-ams-attendance.vercel.app" || origin==="https://mih-ams-attendance-preview.vercel.app" || origin==="https://mih-ams-attendance-preview-o7axhrth2.vercel.app" || origin.endsWith(".vercel.app") || origin==="http://localhost:5173";
}
const cors=(origin:string)=>({...(origin&&allowedOrigin(origin)?{"Access-Control-Allow-Origin":origin}:{}),"Access-Control-Allow-Credentials":"true","Access-Control-Allow-Methods":"GET,POST,PUT,PATCH,DELETE,OPTIONS","Access-Control-Allow-Headers":"authorization,apikey,content-type,x-client-info,x-requested-with","Vary":"Origin"});
async function session(req:Request){
 const token=cookies(req.headers.get("cookie"))[COOKIE_NAME];if(!token)return null;
 const hash=await sha256(token);
 const s=result(await db.from("auth_sessions").select("id,user_id,expires_at").eq("token_hash",hash).maybeSingle());
 if(!s)return null;
 if(Date.parse(s.expires_at)<=Date.now()){await db.from("auth_sessions").delete().eq("id",s.id);return null;}
 const u=result(await db.from("auth_users").select("id,username,is_active,must_change_password").eq("id",s.user_id).maybeSingle());
 if(!u||Number(u.is_active)!==1)return null;
 await db.from("auth_sessions").update({last_seen_at:new Date().toISOString()}).eq("id",s.id);
 return {token,sessionId:Number(s.id),expiresAt:s.expires_at,user:{id:Number(u.id),username:u.username,must_change_password:!!u.must_change_password}};
}
async function login(req:Request,body:any):Promise<Response>{
 const username=String(body?.username||"").trim().toLowerCase(),password=typeof body?.password==="string"?body.password:"";
 if(!username||!password||username.length>100||password.length>256)return json(400,{error:"Username and password are required."});
 const client=ip(req),now=Date.now();
 const attempt=result(await db.from("auth_login_attempts").select("*").eq("client_key",client).maybeSingle());
 const blocked=Number(attempt?.blocked_until||0);
 if(blocked>now){const seconds=Math.max(1,Math.ceil((blocked-now)/1000));return json(429,{error:"Too many failed sign-in attempts. Try again later.",code:"AUTH_RATE_LIMITED",retry_after_seconds:seconds},{"Retry-After":String(seconds)});}
 const user=result(await db.from("auth_users").select("*").eq("username",username).maybeSingle());
 const valid=!!user&&Number(user.is_active)===1&&await verifyPassword(password,user.password_hash);
 if(!valid){
  const started=Number(attempt?.started_at||0);
  const recent=!!attempt&&Number.isFinite(started)&&now-started<900000;
  const failures=recent?Number(attempt.failures||0)+1:1;
  await db.from("auth_login_attempts").upsert({client_key:client,failures,started_at:recent?started:now,blocked_until:failures>=5?now+900000:0,updated_at:new Date().toISOString()},{onConflict:"client_key"});
  return json(401,{error:"Invalid username or password.",code:"INVALID_CREDENTIALS"});
 }
 await db.from("auth_login_attempts").delete().eq("client_key",client);
 await db.from("auth_users").update({last_login_at:new Date().toISOString(),updated_at:new Date().toISOString()}).eq("id",user.id);
 const token=b64e(crypto.getRandomValues(new Uint8Array(32))),tokenHash=await sha256(token),expiry=new Date(now+SESSION_HOURS*3600000).toISOString();
 result(await db.from("auth_sessions").insert({user_id:user.id,token_hash:tokenHash,expires_at:expiry,last_seen_at:new Date().toISOString(),ip_address:client,user_agent:(req.headers.get("user-agent")||"").slice(0,500)}));
 return json(200,{user:{id:Number(user.id),username:user.username,must_change_password:!!user.must_change_password},session:{expires_at:expiry}},{"Set-Cookie":cookie(token)});
}
async function settings(){
 let rows=result(await db.from("system_settings").select("setting_key,setting_value"));
 if(!rows?.length){const seed=Object.entries(DEFAULT_SETTINGS).map(([setting_key,setting_value])=>({setting_key,setting_value}));result(await db.from("system_settings").upsert(seed,{onConflict:"setting_key"}));rows=seed;}
 const values={...DEFAULT_SETTINGS};for(const r of rows||[])values[r.setting_key]=r.setting_value;
 return {settings:values,meta:META,groups:GROUPS};
}
async function departmentMap(ids:number[]){const unique=Array.from(new Set(ids.filter(Boolean)));if(!unique.length)return new Map<number,any>();const rows=result(await db.from("departments").select("id,name,code").in("id",unique))||[];return new Map(rows.map((r:any)=>[Number(r.id),r]));}
async function employees(url:URL){
 const p=paging(url,100,5000);
 let base=db.from("employees").select("*").order("created_at",{ascending:false}).limit(5000);
 const allRows=result(await base)||[];
 const deptMap=await departmentMap(allRows.map((x:any)=>Number(x.department_id)));
 const enriched=allRows.map((e:any)=>({...e,department_name:deptMap.get(Number(e.department_id))?.name||null,full_name:(e.first_name+" "+e.last_name).trim()}));
 const total=enriched.length;
 const summary={
  total,
  active:enriched.filter((x:any)=>Number(x.is_active)===1).length,
  inactive:enriched.filter((x:any)=>Number(x.is_active)!==1).length,
  device_enrolled:enriched.filter((x:any)=>!!(x.device_enroll_id||x.device_id||x.device_display_name)).length
 };
 let filtered=enriched;
 const dept=url.searchParams.get("department_id");if(dept)filtered=filtered.filter((x:any)=>Number(x.department_id)===Number(dept));
 const active=url.searchParams.get("is_active");if(active!==null)filtered=filtered.filter((x:any)=>Number(x.is_active)===(active==="true"||active==="1"?1:0));
 const search=(url.searchParams.get("search")||"").trim().toLowerCase();
 if(search)filtered=filtered.filter((e:any)=>[e.employee_id,e.first_name,e.last_name,e.email,e.phone,e.department_name,e.designation].some((v:any)=>String(v||"").toLowerCase().includes(search)));
 const filteredTotal=filtered.length;
 const list=filtered.slice(p.from,p.to+1);
 return {employees:list,pagination:{...meta(p.page,p.size,filteredTotal),has_previous:p.page>1,has_next:p.page*p.size<filteredTotal},summary};
}
async function dayData(date:string,department?:string|null){
 const bounds=dateBounds(date);let eq=db.from("employees").select("*").eq("is_active",1).is("archived_at",null).order("last_name",{ascending:true});if(department)eq=eq.eq("department_id",Number(department));
 const staff=result(await eq)||[],ids=staff.map((x:any)=>Number(x.id));
 const [punchRes,statusRes,holidayRes,settingsRes]=await Promise.all([
  ids.length?db.from("attendance_records").select("*").in("employee_id",ids).gte("check_time",bounds.from).lt("check_time",bounds.to).order("check_time",{ascending:true}):Promise.resolve({data:[],error:null}),
  ids.length?db.from("attendance_day_status").select("*").in("employee_id",ids).eq("date",date):Promise.resolve({data:[],error:null}),
  db.from("holidays").select("*"),
  settings()
 ]);
 const punches=result(punchRes)||[],statuses=result(statusRes)||[],holidays=result(holidayRes)||[],settingsObj=settingsRes.settings;
 const week=String(settingsObj.weekend_days||"0,6").split(",").map(Number),dow=new Date(date+"T12:00:00+05:45").getUTCDay();
 const holiday=holidays.some((h:any)=>h.date===date||(Number(h.is_recurring)===1&&String(h.date).slice(5)===date.slice(5)));
 const byEmp=new Map<number,any[]>();for(const punch of punches){const id=Number(punch.employee_id);if(!byEmp.has(id))byEmp.set(id,[]);byEmp.get(id)!.push(punch);}
 const statusMap=new Map(statuses.map((s:any)=>[Number(s.employee_id),s]));
 const dmap=await departmentMap(staff.map((e:any)=>Number(e.department_id)));
 const summary=staff.map((e:any)=>{
  const recs=byEmp.get(Number(e.id))||[],ins=recs.filter((x:any)=>x.check_type==="check_in"&&!Number(x.is_overtime)),outs=recs.filter((x:any)=>x.check_type==="check_out"&&!Number(x.is_overtime));
  const first=ins[0]||recs[0]||null,last=outs[outs.length-1]||null,stored:any=statusMap.get(Number(e.id));
  const shift=String(e.shift_start||settingsObj.shift_start||"10:00"),parts=shift.split(":").map(Number),base=Number(parts[0]||0)*60+Number(parts[1]||0);
  const grace=Number(e.grace_period_minutes??settingsObj.late_threshold_minutes??0);let late=false;
  if(first?.check_time){const local=new Date(new Date(first.check_time).getTime()+345*60000);late=local.getUTCHours()*60+local.getUTCMinutes()>base+grace;}
  const hours=first&&last?Math.max(0,(Date.parse(last.check_time)-Date.parse(first.check_time))/3600000):0;
  return {employee_id:Number(e.id),emp_name:(e.first_name+" "+e.last_name).trim(),emp_code:e.employee_id,department_id:e.department_id,department_name:dmap.get(Number(e.department_id))?.name||null,designation:e.designation,first_check_in:first?.check_time||null,last_check_out:last?.check_time||null,working_hours:Number(hours.toFixed(2)),is_late:late,status:stored?.status||(recs.length?"present":"absent"),note:stored?.note||null,punches:recs};
 });
 return {date,summary,punches,employees:staff,is_weekend:week.includes(dow),is_holiday:holiday,settings:settingsObj};
}
async function attendanceRows(url:URL){
 const p=paging(url,250,5000);let q=db.from("attendance_records").select("*",{count:"exact"}).order("check_time",{ascending:false});
 const date=url.searchParams.get("date"),from=url.searchParams.get("from"),to=url.searchParams.get("to");
 if(date){const b=dateBounds(date);q=q.gte("check_time",b.from).lt("check_time",b.to);}else{if(from)q=q.gte("check_time",dateBounds(from).from);if(to)q=q.lt("check_time",dateBounds(to).to);}
 const employee=url.searchParams.get("employee_id"),dept=url.searchParams.get("department_id");if(employee)q=q.eq("employee_id",Number(employee));
 const [recordsResult,employeeRows]=await Promise.all([q.range(p.from,p.to),dept?db.from("employees").select("id").eq("department_id",Number(dept)):Promise.resolve({data:null,error:null})]);
 let rows=result(recordsResult)||[];if(dept){const employeeIds=(result(employeeRows)||[]).map((x:any)=>Number(x.id));rows=rows.filter((x:any)=>employeeIds.includes(Number(x.employee_id)));}
 const ids=Array.from(new Set(rows.map((x:any)=>Number(x.employee_id))));
 const emp=ids.length?result(await db.from("employees").select("id,employee_id,first_name,last_name,department_id").in("id",ids))||[]:[];
 const dm=await departmentMap(emp.map((x:any)=>Number(x.department_id))),em=new Map(emp.map((x:any)=>[Number(x.id),x]));
 const withNames=rows.map((r:any)=>{const e:any=em.get(Number(r.employee_id))||{};return {...r,emp_name:((e.first_name||"")+" "+(e.last_name||"")).trim(),emp_code:e.employee_id||"",department_id:e.department_id||null,department_name:dm.get(Number(e.department_id))?.name||null};});
 const total=Number(recordsResult.count||withNames.length);
 return {records:withNames,pagination:{...meta(p.page,p.size,total),has_previous:p.page>1,has_next:p.page*p.size<total},counts:{check_in:withNames.filter((r:any)=>r.check_type==="check_in").length,check_out:withNames.filter((r:any)=>r.check_type==="check_out").length}};
}
async function auditChange(actor:any,action:string,before:any,after:any,reason:string){
 const now=new Date().toISOString();
 const uid=crypto.randomUUID();
 const change={event_uid:uid,entity_type:"attendance_record",entity_key:String((after||before).id),employee_id:(after||before).employee_id,attendance_record_id:(after||before).id,action,reason,before_json:before||null,after_json:after||null,actor_user_id:actor.user.id,actor_username:actor.user.username,actor_session_id:actor.sessionId,created_at:now};
 result(await db.from("attendance_change_events").insert(change));
 if(action==="update"||action==="delete")result(await db.from("attendance_audit_log").insert({attendance_record_id:(after||before).id,employee_id:(after||before).employee_id,action,reason,before_json:before,after_json:after||null,actor_user_id:actor.user.id,actor_username:actor.user.username,actor_session_id:actor.sessionId,created_at:now}));
}
function csv(rows:any[]):Response{const cols=rows.length?Object.keys(rows[0]):[];const q=(v:any)=>'"'+String(v??"").replace(/"/g,'""')+'"';const data=[cols.map(q).join(","),...rows.map(r=>cols.map(c=>q(r[c])).join(","))].join("\r\n");return new Response(data,{status:200,headers:{"Content-Type":"text/csv; charset=utf-8","Content-Disposition":"attachment; filename=ams-export.csv","Cache-Control":"no-store"}});}

function clockMinutes(value:string|null|undefined):number|null {
 if(!value)return null;
 const match=String(value).match(/(?:T|\s)(\d{2}):(\d{2})/);
 if(!match)return null;
 return Number(match[1])*60+Number(match[2]);
}
function localClock(value:string|null|undefined):string|null {
 if(!value)return null;
 const date=new Date(value);
 if(Number.isNaN(date.getTime()))return null;
 const local=new Date(date.getTime()+345*60000);
 return String(local.getUTCHours()).padStart(2,"0")+":"+String(local.getUTCMinutes()).padStart(2,"0");
}
function minutesText(minutes:number|null|undefined):string {
 if(minutes===null||minutes===undefined||!Number.isFinite(Number(minutes)))return "—";
 const n=Math.trunc(Number(minutes)),sign=n<0?"-":"";
 return sign+Math.floor(Math.abs(n)/60)+"h "+String(Math.abs(n)%60).padStart(2,"0")+"m";
}
function addDateDays(date:string,amount:number):string {
 const value=new Date(date+"T12:00:00+05:45");
 value.setTime(value.getTime()+amount*86400000);
 return new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kathmandu",year:"numeric",month:"2-digit",day:"2-digit"}).format(value);
}
async function formattedAttendance(url:URL) {
 const from=url.searchParams.get("from")||today(),to=url.searchParams.get("to")||from;
 if(!/^\d{4}-\d{2}-\d{2}$/.test(from)||!/^\d{4}-\d{2}-\d{2}$/.test(to)||from>to)return json(400,{error:"A valid from/to date range is required."});
 const span=Math.round((new Date(to+"T12:00:00+05:45").getTime()-new Date(from+"T12:00:00+05:45").getTime())/86400000)+1;
 if(span>93)return json(400,{error:"Formatted attendance supports a maximum range of 93 days at a time."});
 const [punchRows,staffRows,statusRows,selectionRows,settingsResult]=await Promise.all([
  db.from("attendance_records").select("*").gte("check_time",dateBounds(from).from).lt("check_time",dateBounds(to).to).order("check_time",{ascending:true}).limit(30000),
  db.from("employees").select("*").eq("is_active",1).is("archived_at",null).limit(5000),
  db.from("attendance_day_status").select("*").gte("date",from).lte("date",to),
  db.from("attendance_slot_selections").select("*").gte("date",from).lte("date",to),
  settings()
 ]);
 const punches=result(punchRows)||[],staff=result(staffRows)||[],statuses=result(statusRows)||[],selections=result(selectionRows)||[],cfg=settingsResult.settings;
 const employeeIds=new Set(staff.map((e:any)=>Number(e.id)));
 const byDay=new Map<string,any[]>();
 for(const punch of punches){
  const eid=Number(punch.employee_id);
  if(!employeeIds.has(eid))continue;
  const key=eid+"|"+String(punch.check_time).slice(0,10),list=byDay.get(key)||[];
  list.push(punch);byDay.set(key,list);
 }
 const statusMap=new Map(statuses.map((x:any)=>[Number(x.employee_id)+"|"+x.date,x]));
 const selectionMap=new Map(selections.map((x:any)=>[Number(x.employee_id)+"|"+x.date,x]));
 const deptMap=await departmentMap(staff.map((e:any)=>Number(e.department_id)));
 const staffMap=new Map(staff.map((e:any)=>[Number(e.id),e]));
 const businessToday=localDateString(new Date());
 const rows:any[]=[];
 for(const [key,eventsRaw] of byDay.entries()){
  const [eidText,date]=key.split("|"),eid=Number(eidText),employee:any=staffMap.get(eid),events=[...eventsRaw].sort((a,b)=>String(a.check_time).localeCompare(String(b.check_time)));
  const manual:any=statusMap.get(key)||null,selection:any=selectionMap.get(key)||null;
  const shiftStart=String(employee.shift_start||cfg.shift_start||cfg.formatted_standard_check_in||"10:00");
  const shiftEnd=String(employee.shift_end||cfg.shift_end||cfg.formatted_standard_check_out||"18:00");
  const lunch=Math.max(0,Number(cfg.standard_lunch_minutes||30));
  const standardMinutes=Math.round((Number(employee.working_hours_full_day)||Number(cfg.working_hours_full_day)||7.5)*60);
  const halfMinutes=Math.round((Number(employee.working_hours_half_day)||Number(cfg.working_hours_half_day)||3.75)*60);
  const shiftIn=Number(shiftStart.slice(0,2))*60+Number(shiftStart.slice(3,5));
  const shiftOut=Number(shiftEnd.slice(0,2))*60+Number(shiftEnd.slice(3,5));
  const punchRecords=events.map((event:any,index:number)=>{
   const time=localClock(event.check_time)||"";
   return {id:Number(event.id),check_time:event.check_time,time,check_type:event.check_type,display_time:time,display_time_capped:false,source:event.source||"device",notes:event.notes||"",verification_type:event.verify_mode||event.verification_type||"Device",device_raw_state:event.raw_state??event.device_raw_state??null,ignored:false,sequence:index+1,label:time+" · "+(event.check_type==="check_in"?"IN":"OUT")};
  });
  const autoSlots:any={check_in:null,out1:null,in2:null,out2:null};
  for(const event of events){
   const type=event.check_type==="check_in"?"in":"out";
   const occupied=Object.values(autoSlots).filter((v:any)=>v&&Number(v.id)===Number(event.id)).length>0;
   if(occupied)continue;
   if(type==="in"){
    if(!autoSlots.check_in)autoSlots.check_in=event;
    else if(!autoSlots.in2)autoSlots.in2=event;
   } else {
    if(!autoSlots.out1)autoSlots.out1=event;
    else if(!autoSlots.out2)autoSlots.out2=event;
   }
  }
  const chosen:any={...autoSlots};
  if(selection){
   for(const slot of ["check_in","out1","in2","out2"]){
    const id=Number(selection[slot+"_record_id"]||-1);
    if(id!==-1){chosen[slot]=events.find((e:any)=>Number(e.id)===id)||null;}
   }
  }
  const firstIn=chosen.check_in||events.find((e:any)=>e.check_type==="check_in")||null;
  const out1=chosen.out1||events.find((e:any)=>e.check_type==="check_out"&&firstIn&&e.check_time>firstIn.check_time)||null;
  const in2=chosen.in2||events.find((e:any)=>e.check_type==="check_in"&&out1&&e.check_time>out1.check_time)||null;
  const out2=chosen.out2||events.find((e:any)=>e.check_type==="check_out"&&in2&&e.check_time>in2.check_time)||null;
  const slots={check_in:firstIn,out1,in2,out2};
  const regularPairs:any[]=[];
  let previousIn:any=null;
  for(const event of events){
   if(event.check_type==="check_in")previousIn=event;
   else if(event.check_type==="check_out"&&previousIn){
    const mins=Math.max(0,Math.round((Date.parse(event.check_time)-Date.parse(previousIn.check_time))/60000));
    if(mins>0)regularPairs.push({in_time:localClock(previousIn.check_time),out_time:localClock(event.check_time),duration_seconds:mins*60,credited_minutes:mins});
    previousIn=null;
   }
  }
  const workedMinutes=regularPairs.reduce((sum,x)=>sum+Number(x.credited_minutes||0),0);
  const firstInMinutes=firstIn?clockMinutes(firstIn.check_time):null;
  const lastOut=out2||out1, lastOutMinutes=lastOut?clockMinutes(lastOut.check_time):null;
  const lateMinutes=firstInMinutes===null?0:Math.max(0,firstInMinutes-shiftIn-Number(employee.grace_period_minutes??cfg.late_threshold_minutes??0));
  const earlyMinutes=lastOutMinutes===null?0:Math.max(0,shiftOut-lastOutMinutes);
  const matched=events.length>0&&events.length%2===0&&regularPairs.length>0;
  const status=manual?.status||null;
  const incomplete=!matched&&!status;
  const future=date>businessToday,todayRow=date===businessToday;
  const state=future?"upcoming":incomplete?(todayRow?"in_progress":"needs_fix"):"ok";
  const dayType=status==="half_day"?"half_day":(workedMinutes>0&&workedMinutes<halfMinutes?"half_day":"full_day");
  const counted=matched||!!status;
  const requiredMinutes=counted?(dayType==="half_day"?halfMinutes:standardMinutes):null;
  const differenceMinutes=counted?workedMinutes-requiredMinutes: null;
  const errors=incomplete?["Punch sequence is incomplete. Verify the missing IN/OUT punch before including this day in totals."]:[];
  const workday={
   state,counted,workedMinutes:counted?workedMinutes:null,requiredMinutes,
   differenceMinutes,lateMinutes:counted?lateMinutes:null,
   earlyMinutes:counted?earlyMinutes:null,excessAwayMinutes:counted?0:null,
   freeLunchMinutes:counted?lunch:0,dayType,errors,sessions:regularPairs,
   workedLabel:counted?minutesText(workedMinutes):null,
   requiredLabel:counted?minutesText(requiredMinutes):null,
   differenceLabel:counted?minutesText(differenceMinutes):null
  };
  const selectedSlots={check_in:firstIn?Number(firstIn.id):-1,out1:out1?Number(out1.id):-1,in2:in2?Number(in2.id):-1,out2:out2?Number(out2.id):-1};
  const attendanceMode=dayType==="half_day"?"half_day":"full_day";
  const record:any={
   employee_id:eid,emp_code:employee.employee_id,employee_name:(employee.first_name+" "+employee.last_name).trim(),
   department_name:deptMap.get(Number(employee.department_id))?.name||"",date,date_bs:date,
   day:new Intl.DateTimeFormat("en-US",{weekday:"long",timeZone:"Asia/Kathmandu"}).format(new Date(date+"T12:00:00+05:45")),
   shift_start:shiftStart,shift_end:shiftEnd,standard_lunch_minutes:lunch,
   check_in:firstIn?localClock(firstIn.check_time):null,out1:out1?localClock(out1.check_time):null,
   in2:in2?localClock(in2.check_time):null,out2:out2?localClock(out2.check_time):null,
   incomplete,attendance_fraction:counted?(dayType==="half_day"?0.5:1):0,attendance_mode:attendanceMode,
   day_status_correction:manual?.status||null,day_status_note:manual?.note||null,
   mapping_errors:[],selection_manual:!!selection,selection_values:selectedSlots,selected_slots:selectedSlots,
   auto_selected_slots:{check_in:autoSlots.check_in?.id||-1,out1:autoSlots.out1?.id||-1,in2:autoSlots.in2?.id||-1,out2:autoSlots.out2?.id||-1},
   punch_options:{in:punchRecords.filter((x:any)=>x.check_type==="check_in"),out:punchRecords.filter((x:any)=>x.check_type==="check_out")},
   punches:punchRecords,punch_count:punchRecords.length,overflow_punches:[],session_pairs:regularPairs,
   calculated_work_seconds:counted?workedMinutes*60:null,hours_mode:"basic_paired_punches",
   anomalies:errors.map((reason)=>({code:"sequence_validation",label:reason})),workday,
   d1:minutesText(-lateMinutes),d2:minutesText(0),d3:minutesText(-earlyMinutes),e:minutesText(0),
   working_hour_excl:counted?minutesText(workedMinutes):"—",
   working_hour_incl:counted?minutesText(workedMinutes+lunch):"—",
   total_diff:counted?minutesText(differenceMinutes):"—",
   _d1_min:-lateMinutes,_d2_min:0,_d3_min:-earlyMinutes,_e_min:0,
   _working_hour_excl_min:counted?workedMinutes:0,_working_hour_incl_min:counted?workedMinutes+lunch:0,
   _total_diff_min:counted?differenceMinutes:0,
   all_punches:punchRecords.map((x:any)=>({id:x.id,check_time:x.check_time,check_type:x.check_type,is_overtime:0,device_raw_state:x.device_raw_state,source:x.source,notes:x.notes})),
   exceptions:errors.map((reason)=>({timestamp:null,type:"validation",reason,employee_id:eid,emp_code:employee.employee_id,employee_name:employee.first_name+" "+employee.last_name,date})),
   needs_review:state==="needs_fix",in_progress:state==="in_progress",upcoming:state==="upcoming",
   selection_note:status|| (state==="needs_fix"?"Needs fix":state==="in_progress"?"In progress":state==="upcoming"?"Upcoming":"OK")
  };
  rows.push(record);
 }
 const sortBy=url.searchParams.get("sort_by")||"date",sortDir=url.searchParams.get("sort_dir")||"desc";
 rows.sort((a:any,b:any)=>sortBy==="employee"?String(a.employee_name).localeCompare(String(b.employee_name)):String(a.date).localeCompare(String(b.date)));
 if(sortDir!=="desc")rows.reverse();
 const complete=rows.filter((x:any)=>!x.incomplete);
 const totalRow={
  complete_records:complete.length,incomplete_records:rows.length-complete.length,
  attendance_fraction:complete.reduce((s:number,x:any)=>s+Number(x.attendance_fraction||0),0),
  working_hour_excl:minutesText(complete.reduce((s:number,x:any)=>s+Number(x._working_hour_excl_min||0),0)),
  working_hour_incl:minutesText(complete.reduce((s:number,x:any)=>s+Number(x._working_hour_incl_min||0),0)),
  total_diff:minutesText(complete.reduce((s:number,x:any)=>s+Number(x._total_diff_min||0),0)),
  _working_hour_excl_min:complete.reduce((s:number,x:any)=>s+Number(x._working_hour_excl_min||0),0),
  _working_hour_incl_min:complete.reduce((s:number,x:any)=>s+Number(x._working_hour_incl_min||0),0),
  _total_diff_min:complete.reduce((s:number,x:any)=>s+Number(x._total_diff_min||0),0)
 };
 return {records:rows,total_row:totalRow,exceptions:rows.flatMap((x:any)=>x.exceptions),settings:{standard_check_in:cfg.shift_start||"10:00",standard_check_out:cfg.shift_end||"18:00",standard_lunch_minutes:lunchDefault(cfg),correction_window_minutes:Number(cfg.formatted_correction_window_minutes||10)},summary:{total_records:rows.length,complete_records:complete.length,incomplete_records:rows.length-complete.length,needs_review_records:rows.filter((x:any)=>x.needs_review).length,in_progress_records:rows.filter((x:any)=>x.in_progress).length,upcoming_records:rows.filter((x:any)=>x.upcoming).length,half_days:rows.filter((x:any)=>x.attendance_mode==="half_day").length,manual_records:rows.filter((x:any)=>x.selection_manual).length,total_employees:new Set(rows.map((x:any)=>x.employee_id)).size,date_range:{from,to}}};
}
function lunchDefault(cfg:any):number{return Math.max(0,Number(cfg.standard_lunch_minutes||30));}


function plain(status:number,body:string,headers:HeadersInit={}):Response {
 const h=new Headers(headers);
 h.set("Content-Type","text/plain; charset=utf-8");
 h.set("Cache-Control","no-store");
 h.set("X-Content-Type-Options","nosniff");
 return new Response(body,{status,headers:h});
}
function admsSerial(url:URL):string {
 return String(url.searchParams.get("SN")||url.searchParams.get("sn")||"").trim().toUpperCase();
}
function admsLocalTimestamp(value:string):string|null {
 const raw=String(value||"").trim();
 if(!raw)return null;
 if(/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/.test(raw)){
  const iso=raw.replace(" ","T")+"+05:45";
  const date=new Date(iso);return Number.isNaN(date.getTime())?null:date.toISOString();
 }
 const date=new Date(raw);
 return Number.isNaN(date.getTime())?null:date.toISOString();
}
async function findAdmsDevice(serial:string) {
 if(!serial)return null;
 const device=result(await db.from("device_configs").select("*").eq("device_serial",serial).eq("is_active",1).maybeSingle());
 if(!device||Number(device.adms_enabled)!==1)return null;
 return device;
}
async function markAdmsSeen(device:any,patch:any={}) {
 const now=new Date().toISOString();
 const update={adms_last_seen_at:now,adms_last_error:null,updated_at:now,...patch};
 const response=await db.from("device_configs").update(update).eq("id",device.id);
 if(response.error)throw response.error;
}
async function matchAdmsEmployee(device:any,pin:string) {
 const numeric=Number(pin);
 if(Number.isSafeInteger(numeric)&&numeric>=0){
  const mapping=result(await db.from("device_user_mapping").select("employee_id").eq("device_id",Number(device.id)).eq("device_user_id",numeric).maybeSingle());
  if(mapping?.employee_id){
   const employee=result(await db.from("employees").select("id,employee_id,is_active").eq("id",mapping.employee_id).maybeSingle());
   if(employee&&Number(employee.is_active)===1)return employee;
  }
 }
 const byEnroll=result(await db.from("employees").select("id,employee_id,is_active").eq("device_enroll_id",pin).eq("is_active",1).limit(1).maybeSingle());
 return byEnroll||null;
}
async function ingestAdmsAttendance(device:any,serial:string,rawLine:string,requestIP:string) {
 const fields=rawLine.replace(/\r/g,"").split("\t");
 if(fields.length<3)return {status:"error",reason:"Malformed ATTLOG row."};
 const pin=String(fields[0]||"").trim().replace(/^PIN=/i,"").trim();
 const timestamp=String(fields[1]||"").trim();
 const stateRaw=String(fields[2]||"").trim();
 const verifyMode=String(fields[3]||"").trim()||null;
 const workcode=String(fields[4]||"").trim()||null;
 if(!pin||!timestamp||!stateRaw)return {status:"error",reason:"ATTLOG row is missing PIN, timestamp, or state."};
 const normalized=admsLocalTimestamp(timestamp);
 if(!normalized)return {status:"error",reason:"ATTLOG timestamp is invalid."};
 const checkType=stateRaw==="0"?"check_in":stateRaw==="1"?"check_out":null;
 const key=await sha256("K40-ADMS|"+serial+"|"+rawLine.trim());
 const existing=result(await db.from("raw_device_events").select("id,ingest_status,attendance_record_id,seen_count").eq("ingest_key",key).maybeSingle());
 if(existing){
  await db.from("raw_device_events").update({seen_count:Number(existing.seen_count||1)+1,last_seen_at:new Date().toISOString()}).eq("id",existing.id);
  return {status:"duplicate",attendance_record_id:existing.attendance_record_id||null};
 }
 const employee=checkType?await matchAdmsEmployee(device,pin):null;
 let ingestStatus=checkType?(employee?"pending":"unmatched"):"unknown_state";
 const rawEvent={
  ingest_key:key,device_id:Number(device.id),device_name:device.name,device_ip:requestIP||null,
  enroll_id:pin,device_record_id:workcode,raw_state:stateRaw,verify_mode:verifyMode,
  raw_check_time:timestamp,normalized_check_time:normalized,check_type:checkType,
  is_overtime:0,ingest_status:ingestStatus,employee_id:employee?Number(employee.id):null,
  raw_payload:JSON.stringify({serial,pin,timestamp,state:stateRaw,verify_mode:verifyMode,workcode,raw_line:rawLine})
 };
 const inserted=await db.from("raw_device_events").insert(rawEvent).select("id").single();
 if(inserted.error){
  if(inserted.error.code==="23505")return {status:"duplicate"};
  throw inserted.error;
 }
 const rawId=Number(inserted.data.id);
 if(!checkType||!employee)return {status:ingestStatus,raw_event_id:rawId};
 const attendance=await db.from("attendance_records").insert({
  employee_id:Number(employee.id),check_time:normalized,check_type:checkType,is_overtime:0,
  device_id:Number(device.id),device_ip:requestIP||null,device_model:device.model||"ZKTeco K40 Pro",
  device_serial:serial,device_sn:serial,ingest_key:key,source:"device",
  notes:"Received from K40 Pro ADMS push."
 }).select("id").single();
 if(attendance.error){
  if(attendance.error.code==="23505"){
   await db.from("raw_device_events").update({ingest_status:"duplicate"}).eq("id",rawId);
   return {status:"duplicate",raw_event_id:rawId};
  }
  await db.from("raw_device_events").update({ingest_status:"error",error_message:attendance.error.message}).eq("id",rawId);
  throw attendance.error;
 }
 await db.from("raw_device_events").update({ingest_status:"imported",attendance_record_id:Number(attendance.data.id)}).eq("id",rawId);
 return {status:"imported",raw_event_id:rawId,attendance_record_id:Number(attendance.data.id),employee_id:Number(employee.id)};
}
async function handleAdms(req:Request,path:string,url:URL):Promise<Response> {
 const parts=path.split("/").filter(Boolean);
 const endpoint=parts.slice(1).join("/");
 const serial=admsSerial(url);
 const device=await findAdmsDevice(serial);
 if(!device)return plain(403,"ERROR: DEVICE NOT REGISTERED\n");
 if(req.method==="GET"&&endpoint==="iclock/cdata"){
  await markAdmsSeen(device);
  if(url.searchParams.has("options")){
   const response=[
    "GET OPTION FROM: "+serial,
    "ErrorDelay=60",
    "Delay=30",
    "TransTimes=00:00;14:05",
    "TransInterval=1",
    "TransFlag=AttLog",
    "Realtime=1",
    "Encrypt=0",
    "TimeZone=+05:45",
    "Timeout=60",
    "SyncTime=600",
    "ServerVer=1.0",
    "ATTLOGStamp=1970-01-01T00:00:00",
    "OK"
   ].join("\n")+"\n";
   return plain(200,response);
  }
  return plain(200,"OK\n");
 }
 if(req.method==="GET"&&endpoint==="iclock/getrequest"){
  await markAdmsSeen(device);
  return plain(200,"OK\n");
 }
 if((req.method==="GET"||req.method==="POST")&&endpoint==="iclock/registry"){
  await markAdmsSeen(device);
  return plain(200,"OK\n");
 }
 if(req.method==="POST"&&endpoint==="iclock/cdata"){
  const table=String(url.searchParams.get("table")||"").trim().toUpperCase();
  const textBody=await req.text();
  if(textBody.length>2_000_000)return plain(413,"ERROR: PAYLOAD TOO LARGE\n");
  if(table!=="ATTLOG"){
   await markAdmsSeen(device);
   return plain(200,"OK\n");
  }
  const lines=textBody.split(/\r?\n/).map((line)=>line.trim()).filter(Boolean);
  if(lines.length>2000)return plain(413,"ERROR: TOO MANY RECORDS\n");
  let imported=0,duplicates=0,unmatched=0,unknown=0,errors=0,latest:string|null=null;
  const sourceIP=(req.headers.get("cf-connecting-ip")||req.headers.get("x-forwarded-for")||"").split(",")[0].trim().slice(0,128);
  for(const line of lines){
   try{
    const saved=await ingestAdmsAttendance(device,serial,line,sourceIP);
    if(saved.status==="imported")imported++;
    else if(saved.status==="duplicate")duplicates++;
    else if(saved.status==="unmatched")unmatched++;
    else if(saved.status==="unknown_state")unknown++;
    else errors++;
    const timestamp=line.split("\t")[1];
    const iso=timestamp?admsLocalTimestamp(timestamp):null;
    if(iso&&(!latest||iso>latest))latest=iso;
   }catch(error){
    errors++;
    console.error("[AMS ADMS] Attendance row could not be stored:",error instanceof Error?error.message:String(error));
   }
  }
  const oldCount=Number(device.adms_last_event_count||0);
  await markAdmsSeen(device,{
   adms_last_event_count:oldCount+lines.length,
   ...(latest?{adms_last_attendance_at:latest}:{})
  });
  console.info("[AMS ADMS] Device "+serial+" upload: "+JSON.stringify({received:lines.length,imported,duplicates,unmatched,unknown,errors}));
  // A successful HTTP acknowledgement is sent only after every accepted row
  // has been written or durably classified in raw_device_events.
  if(errors>0)return plain(500,"ERROR: RETRY\n");
  return plain(200,"OK\n");
 }
 if(req.method==="POST"&&endpoint==="iclock/devicecmd"){
  await markAdmsSeen(device);
  return plain(200,"OK\n");
 }
 return plain(404,"NOT FOUND\n");
}

async function business(req:Request,path:string,url:URL,actor:any):Promise<Response>{
 const method=req.method.toUpperCase(),parts=path.replace(/^\/api\/?/,"").split("/").filter(Boolean),root=parts[0]||"";
 const body=["POST","PUT","PATCH","DELETE"].includes(method)?await req.json().catch(()=>({})):({});
 if(root==="settings"&&method==="GET"&&parts.length===1)return json(200,await settings());
 if(root==="settings"&&method==="PUT"&&parts.length===1){
  const patch=body?.settings&&typeof body.settings==="object"?body.settings:body,rows=Object.entries(patch||{}).filter(([k,v])=>Object.hasOwn(DEFAULT_SETTINGS,k)&&v!==undefined).map(([setting_key,setting_value])=>({setting_key,setting_value:String(setting_value)}));
  if(rows.length)result(await db.from("system_settings").upsert(rows,{onConflict:"setting_key"}));return json(200,{message:"Settings updated",...(await settings())});
 }
 if(root==="settings"&&parts[1]==="smtp"&&method==="GET"){const all=await settings();return json(200,{settings:Object.fromEntries(Object.entries(all.settings).filter(([k])=>k.startsWith("smtp_")||k.startsWith("email_")||k.startsWith("notify_"))) });}
 if(root==="settings"&&parts[1]==="smtp"&&method==="PUT")return json(200,{message:"SMTP settings saved. SMTP secret delivery is not configured for this API yet.",settings:{}});
 if(root==="settings"&&parts[1]==="smtp"&&parts[2]==="test"&&method==="POST")return json(503,{error:"SMTP delivery is not configured for this deployment.",code:"SMTP_NOT_CONFIGURED"});

 if(root==="departments"&&method==="GET"){
  if(parts[1]){const row=result(await db.from("departments").select("*").eq("id",Number(parts[1])).maybeSingle());return row?json(200,{department:row}):json(404,{error:"Department not found."});}
  return json(200,{departments:result(await db.from("departments").select("*").order("name"))||[]});
 }
 if(root==="departments"&&method==="POST"){
  if(!body.name||!body.code)return json(400,{error:"Name and code are required."});
  const row=result(await db.from("departments").insert({name:String(body.name).trim(),code:String(body.code).trim(),description:body.description||null}).select("*").single());return json(201,{message:"Department created",department:row});
 }
 if(root==="departments"&&method==="PUT"&&parts[1]){
  const patch:any={updated_at:new Date().toISOString()};for(const k of ["name","code","description","is_active"])if(body[k]!==undefined)patch[k]=body[k];
  const row=result(await db.from("departments").update(patch).eq("id",Number(parts[1])).select("*").maybeSingle());return row?json(200,{message:"Department updated",department:row}):json(404,{error:"Department not found."});
 }
 if(root==="departments"&&method==="DELETE"&&parts[1]){
  await db.from("employees").update({department_id:null}).eq("department_id",Number(parts[1]));const r=await db.from("departments").delete().eq("id",Number(parts[1]));if(r.error)throw err(r.error.message,500);return json(200,{message:"Department deleted"});
 }

 if(root==="employees"&&method==="GET"){
  if(parts[1]){const row=result(await db.from("employees").select("*").eq("id",Number(parts[1])).maybeSingle());return row?json(200,{employee:row}):json(404,{error:"Employee not found."});}
  return json(200,await employees(url));
 }
 if(root==="employees"&&method==="POST"){
  if(!body.employee_id||!body.first_name||!body.last_name)return json(400,{error:"employee_id, first_name, and last_name are required."});
  const row=result(await db.from("employees").insert({employee_id:String(body.employee_id).trim(),first_name:String(body.first_name).trim(),last_name:String(body.last_name).trim(),email:body.email||null,phone:body.phone||null,department_id:body.department_id?Number(body.department_id):null,designation:body.designation||null,device_id:body.device_id||null,device_enroll_id:body.device_enroll_id||null,device_display_name:body.device_display_name||null,hire_date:body.hire_date||null,is_active:body.is_active===false?0:1,shift_start:body.shift_start||null,shift_end:body.shift_end||null,grace_period_minutes:body.grace_period_minutes??null,late_threshold_minutes:body.late_threshold_minutes??null,working_hours_full_day:body.working_hours_full_day??null,working_hours_half_day:body.working_hours_half_day??null}).select("*").single());return json(201,{message:"Employee created",employee:row});
 }
 if(root==="employees"&&method==="PUT"&&parts[1]){
  const patch:any={updated_at:new Date().toISOString()};for(const k of ["employee_id","first_name","last_name","email","phone","department_id","designation","device_id","device_enroll_id","device_display_name","hire_date","is_active","shift_start","shift_end","grace_period_minutes","late_threshold_minutes","working_hours_full_day","working_hours_half_day"])if(body[k]!==undefined)patch[k]=k==="department_id"&&body[k]!==null?Number(body[k]):body[k];
  if(patch.is_active!==undefined)patch.is_active=patch.is_active?1:0;
  const row=result(await db.from("employees").update(patch).eq("id",Number(parts[1])).select("*").maybeSingle());return row?json(200,{message:"AMS employee updated. No biometric device was changed.",employee:row,device_push:[]}):json(404,{error:"Employee not found."});
 }
 if(root==="employees"&&parts[1]&&parts[2]==="push-to-devices"&&method==="POST")return json(405,{error:"Push to biometric devices is disabled until identity-safe hardware writes are verified.",code:"DEVICE_USER_WRITES_DISABLED"});

 if(root==="devices"&&method==="GET"&&parts.length===1){
  const rows=result(await db.from("device_configs").select("*").order("created_at",{ascending:false}))||[];
  const now=Date.now();
  return json(200,{devices:rows.map((d:any)=>{
   const lastSeen=d.adms_last_seen_at?Date.parse(d.adms_last_seen_at):0;
   const online=Number(d.adms_enabled)===1&&!!d.device_serial&&!!lastSeen&&now-lastSeen<120000;
   return {...d,is_online:online,adms_online:online,connection_status:online?"connected":"waiting_for_device",
    connection_transport:"adms-push",
    sync_status:{status:online?"realtime":"inactive",lastSyncAt:d.adms_last_attendance_at||d.adms_last_seen_at||null,lastSyncCount:Number(d.adms_last_event_count||0)},
    operation_status:{active:false}};
  })});
 }
 if(root==="devices"&&method==="GET"&&parts[1]==="bridge"&&parts[2]==="status"){
  return json(200,{bridge:{required:false,connected:null,status:"not_required",transport:"adms-push",message:"The K40 sends attendance data directly to the hosted AMS API. No desktop Bridge is required when ADMS is enabled on the terminal."}});
 }
 if(root==="devices"&&method==="POST"&&parts[1]==="test-connection"&&parts.length===2){return json(200,{message:"The hosted API uses direct ADMS push. It cannot open a TCP session to a private 192.168.x.x address; check the K40 ADMS heartbeat instead.",result:{reachable:false,handshake:false,transport:"adms-push"}});}
 if(root==="devices"&&method==="POST"&&parts.length===1){
  const name=String(body.name||"").trim(),address=String(body.ip_address||"").trim(),serial=String(body.device_serial||"").trim().toUpperCase();
  if(!name||!address)return json(400,{error:"Device name and LAN IP address are required."});
  if(!serial)return json(400,{error:"Enter the K40 device serial number from System Info before enabling direct ADMS push."});
  if(serial.length>80||!/^[A-Z0-9._-]+$/.test(serial))return json(400,{error:"The device serial number contains unsupported characters."});
  const octets=address.split(".");if(octets.length!==4||!octets.every(x=>/^\d{1,3}$/.test(x)&&Number(x)>=0&&Number(x)<=255))return json(400,{error:"Invalid device IP address format."});
  const port=Number(body.port||4370);if(!Number.isInteger(port)||port<1||port>65535)return json(400,{error:"Invalid TCP/IP reference port."});
  const saved=await db.from("device_configs").insert({name,ip_address:address,port,model:body.model||"ZKTeco K40 Pro",location:body.location||null,device_serial:serial,adms_enabled:1,connection_mode:"adms",is_active:1,auto_sync_enabled:0}).select("*").single();
  if(saved.error?.code==="23505")return json(409,{error:"That device serial number is already registered in AMS.",code:"DEVICE_SERIAL_EXISTS"});
  const row=result(saved);
  return json(201,{message:"Device registered for direct K40 ADMS push. No desktop Bridge is required.",device:{...row,is_online:false,adms_online:false,connection_status:"waiting_for_device",connection_transport:"adms-push",operation_status:{active:false}}});
 }
 if(root==="devices"&&method==="PUT"&&parts.length===2&&parts[1]&&/^\d+$/.test(parts[1])){
  const patch:any={updated_at:new Date().toISOString()};
  for(const k of ["name","ip_address","port","model","location","is_active","auto_sync_enabled"])if(body[k]!==undefined)patch[k]=body[k];
  if(body.device_serial!==undefined){
   const serial=String(body.device_serial||"").trim().toUpperCase();
   if(!serial||serial.length>80||!/^[A-Z0-9._-]+$/.test(serial))return json(400,{error:"Enter a valid K40 device serial number."});
   patch.device_serial=serial;patch.adms_enabled=1;patch.connection_mode="adms";
  }
  if(patch.is_active!==undefined)patch.is_active=patch.is_active?1:0;
  if(patch.auto_sync_enabled!==undefined)patch.auto_sync_enabled=patch.auto_sync_enabled?1:0;
  const saved=await db.from("device_configs").update(patch).eq("id",Number(parts[1])).select("*").maybeSingle();
  if(saved.error?.code==="23505")return json(409,{error:"That device serial number is already registered in AMS.",code:"DEVICE_SERIAL_EXISTS"});
  const row=result(saved);
  return row?json(200,{message:"Device updated",device:row,lifecycle_warning:null}):json(404,{error:"Device not found."});
 }
 if(root==="devices"&&method==="DELETE"&&parts[1])return json(405,{error:"Deleting AMS devices and mappings is disabled. Deactivate the device instead.",code:"DEVICE_DELETION_REMOVED"});
 if(root==="devices"&&parts[1]&&/^\d+$/.test(parts[1])){
  const did=Number(parts[1]),device=result(await db.from("device_configs").select("*").eq("id",did).maybeSingle());if(!device)return json(404,{error:"Device not found."});
  const serial=String(device.device_serial||"");
  const seen=device.adms_last_seen_at?Date.parse(device.adms_last_seen_at):0;
  const admsOnline=Number(device.adms_enabled)===1&&!!serial&&!!seen&&Date.now()-seen<120000;
  const admsSetup={transport:"adms-push",server_address:"mih-ams-attendance.vercel.app",server_port:443,enable_domain_name:true,enable_proxy:false,endpoint:"/iclock",device_serial:serial,configured:!!serial&&Number(device.adms_enabled)===1};
  if(method==="GET"&&parts[2]==="adms-status")return json(200,{status:admsOnline?"connected":"waiting_for_device",connected:admsOnline,transport:"adms-push",device_serial:serial,last_seen_at:device.adms_last_seen_at||null,last_attendance_at:device.adms_last_attendance_at||null,received_events:Number(device.adms_last_event_count||0),setup:admsSetup});
  if(method==="GET"&&parts[2]==="adms-setup")return json(200,{setup:admsSetup});
  if(method==="POST"&&parts[2]==="connect")return json(200,{message:admsOnline?"K40 is connected through ADMS push.":"AMS is ready. Configure ADMS on the K40 and it will connect directly without an office PC.",connected:admsOnline,status:admsOnline?"connected":"waiting_for_device",transport:"adms-push",setup:admsSetup});
  if(method==="POST"&&parts[2]==="test-connection")return json(200,{message:admsOnline?"K40 ADMS push is active.":"No K40 ADMS heartbeat has arrived yet. Check the server settings on the terminal.",result:{reachable:admsOnline,handshake:admsOnline,transport:"adms-push",last_seen_at:device.adms_last_seen_at||null}});
  if(method==="GET"&&parts[2]==="status")return json(200,{status:{online:admsOnline,status:admsOnline?"connected":"waiting_for_device"},sync_status:{status:admsOnline?"realtime":"inactive",lastSyncAt:device.adms_last_attendance_at||null},operation_status:{active:false}});
  if(method==="GET"&&parts[2]==="sync-status")return json(200,{status:{status:admsOnline?"realtime":"inactive",lastSyncAt:device.adms_last_attendance_at||null,lastSyncCount:Number(device.adms_last_event_count||0)}});
  if(method==="POST"&&parts[2]==="auto-sync"){if(typeof body.enable!=="boolean")return json(400,{error:"Auto-sync enable must be true or false."});const r=result(await db.from("device_configs").update({auto_sync_enabled:body.enable?1:0,updated_at:new Date().toISOString()}).eq("id",did).select("*").single());return json(200,{message:body.enable?"Auto-sync enabled. Bridge sync is pending office connection.":"Auto-sync disabled",auto_sync_enabled:!!r.auto_sync_enabled,sync_starting:false});}
  if(method==="GET"&&parts[2]==="info")return json(200,{device:{...device,adms_online:admsOnline,connection_status:admsOnline?"connected":"waiting_for_device"},message:"Device metadata is available after the K40 reports through ADMS. The hosted server does not open TCP connections to private LAN addresses."});
  if(method==="GET"&&parts[2]==="reconciliation"){
   const [mappingRows,eventRows]=await Promise.all([
    db.from("device_user_mapping").select("id,device_user_id,device_user_name,employee_id,employees(id,employee_id,first_name,last_name)").eq("device_id",did),
    db.from("raw_device_events").select("enroll_id,ingest_status").eq("device_id",did).not("enroll_id","is",null).limit(5000)
   ]);
   const mappings=result(mappingRows)||[],events=result(eventRows)||[];
   const mapByPin=new Map(mappings.map((x:any)=>[String(x.device_user_id),x]));
   const counts=new Map<string,{events:number;unmatched:number}>();
   for(const event of events){const pin=String(event.enroll_id||"");if(!pin)continue;const item=counts.get(pin)||{events:0,unmatched:0};item.events++;if(event.ingest_status==="unmatched")item.unmatched++;counts.set(pin,item);}
   const pinSet=new Set([...counts.keys(),...mappings.map((x:any)=>String(x.device_user_id))]);
   const users=Array.from(pinSet).map((pin)=>{
    const mapping:any=mapByPin.get(pin),summary=counts.get(pin)||{events:0,unmatched:0},employee=mapping?.employees||null;
    const employeeName=employee?((employee.first_name||"")+" "+(employee.last_name||"")).trim():null;
    const mapped=!!mapping&&!!employee;
    return {
     device_user_id:Number(pin),uid:Number(pin),name:mapping?.device_user_name||employeeName||"K40 PIN "+pin,
     privilege_label:"ADMS attendance PIN",card_no:null,
     mapping_status:mapped?"mapped":"device_only",
     mapping:mapped?{id:Number(mapping.id),employee_id:Number(mapping.employee_id),employee_code:employee.employee_id,employee_name:employeeName,sync_status:mapping.sync_status||"pending"}:null,
     employee_id:mapping?.employee_id||null,employee_name,
     is_mapped:mapped,source:"adms-attendance-events",attendance_events:summary.events,unmatched_events:summary.unmatched
    };
   }).sort((a:any,b:any)=>a.device_user_id-b.device_user_id);
   const mappedCount=users.filter((x:any)=>x.mapping_status==="mapped").length;
   return json(200,{users,summary:{total:users.length,mapped:mappedCount,device_only:users.length-mappedCount,ams_only:0,name_mismatch:0,total_users:users.length,unmapped:users.length-mappedCount,source:"ADMS attendance PINs and AMS mappings",device_online:admsOnline},message:"The ADMS stream exposes attendance PINs rather than a guaranteed full biometric roster. PINs appear here after a K40 attendance upload and can be linked to AMS employees."});
  }
  if(method==="POST"&&parts[2]==="import-users")return json(405,{error:"ADMS does not expose the full biometric roster. Use PINs learned from attendance uploads and link them to AMS employees.",code:"DEVICE_ROSTER_READ_ONLY"});
  if(parts[2]==="users"&&parts[3]&&parts[4]==="link"&&method==="POST"){
   const employeeId=Number(body.employee_id),deviceUserId=Number(parts[3]);
   if(!Number.isSafeInteger(employeeId)||employeeId<=0||!Number.isSafeInteger(deviceUserId)||deviceUserId<0)return json(400,{error:"A valid employee and device user ID are required."});
   const employee=result(await db.from("employees").select("id,employee_id,is_active").eq("id",employeeId).maybeSingle());
   if(!employee)return json(404,{error:"Employee not found."});
   if(Number(employee.is_active)!==1)return json(409,{error:"Reactivate the employee before linking this device PIN."});
   const mapping=result(await db.from("device_user_mapping").upsert({device_id:did,employee_id:employeeId,device_user_id:deviceUserId,device_user_name:body.device_user_name||null,direction:Number(body.direction||0),sync_status:"pending",updated_at:new Date().toISOString()},{onConflict:"device_id,device_user_id"}).select("*").single());
   const pending=result(await db.from("raw_device_events").select("*").eq("device_id",did).eq("enroll_id",String(deviceUserId)).eq("ingest_status","unmatched").limit(5000))||[];
   let imported=0,duplicates=0,failed=0;
   for(const event of pending){
    if(!event.check_type||!event.normalized_check_time)continue;
    const saved=await db.from("attendance_records").insert({
     employee_id:employeeId,check_time:event.normalized_check_time,check_type:event.check_type,
     is_overtime:Number(event.is_overtime||0),device_id:did,device_ip:event.device_ip||null,
     device_model:device.model||"ZKTeco K40 Pro",device_serial:device.device_serial,device_sn:device.device_serial,
     ingest_key:event.ingest_key,source:"device",notes:"Previously unmatched K40 ADMS punch; imported after employee PIN was linked."
    }).select("id").single();
    if(saved.error?.code==="23505"){await db.from("raw_device_events").update({ingest_status:"duplicate"}).eq("id",event.id);duplicates++;continue;}
    if(saved.error){await db.from("raw_device_events").update({ingest_status:"error",error_message:saved.error.message}).eq("id",event.id);failed++;continue;}
    await db.from("raw_device_events").update({ingest_status:"imported",employee_id:employeeId,attendance_record_id:Number(saved.data.id),error_message:null}).eq("id",event.id);
    imported++;
   }
   return json(200,{message:"Employee linked to the K40 PIN in AMS. The terminal was not modified.",mapping,backfill:{matched_events:pending.length,imported,duplicates,failed}});
  }
  if(parts[2]==="users"&&parts[3]&&parts[4]==="link"&&method==="DELETE"){
   const r=await db.from("device_user_mapping").delete().eq("device_id",did).eq("device_user_id",Number(parts[3]));if(r.error)throw r.error;return json(200,{message:"Device-user mapping removed from AMS. The biometric terminal was not modified."});
  }
  if(parts[2]==="users"&&parts[3]&&parts[4]==="import"&&method==="POST"){
   const pin=Number(parts[3]),first=String(body.first_name||"").trim(),last=String(body.last_name||"").trim();
   if(!Number.isSafeInteger(pin)||pin<0||!first||!last)return json(400,{error:"A valid K40 PIN, first name, and last name are required."});
   let employeeCode=String(body.employee_id||"").trim();
   if(!employeeCode){
    const existing=result(await db.from("employees").select("employee_id").limit(5000))||[];
    const next=existing.reduce((maximum:number,row:any)=>{
     const match=String(row.employee_id||"").match(/^EMP-(\d+)$/i);
     return match?Math.max(maximum,Number(match[1])):maximum;
    },0)+1;
    employeeCode="EMP-"+String(next).padStart(4,"0");
   }
   if(employeeCode.length>80)return json(400,{error:"Employee ID is too long."});
   const created=await db.from("employees").insert({employee_id:employeeCode,first_name:first,last_name:last,email:body.email||null,phone:body.phone||null,department_id:body.department_id?Number(body.department_id):null,designation:body.designation||null,device_enroll_id:String(pin),device_display_name:"K40 PIN "+pin,is_active:1}).select("*").single();
   if(created.error?.code==="23505")return json(409,{error:"This employee ID already exists. Enter a different employee ID.",code:"EMPLOYEE_ID_EXISTS"});
   const employee=result(created);
   const mapping=result(await db.from("device_user_mapping").upsert({device_id:did,employee_id:Number(employee.id),device_user_id:pin,device_user_name:first+" "+last,direction:Number(body.direction||0),sync_status:"pending",updated_at:new Date().toISOString()},{onConflict:"device_id,device_user_id"}).select("*").single());
   const pending=result(await db.from("raw_device_events").select("*").eq("device_id",did).eq("enroll_id",String(pin)).eq("ingest_status","unmatched").limit(5000))||[];
   let imported=0,duplicates=0,failed=0;
   for(const event of pending){
    if(!event.check_type||!event.normalized_check_time)continue;
    const saved=await db.from("attendance_records").insert({employee_id:Number(employee.id),check_time:event.normalized_check_time,check_type:event.check_type,is_overtime:Number(event.is_overtime||0),device_id:did,device_ip:event.device_ip||null,device_model:device.model||"ZKTeco K40 Pro",device_serial:device.device_serial,device_sn:device.device_serial,ingest_key:event.ingest_key,source:"device",notes:"Previously unmatched K40 ADMS punch; imported after employee PIN was linked."}).select("id").single();
    if(saved.error?.code==="23505"){await db.from("raw_device_events").update({ingest_status:"duplicate"}).eq("id",event.id);duplicates++;continue;}
    if(saved.error){await db.from("raw_device_events").update({ingest_status:"error",error_message:saved.error.message}).eq("id",event.id);failed++;continue;}
    await db.from("raw_device_events").update({ingest_status:"imported",employee_id:Number(employee.id),attendance_record_id:Number(saved.data.id),error_message:null}).eq("id",event.id);imported++;
   }
   return json(201,{message:"K40 PIN imported as a new AMS employee. The physical K40 user was not modified.",employee,mapping,backfill:{matched_events:pending.length,imported,duplicates,failed}});
  }
  if(parts[2]==="users"&&method==="POST")return json(405,{error:"The hosted ADMS connection is attendance-push only. Create employees in AMS and link discovered PINs; physical K40 user writes are not exposed by this cloud API.",code:"DEVICE_ROSTER_READ_ONLY"});
  if(parts[2]==="users"&&parts[3]&&method==="PUT")return json(405,{error:"ADMS push does not support editing physical biometric users. Manage employee information and PIN mapping in AMS.",code:"DEVICE_ROSTER_READ_ONLY"});
  if(method==="POST"&&["disconnect","pull-logs","sync-to-db","data-transfer"].includes(parts[2]))return json(405,{error:"This K40 is configured for device-initiated ADMS push. Attendance uploads automatically; the hosted AMS server cannot pull logs from a private LAN address.",code:"DEVICE_ADMS_PUSH_ONLY"});
  if(method==="GET"&&parts[2]==="mappings"){const rows=result(await db.from("device_user_mapping").select("*,employees(employee_id,first_name,last_name)").eq("device_id",did).order("created_at",{ascending:false}))||[];return json(200,{mappings:rows});}
  if(method==="POST"&&parts[2]==="mappings"){const row=result(await db.from("device_user_mapping").insert({device_id:did,employee_id:Number(body.employee_id),device_user_id:Number(body.device_user_id),device_user_name:body.device_user_name||null,direction:Number(body.direction||0)}).select("*").single());return json(201,{message:"Device mapping created",mapping:row});}
  if(method==="GET"&&parts[2]==="unmapped-employees"){const links=result(await db.from("device_user_mapping").select("employee_id").eq("device_id",did))||[],linked=new Set(links.map((x:any)=>Number(x.employee_id)));const rows=result(await db.from("employees").select("*").eq("is_active",1))||[];return json(200,{employees:rows.filter((e:any)=>!linked.has(Number(e.id)))});}
  if(method==="GET"&&parts[2]==="device-users")return json(200,{users:[],message:"The ADMS attendance stream does not expose a guaranteed complete biometric roster. Use the reconciliation view to see PINs received with attendance punches."});
 }
 if(root==="device-mappings"&&method==="DELETE"&&parts[1]){const r=await db.from("device_user_mapping").delete().eq("id",Number(parts[1]));if(r.error)throw r.error;return json(200,{message:"Device mapping deleted"});}
 if(root==="devices"&&parts[1]&&parts[2]==="users"&&["POST","PUT","DELETE"].includes(method))return json(405,{error:"The hosted K40 ADMS integration is attendance-push only. Manage employee records and discovered PIN mappings in AMS; it does not write to the physical K40 roster.",code:"DEVICE_ROSTER_READ_ONLY"});

 if(root==="attendance"&&method==="GET"&&parts[1]==="stats"){const date=url.searchParams.get("date")||today(),day=await dayData(date,url.searchParams.get("department_id"));const present=day.summary.filter((x:any)=>["present","partial","half_day","official_duty","work_from_home","training","business_trip"].includes(x.status));const absent=day.summary.filter((x:any)=>["absent","leave"].includes(x.status));return json(200,{date,totalEmployees:day.summary.length,presentCount:present.length,absentCount:day.is_weekend||day.is_holiday?0:absent.length,lateCount:day.summary.filter((x:any)=>x.is_late).length,is_weekend:day.is_weekend,is_holiday:day.is_holiday});}
 if(root==="attendance"&&method==="GET"&&parts[1]==="summary"){const date=url.searchParams.get("date")||today(),day=await dayData(date,url.searchParams.get("department_id"));return json(200,{date,is_weekend:day.is_weekend,is_holiday:day.is_holiday,summary:day.summary});}
 if(root==="attendance"&&method==="GET"&&parts[1]==="day-status"){const date=url.searchParams.get("date"),from=url.searchParams.get("from"),to=url.searchParams.get("to");let q=db.from("attendance_day_status").select("*").order("date",{ascending:false});if(date)q=q.eq("date",date);else{if(from)q=q.gte("date",from);if(to)q=q.lte("date",to);}return json(200,{statuses:result(await q)||[]});}
 if(root==="attendance"&&method==="PUT"&&parts[1]==="day-status"){const eid=Number(body.employee_id),date=String(body.date||""),status=String(body.status||"");if(!eid||!/^\d{4}-\d{2}-\d{2}$/.test(date)||!["present","absent","half_day","official_duty","work_from_home","training","business_trip","leave"].includes(status))return json(400,{error:"Invalid attendance day-status payload."});const row=result(await db.from("attendance_day_status").upsert({employee_id:eid,date,status,note:body.note||null,updated_at:new Date().toISOString()},{onConflict:"employee_id,date"}).select("*").single());return json(200,{message:"Attendance day status saved",status:row});}
 if(root==="attendance"&&method==="GET"&&parts[1]==="history"&&parts[2]==="record"&&parts[3]){const rows=result(await db.from("attendance_change_events").select("*").eq("attendance_record_id",Number(parts[3])).order("created_at",{ascending:false}).limit(500))||[];return json(200,{events:rows,records:rows,pagination:meta(1,500,rows.length)});}
 if(root==="attendance"&&method==="GET"&&parts[1]==="history"&&parts[2]==="employee"&&parts[3]&&parts[4]){const rows=result(await db.from("attendance_change_events").select("*").eq("employee_id",Number(parts[3])).or("date_before.eq."+parts[4]+",date_after.eq."+parts[4]).order("created_at",{ascending:false}).limit(500))||[];return json(200,{events:rows,records:rows,pagination:meta(1,500,rows.length)});}
 if(root==="attendance"&&method==="GET"&&parts[1]==="punctuality-summary"){
  const from=url.searchParams.get("from"),to=url.searchParams.get("to"),department=url.searchParams.get("department_id");
  if(!from||!to||!/^\d{4}-\d{2}-\d{2}$/.test(from)||!/^\d{4}-\d{2}-\d{2}$/.test(to)||from>to)return json(400,{error:"A valid from/to date range is required."});
  const span=Math.round((new Date(to+"T12:00:00+05:45").getTime()-new Date(from+"T12:00:00+05:45").getTime())/86400000)+1;if(span>93)return json(400,{error:"Punctuality summary supports a maximum range of 93 days."});
  const agg=new Map<number,any>();
  for(let index=0;index<span;index++){
   const date=addDateDays(from,index),day=await dayData(date,department);
   if(day.is_weekend||day.is_holiday)continue;
   for(const row of day.summary){
    const checkIn=localClock(row.first_check_in),checkOut=localClock(row.last_check_out);
    const shiftStart=String(row.shift_start||day.settings.shift_start||"10:00"),shiftEnd=String(row.shift_end||day.settings.shift_end||"18:00");
    const actualIn=checkIn?Number(checkIn.slice(0,2))*60+Number(checkIn.slice(3,5)):null;
    const actualOut=checkOut?Number(checkOut.slice(0,2))*60+Number(checkOut.slice(3,5)):null;
    const expectedIn=Number(shiftStart.slice(0,2))*60+Number(shiftStart.slice(3,5)),expectedOut=Number(shiftEnd.slice(0,2))*60+Number(shiftEnd.slice(3,5));
    const grace=Number(row.grace_period_minutes??day.settings.late_threshold_minutes??0);
    const ci=actualIn===null?null:expectedIn-actualIn,co=actualOut===null?null:expectedOut-actualOut;
    let key="on_time";
    if(actualIn===null&&actualOut===null)key="no_check_in";
    else if(actualIn===null)key="no_check_in";
    else if(actualOut===null)key="no_check_out";
    else if(ci>grace&&co>grace)key="early_leaver";
    else if(ci>grace&&co< -grace)key="turtle";
    else if(ci< -grace&&co>grace)key="late_early_leave";
    else if(ci< -grace)key=co< -grace?"extended_day":"late";
    else if(co< -grace)key="extended_day";
    else if(ci>grace)key="early_bird";
    const current=agg.get(Number(row.employee_id))||{employee_id:Number(row.employee_id),emp_code:row.emp_code,emp_name:row.emp_name,department_name:row.department_name,days_tracked:0,counts:{},total_early_minutes:0,total_late_minutes:0,total_working_hours:0,sum_check_in_diff:0,check_in_days:0,sum_check_out_diff:0,check_out_days:0,statuses:{},shiftRef:shiftStart+" - "+shiftEnd+" · "+grace+"m tolerance"};
    current.days_tracked++;current.counts[key]=(current.counts[key]||0)+1;current.statuses[row.status]=(current.statuses[row.status]||0)+1;
    current.total_working_hours+=Number(row.working_hours||0);
    if(ci!==null){if(ci>0)current.total_early_minutes+=ci;if(ci<0)current.total_late_minutes+=Math.abs(ci);current.sum_check_in_diff+=ci;current.check_in_days++;}
    if(co!==null){current.sum_check_out_diff+=co;current.check_out_days++;}
    agg.set(Number(row.employee_id),current);
   }
  }
  const employeesList=Array.from(agg.values()).map((x:any)=>({...x,avg_check_in_diff:x.check_in_days?Math.round(x.sum_check_in_diff/x.check_in_days):null,avg_check_out_diff:x.check_out_days?Math.round(x.sum_check_out_diff/x.check_out_days):null,avg_working_hours:x.days_tracked?Math.round(x.total_working_hours/x.days_tracked*100)/100:0}));
  return json(200,{employees:employeesList,summary:employeesList});
 }
 if(root==="attendance"&&method==="GET"&&parts[1]==="formatted")return json(200,await formattedAttendance(url));
 if(root==="attendance"&&method==="PUT"&&parts[1]==="formatted"&&parts[2]==="selection"){const row=result(await db.from("attendance_slot_selections").upsert({employee_id:Number(body.employee_id),date:String(body.date),check_in_record_id:Number(body.check_in||-1),out1_record_id:Number(body.out1||-1),in2_record_id:Number(body.in2||-1),out2_record_id:Number(body.out2||-1),updated_at:new Date().toISOString()},{onConflict:"employee_id,date"}).select("*").single());return json(200,{message:"Attendance mapping saved",record:row});}
 if(root==="attendance"&&method==="POST"&&parts[1]==="sync")return json(405,{error:"This K40 uses ADMS push. Attendance uploads automatically from the terminal; hosted AMS cannot pull logs from its private LAN address.",code:"DEVICE_ADMS_PUSH_ONLY"});
 if(root==="attendance"&&method==="PUT"&&parts[1]==="day-correction")return json(501,{error:"Bulk day correction is not enabled in the hosted API yet.",code:"ATTENDANCE_DAY_CORRECTION_NOT_IMPLEMENTED"});
 if(root==="attendance"&&method==="GET"&&parts.length===1)return json(200,await attendanceRows(url));
 if(root==="attendance"&&method==="POST"&&parts.length===1){
  const eid=Number(body.employee_id),when=body.check_time,type=body.check_type||"check_in";if(!eid||!when||!["check_in","check_out"].includes(type))return json(400,{error:"A valid employee and punch time are required."});
  const row=result(await db.from("attendance_records").insert({employee_id:eid,check_time:new Date(when).toISOString(),check_type:type,is_overtime:body.is_overtime?1:0,source:body.source||"manual",notes:body.notes||null}).select("*").single());
  await auditChange(actor,"create",null,row,body.override_reason||"Manual attendance entry");return json(201,{message:"Attendance record created",record:row});
 }
 if(root==="attendance"&&parts[1]&&/^\d+$/.test(parts[1])&&method==="PUT"){
  const id=Number(parts[1]),before=result(await db.from("attendance_records").select("*").eq("id",id).maybeSingle());if(!before)return json(404,{error:"Attendance record not found."});
  if(body.expected_record&&JSON.stringify(body.expected_record)!==JSON.stringify(before))return json(409,{error:"This attendance record changed since it was loaded. Refresh and review the latest record.",code:"ATTENDANCE_RECORD_CHANGED"});
  const patch:any={};for(const k of ["check_time","check_type","notes","is_overtime"])if(body[k]!==undefined)patch[k]=k==="check_time"?new Date(body[k]).toISOString():k==="is_overtime"?(body[k]?1:0):body[k];
  if(!Object.keys(patch).length)return json(400,{error:"No attendance changes supplied."});
  const after=result(await db.from("attendance_records").update(patch).eq("id",id).select("*").single());await auditChange(actor,"update",before,after,body.override_reason||"Attendance correction");return json(200,{message:"Attendance record updated",record:after});
 }
 if(root==="attendance"&&parts[1]&&/^\d+$/.test(parts[1])&&method==="DELETE"){
  const id=Number(parts[1]),before=result(await db.from("attendance_records").select("*").eq("id",id).maybeSingle());if(!before)return json(404,{error:"Attendance record not found."});
  if(body.expected_record&&JSON.stringify(body.expected_record)!==JSON.stringify(before))return json(409,{error:"This attendance record changed since it was loaded. Refresh and review the latest record.",code:"ATTENDANCE_RECORD_CHANGED"});
  await auditChange(actor,"delete",before,null,body.override_reason||"Attendance deletion");const d=await db.from("attendance_records").delete().eq("id",id);if(d.error)throw d.error;return json(200,{message:"Attendance record deleted"});
 }
 if(root==="attendance"&&parts[1]==="bulk-delete"&&method==="POST"){const ids=(Array.isArray(body.ids)?body.ids:[]).map(Number).filter((x:number)=>Number.isInteger(x)&&x>0);if(!ids.length)return json(400,{error:"Select at least one attendance record."});const rows=result(await db.from("attendance_records").select("*").in("id",ids))||[];for(const r of rows)await auditChange(actor,"delete",r,null,body.override_reason||"Bulk attendance deletion");const d=await db.from("attendance_records").delete().in("id",ids);if(d.error)throw d.error;return json(200,{message:"Attendance records deleted",deleted:rows.length});}
 if(root==="attendance"&&parts[1]==="bulk-mark"&&method==="POST"){const ids=(Array.isArray(body.employee_ids)?body.employee_ids:[]).map(Number).filter((x:number)=>x>0),date=String(body.date||""),rows:any[]=[];if(!ids.length||!/^\d{4}-\d{2}-\d{2}$/.test(date))return json(400,{error:"Select employees and a valid date."});for(const id of ids){if(body.check_in_time)rows.push({employee_id:id,check_time:new Date(date+"T"+body.check_in_time+":00+05:45").toISOString(),check_type:"check_in",source:"manual",notes:body.notes||null});if(body.check_out_time)rows.push({employee_id:id,check_time:new Date(date+"T"+body.check_out_time+":00+05:45").toISOString(),check_type:"check_out",source:"manual",notes:body.notes||null});}if(!rows.length)return json(400,{error:"Provide at least a check-in or check-out time."});const created=result(await db.from("attendance_records").insert(rows).select("*"))||[];return json(201,{message:"Attendance marked",created:created.length,records:created});}

 if(root==="holidays"&&method==="GET"){let q=db.from("holidays").select("*").order("date",{ascending:true});const year=url.searchParams.get("year");if(year)q=q.gte("date",year+"-01-01").lte("date",year+"-12-31");return json(200,{holidays:result(await q)||[]});}
 if(root==="holidays"&&method==="POST"){if(!body.name||!body.date)return json(400,{error:"Name and date are required."});const row=result(await db.from("holidays").insert({name:String(body.name).trim(),date:body.date,description:body.description||null,is_recurring:body.is_recurring?1:0}).select("*").single());return json(201,{message:"Holiday created",holiday:row});}
 if(root==="holidays"&&method==="PUT"&&parts[1]){const patch:any={updated_at:new Date().toISOString()};for(const k of ["name","date","description","is_recurring"])if(body[k]!==undefined)patch[k]=k==="is_recurring"?(body[k]?1:0):body[k];const row=result(await db.from("holidays").update(patch).eq("id",Number(parts[1])).select("*").maybeSingle());return row?json(200,{message:"Holiday updated",holiday:row}):json(404,{error:"Holiday not found."});}
 if(root==="holidays"&&method==="DELETE"&&parts[1]){const r=await db.from("holidays").delete().eq("id",Number(parts[1]));if(r.error)throw r.error;return json(200,{message:"Holiday deleted"});}
 if(root==="leaves"&&method==="GET"){let q=db.from("leave_requests").select("*,employees(employee_id,first_name,last_name)").order("start_date",{ascending:false});if(url.searchParams.get("employee_id"))q=q.eq("employee_id",Number(url.searchParams.get("employee_id")));if(url.searchParams.get("status"))q=q.eq("status",url.searchParams.get("status"));if(url.searchParams.get("leave_type"))q=q.eq("leave_type",url.searchParams.get("leave_type"));return json(200,{leaves:result(await q)||[]});}
 if(root==="leaves"&&parts[1]==="sandwich-details"&&method==="GET")return json(200,{sandwich_enabled:true,max_block_days:2,employees:[]});

 if(root==="reports"&&parts[1]==="monthly-summary"&&method==="GET"){
  const month=url.searchParams.get("month")||today().slice(0,7);
  const from=url.searchParams.get("startDate")||url.searchParams.get("from")||month+"-01";
  const monthLast=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),0)).getUTCDate();
  const to=url.searchParams.get("endDate")||url.searchParams.get("to")||(url.searchParams.has("month")?month+"-"+String(monthLast).padStart(2,"0"):from);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(from)||!/^\d{4}-\d{2}-\d{2}$/.test(to)||from>to)return json(400,{error:"A valid monthly report date range is required."});
  const span=Math.round((new Date(to+"T12:00:00+05:45").getTime()-new Date(from+"T12:00:00+05:45").getTime())/86400000)+1;if(span>93)return json(413,{error:"Report ranges cannot exceed 93 days."});
  const emp=new Map<number,any>();let totalWorking=0,holidayCount=0;
  for(let index=0;index<span;index++){
   const date=addDateDays(from,index),day=await dayData(date,url.searchParams.get("department_id"));
   if(day.is_holiday){holidayCount++;continue;}if(day.is_weekend)continue;totalWorking++;
   for(const row of day.summary){
    const item=emp.get(Number(row.employee_id))||{employee_id:Number(row.employee_id),emp_code:row.emp_code,emp_name:row.emp_name,department_name:row.department_name,designation:row.designation||"",working_days:0,days_present:0,late_count:0,half_day_days:0,holiday_days:0,unpaid_leave_days:0,sandwich_unpaid_days:0,total_absent_days:0,late_hours:0,owed_hours:0,regular_hours:0,ot_hours:0,total_hours:0,total_check_ins:0,total_check_outs:0,review_days:0};
    item.working_days++;const status=String(row.status||"absent");
    if(["present","partial","half_day","official_duty","work_from_home","training","business_trip"].includes(status))item.days_present++;
    else if(status==="leave")item.unpaid_leave_days++;
    else item.total_absent_days++;
    if(status==="half_day")item.half_day_days++;
    if(row.is_late){item.late_count++;item.late_hours+=Math.max(0,(Number(day.settings.late_threshold_minutes||0))/60);}
    item.total_hours+=Number(row.working_hours||0);item.regular_hours+=Number(row.working_hours||0);
    item.total_check_ins+=row.first_check_in?1:0;item.total_check_outs+=row.last_check_out?1:0;
    emp.set(Number(row.employee_id),item);
   }
  }
  const items=Array.from(emp.values()).map((x:any)=>({...x,attendance_rate:x.working_days?Math.round((x.days_present+x.half_day_days*0.5)/x.working_days*100):0,late_hours:Number(x.late_hours.toFixed(2)),total_hours:Number(x.total_hours.toFixed(2)),regular_hours:Number(x.regular_hours.toFixed(2)),owed_hours:Number(Math.max(0,x.days_present*Number(7.5)-x.total_hours).toFixed(2))}));
  return json(200,{year:Number(from.slice(0,4)),month:Number(from.slice(5,7)),date_system:"AD",start_date:from,end_date:to,total_working_days:totalWorking,days_in_month:span,holiday_count:holidayCount,coverage:{complete:true},sandwich:{enabled:true,max_block_days:2,include_weekends:true,include_holidays:true,detect_absences:true},summary:items,review_details:[],raw_punch_log:[],totals:{employees:items.length,present_days:items.reduce((a:any,x:any)=>a+x.days_present,0),absent_days:items.reduce((a:any,x:any)=>a+x.total_absent_days,0)}});
 }
 if(root==="reports"&&method==="GET"&&parts[1]?.startsWith("export-"))return json(501,{error:"This export format is not enabled in the hosted API yet. Use the attendance screen to view and correct records; no data was changed.",code:"REPORT_EXPORT_NOT_IMPLEMENTED"});

 if(root==="device-data-transfer"&&parts[1]==="imports"&&method==="GET"){const rows=result(await db.from("device_transfer_imports").select("*").order("imported_at",{ascending:false}).limit(100))||[];return json(200,{imports:rows});}
 if(root==="device-data-transfer"&&["preview","import"].includes(parts[1])&&method==="POST")return json(501,{error:"Device package validation and import are not enabled in the hosted API. Device inventory and attendance data were not changed.",code:"DEVICE_TRANSFER_NOT_IMPLEMENTED"});
 if(root==="records-transfer"&&parts[1]==="imports"&&method==="GET"){const rows=result(await db.from("records_transfer_packages").select("*").order("created_at",{ascending:false}).limit(100))||[];return json(200,{imports:rows});}
 if(root==="records-transfer"&&parts[1]==="export"&&method==="POST"){const [records,staff,depts]=await Promise.all([db.from("attendance_records").select("*").order("check_time",{ascending:true}),db.from("employees").select("*"),db.from("departments").select("*")]);return json(200,{package:{version:1,exported_at:new Date().toISOString(),source:{name:"MIH Group AMS",installation_id:"cloud"},data:{employees:result(staff)||[],departments:result(depts)||[],attendance_records:result(records)||[]}}});}
 if(root==="records-transfer"&&parts[1]==="preview"&&method==="POST"){const candidate=body.package||body;const data=candidate.data||{};return json(200,{preview:{source_name:candidate.source?.name||"Unknown",records_total:Array.isArray(data.attendance_records)?data.attendance_records.length:0,employees_total:Array.isArray(data.employees)?data.employees.length:0,valid:Array.isArray(data.attendance_records),warnings:[]}});}
 if(root==="records-transfer"&&parts[1]==="trust"&&method==="POST"){const src=(body.package||body).source||body.source||{};if(!src.installation_id||!src.signing_public_key||!src.signing_fingerprint)return json(400,{error:"Source installation identity is incomplete."});const row=result(await db.from("records_transfer_trusted_sources").upsert({source_installation_id:src.installation_id,signing_public_key:src.signing_public_key,signing_fingerprint:src.signing_fingerprint,source_name:src.name||null,trust_status:"trusted"},{onConflict:"source_installation_id"}).select("*").single());return json(200,{message:"Source trusted",source:row});}
 if(root==="records-transfer"&&parts[1]==="import"&&method==="POST")return json(501,{error:"Signed records import execution is not enabled in the hosted API yet. No business records were changed.",code:"SIGNED_IMPORT_NOT_IMPLEMENTED"});
 return json(404,{error:"API route not found.",code:"AMS_ROUTE_NOT_FOUND",path});
}
Deno.serve(async (req:Request)=>{
 const origin=req.headers.get("origin")||"",h=cors(origin);
 if(origin&&!allowedOrigin(origin))return json(403,{error:"Request origin is not allowed.",code:"ORIGIN_NOT_ALLOWED"});
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers:h});
 const incoming=new URL(req.url),marker=incoming.pathname.indexOf("/ams-api");
 let path=marker>=0?incoming.pathname.slice(marker+"/ams-api".length):incoming.pathname;
 if(!path.startsWith("/api/"))path="/api"+(path.startsWith("/")?path:"/"+path);
 try{
  if(req.method==="GET"&&path==="/api/health"){const r=await db.from("device_configs").select("id").limit(1);if(r.error)throw r.error;return json(200,{success:true,status:"ok",database:"connected",device_transport:"adms-push",utcOffsetMinutes:345},h);}
  if(path.startsWith("/api/iclock/"))return await handleAdms(req,path,incoming);
  if(path==="/api/auth/login"&&req.method==="POST"){const response=await login(req,await req.json().catch(()=>({})));const headers=new Headers(response.headers);for(const [k,v] of Object.entries(h))headers.set(k,v);return new Response(response.body,{status:response.status,headers});}
  if(path==="/api/auth/login"&&req.method==="POST"){const response=await login(req,await req.json().catch(()=>({})));const headers=new Headers(response.headers);for(const [k,v] of Object.entries(h))headers.set(k,v);return new Response(response.body,{status:response.status,headers});}
  if(path==="/api/auth/me"&&req.method==="GET"){const s=await session(req);return s?json(200,{user:s.user,session:{expires_at:s.expiresAt}},h):json(401,{error:"Authentication required.",code:"AUTH_REQUIRED"},h);}
  if(path==="/api/auth/logout"&&req.method==="POST"){const s=await session(req);if(s)await db.from("auth_sessions").delete().eq("id",s.sessionId);return json(204,null,{"Set-Cookie":clearCookie(),...h});}
  if(path==="/api/auth/change-password"&&req.method==="POST"){const s=await session(req);if(!s)return json(401,{error:"Authentication required.",code:"AUTH_REQUIRED"},h);const b=await req.json().catch(()=>({}));const u=result(await db.from("auth_users").select("id,password_hash").eq("id",s.user.id).single());if(!await verifyPassword(String(b.currentPassword||""),u.password_hash))return json(403,{error:"Current password is incorrect.",code:"INVALID_CURRENT_PASSWORD"},h);const next=await hashPassword(String(b.newPassword||""));result(await db.from("auth_users").update({password_hash:next,must_change_password:false,updated_at:new Date().toISOString()}).eq("id",u.id));await db.from("auth_sessions").delete().eq("user_id",u.id);return json(200,{message:"Password updated successfully."},{"Set-Cookie":clearCookie(),...h});}
  const s=await session(req);if(!s)return json(401,{error:"Authentication required.",code:"AUTH_REQUIRED"},h);
  const response=await business(req,path,incoming,s);const headers=new Headers(response.headers);for(const [k,v] of Object.entries(h))headers.set(k,v);return new Response(response.body,{status:response.status,statusText:response.statusText,headers});
 }catch(error){
  const status=Number((error as any)?.status)||500,code=(error as any)?.code;console.error("[AMS API]",path,status,code||"",error instanceof Error?error.message:String(error));
  return json(status,{error:status>=500?"The attendance API could not complete this request.":(error instanceof Error?error.message:"Request failed."),...(code?{code}:{}),request_id:crypto.randomUUID()},h);
 }
});