"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{DatabaseSync}=require("node:sqlite"),{randomUUID}=require("node:crypto");
const {createDemoHistory}=require("../runtime/history");
const {createHandler}=require("../demo");
const owner={verified:true,role:"admin",clientId:"ai-brain",subject:"11111111-1111-4111-8111-111111111111"},guest={verified:true,role:"demo",clientId:"ai-brain",subject:"22222222-2222-4222-8222-222222222222"};
const ref="a".repeat(40);
const result={status:"retrieval-only",answer:null,citations:[{path:"ai-agent-fabric/README.md",title:"Readme",ref,excerpt:"Synthetic excerpt"}],graph:[],vectorMode:"fixture"};
test("OTP history endpoints and search enforce owner chat, deduplicate completed request and revoke",async()=>{
 const db=new DatabaseSync(":memory:");try{
 const history=createDemoHistory(db,{sourceSlug:"ai-agent-fabric"}),chat=history.create(guest),other=history.create(owner);let current=guest,active=true,calls=0;
 const auth={authenticate:async()=>{if(!active)throw Error("expired");return current;}};
 const knowledge={search:async()=>{calls++;return result;}};
 const handler=createHandler({auth,knowledge,history});
 async function post(url,body){let status,raw;await handler({method:"POST",url,headers:{"content-type":"application/json"},async *[Symbol.asyncIterator](){yield JSON.stringify(body);}},{setHeader(){},writeHead(code){status=code;},end(v){raw=v;}});return {status,body:JSON.parse(raw)};}
 const requestId=randomUUID();
 assert.notEqual((await post("/search",{question:"fixture",mode:"retrieval",chatId:other.id,requestId})).status,200);assert.equal(calls,0);
 const body={question:"fixture",mode:"retrieval",chatId:chat.id,requestId};
 assert.equal((await post("/search",body)).status,200);assert.equal(calls,1);
 assert.equal((await post("/search",body)).status,200);assert.equal(calls,1);
 assert.equal((await post("/auth/chats/get",{id:chat.id})).body.turns.length,1);
 current=owner;assert.notEqual((await post("/auth/chats/get",{id:chat.id})).status,200);
 active=false;assert.equal((await post("/auth/chats/list",{})).status,401);assert.equal((await post("/search",body)).status,401);
 }finally{db.close();}
});
test("individual stored turn deletion is owner-scoped, CSRF authenticated, survives reload, leaves other turns intact",async()=>{
 const db=new DatabaseSync(":memory:");try{
 let history=createDemoHistory(db,{sourceSlug:"ai-agent-fabric"});const chat=history.create(guest),other=history.create(owner),a=randomUUID(),b=randomUUID();history.append(guest,chat.id,a,"one","retrieval",result);history.append(guest,chat.id,b,"two","retrieval",result);history.append(owner,other.id,a,"other","retrieval",result);
 let identity=owner,active=true;const auth={authenticate:async()=>{if(!active)throw Error("expired");return identity;}},handler=createHandler({auth,knowledge:{},history});
 async function post(url,body){let status,raw;await handler({method:"POST",url,headers:{"content-type":"application/json"},async *[Symbol.asyncIterator](){yield JSON.stringify(body);}},{setHeader(){},writeHead(code){status=code;},end(v){raw=v;}});return {status,body:JSON.parse(raw)};}
 assert.notEqual((await post("/auth/chats/delete-turn",{id:chat.id,requestId:a})).status,200);identity=guest;active=false;assert.equal((await post("/auth/chats/delete-turn",{id:chat.id,requestId:a})).status,401);active=true;
 assert.equal((await post("/auth/chats/delete-turn",{id:chat.id,requestId:a})).body.deleted,true);history=createDemoHistory(db,{sourceSlug:"ai-agent-fabric"});assert.deepEqual(history.read(guest,chat.id).turns.map(t=>t.requestId),[b]);assert.equal(history.read(owner,other.id).turns.length,1);assert.throws(()=>history.removeTurn(guest,chat.id,a));
 }finally{db.close();}
});
test("HTTP transcript import and batch removal enforce authenticated own chat, deny expired and cross-owner requests",async()=>{
 const db=new DatabaseSync(":memory:");try{const history=createDemoHistory(db,{sourceSlug:"ai-agent-fabric"});let identity=guest,active=false;const auth={authenticate:async()=>{if(!active)throw Error("expired");return identity;}};const handler=createHandler({auth,knowledge:{},history});
 async function post(url,body){let status,raw;await handler({method:"POST",url,headers:{"content-type":"application/json"},async *[Symbol.asyncIterator](){yield JSON.stringify(body);}},{setHeader(){},writeHead(code){status=code;},end(v){raw=v;}});return {status,body:JSON.parse(raw)};}
 const input={format:"markdown",text:"## User\nA\n## Assistant\nB\n## User\nC\n## Assistant\nD"};
 assert.equal((await post("/auth/chats/import",input)).status,401);active=true;const response=await post("/auth/chats/import",input);assert.equal(response.status,200);const id=response.body.chat.id,ids=history.read(guest,id).turns.map(t=>t.requestId);
 identity=owner;assert.notEqual((await post("/auth/chats/delete-turns",{id,requestIds:ids})).status,200);identity=guest;assert.equal((await post("/auth/chats/delete-turns",{id,requestIds:ids})).body.deleted,2);assert.equal(history.read(guest,id).turns.length,0);
 }finally{db.close();}
});
test("legacy history is bound to its original Fabric scope, never repurposed for arbitrary sources",()=>{
 const db=new DatabaseSync(":memory:");try{
  db.exec("CREATE TABLE demo_chats(id TEXT PRIMARY KEY, subject TEXT NOT NULL, title TEXT NOT NULL, pinned INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(id,subject))");
  assert.throws(()=>createDemoHistory(db,{sourceSlug:"other-project"}),/scope mismatch/);
  assert.throws(()=>createDemoHistory(db,{sourceSlug:"../invalid"}),/Invalid history source/);
  assert.throws(()=>createDemoHistory(db,{sourceSlug:"ai-agent-fabric"}),/scope mismatch/);
  assert.throws(()=>createDemoHistory(db,{sourceSlug:"other-project",legacySourceSlug:"ai-agent-fabric"}),/Invalid legacy history source scope/);
  assert.throws(()=>createDemoHistory(db,{sourceSlug:"ai-agent-fabric",legacySourceSlug:"ai-agent-fabric",relationRef:"a".repeat(40)}),/Invalid legacy history source scope/);
  assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name='demo_history_source_scope'").get(),undefined);
  const history=createDemoHistory(db,{sourceSlug:"ai-agent-fabric",legacySourceSlug:"ai-agent-fabric"});assert.equal(history.list(owner).length,0);
  assert.throws(()=>createDemoHistory(db,{sourceSlug:"other-project"}),/scope mismatch/);
 }finally{db.close();}
});


