"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{DatabaseSync}=require("node:sqlite");
const {scanWeekly}=require("../demo/scan-weekly"),{createPinnedScanner}=require("../demo/scanner"),{createDemoObservability}=require("../demo/guest-observability");
const slug="ai-agent-fabric",ref="a".repeat(40),old="b".repeat(40),week="2026-12-28",start=Date.parse(week+"T00:00:00Z");
const owner={verified:true,clientId:"ai-brain",role:"admin",subject:"fixture-admin"},guest={verified:true,clientId:"ai-brain",role:"demo",subject:"fixture-guest"};
test("weekly manual scan totals are exact, no private rows, guest current ref only, ACL recheck",async()=>{
 const db=new DatabaseSync(":memory:");try{
  assert.deepEqual(scanWeekly(db,{slug,weekStart:week}),{weekStart:week,mode:"manual-pinned",available:false,counts:null});
  let permitted=true,calls=0;const policy={proof:()=>permitted?1:null};
  const scanner=createPinnedScanner(db,{sourcePolicy:policy,getAdminSubject:()=>owner.subject,ref,configured:true,run:()=>{calls++;throw Error("not expected");}});
  const insert=db.prepare("INSERT INTO demo_scan_cycles VALUES(?,?,?,?,?,?,?)");
  for(const [id,s,r,t,state] of [["private-id",slug,ref,start,"complete"],["old-ref",slug,old,start,"failed"],["other-source","private-source",ref,start,"complete"],["before",slug,ref,start-1,"failed"],["next",slug,ref,start+7*86400000,"failed"],["within",slug,ref,start+1,"interrupted"]])insert.run(id,s,r,state,t,t+1,1);
  const admin=scanner.weekly(owner,week);assert.deepEqual(admin.counts,{running:0,complete:1,failed:1,interrupted:1});assert.throws(()=>scanner.weekly(guest,week));
  db.exec("CREATE TABLE local_knowledge_checkpoint(slug,state,ref); CREATE TABLE wiki_search(path); CREATE TABLE demo_graph_nodes(slug); CREATE TABLE demo_graph_edges(slug)");
  db.prepare("INSERT INTO local_knowledge_checkpoint VALUES(?,?,?)").run(slug,"ready",ref);
  const projection=createDemoObservability({db,sourcePolicy:policy,vector:{describe:async()=>({status:"ready",ref,count:1})}});
  const result=await projection.view(guest,week);assert.deepEqual(result.scan.weekly.counts,{running:0,complete:1,failed:0,interrupted:1});
  for(const bad of ["private-id","private-source","old-ref",old])assert(!JSON.stringify(result).includes(bad));
  const revoke=createDemoObservability({db,sourcePolicy:policy,vector:{describe:async()=>{permitted=false;return {status:"ready",ref,count:1}}}});
  assert.equal((await revoke.view(guest,week)).source,null);assert.throws(()=>scanner.weekly(owner,week));assert.equal(calls,0);
 }finally{db.close();}
});
test("weekly HTTP routes preserve role checks and accept only typed read-only requests",async()=>{
 const {createHandler}=require("../demo/index");let identity=guest,called=0;const auth={authenticate:async()=>identity,resume:async()=>({identity,csrf:"fixture"})};
 const scanner={weekly:(who,w)=>{assert.equal(who,owner);assert.equal(w,week);called++;return {weekStart:w,counts:{complete:1}}},start:()=>{throw Error("must not start")}};
 const guestObservability={view:async(who,w)=>{assert.equal(who,guest);assert.equal(w,week);called++;return {scan:{weekly:{weekStart:w}}}}};
 const handler=createHandler({auth,knowledge:{},adminApi:{},sourcePolicy:{proof:()=>1},guestObservability,scanner});
 async function call(url,body){let status,raw;await handler({method:"POST",url,headers:{"content-type":"application/json"},async *[Symbol.asyncIterator](){yield JSON.stringify(body);}},{setHeader(){},writeHead(code){status=code;},end(v){raw=v;}});return {status,raw};}
 assert.equal((await call("/auth/admin/scanner/weekly",{weekStart:week})).status,403);
 assert.equal((await call("/auth/demo/observability/weekly",{weekStart:week})).status,200);
 assert.equal((await call("/auth/demo/observability/weekly",{weekStart:week,source:"private"})).status,400);
 identity=owner;
 assert.equal((await call("/auth/demo/observability/weekly",{weekStart:week})).status,403);
 assert.equal((await call("/auth/admin/scanner/weekly",{weekStart:week})).status,200);
 assert.equal((await call("/auth/admin/scanner/weekly",{weekStart:week,ref:"private"})).status,400);
 assert.equal(called,2);
});
