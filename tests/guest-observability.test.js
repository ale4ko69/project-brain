"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{DatabaseSync}=require("node:sqlite");
const {createKnowledge}=require("../runtime/knowledge"),{createSourcePolicy}=require("../demo/source-policy"),{createDemoObservability}=require("../demo/guest-observability"),{createHandler}=require("../demo/index");
const owner={verified:true,role:"admin",clientId:"ai-brain",subject:"11111111-1111-4111-8111-111111111111",email:"owner@example.invalid"},guest={verified:true,role:"demo",clientId:"ai-brain",subject:"22222222-2222-4222-8222-222222222222",email:"guest@example.invalid"},ref="a".repeat(40);
test("guest public-safe projection only authorized source, no account, provider, cost or membership; revoked source disappears",async()=>{
 const db=new DatabaseSync(":memory:");try{
 db.exec("CREATE TABLE demo_invitations(subject TEXT,active INTEGER,expires_at INTEGER)");
 db.prepare("INSERT INTO demo_invitations VALUES(?,?,?)").run(guest.subject,1,Date.now()+60000);
 let revoke=false,policy;const vector={replace:async()=>{},search:async()=>[],describe:async()=>{if(revoke)policy.change(owner,{slug:"ai-agent-fabric",state:"disabled",scope:"public-demo",version:policy.record("ai-agent-fabric").version});return {status:"ready",count:7,ref,provider:"PRIVATE_FIXTURE",token:"PRIVATE_FIXTURE"};}};
 const knowledge=createKnowledge(db,{vectorAdapter:vector});await knowledge.index("ai-agent-fabric",[{relativePath:"a.js",content:"fixture",hash:"x"}],ref);await knowledge.index("private-fixture",[{relativePath:"private.js",content:"other",hash:"y"}],ref);
 policy=createSourcePolicy(db,{getAdminSubject:()=>owner.subject});const projection=createDemoObservability({db,sourcePolicy:policy,vector});const view=await projection.view(guest);
 assert.equal(view.counts.indexedFiles,1);assert.equal(view.vectors.count,7);assert(!JSON.stringify(view).includes("PRIVATE_FIXTURE"));assert(!JSON.stringify(view).includes("private-fixture"));assert(!JSON.stringify(view).includes(guest.email));
 await assert.rejects(()=>projection.view(owner));revoke=true;assert.equal((await projection.view(guest)).source,null);assert.equal((await projection.view(guest)).counts,null);
 }finally{db.close();}
});
test("guest direct page and projection routes allow only read-only views, deny invitations and all admin mutations",async()=>{
 let identity=guest,mutations=0;const auth={authenticate:async()=>identity,resume:async()=>({identity,csrf:"fixture"})};
 const sourcePolicy={proof:()=>1},guestObservability={view:async()=>({mode:"demo-read-only",source:null})},adminApi={dashboard:async()=>{mutations++;return{}},registerSource:()=>{mutations++;return{}}};
 const privateList=()=>{mutations++;return {items:[{recipient:"private@example.invalid",body:"PRIVATE_BODY"}]};};const handler=createHandler({auth,knowledge:{},adminApi,sourcePolicy:{...sourcePolicy,listTeams:privateList},guestObservability,notifications:{list:privateList,retry:privateList},invitations:{list:privateList}});
 async function call(method,url,body={}){let status,raw;await handler({method,url,headers:{"content-type":"application/json"},async *[Symbol.asyncIterator](){yield JSON.stringify(body);}},{setHeader(){},writeHead(code){status=code;},end(v){raw=v;}});return {status,raw:raw||""};}
 for(const route of ["/dashboard","/researcher","/researcher-stats"]){const r=await call("GET",route);assert.equal(r.status,200);assert.match(r.raw,/DEMO · Read-only/);assert.match(r.raw,/name="viewport"/);assert.match(r.raw,/\/preview-assets\/researcher-settings\.css/);for(const bad of ["id=\"adminNav\"","id=\"btnAddSource\"","id=\"policySave\"","id=\"memberSave\"","id=\"startPinnedScan\"","id=\"btnSaveChatModel\"","id=\"btnSaveResearcherModel\""])assert(!r.raw.includes(bad));assert(r.raw.includes("profileEditButton"));}
 assert.equal((await call("GET","/admin")).status,403);assert.notEqual((await call("GET","/teams")).status,200);
 assert.equal((await call("POST","/auth/demo/observability")).status,200);
 for(const url of ["/auth/admin/dashboard","/auth/admin/sources/register","/auth/admin/sources/policy","/auth/admin/teams/save","/auth/admin/scanner/start","/auth/admin/models/select","/auth/admin/teams/list","/auth/notifications/list","/auth/notifications/retry","/auth/invitations/list"]){const response=await call("POST",url);assert.equal(response.status,403);assert(!response.raw.includes("PRIVATE_BODY"));assert(!response.raw.includes("private@example.invalid"));}
 assert.equal(mutations,0);
 identity=owner;for(const route of ["/admin","/dashboard","/researcher","/researcher-stats"]){const r=await call("GET",route);assert.equal(r.status,200,route);assert.match(r.raw,/name="viewport"/);assert.match(r.raw,/\/preview-assets\/researcher-settings\.css/);}assert.equal((await call("GET","/researcher")).status,200);assert((await call("GET","/researcher")).raw.includes("btnAddSource"));assert.equal((await call("POST","/auth/demo/observability")).status,403);
});

test("real invitation service prevents guest listing even without HTTP role check",()=>{
 const {createDemoInvitations}=require("../demo/invitations");const db=new DatabaseSync(":memory:");try{const invitations=createDemoInvitations(db);invitations.bindIdentity({email:owner.email,subject:owner.subject,role:"admin"});invitations.create(owner,{email:"private@example.invalid",ttlDays:7,dailyLimit:3});assert.throws(()=>invitations.list(guest),/Administrator required/);assert.equal(invitations.list(owner).length,1);}finally{db.close();}
});
test("only own authorized repository display names appear in profile and private sources never leak",async()=>{
 const db=new DatabaseSync(":memory:");try{
 db.exec("CREATE TABLE demo_invitations(subject TEXT,active INTEGER,expires_at INTEGER); CREATE TABLE demo_source_registry(slug TEXT,label TEXT)");
 db.prepare("INSERT INTO demo_invitations VALUES(?,?,?)").run(guest.subject,1,Date.now()+60000);
 db.prepare("INSERT INTO demo_source_registry VALUES(?,?)").run("ai-agent-fabric","Renamed public fixture");db.prepare("INSERT INTO demo_source_registry VALUES(?,?)").run("private-fixture","PRIVATE_REPO");
 const knowledge=createKnowledge(db,{vectorAdapter:{replace:async()=>{},search:async()=>[]}});await knowledge.index("ai-agent-fabric",[{relativePath:"a.js",content:"fixture",hash:"x"}],ref);
 const policy=createSourcePolicy(db,{getAdminSubject:()=>owner.subject});assert.deepEqual(policy.ownMembership(guest).sources,[{label:"Renamed public fixture"}]);
 policy.change(owner,{slug:"ai-agent-fabric",state:"disabled",scope:"public-demo",version:policy.record("ai-agent-fabric").version});assert.deepEqual(policy.ownMembership(guest).sources,[]);
 }finally{db.close();}
});