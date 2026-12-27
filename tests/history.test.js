"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{DatabaseSync}=require("node:sqlite"),{randomUUID}=require("node:crypto");
const {createDemoHistory}=require("../runtime/history");
const {createHandler}=require("../demo");
const owner={verified:true,role:"admin",clientId:"ai-brain",subject:"11111111-1111-4111-8111-111111111111"},guest={verified:true,role:"demo",clientId:"ai-brain",subject:"22222222-2222-4222-8222-222222222222"};
const ref="a".repeat(40);
const result={status:"retrieval-only",answer:null,citations:[{path:"ai-agent-fabric/README.md",title:"Readme",ref,excerpt:"Synthetic excerpt"}],graph:[],vectorMode:"fixture"};
test("per-subject durable chat list, create, select, pin, rename and delete; no admin privilege over other history",()=>{
 const db=new DatabaseSync(":memory:");try{
 let store=createDemoHistory(db,{sourceSlug:"ai-agent-fabric"});const a=store.create(owner),b=store.create(guest);
 assert.equal(store.list(owner).length,1);assert.equal(store.list(guest).length,1);
 for(const action of [()=>store.read(owner,b.id),()=>store.rename(owner,b.id,"wrong"),()=>store.pin(owner,b.id,true),()=>store.remove(owner,b.id),()=>store.append(owner,b.id,randomUUID(),"wrong","retrieval",result)])assert.throws(action,/unavailable/);
 const requestId=randomUUID();const saved=store.append(guest,b.id,requestId,"What is architecture?","retrieval",result);
 assert.equal(saved.citations[0].ref,ref);
 assert.equal(store.read(guest,b.id).chat.title,"What is architecture?");
 store.append(guest,b.id,requestId,"What is architecture?","retrieval",result);
 assert.equal(store.read(guest,b.id).turns.length,1);assert.throws(()=>store.append(guest,b.id,requestId,"Different","retrieval",result),/conflict/);
 store.pin(guest,b.id,true);store.rename(guest,b.id,"My demo");
 store=createDemoHistory(db,{sourceSlug:"ai-agent-fabric"});assert.equal(store.read(guest,b.id).chat.pinned,true);assert.equal(store.read(guest,b.id).chat.title,"My demo");
 assert.equal(store.remove(guest,b.id),true);assert.equal(store.list(guest).length,0);assert.equal(db.prepare("SELECT count(*) n FROM demo_chat_turns").get().n,0);assert.equal(store.list(owner)[0].id,a.id);
 }finally{db.close();}
});
test("history stores bounded redacted result only and excludes cross-source citations",()=>{
 const db=new DatabaseSync(":memory:");try{
 const store=createDemoHistory(db,{sourceSlug:"ai-agent-fabric"}),chat=store.create(guest);
 const bad={...result,citations:[...result.citations,{path:"other/secret",ref,title:"Other",excerpt:"private"}]};
 const stored=store.append(guest,chat.id,randomUUID(),"api_key=secret-fixture-value","retrieval",bad);
 assert.equal(stored.citations.length,1);
 const turn=store.read(guest,chat.id).turns[0];assert(!turn.question.includes("secret-fixture-value"));
 assert.equal(turn.mode,"retrieval");
 }finally{db.close();}
});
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
test("bounded private transcript import restores original Markdown/JSON pairs, no authority, URL, source or provider metadata",()=>{
 const db=new DatabaseSync(":memory:");try{let h=createDemoHistory(db,{sourceSlug:"ai-agent-fabric"});const imported=h.importTranscript(guest,{format:"markdown",text:"# Wiki Brain Chat Export\n<!-- title: Example transcript -->\n## User\nA question\n## Assistant\nAnswer https://example.invalid/path\n\n```md\n## User\n```"});
 const rows=h.read(guest,imported.id).turns;assert.equal(rows.length,1);assert.equal(rows[0].result.status,"imported-transcript");assert(rows[0].result.answer.includes("## User"));assert(!rows[0].result.answer.includes("https://"));assert.deepEqual(rows[0].result.citations,[]);assert.throws(()=>h.read(owner,imported.id));
 const payload={version:1,chat:{title:"Imported JSON",id:"foreign",isPinned:true},messages:[{role:"user",content:"api_key=private-fixture-secret",owner:"foreign"},{role:"assistant",content:"Imported answer",citations:[{path:"private/doc"}],model:"private-model",answerMode:"ai"}]};
 const j=h.importTranscript(guest,{format:"json",text:JSON.stringify(payload)});assert.notEqual(j.id,"foreign");assert.equal(j.pinned,false);assert(!JSON.stringify(h.read(guest,j.id)).includes("private-fixture-secret"));assert(!JSON.stringify(h.read(guest,j.id)).includes("private-model"));assert(!JSON.stringify(h.read(guest,j.id)).includes("private/doc"));
 assert.throws(()=>h.importTranscript(guest,{format:"json",text:JSON.stringify({messages:[{role:"system",content:"attack"},{role:"assistant",content:"a"}]})}));assert.throws(()=>h.importTranscript(guest,{format:"markdown",text:"## User\n"+ "x".repeat(70000)}));assert.equal(h.list(guest).length,2);h=createDemoHistory(db,{sourceSlug:"ai-agent-fabric"});assert.equal(h.read(guest,j.id).turns[0].result.status,"imported-transcript");}finally{db.close();}
});
test("multi-turn deletion validates entire owner selection atomically and preserves unrelated turns",()=>{
 const db=new DatabaseSync(":memory:");try{const h=createDemoHistory(db,{sourceSlug:"ai-agent-fabric"}),chat=h.create(guest),other=h.create(owner),a=randomUUID(),b=randomUUID(),c=randomUUID();for(const id of [a,b,c])h.append(guest,chat.id,id,"q","retrieval",result);h.append(owner,other.id,a,"o","retrieval",result);
 assert.throws(()=>h.removeTurns(owner,chat.id,[a,b]));assert.throws(()=>h.removeTurns(guest,chat.id,[a,randomUUID()]));assert.equal(h.read(guest,chat.id).turns.length,3);assert.equal(h.removeTurns(guest,chat.id,[a,b]),2);assert.deepEqual(h.read(guest,chat.id).turns.map(t=>t.requestId),[c]);assert.equal(h.read(owner,other.id).turns.length,1);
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


test("local opt-in typed Python relation history only accepts current-scope cited endpoints; hosted strips fields",()=>{
 const db=new DatabaseSync(":memory:"),hostedDb=new DatabaseSync(":memory:");try{
  const local=createDemoHistory(db,{sourceSlug:"local-project",relationRef:"a".repeat(40)}),chat=local.create(owner),source="local-project/a.py",target="local-project/b.py",ref="a".repeat(40);
  const fact={source,sourceSymbol:"caller",sourceLine:1,line:2,column:4,target,targetSymbol:"helper",targetLine:1,kind:"python-static-call"};
  const result={status:"retrieval-only",citations:[{path:source,ref},{path:target,ref},{path:"local-project/old.py",ref:"b".repeat(40)}],symbolRelations:[fact,{...fact,target:"other/secret.py"},{...fact,target:"local-project/old.py"},{...fact,targetSymbol:"sk-abcdefghijklmnopqrs123"},{...fact,kind:"dynamic-call"},{...fact,column:-1}],symbolRelationCoverage:{calls:1,inheritance:0,dynamic:0,unresolved:0,resolved:1}};
  const saved=local.append(owner,chat.id,randomUUID(),"q","retrieval",result);assert.deepEqual(saved.symbolRelations,[{...fact,ref}]);assert.deepEqual(saved.symbolRelationCoverage,result.symbolRelationCoverage);
  const host=createDemoHistory(hostedDb,{sourceSlug:"ai-agent-fabric"}),hostChat=host.create(owner),h=host.append(owner,hostChat.id,randomUUID(),"q","retrieval",result);assert.equal(h.symbolRelations,undefined);
 }finally{db.close();hostedDb.close();}
});

test("shared history, profiles, private import and stream parser use neutral runtime paths",()=>{
 const fs=require("node:fs"),path=require("node:path"),root=path.resolve(__dirname,"..");
 assert.equal(typeof require("../runtime/history").createDemoHistory,"function");
 assert.equal(typeof require("../runtime/profiles").createDemoProfiles,"function");
 assert.equal(typeof require("../runtime/chat-import").parseChatImport,"function");
 assert.equal(typeof require("../runtime/stream-protocol").readGroundedSse,"function");
 for(const name of ["history.js","profiles.js","chat-import.js","stream-protocol.js"]){
  assert(fs.statSync(path.join(root,"runtime",name)).isFile());
  assert(!fs.existsSync(path.join(root,"demo",name)));
 }
});
