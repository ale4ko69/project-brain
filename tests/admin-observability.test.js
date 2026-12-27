"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{DatabaseSync}=require("node:sqlite");
const {createKnowledge}=require("../runtime/knowledge");
const {createAdminObservability,approvedSourceRegistry}=require("../demo/admin-observability");
const {createAuthHttp}=require("../runtime/auth-http");
const owner={verified:true,role:"admin",clientId:"ai-brain",subject:"owner"},guest={...owner,role:"demo"};
test("real SQLite counts and vector metadata, scanner status, source registration without index mutation",async()=>{
 const db=new DatabaseSync(":memory:");try{
 const vector={replace:async()=>{},search:async()=>[],describe:async(slug,ref)=>({status:"ready",count:7,mode:"semantic-fixture",ref})};
 const knowledge=createKnowledge(db,{vectorAdapter:vector});
 await knowledge.index("ai-agent-fabric",[{relativePath:"a.js",content:"const b=require('./b');",hash:"1"},{relativePath:"b.js",content:"module.exports={}",hash:"2"}],"a".repeat(40));
 const api=createAdminObservability({db,vector,getAdminSubject:()=>"owner",env:{DEMO_APPROVED_SOURCES_JSON:JSON.stringify([{kind:"github",url:"https://github.com/example/public-fixture.git"}]),DEMO_AI_ENABLED:"false",DEMO_AI_API_KEY:"must-not-appear",DEMO_RESEARCHER_ENABLED:"false"},readDbBytes:()=>123});
 await assert.rejects(()=>api.dashboard(guest),/Administrator/);
 const first=await api.dashboard(owner);
 assert.equal(first.deterministicIndex,"complete");assert.equal(first.source.ref,"a".repeat(40));
 assert.deepEqual(first.counts,{indexedPages:2,graphNodes:2,graphEdges:1});assert.equal(first.vectors.count,7);
 assert.equal(first.providers.researcher.enabled,false);assert.equal(first.scanner.schedulerEnabled,false);
 assert(!JSON.stringify(first).includes("must-not-appear"));assert.equal(first.usage.available,false);
 const sources=api.listSources(owner);assert.equal(sources.registered.length,1);assert.equal(sources.available.length,1);
 assert.throws(()=>api.registerSource(guest,{id:sources.available[0].id}),/Administrator/);
 assert.throws(()=>api.registerSource(owner,{id:"arbitrary-external"}),/approved/);
 const registered=api.registerSource(owner,{id:sources.available[0].id});const other=registered.registered.find(x=>x.id!== "ai-agent-fabric");assert.equal(other.index.state,"not-indexed");
 assert.equal(db.prepare("SELECT count(*) AS n FROM wiki_search").get().n,2);
 const renamed=api.renameSource(owner,{id:other.id,label:"Friendly label"}).registered.find(x=>x.id===other.id);
 assert.equal(renamed.slug,other.slug);assert.equal(renamed.label,"Friendly label");
 }finally{db.close();}
});
test("approved source registry rejects arbitrary protocols/credentials/hosts and relative local folders",()=>{
 for(const input of [{kind:"github",url:"http://github.com/owner/repo"},{kind:"github",url:"https://u:p@github.com/owner/repo"},{kind:"github",url:"https://example.invalid/owner/repo"},{kind:"folder",path:"../relative"}])assert.throws(()=>approvedSourceRegistry(JSON.stringify([input])));
});
test("HTTP admin endpoint requires verified admin cookie-CSRF and fresh authorization",async()=>{
 let identity=guest,calls=0;const service=createAuthHttp({adapter:{authenticate:async()=>identity},hostedAdmissionRoutes:require("../demo/admin-http").createHostedAdminRoutes({adminApi:{dashboard:async()=>{calls++;return {status:"fixture"};}}})});
 async function request(){let status,body;await service.handle({method:"POST",url:"/auth/admin/dashboard",headers:{}},{writeHead(v){status=v;},end(v){body=JSON.parse(v);}});return {status,body};}
 assert.equal((await request()).status,403);assert.equal(calls,0);
 identity=owner;assert.equal((await request()).status,200);assert.equal(calls,1);
});test("source configuration persists approved ref, never grants retrieval or removes an indexed source",async()=>{
 const db=new DatabaseSync(":memory:");try{
  const knowledge=createKnowledge(db,{vectorAdapter:{replace:async()=>{},search:async()=>[]}});
  await knowledge.index("ai-agent-fabric",[{relativePath:"a.js",content:"fixture",hash:"1"}],"a".repeat(40));
  const env={DEMO_APPROVED_SOURCES_JSON:JSON.stringify([{kind:"github",url:"https://github.com/example/public-fixture.git",refType:"tag",refValue:"v1"}])};
  let api=createAdminObservability({db,getAdminSubject:()=>"owner",env});
  const id=api.listSources(owner).available[0].id;
  for(const bad of [{id,enabled:true},{id,scope:"public-demo"},{id,refType:"branch"},{id,refValue:"other"}])assert.throws(()=>api.registerSource(owner,bad),/approved/);
  api.registerSource(owner,{id,refType:"tag",refValue:"v1",enabled:false,scope:"none"});
  api=createAdminObservability({db,getAdminSubject:()=>"owner",env});
  const s=api.listSources(owner).registered.find(r=>r.id===id);assert.equal(s.refValue,"v1");assert.equal(s.enabled,false);assert.equal(s.scope,"none");
  assert.throws(()=>api.removeSource(guest,{id}));assert.throws(()=>api.removeSource(owner,{id:"ai-agent-fabric"}),/decommission/);
  assert(!api.removeSource(owner,{id}).registered.some(r=>r.id===id));
  assert.equal(db.prepare("SELECT count(*) n FROM wiki_search").get().n,1);
 }finally{db.close();}
});

