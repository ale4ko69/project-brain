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
 const response=(text="Grounded researched note.",citation=file)=>new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({text,citations:[citation]})}}]}));
 const options={workloadEnv:env,workloadRequest:async(url,opts)=>{
  calls.push({url,model:JSON.parse(opts.body).model,auth:opts.headers.Authorization});
  if(mode==="hold"){entered();return new Promise(resolve=>release=()=>resolve(response("Late cancelled report.")));}
  if(mode==="failed")return response("Bad report","foreign/README.md");return response();
 }};
 let workspace=await startLocalWorkspace(config,options);
 try{
  const c=client(config.origin),api="/local/researcher/";
  assert.equal((await c.req("/researcher")).status,403);assert.equal((await c.req(api+"status",{})).status,401);
  assert.equal((await c.req("/auth/local/login",{accessKey:owner.accessKey})).status,200);
  assert.equal((await c.req(api+"status",{})).status,401);
  assert.equal((await c.req("/auth/local/password/setup",{password})).status,200);
  assert.equal((await c.req("/auth/local/password/login",{password})).status,200);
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
