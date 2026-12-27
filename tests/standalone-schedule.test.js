"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path"),net=require("node:net"),{execFileSync}=require("node:child_process"),{randomUUID}=require("node:crypto"),{DatabaseSync}=require("node:sqlite");
const {startLocalWorkspace,initializeRuntime}=require("../standalone");
const password="synthetic schedule workspace password",HOUR=3600000;
const settings={enabled:true,provider:"openai-compatible",model:"fixture-research",endpoint:"https://research.example.invalid/v1/chat/completions",allowHttpLoopback:false,credential:"environment",timeoutMs:5000,budget:{perDeployment:4,perPrincipal:4,maxInputTokens:24000,maxOutputTokens:256,maxDailyTokens:100000}};
async function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"pb-schedule-ui-"));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const checkoutDir=path.join(dir,"source"),runtimeDir=path.join(dir,"runtime");fs.mkdirSync(checkoutDir);
 const git=(...args)=>execFileSync("git",args,{cwd:checkoutDir,encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim();git("init","-q");git("config","user.name","Fixture");git("config","user.email","fixture@example.invalid");fs.writeFileSync(path.join(checkoutDir,"README.md"),"Synthetic source for scheduled research.\n");git("add",".");git("commit","-qm","fixture");
 const server=net.createServer();await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));const port=server.address().port;await new Promise(resolve=>server.close(resolve));
 const owner=initializeRuntime(runtimeDir),source={approvedSource:true,slug:"orchid-project",sourceRoot:checkoutDir,checkoutDir,expectedOrigin:null,ref:git("rev-parse","HEAD")};
 return {owner,config:{runtimeDir,origin:"http://127.0.0.1:"+port,source,vector:{mode:"disabled"}}};
}
function client(origin){
 let csrf="",cookie="";
 async function req(route,body=null,extra={}){
  const r=await fetch(origin+route,{method:body===null?"GET":"POST",headers:{...(cookie?{Cookie:cookie}:{}),...(body!==null?{"Content-Type":"application/json",Origin:origin,"X-AI-Brain-CSRF":csrf}:{}),...extra},redirect:"manual",...(body!==null?{body:JSON.stringify(body)}:{})});
  const set=r.headers.get("set-cookie");if(set)cookie=/Max-Age=0(?:;|$)/.test(set)?"":set.split(";")[0];
  const raw=await r.text(),data=r.headers.get("content-type")?.includes("application/json")?JSON.parse(raw):raw;if(data?.csrf&&r.ok)csrf=data.csrf;
  return {status:r.status,data};
 }
 return {req,clear(){csrf="";cookie="";}};
}
function fakeTimers(){
 let sequence=0;const pending=new Map();
 return {pending,options:{pollMs:1000,setTimer(fn){const token=++sequence;pending.set(token,fn);return token;},clearTimer(token){pending.delete(token);}},async fire(){const [token,fn]=pending.entries().next().value||[];assert(fn,"Expected one scheduled tick");pending.delete(token);return fn();}};
}
test("local schedule HTTP approval stays dormant by default; explicit operator worker runs one due linked job, pause and restart no replay",{skip:process.platform==="win32"},async t=>{
 const {owner,config}=await fixture(t),file=config.source.slug+"/README.md",timers=fakeTimers(),env={CHAT_AI_API_KEY:"synthetic-chat-key",RESEARCHER_AI_API_KEY:"synthetic-research-key"},calls=[];let time=Date.UTC(2026,11,27,0,0);
 const opts={schedulerClock:()=>new Date(time),schedulerTimers:timers.options,workloadEnv:env,workloadRequest:async(url,request)=>{
  calls.push({url,auth:request.headers.Authorization,model:JSON.parse(request.body).model});return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({text:"Scheduled synthetic note.",citations:[file]})}}]}));
 }};
 let workspace=await startLocalWorkspace(config,{...opts,schedulerEnabled:false});
 try{
  const c=client(config.origin),api="/local/researcher/";
  assert.equal(timers.pending.size,0);assert.equal((await c.req(api+"status",{})).status,401);
  assert.equal((await c.req("/auth/local/login",{accessKey:owner.accessKey})).status,200);
  assert.equal((await c.req(api+"schedule-approve",{approved:true,path:file,ref:config.source.ref,intervalMinutes:60,maxOccurrences:2})).status,401);
  assert.equal((await c.req("/auth/local/password/setup",{password})).status,200);assert.equal((await c.req("/auth/local/password/login",{password})).status,200);
  const page=await c.req("/researcher");assert.match(page.data,/Optional scheduled Researcher/);assert.match(page.data,/scheduleCostApproval/);
  let status=(await c.req(api+"status",{})).data;assert.equal(status.scheduling.worker.enabled,false);assert.deepEqual(status.scheduling.schedules,[]);
  const configured=await c.req("/local/settings/save",{role:"researcher",version:0,settings});assert.equal(configured.data.workloads.researcher.scheduleWorkerEnabled,false);
  const candidate={approved:true,path:file,ref:config.source.ref,intervalMinutes:60,maxOccurrences:2};
  for(const bad of [{...candidate,approved:false},{...candidate,path:"foreign/file"},{...candidate,ref:"a".repeat(40)},{...candidate,intervalMinutes:1}])assert.equal((await c.req(api+"schedule-approve",bad)).status,422);
  assert.equal((await c.req(api+"schedule-approve",candidate,{"X-AI-Brain-CSRF":"bad"})).status,401);
  const approved=await c.req(api+"schedule-approve",candidate);assert.equal(approved.status,201);assert.equal(approved.data.schedule.remainingOccurrences,2);
  assert.equal(calls.length,0);assert.equal(timers.pending.size,0);
  assert.equal((await c.req(api+"tick",{})).status,404);
  await workspace.close();workspace=await startLocalWorkspace(config,{...opts,schedulerEnabled:true});c.clear();
  assert.equal(timers.pending.size,1);assert.equal(calls.length,0);
  await timers.fire();assert.equal(calls.length,0);assert.equal(timers.pending.size,1);
  assert.equal((await c.req("/auth/local/password/login",{password})).status,200);
  status=(await c.req(api+"status",{})).data;assert.equal(status.scheduling.worker.enabled,true);assert.equal(status.scheduling.worker.lastTick,"idle");
  time+=HOUR;await timers.fire();assert.equal(calls.length,1);assert.equal(timers.pending.size,1);
  status=(await c.req(api+"status",{})).data;const completed=status.scheduling.runs[0];assert.equal(completed.state,"complete");assert.equal(status.jobs[0].occurrenceId,completed.id);
  assert.deepEqual(calls,[{url:settings.endpoint,auth:"Bearer "+env.RESEARCHER_AI_API_KEY,model:settings.model}]);
  assert.equal((await c.req(api+"note",{id:completed.jobId})).data.note.summary,"Scheduled synthetic note.");
  const savedStatus=(await c.req("/local/settings/get",{})).data;assert.equal(savedStatus.workloads.researcher.scheduleWorkerEnabled,true);
  assert.equal((await c.req(api+"schedule-pause",{id:approved.data.schedule.id,version:1})).data.schedule.state,"paused");
  const dashboard=(await c.req("/local/dashboard/status",{})).data;assert.equal(dashboard.researcher.worker.enabled,true);assert.equal(dashboard.researcher.worker.lastTick,"complete");assert.equal(dashboard.researcher.worker.lastCheckedAt,time);assert.equal(dashboard.researcher.jobs.complete,1);assert.equal(dashboard.researcher.schedules.paused,1);assert.equal(dashboard.researcher.occurrences.complete,1);assert.equal(calls.length,1);assert.equal(timers.pending.size,1);
  time+=HOUR;await timers.fire();assert.equal(calls.length,1);
  await workspace.close();assert.equal(timers.pending.size,0);
  workspace=await startLocalWorkspace(config,{...opts,schedulerEnabled:false});c.clear();assert.equal(timers.pending.size,0);assert.equal(calls.length,1);
  await c.req("/auth/local/password/login",{password});assert.equal((await c.req(api+"status",{})).data.scheduling.runs[0].state,"complete");
 }finally{await workspace.close();}
});
test("shutdown aborts and awaits active scheduled run before DB close; uncertain claim requires explicit recovery, no replay",{skip:process.platform==="win32"},async t=>{
 const {owner,config}=await fixture(t),file=config.source.slug+"/README.md",timers=fakeTimers();let time=Date.UTC(2026,11,27,0,0),calls=0,entered,release,signal;
 const opts={schedulerClock:()=>new Date(time),schedulerTimers:timers.options,workloadEnv:{RESEARCHER_AI_API_KEY:"synthetic-research-key"},workloadRequest:async(_url,request)=>{calls++;signal=request.signal;entered();return new Promise(resolve=>release=()=>resolve(new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({text:"Late shutdown note.",citations:[file]})}}]}))));}};
 let workspace=await startLocalWorkspace(config,{...opts,schedulerEnabled:true});
 try{
  const c=client(config.origin),api="/local/researcher/";
  await c.req("/auth/local/login",{accessKey:owner.accessKey});await c.req("/auth/local/password/setup",{password});await c.req("/auth/local/password/login",{password});
  await c.req("/local/settings/save",{role:"researcher",version:0,settings});
  const approved=(await c.req(api+"schedule-approve",{approved:true,path:file,ref:config.source.ref,intervalMinutes:60,maxOccurrences:2})).data.schedule;
  time+=HOUR;const started=new Promise(resolve=>entered=resolve),tick=timers.fire();await started;
  assert.equal((await c.req(api+"status",{})).data.scheduling.worker.state,"running");assert.equal(timers.pending.size,0);
  let closed=false;const stopping=workspace.close().then(()=>closed=true);await new Promise(resolve=>setImmediate(resolve));
  assert.equal(signal.aborted,true);assert.equal(closed,false);release();await tick;await stopping;assert.equal(closed,true);assert.equal(timers.pending.size,0);
  const db=new DatabaseSync(path.join(config.runtimeDir,"workspace.sqlite"));
  try{
   assert.equal(db.prepare("SELECT count(*) n FROM local_research_artifacts").get().n,0);assert.equal(db.prepare("SELECT state FROM local_research_schedule_runs").get().state,"cancelled");
   // Synthetic uncertain claim from a stopped previous worker.
   const row=db.prepare("SELECT * FROM local_research_schedules WHERE id=?").get(approved.id),runId=randomUUID(),jobId=randomUUID();
   db.prepare("INSERT INTO local_research_schedule_runs VALUES(?,?,?,'running',NULL,?,NULL,1,?,NULL)").run(runId,approved.id,row.next_due,randomUUID(),time);
   db.prepare("INSERT INTO local_research_jobs VALUES(?,?,?,?,?,?,?,?,?,?,NULL,NULL,NULL,NULL)").run(jobId,row.owner,row.slug,row.ref,row.path,row.evidence_hash,"queued","queued",time,time);
   db.prepare("INSERT INTO local_research_schedule_jobs VALUES(?,?,?)").run(runId,approved.id,jobId);
   db.prepare("UPDATE local_research_schedules SET remaining=remaining-1,next_due=next_due+interval_ms WHERE id=?").run(approved.id);
  }finally{db.close();}
  workspace=await startLocalWorkspace(config,{...opts,schedulerEnabled:true});c.clear();assert.equal(calls,1);
  await timers.fire();assert.equal(calls,1);
  assert.equal((await c.req("/auth/local/password/login",{password})).status,200);
  assert.equal((await c.req(api+"status",{})).data.scheduling.worker.lastTick,"recovery-required");
  assert.equal((await c.req(api+"schedule-recover",{previousWorkerStopped:false})).status,422);
  assert.equal((await c.req(api+"schedule-recover",{previousWorkerStopped:true})).data.recovered,1);
  assert.equal((await c.req(api+"status",{})).data.scheduling.schedules[0].state,"paused");
  time+=HOUR;await timers.fire();assert.equal(calls,1);
 }finally{await workspace.close();}
});
