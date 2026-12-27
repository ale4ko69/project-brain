"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),os=require("node:os"),net=require("node:net"),{execFileSync}=require("node:child_process"),{DatabaseSync}=require("node:sqlite");
const {startLocalWorkspace,initializeRuntime}=require("../standalone");
const password="synthetic researched workspace password",chatSecret="synthetic-chat-secret",researchSecret="synthetic-research-secret";
const settings=(overrides={})=>({enabled:true,provider:"openai-compatible",model:"fixture-research",endpoint:"https://research.example.invalid/v1/chat/completions",allowHttpLoopback:false,credential:"environment",timeoutMs:5000,budget:{perDeployment:4,perPrincipal:4,maxInputTokens:24000,maxOutputTokens:256,maxDailyTokens:100000},...overrides});
async function fixture(t){
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),"pb-researcher-ui-"));t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
 const checkoutDir=path.join(directory,"source"),runtimeDir=path.join(directory,"runtime");fs.mkdirSync(checkoutDir);
 const git=(...args)=>execFileSync("git",args,{cwd:checkoutDir,encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim();git("init","-q");git("config","user.name","Fixture");git("config","user.email","fixture@example.invalid");
 fs.writeFileSync(path.join(checkoutDir,"README.md"),"Orchid architecture coordinates approved workers.\n");fs.writeFileSync(path.join(checkoutDir,"worker.js"),"function orchidWorker(){return 'approved';}\n");git("add",".");git("commit","-qm","fixture");
 const server=net.createServer();await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));const port=server.address().port;await new Promise(resolve=>server.close(resolve));
 const owner=initializeRuntime(runtimeDir),source={approvedSource:true,slug:"orchid-project",sourceRoot:checkoutDir,checkoutDir,expectedOrigin:null,ref:git("rev-parse","HEAD")};
 return {owner,config:{runtimeDir,origin:"http://127.0.0.1:"+port,source,vector:{mode:"disabled"}}};
}
function client(origin){
 let csrf="",cookie="";
 async function req(route,body=null,extra={}){
  const response=await fetch(origin+route,{method:body===null?"GET":"POST",redirect:"manual",headers:{...(cookie?{Cookie:cookie}:{}),...(body!==null?{"Content-Type":"application/json",Origin:origin,"X-AI-Brain-CSRF":csrf}:{}),...extra},...(body!==null?{body:JSON.stringify(body)}:{})});
  const set=response.headers.get("set-cookie");if(set)cookie=/Max-Age=0(?:;|$)/.test(set)?"":set.split(";")[0];const raw=await response.text(),data=response.headers.get("content-type")?.includes("application/json")?JSON.parse(raw):raw;
  if(data?.csrf&&response.ok)csrf=data.csrf;
  return {status:response.status,data};
 }
 return {req,clear(){csrf="";cookie="";}};
}
test("real local Researcher page, exact file queue, explicit model run, cancel/failure and restart persistence",{skip:process.platform==="win32"},async t=>{
 const {owner,config}=await fixture(t),calls=[],file=config.source.slug+"/README.md",env={CHAT_AI_API_KEY:chatSecret,RESEARCHER_AI_API_KEY:researchSecret};
 let mode="success",release,entered;
 const response=(text="Grounded researched note.",citation=file)=>new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({text,citations:[citation]})}}],...(mode==="success"?{usage:{prompt_tokens:17,completion_tokens:0,prompt_tokens_details:{cached_tokens:0}}}:{})}));
 const options={workloadEnv:env,workloadRequest:async(url,opts)=>{
  calls.push({url,model:JSON.parse(opts.body).model,auth:opts.headers.Authorization});
  if(mode==="hold"){entered();return new Promise(resolve=>release=()=>resolve(response("Late cancelled report.")));}
  if(mode==="failed")return response("Bad report","foreign/README.md");return response();
 }};
 let workspace=await startLocalWorkspace(config,options);
 try{
  const c=client(config.origin),api="/local/researcher/";
  assert.equal((await c.req("/dashboard")).status,403);assert.equal((await c.req("/local/dashboard/status",{})).status,401);
  assert.equal((await c.req("/researcher")).status,403);assert.equal((await c.req(api+"status",{})).status,401);
  assert.equal((await c.req("/auth/local/login",{accessKey:owner.accessKey})).status,200);
  assert.equal((await c.req(api+"status",{})).status,401);assert.equal((await c.req("/local/dashboard/status",{})).status,401);
  assert.equal((await c.req("/auth/local/password/setup",{password})).status,200);
  assert.equal((await c.req("/auth/local/password/login",{password})).status,200);
  const dash=await c.req("/dashboard");assert.equal(dash.status,200);assert.match(dash.data,/dashboardCards/);assert.match(dash.data,/auth.css/);assert(!dash.data.includes("Demo guest"));assert.match((await c.req("/")).data,/localDashboardNav/);
  assert.equal((await c.req("/local-assets/dashboard.js")).status,200);
  assert.equal((await c.req("/local/dashboard/status",{},{Origin:"http://evil.invalid"})).status,403);
  assert.equal((await c.req("/local/dashboard/status",{},{"X-AI-Brain-CSRF":"bad"})).status,401);
  assert.equal((await c.req("/local/dashboard/status",{source:"foreign"})).status,400);
  const empty=(await c.req("/local/dashboard/status",{})).data;
  assert.equal(empty.index.files,2);assert.equal(empty.index.ftsPages,2);assert.equal(empty.index.state,"ready");assert.equal(empty.vectors.status,"disabled");assert.equal(empty.vectors.count,null);assert.equal(empty.workloads.chat.usage.ledgerAvailable,false);assert.equal(empty.workloads.chat.usage.attempts,null);assert.equal(empty.researcher.worker.state,"disabled");
  const unopened=new DatabaseSync(path.join(config.runtimeDir,"workspace.sqlite"));try{assert.equal(unopened.prepare("SELECT 1 FROM sqlite_master WHERE name='local_workload_ledger'").get(),undefined);}finally{unopened.close();}
  const page=await c.req("/researcher");assert.equal(page.status,200);assert.match(page.data,/Run may cost money/);assert.match(page.data,/researchApproveRun/);
  assert.match((await c.req("/")).data,/localResearcherNav/);assert.equal((await c.req("/local-assets/researcher.js")).status,200);
  assert.equal((await c.req(api+"status",{},{"X-AI-Brain-CSRF":"bad"})).status,401);
  assert.equal((await c.req(api+"status",{},{Origin:"http://evil.invalid"})).status,403);
  let status=(await c.req(api+"status",{})).data;assert.deepEqual(status.files,[file,config.source.slug+"/worker.js"]);assert.equal(status.capability.available,false);assert.equal(calls.length,0);
  assert.equal((await c.req("/local/settings/save",{role:"chat",version:0,settings:settings({model:"fixture-chat",endpoint:"https://chat.example.invalid/v1/chat/completions"})})).status,200);
  const saved=await c.req("/local/settings/save",{role:"researcher",version:0,settings:settings()});assert.equal(saved.status,200);assert.equal(saved.data.workloads.researcher.runtimeEnabled,true);assert.equal(saved.data.workloads.researcher.externallyVerified,false);
  status=(await c.req(api+"status",{})).data;assert.equal(status.capability.available,true);assert.equal(status.capability.remainingRequests,4);
  for(const bad of [{path:"foreign/file",ref:config.source.ref,approved:true},{path:config.source.slug+"/missing.js",ref:config.source.ref,approved:true},{path:file,ref:"a".repeat(40),approved:true},{path:file,ref:config.source.ref,approved:false}])assert.equal((await c.req(api+"enqueue",bad)).status,422);
  const sourceBefore=(await c.req("/source/read",{path:file,ref:config.source.ref})).data.text;
  const enqueue=()=>c.req(api+"enqueue",{path:file,ref:config.source.ref,approved:true});
  const first=await enqueue();assert.equal(first.status,201);assert.equal(first.data.job.state,"queued");assert.equal(calls.length,0);
  assert.equal((await c.req(api+"run",{id:first.data.job.id,approved:false})).status,422);assert.equal(calls.length,0);
  const done=await c.req(api+"run",{id:first.data.job.id,approved:true});assert.equal(done.status,200);assert.equal(done.data.job.state,"complete");
  assert.deepEqual(calls,[{url:"https://research.example.invalid/v1/chat/completions",model:"fixture-research",auth:"Bearer "+researchSecret}]);
  const note=await c.req(api+"note",{id:first.data.job.id});assert.equal(note.status,200);assert.deepEqual(note.data.note.citations,[file]);assert.equal(note.data.note.summary,"Grounded researched note.");assert(!JSON.stringify(note.data).includes(researchSecret));
  assert.equal((await c.req("/source/read",{path:file,ref:config.source.ref})).data.text,sourceBefore);
  mode="failed";const failed=(await enqueue()).data.job;
  assert.equal((await c.req(api+"run",{id:failed.id,approved:true})).data.job.state,"failed");assert.equal((await c.req(api+"note",{id:failed.id})).status,422);
  mode="hold";const second=(await enqueue()).data.job,started=new Promise(resolve=>entered=resolve);
  const running=c.req(api+"run",{id:second.id,approved:true});await started;
  const whileRunning=(await c.req(api+"status",{})).data.jobs.find(j=>j.id===second.id);assert.equal(whileRunning.stage,"analyzing");
  assert.equal((await c.req(api+"recover",{previousWorkerStopped:true})).status,422);
  assert.equal((await c.req(api+"cancel",{id:second.id})).data.job.state,"cancelled");release();
  assert.equal((await running).data.job.state,"cancelled");assert.equal((await c.req(api+"note",{id:second.id})).status,422);
  assert(calls.every(call=>call.auth==="Bearer "+researchSecret));
  const interrupted=(await enqueue()).data.job;
  // Dashboard uses the real persisted ledger and owner/ref-scoped aggregates;
  // one measured request with zero output is distinct from missing usage.
  const statsDb=new DatabaseSync(path.join(config.runtimeDir,"workspace.sqlite"));
  try{
   statsDb.prepare("INSERT INTO local_research_jobs SELECT 'foreign-job',owner,'foreign',ref,path,evidence_hash,state,stage,created_at,updated_at,NULL,reason,provider,model FROM local_research_jobs WHERE id=?").run(interrupted.id);
   statsDb.prepare("INSERT INTO local_research_jobs SELECT 'old-ref',owner,slug,?,path,evidence_hash,state,stage,created_at,updated_at,NULL,reason,provider,model FROM local_research_jobs WHERE id=?").run("a".repeat(40),interrupted.id);
   const before=statsDb.prepare("SELECT * FROM local_workload_ledger ORDER BY id").all();
   const d=(await c.req("/local/dashboard/status",{})).data;
   assert.equal(d.workloads.chat.usage.attempts,0);assert.equal(d.workloads.chat.usage.inputTokens,null);assert.equal(d.workloads.researcher.usage.attempts,3);assert.equal(d.workloads.researcher.usage.complete,1);assert.equal(d.workloads.researcher.usage.failed,2);assert.equal(d.workloads.researcher.usage.measuredRequests,1);assert.equal(d.workloads.researcher.usage.outputTokens,0);assert.equal(d.workloads.researcher.usage.inputTokens,17);assert.equal(d.workloads.researcher.usage.cachedInputTokens,0);assert.equal(d.researcher.jobs.queued,1);assert.equal(d.researcher.jobs.complete,1);assert.equal(d.researcher.jobs.failed,1);assert.equal(d.researcher.jobs.cancelled,1);
   const serialized=JSON.stringify(d);for(const forbidden of [chatSecret,researchSecret,config.runtimeDir,config.source.checkoutDir,"foreign-job","old-ref","fixture-research","research.example.invalid",file])assert(!serialized.includes(forbidden));
   assert.deepEqual(statsDb.prepare("SELECT * FROM local_workload_ledger ORDER BY id").all(),before);assert.equal(calls.length,3);
   statsDb.prepare("DELETE FROM local_research_jobs WHERE id IN ('foreign-job','old-ref')").run();
  }finally{statsDb.close();}
  const db=new DatabaseSync(path.join(config.runtimeDir,"workspace.sqlite"));
  try{assert.equal(db.prepare("SELECT count(*) n FROM local_research_artifacts").get().n,1);assert.equal(db.prepare("SELECT count(*) n FROM local_workload_ledger WHERE role='chat'").get().n,0);db.prepare("UPDATE local_research_jobs SET state='running',stage='analyzing',lease='stopped-fixture' WHERE id=?").run(interrupted.id);}finally{db.close();}
  await workspace.close();workspace=await startLocalWorkspace(config,options);c.clear();assert.equal(calls.length,3);
  assert.equal((await c.req("/auth/local/password/login",{password})).status,200);
  const reopened=(await c.req(api+"status",{})).data;assert.equal(reopened.jobs.find(j=>j.id===first.data.job.id).state,"complete");assert.equal((await c.req(api+"note",{id:first.data.job.id})).data.note.summary,"Grounded researched note.");
  assert.equal((await c.req(api+"recover",{previousWorkerStopped:false})).status,422);
  assert.equal((await c.req(api+"recover",{previousWorkerStopped:true})).data.recovered,1);
  assert.equal((await c.req(api+"status",{})).data.jobs.find(j=>j.id===interrupted.id).state,"interrupted");
  assert.equal(calls.length,3);assert.equal((await c.req("/source/read",{path:file,ref:config.source.ref})).data.text,sourceBefore);
 }finally{await workspace.close();}
});

