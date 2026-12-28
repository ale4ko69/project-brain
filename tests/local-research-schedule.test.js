"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path"),{randomUUID}=require("node:crypto"),{execFileSync}=require("node:child_process");
const {DatabaseSync}=require("node:sqlite"),{loadApprovedGitSource}=require("../shared/approved-git-source"),{createKnowledge}=require("../runtime/knowledge"),{createLocalWorkloadSettings}=require("../shared/local-workload-settings"),{initializeLocalOwner,createLocalOwnerAuth,configureLocalOwnerEmail}=require("../shared/local-owner-auth"),{createLocalResearchSchedule}=require("../standalone/local-research-schedule"),{createWorkloadLedger}=require("../shared/workload-ledger");
const skip=process.platform==="win32",origin="http://127.0.0.1:18080",password="synthetic research schedule password",HOUR=3600000;
const settings={enabled:true,provider:"openai-compatible",model:"fixture-research",endpoint:"https://research.example.invalid/v1/chat/completions",allowHttpLoopback:false,credential:"environment",timeoutMs:5000,budget:{perDeployment:2,perPrincipal:2,maxInputTokens:24000,maxOutputTokens:256,maxDailyTokens:100000}};
const id=c=>c.split(";")[0].split("=")[1],credentials=s=>({sessionId:id(s.cookie),csrf:s.csrf,requestOrigin:origin});
async function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"pb-research-schedule-"));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const checkoutDir=path.join(dir,"source"),ownerDirectory=path.join(dir,"runtime");fs.mkdirSync(checkoutDir);fs.mkdirSync(ownerDirectory,{mode:0o700});
 const git=(...args)=>execFileSync("git",args,{cwd:checkoutDir,encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim();git("init","-q");git("config","user.name","Fixture");git("config","user.email","fixture@example.invalid");fs.writeFileSync(path.join(checkoutDir,"README.md"),"Synthetic orchid source architecture.\n");git("add",".");git("commit","-qm","fixture");
 const source={approvedSource:true,slug:"orchid-project",sourceRoot:checkoutDir,checkoutDir,expectedOrigin:null,ref:git("rev-parse","HEAD")};
 const filename=path.join(ownerDirectory,"workspace.sqlite"),db=new DatabaseSync(filename);t.after(()=>db.close());
 const knowledge=createKnowledge(db,{vectorDisabled:true}),snapshot=await loadApprovedGitSource(source);await knowledge.index(source.slug,snapshot.files,source.ref);
 let time=Date.UTC(2026,11,27,0,0),allowed=true,executeImpl;
 const clock=()=>new Date(time),owner=initializeLocalOwner({directory:ownerDirectory}),auth=createLocalOwnerAuth({directory:ownerDirectory,origin,clock:()=>time});
 const bootstrap=await auth.login({accessKey:owner.accessKey,requestOrigin:origin});await auth.setupPassword({...credentials(bootstrap),password});
 const signIn=await auth.loginPassword({password,requestOrigin:origin}),identity=(await auth.resume({sessionId:id(signIn.cookie)})).identity,env={CHAT_AI_API_KEY:"synthetic-chat-secret",RESEARCHER_AI_API_KEY:"synthetic-research-secret"};
 let modelCalls=0;const workloads=createLocalWorkloadSettings(db,{getAdminSubject:auth.getAdminSubject,env,request:async()=>{modelCalls++;throw Error("No real or mocked provider calls expected in schedule primitive");}});
 workloads.configure(identity,{role:"chat",version:0,settings:{...settings,model:"chat-model",endpoint:"https://chat.example.invalid/v1/chat/completions"}});
 workloads.configure(identity,{role:"researcher",version:0,settings});
 const dispatched=[],options={db,auth,ownerDirectory,knowledge,source,workloads,sourceAllowed:()=>allowed,exclusiveRuntime:true,clock};
 const execute=async(item,context)=>{dispatched.push(item);return executeImpl?executeImpl(item,context):{state:"complete",jobId:randomUUID()};};
 return {db,filename,owner,ownerDirectory,auth,input:credentials(signIn),identity,source,knowledge,workloads,env,options,execute,dispatched,clock,path:source.slug+"/README.md",advance:ms=>{time+=ms;},allow:v=>allowed=v,executeImpl:fn=>executeImpl=fn,modelCalls:()=>modelCalls,signin:async()=>credentials(await auth.loginPassword({password,requestOrigin:origin})),async changeRef(){fs.appendFileSync(path.join(checkoutDir,"README.md"),"New revision.\n");git("add",".");git("commit","-qm","new");const changed={...source,ref:git("rev-parse","HEAD")},loaded=await loadApprovedGitSource(changed);await knowledge.index(changed.slug,loaded.files,changed.ref);return changed;}};
}
const approve=(x,s,overrides={})=>s.approve(x.input,{approved:true,path:x.path,ref:x.source.ref,intervalMinutes:60,maxOccurrences:2,...overrides});
test("disabled default, explicit durable owner finite schedule, restart persistence and exactly one due occurrence",{skip},async t=>{
 const x=await fixture(t),disabled=createLocalResearchSchedule(x.options);
 assert.deepEqual(disabled.list(x.input),{workerEnabled:false,schedules:[],runs:[]});assert.deepEqual(await disabled.tick(),{status:"disabled"});
 for(const invalid of [{approved:false},{path:"foreign/README.md"},{ref:"a".repeat(40)},{intervalMinutes:1},{maxOccurrences:101}])assert.throws(()=>approve(x,disabled,invalid));
 assert.throws(()=>disabled.approve({...x.input,csrf:"A".repeat(43)},{approved:true,path:x.path,ref:x.source.ref,intervalMinutes:60,maxOccurrences:2}));
 const schedule=approve(x,disabled);assert.equal(schedule.remainingOccurrences,2);assert.equal(schedule.nextDueAt,x.clock().getTime()+HOUR);assert.equal(x.dispatched.length,0);
 assert.throws(()=>approve(x,disabled));
 assert.equal((await disabled.tick()).status,"disabled");assert.equal(x.dispatched.length,0);
 const db2=new DatabaseSync(x.filename);t.after(()=>db2.close());
 const active=createLocalResearchSchedule({...x.options,db:db2,workerEnabled:true,execute:x.execute});
 assert.equal((await active.tick()).status,"idle");x.advance(HOUR);
 x.executeImpl(async(item,{authorize,prepared})=>{assert.equal(authorize(),true);assert.equal(prepared.role,"researcher");assert.equal(item.ref,x.source.ref);assert.equal(item.path,x.path);assert.equal(item.model,"fixture-research");return {state:"complete",jobId:randomUUID()};});
 assert.equal((await active.tick()).status,"complete");assert.equal(x.dispatched.length,1);assert.equal((await active.tick()).status,"idle");
 assert.equal(active.list(x.input).schedules[0].remainingOccurrences,1);x.advance(HOUR);
 // The password session has expired, but the durable schedule authority
 // survives within its exact owner generation and approved source/config.
 assert.equal((await active.tick()).status,"complete");assert.equal(x.dispatched.length,2);
 const refreshed=await x.signin(),after=active.list(refreshed);assert.equal(after.schedules[0].state,"exhausted");assert.equal(after.runs.length,2);assert.notEqual(after.runs[0].id,after.runs[1].id);
 assert.equal(x.modelCalls(),0);assert(!JSON.stringify(after).includes(x.env.RESEARCHER_AI_API_KEY));
});
test("missed intervals skipped without catchup, quota exhausted occurrence skipped, changed source/provider/owner block",{skip},async t=>{
 const x=await fixture(t),s=createLocalResearchSchedule({...x.options,workerEnabled:true,execute:x.execute});
 approve(x,s,{maxOccurrences:4});x.advance(2*HOUR+10*60000);
 const missed=await s.tick();assert.equal(missed.status,"skipped");assert.equal(missed.occurrences,2);assert.equal(x.dispatched.length,0);
 let input=await x.signin(),listed=s.list(input);assert.equal(listed.schedules[0].remainingOccurrences,2);
 const prepared=x.workloads.prepare("researcher"),ledger=createWorkloadLedger(x.db,{clock:x.clock,limits:{chat:{perPrincipal:1,perDeployment:1,maxInputBytes:1,maxConcurrent:1},researcher:prepared.limits}});
 for(let i=0;i<2;i++){const r=ledger.reserve({role:"researcher",runner:{role:"researcher",provider:prepared.provider,model:prepared.model,secretRef:prepared.secretRef},questionChars:1,evidenceBytes:1,inputTokenBound:1024});assert(r.allowed);ledger.finalize(r,"complete");}
 x.advance(50*60000);const quota=await s.tick();assert.equal(quota.reason,"BUDGET_EXHAUSTED");assert.equal(x.dispatched.length,0);
 x.advance(HOUR);await x.changeRef();assert.deepEqual(await s.tick(),{status:"blocked",reason:"SOURCE_CHANGED"});assert.equal(x.dispatched.length,0);
});
test("settings and owner generation revoke schedules before dispatch; explicit pause and interrupted recovery never replay",{skip},async t=>{
 const x=await fixture(t),s=createLocalResearchSchedule({...x.options,workerEnabled:true,execute:x.execute});
 const first=approve(x,s);x.workloads.configure(x.identity,{role:"researcher",version:1,settings:{...settings,model:"changed-model"}});x.advance(HOUR);
 assert.deepEqual(await s.tick(),{status:"blocked",reason:"WORKLOAD_CHANGED"});assert.equal(x.dispatched.length,0);
 const second=approve(x,s);configureLocalOwnerEmail({directory:x.ownerDirectory,email:"owner@example.invalid"});x.advance(HOUR);
 assert.deepEqual(await s.tick(),{status:"blocked",reason:"OWNER_CHANGED"});assert.equal(x.dispatched.length,0);
 const input=await x.signin(),third=s.approve(input,{approved:true,path:x.path,ref:x.source.ref,intervalMinutes:60,maxOccurrences:2});
 assert.throws(()=>s.pause(input,{id:third.id,version:99}));assert.equal(s.pause(input,{id:third.id,version:1}).state,"paused");
 const fourth=s.approve(input,{approved:true,path:x.path,ref:x.source.ref,intervalMinutes:60,maxOccurrences:2});x.advance(HOUR);
 // Simulate a previous process dying after durable claim but before result.
 x.db.prepare("INSERT INTO local_research_schedule_runs VALUES(?,?,?,'running',NULL,?,NULL,1,?,NULL)").run(randomUUID(),fourth.id,fourth.nextDueAt,randomUUID(),x.clock().getTime());
 assert.equal((await s.tick()).status,"recovery-required");assert.equal(x.dispatched.length,0);
 assert.throws(()=>s.recoverInterrupted(input));assert.equal(s.recoverInterrupted(input,{previousWorkerStopped:true}),1);
 assert.equal(s.list(input).schedules.find(r=>r.id===fourth.id).state,"paused");assert.equal((await s.tick()).status,"idle");assert.equal(x.dispatched.length,0);
});
test("durable claim before dispatch, concurrent tick blocked, pause revokes in-flight authorization",{skip},async t=>{
 const x=await fixture(t),s=createLocalResearchSchedule({...x.options,workerEnabled:true,execute:x.execute}),schedule=approve(x,s);
 x.advance(HOUR);let entered,release,proof;const start=new Promise(resolve=>entered=resolve);
 x.executeImpl(async(item,context)=>{proof=context;assert.equal(context.authorize(),true);assert.equal(x.db.prepare("SELECT state FROM local_research_schedule_runs WHERE id=?").get(item.occurrenceId).state,"running");entered();return new Promise(resolve=>release=()=>resolve({state:"complete",jobId:randomUUID()}));});
 const pending=s.tick();await start;assert.equal((await s.tick()).status,"busy");assert.throws(()=>s.recoverInterrupted(x.input,{previousWorkerStopped:true}));
 s.pause(x.input,{id:schedule.id,version:1});assert.equal(proof.authorize(),false);assert.equal(proof.signal.aborted,true);release();assert.equal((await pending).status,"cancelled");
 assert.equal((await s.tick()).status,"idle");assert.equal(x.dispatched.length,1);assert.equal(s.list(x.input).runs[0].state,"cancelled");
});

test("weekly occurrence history uses UTC due time, includes grouped skipped records and no dispatch",{skip},async t=>{
 const x=await fixture(t),s=createLocalResearchSchedule({...x.options,workerEnabled:true,execute:x.execute});const schedule=approve(x,s,{maxOccurrences:4});
 x.advance(2*HOUR+10*60000);assert.equal((await s.tick()).occurrences,2);
 const input=await x.signin(),report=s.weekly(input,"2026-12-21");assert.equal(report.length,1);assert.equal(report[0].scheduleId,schedule.id);assert.equal(report[0].path,x.path);assert.equal(report[0].ref,x.source.ref);assert.equal(report[0].state,"skipped");assert.equal(report[0].occurrences,2);
 assert.deepEqual(s.weekly(input,"2026-12-28"),[]);assert.throws(()=>s.weekly(input,"2026-12-22"));assert.throws(()=>s.weekly({...input,csrf:"A".repeat(43)},"2026-12-21"));
 assert(!/evidence_hash|owner_proof|lease|synthetic-research-secret/.test(JSON.stringify(report)));assert.equal(x.dispatched.length,0);assert.equal(x.modelCalls(),0);
});
