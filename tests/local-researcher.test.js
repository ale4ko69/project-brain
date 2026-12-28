"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path"),{execFileSync}=require("node:child_process");
const {DatabaseSync}=require("node:sqlite"),{loadApprovedGitSource}=require("../shared/approved-git-source"),{createKnowledge}=require("../runtime/knowledge"),{createLocalWorkloadSettings}=require("../shared/local-workload-settings"),{initializeLocalOwner,createLocalOwnerAuth}=require("../shared/local-owner-auth"),{createLocalResearcher}=require("../standalone/local-researcher");
const password="synthetic research owner password",origin="http://127.0.0.1:18080",chatSecret="synthetic-chat-secret",researchSecret="synthetic-research-secret";
const settings=(overrides={})=>({enabled:true,provider:"openai-compatible",model:"fixture-research",endpoint:"https://research.example.invalid/v1/chat/completions",allowHttpLoopback:false,credential:"environment",timeoutMs:5000,budget:{perDeployment:2,perPrincipal:2,maxInputTokens:24000,maxOutputTokens:256,maxDailyTokens:100000},...overrides});
const id=c=>c.split(";")[0].split("=")[1],credentials=s=>({sessionId:id(s.cookie),csrf:s.csrf,requestOrigin:origin});
async function fixture(t){
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),"pb-local-research-"));t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
 const checkoutDir=path.join(directory,"source"),runtime=path.join(directory,"runtime");fs.mkdirSync(checkoutDir);fs.mkdirSync(runtime,{mode:0o700});
 const git=(...args)=>execFileSync("git",args,{cwd:checkoutDir,encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim();
 git("init","-q");git("config","user.name","Fixture");git("config","user.email","fixture@example.invalid");
 fs.writeFileSync(path.join(checkoutDir,"README.md"),"Synthetic orchid processor architecture. Modules coordinate approved tasks.\n");
 fs.writeFileSync(path.join(checkoutDir,"worker.js"),"function orchidWorker(){return 'approved';}\n");
 git("add",".");git("commit","-qm","fixture");
 const source={approvedSource:true,slug:"orchid-project",sourceRoot:checkoutDir,checkoutDir,expectedOrigin:null,ref:git("rev-parse","HEAD")};
 const filename=path.join(runtime,"workspace.sqlite"),db=new DatabaseSync(filename);t.after(()=>db.close());
 const knowledge=createKnowledge(db,{vectorDisabled:true}),snapshot=await loadApprovedGitSource(source);await knowledge.index(source.slug,snapshot.files,snapshot.ref);
 const owner=initializeLocalOwner({directory:runtime}),auth=createLocalOwnerAuth({directory:runtime,origin});
 const bootstrap=await auth.login({accessKey:owner.accessKey,requestOrigin:origin});
 await auth.setupPassword({...credentials(bootstrap),password});const session=await auth.loginPassword({password,requestOrigin:origin}),input=credentials(session);
 const identity=(await auth.resume({sessionId:input.sessionId})).identity,env={CHAT_AI_API_KEY:chatSecret,RESEARCHER_AI_API_KEY:researchSecret},calls=[];
 let allowed=true,requestImpl=async()=>new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({text:"Grounded synthetic researcher note.",citations:[source.slug+"/README.md"]})}}]}));
 const request=async(url,opts)=>{calls.push({url,model:JSON.parse(opts.body).model,authorization:opts.headers.Authorization});return requestImpl(url,opts);};
 const workloads=createLocalWorkloadSettings(db,{getAdminSubject:auth.getAdminSubject,env,request});
 workloads.configure(identity,{role:"chat",version:0,settings:settings({model:"fixture-chat",endpoint:"https://chat.example.invalid/v1/chat/completions"})});
 workloads.configure(identity,{role:"researcher",version:0,settings:settings()});
 const options={db,auth,knowledge,source,workloads,sourceAllowed:()=>allowed};
 const service=createLocalResearcher(options);
 return {directory,filename,db,knowledge,snapshot,source,owner,auth,session,input,identity,env,calls,workloads,options,service,path:source.slug+"/README.md",requestImpl:fn=>{requestImpl=fn;},allow:value=>{allowed=value;},async changeRef(){fs.appendFileSync(path.join(checkoutDir,"README.md"),"Updated source.\n");git("add",".");git("commit","-qm","changed");const next={...source,ref:git("rev-parse","HEAD")},scan=await loadApprovedGitSource(next);await knowledge.index(next.slug,scan.files,next.ref);return next;}};
}
const skip=process.platform==="win32";
const enqueue=x=>x.service.enqueue(x.input,{path:x.path,ref:x.source.ref,approved:true});
test("manual Researcher job is explicit, uses own approved file/key/budget, persists complete artifact separately on restart",{skip},async t=>{
 const x=await fixture(t),before=x.db.prepare("SELECT path,content FROM wiki_search ORDER BY path").all();
 for(const bad of [{path:x.path,ref:x.source.ref},{path:"other/README.md",ref:x.source.ref,approved:true},{path:x.path,ref:"a".repeat(40),approved:true}])assert.throws(()=>x.service.enqueue(x.input,bad));
 assert.throws(()=>x.service.enqueue({...x.input,csrf:"A".repeat(43)},{path:x.path,ref:x.source.ref,approved:true}));
 const job=enqueue(x);assert.equal(job.state,"queued");assert.equal(x.calls.length,0);
 await assert.rejects(()=>x.service.run(x.input,{id:job.id}));assert.equal(x.calls.length,0);
 const done=await x.service.run(x.input,{id:job.id,approved:true});assert.equal(done.state,"complete");assert.equal(done.stage,"complete");assert.equal(done.model,"fixture-research");
 assert.deepEqual(x.calls,[{url:"https://research.example.invalid/v1/chat/completions",model:"fixture-research",authorization:"Bearer "+researchSecret}]);
 const artifact=x.service.artifact(x.input,job.id);assert.deepEqual(artifact.citations,[x.path]);assert.equal(artifact.kind,"generated-research-note");assert(!JSON.stringify(artifact).includes(researchSecret));
 assert.deepEqual(x.db.prepare("SELECT path,content FROM wiki_search ORDER BY path").all(),before);
 assert.deepEqual(x.db.prepare("SELECT role,principal,status FROM local_workload_ledger").all().map(r=>({...r})),[{role:"researcher",principal:"system",status:"complete"}]);
 await assert.rejects(()=>x.service.run(x.input,{id:job.id,approved:true}));assert.equal(x.calls.length,1);
 const db2=new DatabaseSync(x.filename);t.after(()=>db2.close());
 const restarted=createLocalResearcher({...x.options,db:db2});assert.equal(restarted.get(x.input,job.id).state,"complete");assert.equal(restarted.artifact(x.input,job.id).summary,artifact.summary);
 x.allow(false);assert.throws(()=>restarted.list(x.input));assert.throws(()=>restarted.artifact(x.input,job.id));
 x.allow(true);await x.changeRef();assert.throws(()=>restarted.artifact(x.input,job.id));
});
test("independent quota, missing researcher key and malicious/failed provider never create partial artifact or borrow Chat",{skip},async t=>{
 const x=await fixture(t);x.requestImpl(async()=>new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({text:"bad note",citations:["other/README.md"]})}}]})));
 const fail=enqueue(x),one=await x.service.run(x.input,{id:fail.id,approved:true});assert.equal(one.state,"failed");assert.throws(()=>x.service.artifact(x.input,fail.id));
 x.requestImpl(async()=>{throw Error("mock server response "+researchSecret);});
 const second=enqueue(x),two=await x.service.run(x.input,{id:second.id,approved:true});assert.equal(two.state,"failed");assert(!JSON.stringify(two).includes(researchSecret));
 const third=enqueue(x),quota=await x.service.run(x.input,{id:third.id,approved:true});assert.equal(quota.reason,"QUOTA_EXCEEDED");assert.equal(x.calls.length,2);
 assert.equal(x.db.prepare("SELECT count(*) n FROM local_research_artifacts").get().n,0);
 assert.equal(x.db.prepare("SELECT count(*) n FROM local_workload_ledger WHERE role='chat'").get().n,0);
 delete x.env.RESEARCHER_AI_API_KEY;const fourth=enqueue(x),noKey=await x.service.run(x.input,{id:fourth.id,approved:true});assert.equal(noKey.state,"failed");assert.equal(x.calls.length,2);assert(x.calls.every(c=>c.authorization==="Bearer "+researchSecret));
});
test("source revision changed during provider, cancellation/revocation and interrupted recovery never publish artifacts",{skip},async t=>{
 const x=await fixture(t);let release,start;
 const entered=new Promise(resolve=>start=resolve);
 x.requestImpl(async()=>{start();return new Promise(resolve=>release=()=>resolve(new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({text:"Late report",citations:[x.path]})}}]}))));});
 const job=enqueue(x),running=x.service.run(x.input,{id:job.id,approved:true});await entered;
 assert.equal(x.service.get(x.input,job.id).stage,"analyzing");
 assert.throws(()=>x.service.recoverInterrupted(x.input,{previousWorkerStopped:true}));
 const other=enqueue(x);await assert.rejects(()=>x.service.run(x.input,{id:other.id,approved:true}));
 x.service.cancel(x.input,job.id);release();assert.equal((await running).state,"cancelled");
 assert.equal(x.db.prepare("SELECT count(*) n FROM local_research_artifacts").get().n,0);
 // Simulate durable state left by a stopped worker; it is never replayed.
 x.db.prepare("UPDATE local_research_jobs SET state='running',stage='analyzing',lease='prior' WHERE id=?").run(other.id);
 assert.throws(()=>x.service.recoverInterrupted(x.input));
 assert.equal(x.service.recoverInterrupted(x.input,{previousWorkerStopped:true}),1);assert.equal(x.service.get(x.input,other.id).state,"interrupted");
 const next=enqueue(x);x.requestImpl(async()=>{await x.changeRef();return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({text:"Stale report",citations:[x.path]})}}]}));});
 assert.equal((await x.service.run(x.input,{id:next.id,approved:true})).state,"failed");assert.equal(x.db.prepare("SELECT count(*) n FROM local_research_artifacts").get().n,0);
 assert.equal(x.calls.length,2);
});
test("revoked owner/source policy and provider settings changed in flight withhold note and job metadata",{skip},async t=>{
 const x=await fixture(t),job=enqueue(x);
 x.requestImpl(async()=>{x.allow(false);return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({text:"Revoked report",citations:[x.path]})}}]}));});
 await assert.rejects(()=>x.service.run(x.input,{id:job.id,approved:true}),e=>e.code==="UNAUTHORIZED");
 x.allow(true);assert.equal(x.service.get(x.input,job.id).state,"failed");assert.throws(()=>x.service.artifact(x.input,job.id));
 const next=enqueue(x);x.requestImpl(async()=>{x.workloads.configure(x.identity,{role:"researcher",version:1,settings:{enabled:false}});return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({text:"Stale provider report",citations:[x.path]})}}]}));});
 assert.equal((await x.service.run(x.input,{id:next.id,approved:true})).state,"failed");assert.equal(x.db.prepare("SELECT count(*) n FROM local_research_artifacts").get().n,0);
});

