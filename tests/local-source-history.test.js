"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),{DatabaseSync}=require("node:sqlite"),{randomUUID}=require("node:crypto"),{createDemoHistory}=require("../runtime/history"),{createLocalSourceHistory,verifyLocalHistoryBindings}=require("../standalone/local-source-history");
function fixture(){
 const db=new DatabaseSync(":memory:"),ownerSubject=randomUUID(),primary={sourceId:randomUUID(),slug:"primary",ref:"a".repeat(40)},candidate={sourceId:randomUUID(),slug:"candidate",ref:"b".repeat(40)},authority={ownerSubject,workspaceIdentity:"f".repeat(64),primarySlug:primary.slug};
 const owner={subject:ownerSubject,verified:true,role:"admin",clientId:"ai-brain",identityProvider:"local-owner",email:null},otp={...owner,email:"fixture@example.invalid"},legacy=createDemoHistory(db,{sourceSlug:primary.slug,relationRef:primary.ref});
 db.exec("CREATE TABLE local_source_registry_meta(singleton INTEGER PRIMARY KEY,format INTEGER,workspace_identity TEXT,owner_subject TEXT); CREATE TABLE local_source_registry(id TEXT PRIMARY KEY,slug TEXT UNIQUE,state TEXT,descriptor_json TEXT); CREATE TABLE local_knowledge_checkpoint(slug TEXT PRIMARY KEY,ref TEXT,state TEXT)");
 db.prepare("INSERT INTO local_source_registry_meta VALUES(1,1,?,?)").run(authority.workspaceIdentity,authority.ownerSubject);
 for(const [record,state] of [[primary,"primary"],[candidate,"registered"]]){db.prepare("INSERT INTO local_source_registry VALUES(?,?,?,?)").run(record.sourceId,record.slug,state,JSON.stringify({slug:record.slug,ref:record.ref}));db.prepare("INSERT INTO local_knowledge_checkpoint VALUES(?,?,'ready')").run(record.slug,record.ref);}
 const approved=new Map([[primary.sourceId,{...primary}],[candidate.sourceId,{...candidate}]]);
 const authorize=(identity,{sourceId,ref})=>{const proof=approved.get(sourceId);return identity.subject===ownerSubject&&proof?.ref===ref?proof:null;};
 const store=()=>createLocalSourceHistory(db,{...authority,authorize});
 const grounded=(source,answer="Grounded answer.")=>({status:"grounded-ai",answer,citations:[{path:source.slug+"/README.md",ref:source.ref,title:"Readme",excerpt:"fixture",channels:["fts"]}],graph:[],retrievalSources:{fts:[source.slug+"/README.md"],vector:[],graph:[]},retrievalStatus:{fts:"ready",vector:"unavailable",graph:"ready"},provider:"fixture",model:"fixture"});
 return {db,authority,owner,otp,primary,candidate,legacy,approved,store,grounded};
}
test("legacy migration keeps primary IDs, titles, pins, turns and exact ref; dormant old handles cannot expose candidate chats",()=>{
 const f=fixture(),{db,owner,primary,candidate,legacy,grounded}=f;
 try{
  const old=legacy.create(owner),oldReq=randomUUID(),unknownReq=randomUUID();legacy.append(owner,old.id,oldReq,"Old question","ai",grounded(primary,"Old answer"));legacy.append(owner,old.id,unknownReq,"No evidence","retrieval",{status:"no-evidence",citations:[],graph:[]});legacy.rename(owner,old.id,"Legacy title");legacy.pin(owner,old.id,true);
  const store=f.store(),a=store.forSource(primary),b=store.forSource(candidate);assert.equal(store.primarySourceId,primary.sourceId);assert.equal(a.list(owner)[0].id,old.id);assert.equal(a.list(owner)[0].title,"Legacy title");assert.equal(a.list(owner)[0].pinned,true);assert.deepEqual(b.list(owner),[]);
  const turns=a.read(owner,old.id).turns;assert.equal(turns[0].sourceRef,primary.ref);assert.equal(turns[0].result.answer,"Old answer");assert.equal(turns[1].sourceRef,null);assert.equal(a.completed(owner,old.id,oldReq).result.answer,"Old answer");assert.throws(()=>a.completed(owner,old.id,unknownReq),/unknown revision/);
  const newChat=b.create(owner),requestId=randomUUID();b.append(owner,newChat.id,requestId,"Candidate question","ai",grounded(candidate));assert.deepEqual(a.list(owner).map(x=>x.id),[old.id]);assert.equal(b.read(owner,newChat.id).turns[0].sourceRef,candidate.ref);assert.equal(b.completed(owner,newChat.id,requestId).result.answer,"Grounded answer.");
  assert.throws(()=>createDemoHistory(db,{sourceSlug:primary.slug}),/authorized store/);assert.throws(()=>legacy.list(owner),/authorized store/);assert.throws(()=>legacy.read(owner,newChat.id),/authorized store/);assert.throws(()=>legacy.create(owner),/authorized store/);
  assert.equal(f.store().forSource(candidate).read(owner,newChat.id).turns.length,1);assert(verifyLocalHistoryBindings(db,f.authority));
 }finally{db.close();}
});
test("all history operations are owner and source scoped, exact-ref append and replay, fresh context, primary-only OTP and revoked source",()=>{
 const f=fixture(),{db,owner,otp,primary,candidate,grounded}=f;
 try{
  const store=f.store(),a=store.forSource(primary),b=store.forSource(candidate),chatA=a.create(owner),chatB=b.create(owner),request=randomUUID();
  a.append(owner,chatA.id,request,"A?","ai",grounded(primary,"A answer"));b.append(owner,chatB.id,request,"B?","ai",grounded(candidate,"B answer"));
  for(const attempt of [()=>a.read(owner,chatB.id),()=>a.rename(owner,chatB.id,"wrong"),()=>a.pin(owner,chatB.id,true),()=>a.remove(owner,chatB.id),()=>a.removeTurn(owner,chatB.id,request),()=>a.removeTurns(owner,chatB.id,[request]),()=>a.completed(owner,chatB.id,request),()=>a.ensureCapacity(owner,chatB.id),()=>a.append(owner,chatB.id,randomUUID(),"wrong","ai",grounded(primary)),()=>a.context(owner,chatB.id,primary.ref),()=>b.list(otp),()=>b.create(otp),()=>a.list({...owner,subject:randomUUID()}),()=>a.list({...owner,role:"demo"}),()=>a.list({...owner,verified:false})])assert.throws(attempt);
  assert.equal(a.list(otp)[0].id,chatA.id);assert.equal(a.read(otp,chatA.id).turns.length,1);assert.throws(()=>a.append(owner,chatA.id,randomUUID(),"wrong ref","ai",grounded({...primary,ref:candidate.ref})));assert.throws(()=>a.append(owner,chatA.id,randomUUID(),"foreign","retrieval",grounded(candidate)));assert.throws(()=>a.append(owner,chatA.id,randomUUID(),"graph foreign","ai",{...grounded(primary),graph:[{source:primary.slug+"/README.md",target:candidate.slug+"/README.md"}]}));
  assert.deepEqual(a.context(owner,chatA.id,primary.ref),[{question:"A?",answer:"A answer"}]);assert.deepEqual(b.context(owner,chatB.id,candidate.ref),[{question:"B?",answer:"B answer"}]);
  assert.equal(a.append(owner,chatA.id,request,"A?","ai",grounded(primary)).answer,"A answer");assert.throws(()=>a.append(owner,chatA.id,request,"different","ai",grounded(primary)),/conflict/);
  const imported=b.importTranscript(owner,{format:"markdown",text:"# Imported\n\n## Question\n\nWhat?\n\n## Answer\n\nUnverified answer."});assert.equal(b.read(owner,imported.id).turns[0].result.status,"imported-transcript");assert.deepEqual(b.context(owner,imported.id,candidate.ref),[]);assert.throws(()=>a.read(owner,imported.id));
  const next={...primary,ref:"c".repeat(40)};f.approved.set(primary.sourceId,next);db.prepare("UPDATE local_source_registry SET descriptor_json=? WHERE id=?").run(JSON.stringify({slug:primary.slug,ref:next.ref}),primary.sourceId);db.prepare("UPDATE local_knowledge_checkpoint SET ref=? WHERE slug=?").run(next.ref,primary.slug);
  assert.throws(()=>a.list(owner));const revised=store.forSource(next);assert.equal(revised.read(owner,chatA.id).turns[0].sourceRef,primary.ref);assert.deepEqual(revised.context(owner,chatA.id,next.ref),[]);assert.throws(()=>revised.completed(owner,chatA.id,request),/different or unknown revision/);
  const newer=randomUUID();revised.append(owner,chatA.id,newer,"New?","ai",grounded(next,"New answer"));assert.deepEqual(revised.context(owner,chatA.id,next.ref),[{question:"New?",answer:"New answer"}]);assert.equal(revised.removeTurns(owner,chatA.id,[newer]),1);assert.equal(revised.read(owner,chatA.id).turns.length,1);
  f.approved.delete(candidate.sourceId);assert.throws(()=>b.read(owner,chatB.id));f.approved.set(candidate.sourceId,candidate);db.prepare("UPDATE local_source_registry SET state='disabled' WHERE id=?").run(candidate.sourceId);assert.throws(()=>b.read(owner,chatB.id));assert(verifyLocalHistoryBindings(db,f.authority));assert.equal(revised.remove(owner,chatA.id),true);assert.equal(db.prepare("SELECT count(*) n FROM local_chat_source WHERE chat_id=?").get(chatA.id).n,0);
 }finally{db.close();}
});
test("foreign legacy rows, mismatched owner and source binding fail atomically; corrupted mapping or revision fails backup verification",()=>{
 const f=fixture(),{db,legacy,owner,primary,candidate,grounded}=f;
 try{
  const rogue=legacy.create({...owner,subject:randomUUID()});assert.throws(()=>f.store());assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name='local_history_scope'").get(),undefined);legacy.remove({...owner,subject:db.prepare("SELECT subject FROM demo_chats WHERE id=?").get(rogue.id).subject},rogue.id);
  const chat=legacy.create(owner);legacy.append(owner,chat.id,randomUUID(),"Legacy","ai",grounded(primary));
  assert.throws(()=>createLocalSourceHistory(db,{...f.authority,ownerSubject:randomUUID(),authorize:()=>null}));assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name='local_history_scope'").get(),undefined);
  f.store();const row=db.prepare("SELECT * FROM local_chat_source").get();db.prepare("UPDATE local_chat_source SET source_id=? WHERE chat_id=?").run(candidate.sourceId,chat.id);assert.throws(()=>verifyLocalHistoryBindings(db,f.authority));db.prepare("UPDATE local_chat_source SET source_id=? WHERE chat_id=?").run(row.source_id,chat.id);
  db.exec("UPDATE local_chat_turn_ref SET ref=NULL");assert.throws(()=>verifyLocalHistoryBindings(db,f.authority));db.prepare("UPDATE local_chat_turn_ref SET ref=?").run(primary.ref);assert(verifyLocalHistoryBindings(db,f.authority));
  assert.throws(()=>verifyLocalHistoryBindings(db,{...f.authority,workspaceIdentity:"1".repeat(64)}));
 }finally{db.close();}
});
