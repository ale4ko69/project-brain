"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),{DatabaseSync}=require("node:sqlite"),{randomUUID}=require("node:crypto"),fs=require("node:fs"),os=require("node:os"),path=require("node:path"),http=require("node:http"),{once}=require("node:events");
const {createKnowledge}=require("../runtime/knowledge"),{createDemoHistory}=require("../runtime/history"),{createSourcePolicy}=require("../demo/source-policy"),{createHandler}=require("../demo"),{createPinnedScanner}=require("../demo/scanner"),{createHostedResearchSourceReader}=require("../demo/research-source-status"),{createHostedFixedWorker,createFixedVerifiers,tryPinnedScanLock}=require("../demo/fixed-index-worker"),{currentResearchWeek}=require("../shared/research-week");
const F="ai-agent-fabric",B="project-brain",ref="a".repeat(40),brainRef="b".repeat(40),owner={verified:true,role:"admin",clientId:"ai-brain",subject:"11111111-1111-4111-8111-111111111111"},guest={...owner,role:"demo",subject:"22222222-2222-4222-8222-222222222222",dailyLimit:10};
test("single hosted worker verifies both existing exact pins sequentially; lock, manual admin, failures and guest status are scoped",{timeout:15000},async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),"pb-fixed-hosted-")),db=new DatabaseSync(":memory:"),otherDb=new DatabaseSync(":memory:"),hdb=new DatabaseSync(":memory:"),bhdb=new DatabaseSync(":memory:");let worker,server;
 t.after(async()=>{await worker?.stop();if(server)await new Promise(r=>server.close(r));[db,otherDb,hdb,bhdb].forEach(d=>d.close());fs.rmSync(root,{recursive:true,force:true});});
 let writes=0,checks=[],behavior="good",active=0,maxActive=0,time=Date.now(),entered,release,timer=null;
 const vector={mode:"lexical-hash (not semantic AI)",replace:async()=>{writes++;},search:async()=>assert.fail("No retrieval/model call in scheduler"),describe:async(slug,ref)=>{assert.equal(slug,F);checks.push(slug);active++;maxActive=Math.max(maxActive,active);try{if(behavior==="hold")await new Promise(r=>{release=r;entered();});if(behavior==="fail")throw Error("synthetic vector failure");return {status:"ready",ref,count:1};}finally{active--;}}};
 const knowledge=createKnowledge(db,{vectorAdapter:vector}),other=createKnowledge(otherDb,{vectorAdapter:{...vector,mode:"semantic-bge-small-en-v1.5"}});
 await knowledge.index(F,[{relativePath:"README.md",content:"Fabric public fixture",hash:"a".repeat(64)}],ref);await other.index(B,[{relativePath:"README.md",content:"Brain public fixture",hash:"b".repeat(64)}],brainRef);
 const initialWrites=writes;db.exec("CREATE TABLE demo_invitations(subject TEXT,active INTEGER,expires_at INTEGER)");db.prepare("INSERT INTO demo_invitations VALUES(?,1,?)").run(guest.subject,time+86400000);
 const policy=createSourcePolicy(db,{getAdminSubject:()=>owner.subject}),history=createDemoHistory(hdb,{sourceSlug:F});let ready=true;
 const counts={indexedFiles:1,graphNodes:1,graphEdges:0,vectorCount:1},secondary={slug:B,origin:"https://github.com/ale4ko69/project-brain.git",ref:brainRef,historyDb:bhdb,knowledge:other,currentProof:()=>ready?{slug:B,ref:brainRef,version:1,vectorProof:{fixture:"immutable"}}:null,indexedPaths:()=>[B+"/README.md"],counts,verifyCurrent:async()=>{checks.push(B);active++;maxActive=Math.max(maxActive,active);try{return counts;}finally{active--;}}};
 const sources=createFixedVerifiers({db,knowledge,vector,sourcePolicy:policy,fabricRef:ref,secondary});
 const opts={auth:{authenticate:async({sessionId})=>sessionId==="a".repeat(43)?owner:guest},knowledge,history,sourcePolicy:policy,secondary,sourceCounts:()=>counts,adminApi:{dashboard:async()=>({})}};
 let handler=createHandler(opts);server=http.createServer((req,res)=>handler(req,res));server.listen(0,"127.0.0.1");await once(server,"listening");const origin="http://127.0.0.1:"+server.address().port;
 async function post(url,body={},who="a"){const r=await fetch(origin+url,{method:"POST",headers:{"Content-Type":"application/json",Cookie:"__Host-ai-brain-session="+who.repeat(43)},body:JSON.stringify(body)});return {status:r.status,body:await r.json()};}
 const list="/auth/demo/sources/available",status="/auth/demo/researcher/source-status",verify="/auth/admin/scanner/verify";
 assert.equal((await post(list,{})).body.sources.some(s=>s.scheduler!==undefined),false);assert(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='demo_fixed_index_queue'").get());
 worker=createHostedFixedWorker({db,sources,root,clock:()=>new Date(time),pollMs:1000,timers:{setTimer:f=>{assert.equal(timer,null);timer=f;return 1;},clearTimer:()=>{timer=null;}}});
 const scanner=createPinnedScanner(db,{sourcePolicy:policy,getAdminSubject:()=>owner.subject,configured:true,ref,fixedWorker:worker,run:async()=>assert.fail("Legacy in-place rebuild is not invoked")});
 handler=createHandler({...opts,scanner,fixedIndexWorker:worker,researchSourceStatus:createHostedResearchSourceReader({db,knowledge,secondary,sourceCounts:()=>counts,fixedWorker:worker,manualVerificationEnabled:true})});
 const cycle=async()=>{assert(timer);const f=timer;timer=null;return f();};
 const lock=tryPinnedScanLock(root);assert(lock);worker.start();await cycle();assert.deepEqual(checks,[]);lock();
 behavior="hold";const started=new Promise(r=>entered=r),first=cycle();await started;
 assert.equal(tryPinnedScanLock(root),null);assert.equal((await worker.tick()).status,"busy");assert.equal((await post(verify,{slug:B,ref:brainRef,approved:true})).status,200);assert.equal((await post(verify,{slug:F,ref,approved:true})).status,401);assert.equal((await post(verify,{slug:B,ref:brainRef,approved:true},"b")).status,403);
 release();await first;behavior="good";await cycle();assert.deepEqual(checks,[F,B]);assert.equal(maxActive,1);assert.equal(writes,initialWrites);
 const guestList=await post(list,{},"b");assert.equal(guestList.status,200);for(const s of guestList.body.sources){assert.equal(s.scheduler.state,"waiting");assert.equal(s.scheduler.filesChanged,0);assert.equal(s.scheduler.vectorWrites,0);assert(!JSON.stringify(s.scheduler).includes("lease"));}
 const weekStart=currentResearchWeek(time);const fabricStatus=await post(status,{slug:F,ref,weekStart},"b"),brainStatus=await post(status,{slug:B,ref:brainRef,weekStart});
 assert.equal(fabricStatus.body.researcher.manualVerificationEnabled,false);assert.equal(brainStatus.body.researcher.manualVerificationEnabled,true);assert.equal(fabricStatus.body.verificationWeek.counts.verified_unchanged,1);assert.equal(brainStatus.body.verificationWeek.counts.verified_unchanged,1);
 assert.equal((await post(verify,{slug:"foreign",ref,approved:true})).status,401);assert.equal((await post(verify,{slug:B,ref,approved:true})).status,401);
 behavior="fail";time+=3600000;await cycle();assert.equal(worker.status(F,ref).state,"held");behavior="good";await cycle();assert.equal(worker.status(B,brainRef).state,"waiting");assert.equal(writes,initialWrites);
 // Authority changes cannot dispatch stale work. Explicit retry only after
 // current exact proof is authorized; guest no mutation or hidden status.
 policy.change(owner,{slug:F,state:"disabled",scope:"public-demo",version:policy.record(F).version});assert.equal((await post(verify,{slug:F,ref,approved:true})).status,401);assert.notEqual((await post(status,{slug:F,ref,weekStart},"b")).status,200);
 policy.change(owner,{slug:F,state:"active",scope:"public-demo",version:policy.record(F).version});assert.equal((await post(verify,{slug:F,ref,approved:true})).status,200);await cycle();assert.equal(worker.status(F,ref).state,"waiting");assert.equal(writes,initialWrites);
 const interrupted=randomUUID();db.prepare("UPDATE demo_fixed_index_queue SET state='running',lease=? WHERE slug=?").run(interrupted,B);db.prepare("INSERT INTO demo_fixed_index_checks(id,slug,ref,trigger,state,started) VALUES(?,?,?,'scheduled','running',?)").run(interrupted,B,brainRef,time);await cycle();assert.equal(worker.status(B,brainRef).reason,"INTERRUPTED_REVIEW_REQUIRED");assert.equal(worker.status(B,brainRef).state,"held");
 ready=false;assert.notEqual((await post(status,{slug:B,ref:brainRef,weekStart},"b")).status,200);
 assert.equal(writes,initialWrites);assert.equal(db.prepare("SELECT count(*) n FROM demo_scan_cycles").get().n,0);assert.equal(db.prepare("SELECT count(*) n FROM demo_fixed_index_checks WHERE state='verified_unchanged'").get().n,4);
});