test("durable owner-approved retry creates one new queued attempt; live heartbeat stops on cancellation and no replay", {skip}, async t=>{
 const x=await fixture(t);let release,entered,now=Date.now();
 const service=createLocalResearcher({...x.options,clock:()=>new Date(now),heartbeatMs:15});
 x.requestImpl(async()=>{throw Error("synthetic provider failure");});
 const first=service.enqueue(x.input,{path:x.path,ref:x.source.ref,approved:true});
 const failed=await service.run(x.input,{id:first.id,approved:true});assert.equal(failed.state,"failed");assert.equal(x.calls.length,1);
 assert.throws(()=>service.retry(x.input,{id:first.id}));assert.throws(()=>service.retry({...x.input,csrf:"A".repeat(43)},{id:first.id,approved:true}));
 const retry=service.retry(x.input,{id:first.id,approved:true});assert.equal(retry.state,"queued");assert.equal(retry.retryOf,first.id);assert.notEqual(retry.id,first.id);assert.equal(x.calls.length,1);
 assert.equal(service.get(x.input,first.id).retryQueued,retry.id);assert.throws(()=>service.retry(x.input,{id:first.id,approved:true}));
 const db2=new DatabaseSync(x.filename);t.after(()=>db2.close());const restarted=createLocalResearcher({...x.options,db:db2});
 assert.equal(restarted.get(x.input,retry.id).retryOf,first.id);assert.equal(restarted.get(x.input,first.id).state,"failed");
 const start=new Promise(resolve=>entered=resolve);
 x.requestImpl(async()=>{entered();return new Promise(resolve=>release=()=>resolve(new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({text:"Late note",citations:[x.path]})}}]}))));});
 const pending=service.run(x.input,{id:retry.id,approved:true});await start;
 const initial=service.get(x.input,retry.id).heartbeatAt;assert.equal(initial,now);
 now+=1000;await new Promise(resolve=>setTimeout(resolve,55));assert.equal(service.get(x.input,retry.id).heartbeatAt,now);
 const other=service.enqueue(x.input,{path:x.path,ref:x.source.ref,approved:true});service.cancel(x.input,retry.id);
 await assert.rejects(()=>service.run(x.input,{id:other.id,approved:true}),/JOB_BUSY/);
 release();assert.equal((await pending).state,"cancelled");const stopped=service.get(x.input,retry.id).heartbeatAt;now+=1000;await new Promise(resolve=>setTimeout(resolve,55));assert.equal(service.get(x.input,retry.id).heartbeatAt,stopped);
 assert.equal(x.calls.length,2);assert.equal(x.db.prepare("SELECT count(*) n FROM local_research_artifacts").get().n,0);
 // A linked schedule is never eligible for the manual retry path.
 x.db.prepare("INSERT INTO local_research_schedule_jobs VALUES(?,?,?)").run("occ","sched",first.id);
 assert.throws(()=>service.retry(x.input,{id:first.id,approved:true}));await x.changeRef();assert.throws(()=>service.retry(x.input,{id:first.id,approved:true}));
});