test("admin may register pending GitHub metadata only, no scan, access or in-place pinned revision replacement",async()=>{
 const db=new DatabaseSync(":memory:");try{
 let indexes=0;const knowledge=createKnowledge(db,{vectorAdapter:{replace:async()=>{indexes++;},search:async()=>[]}});await knowledge.index("ai-agent-fabric",[{relativePath:"a.js",content:"fixture",hash:"1"}],"a".repeat(40));
 const api=createAdminObservability({db,getAdminSubject:()=>"owner",env:{}});
 const input={candidateUrl:"https://github.com/example/new-fixture",refType:"tag",refValue:"v1",enabled:false,scope:"none"};
 assert.throws(()=>api.registerSource(guest,input),/Administrator/);
 for(const bad of [{...input,candidateUrl:"https://example.invalid/owner/repo"},{...input,candidateUrl:"https://github.com/owner/repo?token=bad"},{...input,enabled:true},{...input,scope:"public-demo"},{...input,refValue:"../bad"}])assert.throws(()=>api.registerSource(owner,bad));
 const draft=api.registerSource(owner,input).registered.find(x=>x.kind==="github"&&x.id!=="ai-agent-fabric");assert.equal(draft.pendingApproval,true);assert.equal(draft.approved,false);assert.equal(draft.enabled,false);assert.equal(draft.scope,"none");assert.equal(draft.index.state,"not-indexed");assert.equal(draft.reference,"https://github.com/example/new-fixture.git");
 assert.equal(api.registerSource(owner,{...input,refValue:"v2"}).registered.find(x=>x.id===draft.id).refValue,"v1");
 assert.equal(api.listSources(owner).registered.find(x=>x.id==="ai-agent-fabric").refValue,"a".repeat(40));assert.equal(indexes,1);assert.equal(db.prepare("SELECT count(*) n FROM wiki_search").get().n,1);
 assert(!api.removeSource(owner,{id:draft.id}).registered.some(x=>x.id===draft.id));
 }finally{db.close();}
});