test("continuous authorized fixed enqueue cannot starve due tracked sources; fixed priority then round robin",async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),"pb-fixed-fair-")),db=new DatabaseSync(":memory:");let timer=null,worker;const trace=[],time=Date.now();
 t.after(async()=>{await worker?.stop();db.close();fs.rmSync(root,{recursive:true,force:true});});
 const sources=[F,B].map((slug,i)=>({slug,ref:i?brainRef:ref,proof:()=>String(i+1).repeat(64),verify:async()=>{trace.push("fixed:"+slug);return {files:1,graphNodes:1,graphEdges:0,vectors:1,proofLevel:"immutable-publication-proof"};}}));
 worker=createHostedFixedWorker({db,root,sources,clock:()=>new Date(time),pollMs:1000,timers:{setTimer:fn=>{assert.equal(timer,null);timer=fn;return 1;},clearTimer:()=>timer=null}});
 for(const slug of [F,B])worker.attachTracking({hasWork:()=>true,status:()=>({}),tick:async()=>{trace.push("tracked:"+slug);return {status:"complete"};}},slug);
 worker.start();const cycle=async()=>{assert(timer);const fn=timer;timer=null;await fn();};
 for(let i=0;i<12;i++){worker.enqueue(F,ref);worker.enqueue(B,brainRef);await cycle();}
 assert.equal(trace.length,12);assert.deepEqual(trace.filter(x=>x.startsWith("tracked:")),["tracked:"+F,"tracked:"+B,"tracked:"+F,"tracked:"+B]);
 for(let i=0;i<12;i+=3){assert(trace[i].startsWith("fixed:"));assert(trace[i+1].startsWith("fixed:"));assert(trace[i+2].startsWith("tracked:"));}
});
