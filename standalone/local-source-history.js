"use strict";
// Private local-only history partition. The caller must bind a verified
// authorization proof on every operation; this module does not activate a
// source, expose any HTTP route, or grant an OTP session additional access.
const {randomUUID}=require("node:crypto");
const {canonicalSourcePath}=require("../shared/source-access-policy");
const {createDemoHistory,safeText,serializeHistoryResult,hydrateHistoryArtifacts}=require("../runtime/history");
const {parseChatImport}=require("../runtime/chat-import");
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i,REF=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/,SHA=/^[a-f0-9]{64}$/;
const fail=()=>Error("Private source-scoped history unavailable");
const table=(db,name)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
const transaction=(db,fn)=>{db.exec("BEGIN IMMEDIATE");try{const result=fn();db.exec("COMMIT");return result;}catch(e){db.exec("ROLLBACK");throw e;}};
const validUuid=id=>{if(typeof id!=="string"||!UUID.test(id))throw fail();return id;};
const validSlug=slug=>typeof slug==="string"&&canonicalSourcePath(slug+"/file")===slug;
const permitted=(path,slug)=>typeof path==="string"&&path.length<=512&&canonicalSourcePath(path)===slug;
function registryOwner(db,{ownerSubject,workspaceIdentity,primarySlug}){
 if(!UUID.test(ownerSubject||"")||!SHA.test(workspaceIdentity||"")||!validSlug(primarySlug))throw fail();
 const meta=db.prepare("SELECT format,workspace_identity,owner_subject FROM local_source_registry_meta WHERE singleton=1").get();
 const primary=db.prepare("SELECT id,slug,descriptor_json FROM local_source_registry WHERE state='primary'").all();
 if(meta?.format!==1||meta.workspace_identity!==workspaceIdentity||meta.owner_subject!==ownerSubject||primary.length!==1||primary[0].slug!==primarySlug||!UUID.test(primary[0].id))throw fail();
 const desc=JSON.parse(primary[0].descriptor_json);if(desc.slug!==primarySlug||!REF.test(desc.ref||""))throw fail();
 return {...primary[0],ref:desc.ref};
}
function parseStored(raw,slug,ref=null){
 if(typeof raw!=="string"||Buffer.byteLength(raw)>128*1024)throw fail();
 const r=JSON.parse(raw),allowed=new Set(["status","answer","citations","graph","vectorMode","retrievalSources","retrievalStatus","symbolRelations","symbolRelationCoverage","tsRelationCoverage","jsAstCoverage","fallbackReason","provider","model","relatedQuestions","artifacts"]);
 if(!r||typeof r!=="object"||Array.isArray(r)||Object.keys(r).some(k=>!allowed.has(k))||!["grounded-ai","retrieval-only","no-evidence","imported-transcript"].includes(r.status)||!Array.isArray(r.citations)||r.citations.length>8||!Array.isArray(r.graph)||r.graph.length>30)throw fail();
 if(r.citations.some(c=>!c||!permitted(c.path,slug)||!REF.test(c.ref||"")||ref!==null&&c.ref!==ref)||r.graph.some(e=>!e||!permitted(e.source,slug)||!permitted(e.target,slug)))throw fail();
 if(r.retrievalSources!==undefined&&(!r.retrievalSources||Object.keys(r.retrievalSources).some(k=>!["fts","vector","graph"].includes(k))||Object.values(r.retrievalSources).some(v=>!Array.isArray(v)||v.length>20||v.some(p=>!permitted(p,slug)))))throw fail();
 if(r.symbolRelations!==undefined&&(!Array.isArray(r.symbolRelations)||r.symbolRelations.length>30||r.symbolRelations.some(e=>!e||!permitted(e.source,slug)||!permitted(e.target,slug)||!REF.test(e.ref||"")||ref!==null&&e.ref!==ref)))throw fail();
 if(r.status==="imported-transcript"&&(r.citations.length||r.graph.length||r.symbolRelations?.length))throw fail();
 const refs=[...new Set([...r.citations.map(c=>c.ref),...(r.symbolRelations||[]).map(e=>e.ref)])];if(refs.length>1)throw fail();
 return {result:hydrateHistoryArtifacts(r),inferredRef:refs[0]||null};
}
function scopeMarker(db,authority){
 const present=["local_history_scope","local_chat_source","local_chat_turn_ref"].map(n=>table(db,n));
 if(!present.some(Boolean))return null;if(!present.every(Boolean))throw fail();
 const primary=registryOwner(db,authority),row=db.prepare("SELECT format,owner_subject,workspace_identity,primary_source_id,primary_slug FROM local_history_scope WHERE singleton=1").get();
 if(row?.format!==1||row.owner_subject!==authority.ownerSubject||row.workspace_identity!==authority.workspaceIdentity||row.primary_source_id!==primary.id||row.primary_slug!==primary.slug)throw fail();
 return row;
}
function verifyLocalHistoryBindings(db,authority){
 const marker=scopeMarker(db,authority);if(!marker)return false;
 const legacy=db.prepare("SELECT source_slug FROM demo_history_source_scope WHERE singleton=1").get();
 if(legacy?.source_slug!==marker.primary_slug||db.prepare("PRAGMA foreign_key_check").get())throw fail();
 if(db.prepare("SELECT 1 FROM demo_chats c LEFT JOIN local_chat_source s ON s.chat_id=c.id AND s.subject=c.subject LEFT JOIN local_source_registry r ON r.id=s.source_id WHERE s.chat_id IS NULL OR c.subject<>? OR r.id IS NULL OR r.slug<>s.source_slug LIMIT 1").get(marker.owner_subject))throw fail();
 if(db.prepare("SELECT 1 FROM demo_chat_turns t LEFT JOIN local_chat_turn_ref v ON v.turn_id=t.id LEFT JOIN local_chat_source s ON s.chat_id=t.chat_id AND s.subject=t.subject WHERE v.turn_id IS NULL OR s.chat_id IS NULL OR t.subject<>? LIMIT 1").get(marker.owner_subject))throw fail();
 // A tampered serialization must not cross source scope even if the overall
 // SQLite file checksum was recomputed. Historical revisions remain valid.
 for(const row of db.prepare("SELECT t.result_json,s.source_slug,v.ref FROM demo_chat_turns t JOIN local_chat_source s ON s.chat_id=t.chat_id AND s.subject=t.subject JOIN local_chat_turn_ref v ON v.turn_id=t.id").iterate()){
  if(row.ref!==null&&!REF.test(row.ref))throw fail();const stored=parseStored(row.result_json,row.source_slug,row.ref);if(row.ref===null&&stored.inferredRef!==null)throw fail();
 }
 return true;
}
function migrateLocalHistory(db,authority){
 const primary=registryOwner(db,authority);
 if(scopeMarker(db,authority)){verifyLocalHistoryBindings(db,authority);return primary;}
 const cp=db.prepare("SELECT ref,state FROM local_knowledge_checkpoint WHERE slug=?").get(primary.slug);
 if(cp?.state!=="ready"||cp.ref!==primary.ref)throw fail();
 if(!table(db,"demo_chats")&&!table(db,"demo_history_source_scope")&&!table(db,"demo_chat_turns"))createDemoHistory(db,{sourceSlug:primary.slug,relationRef:primary.ref});
 db.exec("PRAGMA foreign_keys=ON");
 transaction(db,()=>{
  if(db.prepare("SELECT source_slug FROM demo_history_source_scope WHERE singleton=1").get()?.source_slug!==primary.slug||db.prepare("PRAGMA foreign_key_check").get()||db.prepare("SELECT 1 FROM demo_chats WHERE subject<>? LIMIT 1").get(authority.ownerSubject)||db.prepare("SELECT 1 FROM demo_chat_turns WHERE subject<>? LIMIT 1").get(authority.ownerSubject))throw fail();
  db.exec("CREATE TABLE local_history_scope(singleton INTEGER PRIMARY KEY CHECK(singleton=1),format INTEGER NOT NULL CHECK(format=1),owner_subject TEXT NOT NULL,workspace_identity TEXT NOT NULL,primary_source_id TEXT NOT NULL,primary_slug TEXT NOT NULL); CREATE TABLE local_chat_source(chat_id TEXT PRIMARY KEY,subject TEXT NOT NULL,source_id TEXT NOT NULL,source_slug TEXT NOT NULL,FOREIGN KEY(chat_id,subject) REFERENCES demo_chats(id,subject) ON DELETE CASCADE,FOREIGN KEY(source_id) REFERENCES local_source_registry(id)); CREATE INDEX local_chat_source_scope ON local_chat_source(subject,source_id,chat_id); CREATE TABLE local_chat_turn_ref(turn_id TEXT PRIMARY KEY,ref TEXT,FOREIGN KEY(turn_id) REFERENCES demo_chat_turns(id) ON DELETE CASCADE)");
  db.prepare("INSERT INTO local_history_scope VALUES(1,1,?,?,?,?)").run(authority.ownerSubject,authority.workspaceIdentity,primary.id,primary.slug);
  db.prepare("INSERT INTO local_chat_source SELECT id,subject,?,? FROM demo_chats").run(primary.id,primary.slug);
  const insert=db.prepare("INSERT INTO local_chat_turn_ref VALUES(?,?)");
  for(const row of db.prepare("SELECT id,result_json FROM demo_chat_turns").iterate())insert.run(row.id,parseStored(row.result_json,primary.slug).inferredRef);
  // No legacy row gets assigned to an arbitrary candidate. Missing
  // evidence on old turns is not attributed to the current revision.
  verifyLocalHistoryBindings(db,authority);
 });
 return primary;
}
function createLocalSourceHistory(db,{ownerSubject,workspaceIdentity,primarySlug,authorize,clock=()=>Date.now()}={}){
 if(typeof authorize!=="function")throw fail();
 const authority={ownerSubject,workspaceIdentity,primarySlug},primary=migrateLocalHistory(db,authority);
 db.exec("PRAGMA foreign_keys=ON");
 function forSource({sourceId,ref}={}){
  validUuid(sourceId);if(!REF.test(ref||""))throw fail();
  function proof(identity){
   if(identity?.verified!==true||identity.role!=="admin"||identity.clientId!=="ai-brain"||identity.identityProvider!=="local-owner"||identity.subject!==ownerSubject||sourceId!==primary.id&&identity.email!==null)throw fail();
   const grant=authorize(identity,{sourceId,ref});
   if(!grant||grant.sourceId!==sourceId||grant.ref!==ref||!validSlug(grant.slug))throw fail();
   const row=db.prepare("SELECT id,slug,state,descriptor_json FROM local_source_registry WHERE id=?").get(sourceId);
   if(!row||row.slug!==grant.slug||row.state==="disabled"||!["primary","registered"].includes(row.state))throw fail();
   const desc=JSON.parse(row.descriptor_json),cp=db.prepare("SELECT state,ref FROM local_knowledge_checkpoint WHERE slug=?").get(row.slug);
   if(desc.slug!==row.slug||desc.ref!==ref||cp?.state!=="ready"||cp.ref!==ref)throw fail();
   return {subject:identity.subject,slug:row.slug};
  }
  function row(identity,id){
   const {subject,slug}=proof(identity);validUuid(id);
   const v=db.prepare("SELECT c.id,c.title,c.pinned,c.created_at,c.updated_at FROM demo_chats c JOIN local_chat_source s ON s.chat_id=c.id AND s.subject=c.subject WHERE c.id=? AND c.subject=? AND s.source_id=? AND s.source_slug=?").get(id,subject,sourceId,slug);
   if(!v)throw fail();return {id:v.id,title:v.title,pinned:v.pinned===1,createdAt:v.created_at,updatedAt:v.updated_at,sourceId,sourceSlug:slug};
  }
  function list(identity){const {subject,slug}=proof(identity);return db.prepare("SELECT c.id,c.title,c.pinned,c.created_at,c.updated_at FROM demo_chats c JOIN local_chat_source s ON s.chat_id=c.id AND s.subject=c.subject WHERE c.subject=? AND s.source_id=? AND s.source_slug=? ORDER BY c.pinned DESC,c.updated_at DESC,c.id LIMIT 100").all(subject,sourceId,slug).map(v=>({id:v.id,title:v.title,pinned:v.pinned===1,createdAt:v.created_at,updatedAt:v.updated_at,sourceId,sourceSlug:slug}));}
  function createBound(identity,title){
   const {subject,slug}=proof(identity);if(db.prepare("SELECT count(*) n FROM demo_chats WHERE subject=?").get(subject).n>=100)throw Error("Chat limit reached");
   const id=randomUUID(),now=clock();db.prepare("INSERT INTO demo_chats(id,subject,title,created_at,updated_at) VALUES(?,?,?,?,?)").run(id,subject,title,now,now);
   db.prepare("INSERT INTO local_chat_source VALUES(?,?,?,?)").run(id,subject,sourceId,slug);return {id,subject,slug,now};
  }
  function create(identity){return transaction(db,()=>{const {id}=createBound(identity,"New chat");return row(identity,id);});}
  function read(identity,id){
   const chat=row(identity,id);
   const turns=db.prepare("SELECT t.request_id,t.question,t.mode,t.result_json,t.created_at,v.ref FROM demo_chat_turns t JOIN local_chat_turn_ref v ON v.turn_id=t.id WHERE t.chat_id=? AND t.subject=? ORDER BY t.created_at,t.rowid LIMIT 500").all(id,ownerSubject).map(v=>({requestId:v.request_id,question:v.question,mode:v.mode,result:parseStored(v.result_json,chat.sourceSlug,v.ref).result,sourceRef:v.ref,createdAt:v.created_at}));
   return {chat,turns};
  }
  function rename(identity,id,title){return transaction(db,()=>{row(identity,id);const cleaned=safeText(title,80).trim();if(!cleaned)throw fail();db.prepare("UPDATE demo_chats SET title=?,updated_at=? WHERE id=? AND subject=?").run(cleaned,clock(),id,ownerSubject);return row(identity,id);});}
  function pin(identity,id,pinned){return transaction(db,()=>{row(identity,id);if(typeof pinned!=="boolean")throw fail();db.prepare("UPDATE demo_chats SET pinned=?,updated_at=? WHERE id=? AND subject=?").run(pinned?1:0,clock(),id,ownerSubject);return row(identity,id);});}
  function remove(identity,id){return transaction(db,()=>{row(identity,id);return db.prepare("DELETE FROM demo_chats WHERE id=? AND subject=?").run(id,ownerSubject).changes===1;});}
  function removeTurns(identity,id,requestIds){return transaction(db,()=>{row(identity,id);if(!Array.isArray(requestIds)||requestIds.length<1||requestIds.length>40||new Set(requestIds).size!==requestIds.length)throw fail();for(const value of requestIds)validUuid(value);const del=db.prepare("DELETE FROM demo_chat_turns WHERE chat_id=? AND subject=? AND request_id=?");for(const value of requestIds)if(del.run(id,ownerSubject,value).changes!==1)throw fail();return requestIds.length;});}
  const removeTurn=(identity,id,requestId)=>removeTurns(identity,id,[requestId])===1;
  function insertTurn({id,subject,now},requestId,question,mode,json){const turnId=randomUUID();db.prepare("INSERT INTO demo_chat_turns VALUES(?,?,?,?,?,?,?,?)").run(turnId,id,subject,requestId,question,mode,json,now);db.prepare("INSERT INTO local_chat_turn_ref VALUES(?,?)").run(turnId,ref);}
  function importTranscript(identity,{format,text}={}){proof(identity);const parsed=parseChatImport(text,format);return transaction(db,()=>{const bound=createBound(identity,safeText(parsed.title,80));for(const turn of parsed.turns)insertTurn(bound,randomUUID(),safeText(turn.question,1000),"retrieval",JSON.stringify({status:"imported-transcript",answer:safeText(turn.answer,16000),citations:[],graph:[],vectorMode:""}));return row(identity,bound.id);});}
  function completed(identity,id,requestId){
   const chat=row(identity,id);validUuid(requestId);
   const v=db.prepare("SELECT t.question,t.mode,t.result_json,r.ref,r.turn_id FROM demo_chat_turns t LEFT JOIN local_chat_turn_ref r ON r.turn_id=t.id WHERE t.chat_id=? AND t.subject=? AND t.request_id=?").get(id,ownerSubject,requestId);
   if(!v)return null;if(!v.turn_id||v.ref!==ref)throw Error("Request identifier belongs to a different or unknown revision");
   return {question:v.question,mode:v.mode,result:parseStored(v.result_json,chat.sourceSlug,ref).result};
  }
  function ensureCapacity(identity,id){row(identity,id);if(db.prepare("SELECT count(*) n FROM demo_chat_turns WHERE chat_id=? AND subject=?").get(id,ownerSubject).n>=500)throw Error("Chat message limit reached");}
  function context(identity,id,requestedRef){const chat=row(identity,id);if(requestedRef!==ref)throw fail();const turns=[];let remaining=3600;for(const v of db.prepare("SELECT t.question,t.result_json FROM demo_chat_turns t JOIN local_chat_turn_ref r ON r.turn_id=t.id WHERE t.chat_id=? AND t.subject=? AND r.ref=? ORDER BY t.created_at DESC,t.rowid DESC LIMIT 8").all(id,ownerSubject,ref)){const {result:r}=parseStored(v.result_json,chat.sourceSlug,ref);if(r.status!=="grounded-ai"||!r.citations.length)continue;const question=safeText(v.question,600),answer=safeText(r.answer,1200),bytes=Buffer.byteLength(JSON.stringify({question,answer}));if(bytes>remaining)break;turns.unshift({question,answer});remaining-=bytes;if(turns.length===3)break;}return turns;}
  function append(identity,id,requestId,question,mode,result){
   return transaction(db,()=>{const chat=row(identity,id);validUuid(requestId);if(typeof question!=="string"||!question.trim()||question.length>1000||!["retrieval","ai"].includes(mode)||!Array.isArray(result?.citations)||result.citations.some(c=>!c||!permitted(c.path,chat.sourceSlug)||c.ref!==ref)||result.status==="grounded-ai"&&!result.citations.length)throw fail();
    if(result.graph!==undefined&&(!Array.isArray(result.graph)||result.graph.some(e=>!e||!permitted(e.source,chat.sourceSlug)||!permitted(e.target,chat.sourceSlug)))||result.retrievalSources!==undefined&&(!result.retrievalSources||Object.values(result.retrievalSources).some(paths=>!Array.isArray(paths)||paths.some(p=>!permitted(p,chat.sourceSlug))))||result.symbolRelations!==undefined&&(!Array.isArray(result.symbolRelations)||result.symbolRelations.some(e=>!e||!permitted(e.source,chat.sourceSlug)||!permitted(e.target,chat.sourceSlug)||e.ref!==ref)))throw fail();
    const redacted=safeText(question,1000),existing=completed(identity,id,requestId);if(existing){if(existing.question!==redacted||existing.mode!==mode)throw Error("Request id conflict");return existing.result;}
    ensureCapacity(identity,id);const json=serializeHistoryResult(result,mode,p=>permitted(p,chat.sourceSlug),ref);parseStored(json,chat.sourceSlug,ref);
    const now=clock();insertTurn({id,subject:ownerSubject,now},requestId,redacted,mode,json);const title=chat.title==="New chat"?redacted.replace(/\s+/g," ").trim().slice(0,60)||"New chat":chat.title;
    db.prepare("UPDATE demo_chats SET title=?,updated_at=? WHERE id=? AND subject=?").run(title,now,id,ownerSubject);proof(identity);return JSON.parse(json);
   });
  }
  return Object.freeze({list,create,read,rename,pin,remove,removeTurn,removeTurns,importTranscript,completed,append,ensureCapacity,context});
 }
 return Object.freeze({forSource,primarySourceId:primary.id});
}
module.exports={createLocalSourceHistory,verifyLocalHistoryBindings};