test("dashboard DOM renders measured zeros, unknowns, and only explicit refreshes",async()=>{
 const vm=require("node:vm"),code=fs.readFileSync(path.join(__dirname,"../standalone/ui-dashboard.js"),"utf8"),elements=new Map(),calls=[];
 function node(){return {hidden:false,disabled:false,textContent:"",children:[],events:{},append(...children){this.children.push(...children);},replaceChildren(){this.children=[];},addEventListener(type,handler){this.events[type]=handler;}};}
 const document={createElement:node,getElementById(id){if(!elements.has(id))elements.set(id,node());return elements.get(id);}};
 const usage={ledgerAvailable:true,attempts:0,complete:0,failed:0,reserved:0,activeAllDays:0,measuredRequests:0,inputTokens:null,outputTokens:null,cachedMeasuredRequests:0,cachedInputTokens:null,reservationBoundRequests:0,reservedTokenBounds:null};
 const config={enabled:false,credentialConfigured:false,budget:null,usage};
 const snapshot={usageDayUtc:"2026-12-27",checkedAt:"2026-12-27T00:00:00.000Z",source:{slug:"orchid",kind:"git",ref:"a".repeat(40)},index:{files:2,ftsPages:2,graphNodes:2,graphEdges:0,graphSymbols:1,typedRelations:0,state:"ready",changes:{}},vectors:{count:null,mode:"disabled",status:"disabled"},workloads:{chat:config,researcher:{...config,usage:{...usage,measuredRequests:1,outputTokens:0}}},researcher:{worker:{state:"disabled",lastTick:null,lastCheckedAt:null},jobs:{queued:0},schedules:{active:0},occurrences:{skipped:0}},runtime:{uptimeSeconds:1,rssBytes:123}};
 let fail=false;const fetch=async(url,options)=>{calls.push({url,options});return {ok:!fail,json:async()=>url==="/auth/session"?{status:"authenticated",csrf:"A".repeat(43)}:snapshot};};
 vm.runInNewContext(code,{document,fetch,Date});await new Promise(resolve=>setImmediate(resolve));
 const chat=elements.get("dashboardChat"),researcher=elements.get("dashboardResearcher"),value=(host,label)=>host.children.find(row=>row.children[0].textContent===label).children[1].textContent;
 assert.equal(value(chat,"Attempts today"),"0");assert.equal(value(chat,"Reported output tokens"),"Not available");assert.equal(value(researcher,"Reported output tokens"),"0");
 assert.equal(elements.get("dashboardContent").hidden,false);assert.deepEqual(calls.map(c=>c.url),["/auth/session","/local/dashboard/status"]);
 await elements.get("dashboardRefresh").events.click();assert.equal(calls.length,3);assert.equal(calls.at(-1).options.body,"{}");assert.equal(calls.at(-1).options.headers["X-AI-Brain-CSRF"],"A".repeat(43));
 fail=true;await elements.get("dashboardRefresh").events.click();assert.equal(elements.get("dashboardContent").hidden,true);assert.match(elements.get("dashboardStatus").textContent,/Dashboard unavailable/);assert.equal(calls.length,4);
});
