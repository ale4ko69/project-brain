"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path"),{randomUUID}=require("node:crypto"),{execFileSync}=require("node:child_process");
const {DatabaseSync}=require("node:sqlite"),{loadApprovedGitSource}=require("../shared/approved-git-source"),{createKnowledge}=require("../runtime/knowledge"),{createLocalWorkloadSettings}=require("../shared/local-workload-settings"),{initializeLocalOwner,createLocalOwnerAuth,configureLocalOwnerEmail}=require("../shared/local-owner-auth"),{createScheduledResearcherRuntime}=require("../standalone/scheduled-researcher-runtime");
const skip=process.platform==="win32",origin="http://127.0.0.1:18080",password="synthetic scheduled research password",HOUR=3600000;
const settings={enabled:true,provider:"openai-compatible",model:"fixture-research",endpoint:"https://research.example.invalid/v1/chat/completions",allowHttpLoopback:false,credential:"environment",timeoutMs:5000,budget:{perDeployment:2,perPrincipal:2,maxInputTokens:24000,maxOutputTokens:256,maxDailyTokens:100000}};
const id=c=>c.split(";")[0].split("=")[1],credentials=s=>({sessionId:id(s.cookie),csrf:s.csrf,requestOrigin:origin});
async function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"pb-scheduled-runner-"));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const checkoutDir=path.join(dir,"source"),ownerDirectory=path.join(dir,"runtime");fs.mkdirSync(checkoutDir);fs.mkdirSync(ownerDirectory,{mode:0o700});
 const git=(...args)=>execFileSync("git",args,{cwd:checkoutDir,encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim();git("init","-q");git("config","user.name","Fixture");git("config","user.email","fixture@example.invalid");fs.writeFileSync(path.join(checkoutDir,"README.md"),"Synthetic research source architecture.\n");git("add",".");git("commit","-qm","fixture");
 const source={approvedSource:true,slug:"orchid-project",sourceRoot:checkoutDir,checkoutDir,expectedOrigin:null,ref:git("rev-parse","HEAD")},file=source.slug+"/README.md";
 const filename=path.join(ownerDirectory,"workspace.sqlite"),db=new DatabaseSync(filename);t.after(()=>db.close());
 const knowledge=createKnowledge(db,{vectorDisabled:true}),snapshot=await loadApprovedGitSource(source);await knowledge.index(source.slug,snapshot.files,source.ref);
 let time=Date.UTC(2026,11,27,0,0),allowed=true,requestImpl;
 const clock=()=>new Date(time),owner=initializeLocalOwner({directory:ownerDirectory}),auth=createLocalOwnerAuth({directory:ownerDirectory,origin,clock:()=>time});
 const boot=await auth.login({accessKey:owner.accessKey,requestOrigin:origin});await auth.setupPassword({...credentials(boot),password});
 const session=await auth.loginPassword({password,requestOrigin:origin}),input=credentials(session),identity=(await auth.resume({sessionId:input.sessionId})).identity;
 const env={CHAT_AI_API_KEY:"synthetic-chat-secret",RESEARCHER_AI_API_KEY:"synthetic-research-secret"},calls=[];
 const response=(text="Synthetic grounded researched note.",citation=file)=>new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({text,citations:[citation]})}}]}));
 const workloads=createLocalWorkloadSettings(db,{getAdminSubject:auth.getAdminSubject,env,request:async(url,opts)=>{
  const body=JSON.parse(opts.body),evidence=JSON.parse(body.messages[1].content).evidence;
  calls.push({url,authorization:opts.headers.Authorization,model:body.model,paths:evidence.map(e=>e.path)});
  return requestImpl?requestImpl(url,opts):response();
 }});
 workloads.configure(identity,{role:"chat",version:0,settings:{...settings,model:"chat-only",endpoint:"https://chat.example.invalid/v1/chat/completions"}});
 workloads.configure(identity,{role:"researcher",version:0,settings});
 const options={db,auth,ownerDirectory,knowledge,source,workloads,sourceAllowed:()=>allowed,exclusiveRuntime:true,clock};
 return {db,filename,ownerDirectory,source,file,owner,auth,input,identity,clock,options,workloads,env,calls,response,advance:ms=>time+=ms,allow:v=>allowed=v,requestImpl:fn=>requestImpl=fn,signin:async()=>credentials(await auth.loginPassword({password,requestOrigin:origin}))};
}
const approve=(x,runtime,overrides={})=>runtime.schedules.approve(x.input,{approved:true,path:x.file,ref:x.source.ref,intervalMinutes:60,maxOccurrences:2,...overrides});
test("actual scheduled runner uses exact Researcher model/key/ledger, atomic linked note and occurrence, no replay after restart",{skip},async t=>{
 const x=await fixture(t),disabled=createScheduledResearcherRuntime(x.options);
 assert.equal(disabled.researcher.executeScheduled,undefined);const schedule=approve(x,disabled);x.advance(HOUR);
 assert.equal((await disabled.schedules.tick()).status,"disabled");assert.equal(x.calls.length,0);
 const enabled=createScheduledResearcherRuntime({...x.options,workerEnabled:true});
 assert.equal(enabled.researcher.executeScheduled,undefined);
 const done=await enabled.schedules.tick();assert.equal(done.status,"complete");assert(done.jobId);
 assert.deepEqual(x.calls,[{url:settings.endpoint,authorization:"Bearer "+x.env.RESEARCHER_AI_API_KEY,model:settings.model,paths:[x.file]}]);
 const job=enabled.researcher.get(x.input,done.jobId);assert.equal(job.scheduleId,schedule.id);assert.equal(job.occurrenceId,done.runId);assert.equal(job.state,"complete");
 const note=enabled.researcher.artifact(x.input,done.jobId);assert.deepEqual(note.citations,[x.file]);assert.equal(note.summary,"Synthetic grounded researched note.");
 const run=enabled.schedules.list(x.input).runs[0];assert.equal(run.state,"complete");assert.equal(run.jobId,done.jobId);
 assert.equal(x.db.prepare("SELECT count(*) n FROM local_research_schedule_jobs").get().n,1);
 assert.equal(x.db.prepare("SELECT count(*) n FROM local_workload_ledger WHERE role='researcher' AND status='complete'").get().n,1);
 assert.equal(x.db.prepare("SELECT count(*) n FROM local_workload_ledger WHERE role='chat'").get().n,0);
 await assert.rejects(()=>enabled.researcher.run(x.input,{id:done.jobId,approved:true}));
 const db2=new DatabaseSync(x.filename);t.after(()=>db2.close());
 // Same locked-runtime database, new service objects emulate a restart.
 const restarted=createScheduledResearcherRuntime({...x.options,db:db2,workerEnabled:true});
 assert.equal((await restarted.schedules.tick()).status,"idle");assert.equal(x.calls.length,1);
 assert.equal(restarted.researcher.artifact(x.input,done.jobId).summary,note.summary);
 // Manual and scheduled jobs share the same independent Researcher cap.
 const manual=restarted.researcher.enqueue(x.input,{path:x.file,ref:x.source.ref,approved:true});
 assert.equal((await restarted.researcher.run(x.input,{id:manual.id,approved:true})).state,"complete");assert.equal(x.calls.length,2);
 x.advance(HOUR);assert.equal((await restarted.schedules.tick()).reason,"BUDGET_EXHAUSTED");assert.equal(x.calls.length,2);
 const newer=await x.signin(),after=restarted.schedules.list(newer);assert.equal(after.schedules[0].state,"exhausted");assert.equal(after.runs.length,2);
 assert.equal(x.db.prepare("SELECT count(*) n FROM local_research_artifacts").get().n,2);
});
test("pause or changed Researcher configuration in flight denies artifact, charges attempt and never repeats occurrence",{skip},async t=>{
 const x=await fixture(t),r=createScheduledResearcherRuntime({...x.options,workerEnabled:true});
 const schedule=approve(x,r);x.advance(HOUR);
 let entered,release;const start=new Promise(resolve=>entered=resolve);
 x.requestImpl(async()=>{entered();return new Promise(resolve=>release=()=>resolve(x.response("Late note.")));});
 const pending=r.schedules.tick();await start;assert.equal((await r.schedules.tick()).status,"busy");
 const current=r.researcher.list(x.input)[0];assert.equal(current.state,"running");
 r.schedules.pause(x.input,{id:schedule.id,version:1});release();
 const cancelled=await pending;assert.equal(cancelled.status,"cancelled");assert.equal(cancelled.jobId,current.id);
 assert.equal(r.researcher.get(x.input,current.id).state,"cancelled");assert.throws(()=>r.researcher.artifact(x.input,current.id));
 assert.equal(x.db.prepare("SELECT count(*) n FROM local_research_artifacts").get().n,0);
 assert.equal(x.db.prepare("SELECT count(*) n FROM local_workload_ledger WHERE role='researcher' AND status='failed'").get().n,1);
 assert.equal((await r.schedules.tick()).status,"idle");
 const newer=approve(x,r,{maxOccurrences:1});x.advance(HOUR);
 x.requestImpl(async()=>{x.workloads.configure(x.identity,{role:"researcher",version:1,settings:{...settings,model:"changed"}});return x.response("Revoked provider note.");});
 const changed=await r.schedules.tick();assert.equal(changed.status,"cancelled");
 const fresh=await x.signin();assert.equal(r.schedules.list(fresh).schedules.find(s=>s.id===newer.id).state,"blocked");assert.equal(x.db.prepare("SELECT count(*) n FROM local_research_artifacts").get().n,0);assert.equal(x.calls.length,2);
});
test("atomic scheduled occurrence commit failure rolls back job note and never retries paid attempt",{skip},async t=>{
 const x=await fixture(t),r=createScheduledResearcherRuntime({...x.options,workerEnabled:true});
 approve(x,r,{maxOccurrences:1});x.advance(HOUR);
 // Force a failure exactly between job/artifact insert and occurrence update.
 x.db.exec("CREATE TRIGGER fail_scheduled_complete BEFORE UPDATE ON local_research_schedule_runs WHEN NEW.state='complete' BEGIN SELECT RAISE(ABORT,'synthetic commit failure'); END");
 const result=await r.schedules.tick();assert.equal(result.status,"failed");assert.equal(x.calls.length,1);
 assert.equal(x.db.prepare("SELECT count(*) n FROM local_research_artifacts").get().n,0);
 const job=r.researcher.list(x.input)[0];assert.equal(job.state,"failed");assert.throws(()=>r.researcher.artifact(x.input,job.id));
 assert.equal(x.db.prepare("SELECT count(*) n FROM local_workload_ledger WHERE role='researcher' AND status='complete'").get().n,1);
 assert.equal(r.schedules.list(x.input).runs[0].jobId,job.id);assert.equal((await r.schedules.tick()).status,"idle");assert.equal(x.calls.length,1);
});
test("uncertain prior claim/linked queued or running job cannot be manually replayed; explicit recovery interrupts both",{skip},async t=>{
 const x=await fixture(t),r=createScheduledResearcherRuntime({...x.options,workerEnabled:true}),schedule=approve(x,r);x.advance(HOUR);
 const runId=randomUUID(),jobId=randomUUID(),row=x.db.prepare("SELECT * FROM local_research_schedules WHERE id=?").get(schedule.id),time=x.clock().getTime();
 // Simulate crash after claim and job linkage but before provider/job commit.
 x.db.prepare("INSERT INTO local_research_schedule_runs VALUES(?,?,?,'running',NULL,?,NULL,1,?,NULL)").run(runId,schedule.id,schedule.nextDueAt,randomUUID(),time);
 x.db.prepare("UPDATE local_research_schedules SET remaining=remaining-1,next_due=next_due+interval_ms WHERE id=?").run(schedule.id);
 x.db.prepare("INSERT INTO local_research_jobs VALUES(?,?,?,?,?,?,?,?,?,?,NULL,NULL,NULL,NULL)").run(jobId,x.owner.subject,x.source.slug,x.source.ref,x.file,row.evidence_hash,"queued","queued",time,time);
 x.db.prepare("INSERT INTO local_research_schedule_jobs VALUES(?,?,?)").run(runId,schedule.id,jobId);
 const reopened=createScheduledResearcherRuntime({...x.options,workerEnabled:true});
 assert.equal((await reopened.schedules.tick()).status,"recovery-required");await assert.rejects(()=>reopened.researcher.run(x.input,{id:jobId,approved:true}));
 assert.equal(reopened.researcher.recoverInterrupted(x.input,{previousWorkerStopped:true}),0);
 assert.throws(()=>reopened.schedules.recoverInterrupted(x.input));assert.equal(reopened.schedules.recoverInterrupted(x.input,{previousWorkerStopped:true}),1);
 assert.equal(reopened.researcher.get(x.input,jobId).state,"interrupted");const list=reopened.schedules.list(x.input);assert.equal(list.runs[0].state,"interrupted");assert.equal(list.runs[0].jobId,jobId);assert.equal(list.schedules[0].state,"paused");
 assert.equal((await reopened.schedules.tick()).status,"idle");assert.equal(x.calls.length,0);
});