test("weekly UTC history is owner scoped, half-open, read-only and preserves retry metadata",{skip},async t=>{
 const x=await fixture(t),start=Date.parse("2026-12-21T00:00:00Z");let time=start-1;
 const service=createLocalResearcher({...x.options,clock:()=>new Date(time)});
 const before=service.enqueue(x.input,{path:x.path,ref:x.source.ref,approved:true});
 time=start;const first=service.enqueue(x.input,{path:x.path,ref:x.source.ref,approved:true});
 x.db.prepare("UPDATE local_research_jobs SET state='failed',stage='failed',reason='PROVIDER_FAILED' WHERE id=?").run(first.id);
 time=start+1;const retry=service.retry(x.input,{id:first.id,approved:true});
 time=start+7*86400000;const after=service.enqueue(x.input,{path:x.path,ref:x.source.ref,approved:true});
 x.db.prepare("UPDATE local_research_jobs SET owner='foreign-owner' WHERE id=?").run(before.id);
 x.db.prepare("UPDATE local_research_jobs SET created_at=? WHERE id=?").run(start,before.id);
 const report=service.weekly(x.input,"2026-12-21");assert.deepEqual(report.map(j=>j.id),[first.id,retry.id]);assert.equal(report[0].retryQueued,retry.id);assert.equal(report[1].retryOf,first.id);
 assert.equal(service.weekly(x.input,"2026-12-28")[0].id,after.id);
 assert(!/evidence_hash|lease|foreign-owner|synthetic-research-secret/.test(JSON.stringify(report)));
 for(const invalid of ["2026-12-22","2026-02-30","not a date","0000-01-01"])assert.throws(()=>service.weekly(x.input,invalid));
 assert.throws(()=>service.weekly({...x.input,csrf:"A".repeat(43)},"2026-12-21"));
 x.allow(false);assert.throws(()=>service.weekly(x.input,"2026-12-21"));assert.equal(x.calls.length,0);
});
