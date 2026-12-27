"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{DatabaseSync}=require("node:sqlite"),{randomUUID}=require("node:crypto");
const {createDemoHistory}=require("../runtime/history");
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