test("owner generation changed during actual scheduled provider call blocks publication and subsequent dispatch",{skip},async t=>{
 const x=await fixture(t),r=createScheduledResearcherRuntime({...x.options,workerEnabled:true}),schedule=approve(x,r);x.advance(HOUR);
 x.requestImpl(async()=>{configureLocalOwnerEmail({directory:x.ownerDirectory,email:"owner@example.invalid"});return x.response("Stale owner note.");});
 assert.equal((await r.schedules.tick()).status,"cancelled");const fresh=await x.signin(),list=r.schedules.list(fresh);
 assert.equal(list.schedules.find(s=>s.id===schedule.id).reason,"OWNER_CHANGED");assert.equal(x.db.prepare("SELECT count(*) n FROM local_research_artifacts").get().n,0);assert.equal(x.calls.length,1);
 x.advance(HOUR);assert.equal((await r.schedules.tick()).status,"idle");assert.equal(x.calls.length,1);
});

test("one current candidate manual lease defers the primary scheduler without consuming its occurrence",{skip},async t=>{
 const x=await fixture(t),r=createScheduledResearcherRuntime({...x.options,workerEnabled:true}),schedule=approve(x,r);x.advance(HOUR);
 const candidate={slug:"candidate",ref:"a".repeat(40),sourceId:randomUUID(),version:1};
 await x.options.knowledge.index(candidate.slug,[{relativePath:"README.md",content:"Synthetic candidate file",hash:"b".repeat(64)}],candidate.ref);
 const authority={authorize:()=>candidate,issueMachineBinding:()=>({...candidate,sourceProof:"c".repeat(64)})};
 const selected=r.researcher.forSource(x.input,candidate,authority),file=candidate.slug+"/README.md",job=selected.enqueue(x.input,{path:file,ref:candidate.ref,approved:true});
 let entered,release;const started=new Promise(resolve=>entered=resolve);x.requestImpl(async()=>{entered();await new Promise(resolve=>release=resolve);return x.response("Candidate grounded note.",file);});
 const pending=selected.run(x.input,{id:job.id,approved:true});await started;
 assert.equal((await r.schedules.tick()).status,"busy");assert.equal(r.schedules.list(x.input).schedules[0].remainingOccurrences,schedule.remainingOccurrences);assert.equal(r.schedules.list(x.input).runs.length,0);
 release();assert.equal((await pending).state,"complete");x.requestImpl(async()=>x.response());assert.equal((await r.schedules.tick()).status,"complete");assert.equal(x.calls.length,2);
});
