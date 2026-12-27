"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {DatabaseSync}=require("node:sqlite"),{randomUUID}=require("node:crypto");
const {createSourcePolicy}=require("../demo/source-policy"),{createDemoHistory}=require("../runtime/history"),{createHandler}=require("../demo/index");
const owner={verified:true,role:"admin",clientId:"ai-brain",subject:"11111111-1111-4111-8111-111111111111",email:"owner@example.invalid"},guest={verified:true,role:"demo",clientId:"ai-brain",subject:"22222222-2222-4222-8222-222222222222",email:"guest@example.invalid"},guest2={...guest,subject:"33333333-3333-4333-8333-333333333333"};
const slug="ai-agent-fabric",ref="a".repeat(40);
function fixture(){
 const db=new DatabaseSync(":memory:");db.exec("CREATE TABLE local_knowledge_checkpoint(slug TEXT PRIMARY KEY,state TEXT,ref TEXT); CREATE TABLE demo_invitations(subject TEXT,active INTEGER,expires_at INTEGER)");
 db.prepare("INSERT INTO local_knowledge_checkpoint VALUES(?,?,?)").run(slug,"ready",ref);
 for(const id of [guest.subject,guest2.subject])db.prepare("INSERT INTO demo_invitations VALUES(?,?,?)").run(id,1,Date.now()+60000);
 const policy=createSourcePolicy(db,{getAdminSubject:()=>owner.subject});return {db,policy};
}
test("verified groups only, persistent disable/revoke, optimistic ACL version",()=>{
 const {db,policy}=fixture();try{
 assert.equal(policy.proof(guest,slug),1);assert.equal(policy.proof({...guest,verified:false},slug),null);assert.equal(policy.proof(guest,"other"),null);
 assert.throws(()=>policy.saveTeam(guest,{id:"team-a",label:"A"}));
 policy.saveTeam(owner,{id:"team-a",label:"Team A"});policy.membership(owner,{teamId:"team-a",subject:guest.subject,member:true});
 const a=policy.change(owner,{slug,state:"active",scope:"team",teamId:"team-a",version:1});
 assert.equal(policy.proof(guest,slug),a.version);assert.equal(policy.proof(guest2,slug),null);assert.equal(policy.proof(owner,slug),a.version);
 policy.membership(owner,{teamId:"team-a",subject:guest.subject,member:false});assert.equal(policy.proof(guest,slug),null);assert.throws(()=>policy.change(owner,{slug,state:"disabled",scope:"team",teamId:"team-a",version:a.version}));
 const current=policy.record(slug);policy.change(owner,{slug,state:"disabled",scope:"public-demo",version:current.version});assert.equal(policy.proof(owner,slug),null);
 let next=createSourcePolicy(db,{getAdminSubject:()=>owner.subject});assert.equal(next.record(slug).state,"disabled");
 next.change(owner,{slug,state:"active",scope:"public-demo",version:next.record(slug).version});assert(next.proof(guest,slug));
 next.change(owner,{slug,state:"revoked",scope:"public-demo",version:next.record(slug).version});assert.equal(next.proof(guest,slug),null);
 assert.throws(()=>next.change(owner,{slug,state:"active",scope:"public-demo",version:next.record(slug).version}));
 }finally{db.close();}
});
test("source ACL gates FTS/vector/graph calls, full file and history replay; midflight revocation withholds result",async()=>{
 const {db,policy}=fixture();try{
 const history=createDemoHistory(db,{sourceSlug:"ai-agent-fabric"}),chat=history.create(guest),requestId=randomUUID();
 let calls=0,files=0,revoke=false;
 const result={status:"retrieval-only",answer:null,citations:[{path:slug+"/README.md",title:"Fixture",excerpt:"source evidence",ref}],graph:[]};
 const knowledge={search:async()=>{calls++;if(revoke)policy.change(owner,{slug,state:"revoked",scope:"public-demo",version:policy.record(slug).version});return result;},readIndexedFile:()=>{files++;return {path:slug+"/README.md",text:"source evidence"}},checkpoint:{get:()=>({state:"ready",ref})}};
 const handler=createHandler({auth:{authenticate:async()=>guest},knowledge,history,sourcePolicy:policy});
 async function post(url,body){let status,raw;await handler({method:"POST",url,headers:{"content-type":"application/json"},async *[Symbol.asyncIterator](){yield JSON.stringify(body);}},{setHeader(){},writeHead(code){status=code;},end(v){raw=v;}});return {status,body:JSON.parse(raw)};}
 const query={question:"fixture",mode:"retrieval",chatId:chat.id,requestId};assert.equal((await post("/search",query)).status,200);assert.equal(calls,1);
 policy.change(owner,{slug,state:"disabled",scope:"public-demo",version:policy.record(slug).version});
 assert.equal((await post("/search",query)).status,403);assert.equal((await post("/auth/chats/get",{id:chat.id})).status,403);assert.equal((await post("/source/read",{path:slug+"/README.md",ref})).status,403);assert.equal(files,0);assert.equal(calls,1);
 policy.change(owner,{slug,state:"active",scope:"public-demo",version:policy.record(slug).version});revoke=true;
 const response=await post("/search",{...query,requestId:randomUUID()});assert.notEqual(response.status,200);assert(!JSON.stringify(response.body).includes("source evidence"));assert.equal(history.read(guest,chat.id).turns.length,1);
 }finally{db.close();}
});
