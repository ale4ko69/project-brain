"use strict";
// Hosted-only revision binding. Keep original chat/turn IDs and bodies in
// the same private history DB; classify legacy provenance, never rewrite it.
const {randomUUID}=require("node:crypto"),{canonicalSourcePath}=require("../shared/source-access-policy"),{safeText,containsCredential,serializeHistoryResult}=require("../runtime/history"),{parseChatImport}=require("../runtime/chat-import");
const F="ai-agent-fabric",REF=/^[a-f0-9]{40}$/,UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail=()=>Object.assign(Error("Fabric conversation unavailable"),{publicCode:"source-unavailable"}),own=i=>{if(i?.verified!==true||i.clientId!=="ai-brain"||!["admin","demo"].includes(i.role)||!UUID.test(i.subject??""))throw fail();return i.subject;},permit=p=>typeof p==="string"&&p.length<=512&&canonicalSourcePath(p)===F&&!containsCredential(p);
function archivedProjection(json,source=F){
 const unavailable=()=>({status:"unavailable-legacy-result",answer:null,citations:[]});
 if(typeof json!=="string"||Buffer.byteLength(json)>128*1024)return unavailable();
 try{const r=JSON.parse(json);if(!r||typeof r!=="object"||Array.isArray(r)||!["retrieval-only","grounded-ai","no-evidence","imported-transcript"].includes(r.status)||!Array.isArray(r.citations)||r.citations.length>8||r.citations.some(c=>!c||typeof c.path!=="string"||c.path.length>512||canonicalSourcePath(c.path)!==source||containsCredential(c.path)||!REF.test(c.ref??""))||["grounded-ai","imported-transcript"].includes(r.status)&&typeof r.answer!=="string")return unavailable();
  return {status:r.status,answer:["grounded-ai","imported-transcript"].includes(r.status)?safeText(r.answer,16000):null,citations:r.citations.map(c=>({path:c.path,ref:c.ref,title:safeText(c.title,512),excerpt:safeText(c.excerpt,2000)}))};
 }catch{return unavailable();}
}
// Accept only existing hosted serializer fields, including older records
// which omit optional fields now populated by the serializer. Never treat
// arbitrary extra fields or unredacted credential text as active history.
function sameStoredSubset(raw,canonical){
 if(raw===null||typeof raw!=="object")return raw===canonical;
 if(Array.isArray(raw))return Array.isArray(canonical)&&raw.length===canonical.length&&raw.every((v,i)=>sameStoredSubset(v,canonical[i]));
 return canonical&&typeof canonical==="object"&&!Array.isArray(canonical)&&Object.keys(raw).every(k=>Object.hasOwn(canonical,k)&&sameStoredSubset(raw[k],canonical[k]));
}
function activeResult(row){
 try{if(typeof row.result_json!=="string"||Buffer.byteLength(row.result_json)>128*1024||!["ai","retrieval"].includes(row.mode))return null;const r=JSON.parse(row.result_json);
  if(!r||typeof r!=="object"||Array.isArray(r)||!Array.isArray(r.citations)||r.citations.some(c=>!c||!permit(c.path)||!REF.test(c.ref??""))||containsCredential(row.result_json))return null;
  if(r.status==="imported-transcript"){const canonical={status:"imported-transcript",answer:safeText(r.answer,16000),citations:[],graph:[],vectorMode:""};return row.mode==="retrieval"&&typeof r.answer==="string"&&r.answer.trim()&&sameStoredSubset(r,canonical)?r:null;}
  if(r.status==="grounded-ai"&&(!r.citations.length||typeof r.answer!=="string"||!r.answer.trim()))return null;
  const canonical=JSON.parse(serializeHistoryResult(r,row.mode,permit));return sameStoredSubset(r,canonical)?r:null;
 }catch{return null;}
}
function classify(rows,ref,paths){
 const refs=new Set();let unknown=false,foreign=false;
 if(!rows.length)return {kind:"unknown",ref:null};
 for(const row of rows){const r=activeResult(row);if(!r){unknown=true;continue;}
  if(!r||!["retrieval-only","grounded-ai","no-evidence","imported-transcript"].includes(r.status)||!Array.isArray(r.citations)||!r.citations.length){unknown=true;continue;}
  for(const c of r.citations){if(!c||!REF.test(c.ref??"")||!permit(c.path)){foreign=true;continue;}refs.add(c.ref);if(c.ref===ref&&!paths.has(c.path))unknown=true;}
 }
 if(foreign||refs.size>1)return {kind:"mixed",ref:null};
 return unknown||refs.size!==1?{kind:"unknown",ref:null}:{kind:"recorded",ref:[...refs][0]};
}
function createFabricHistory({db,base,ref,indexedPaths,readPage=null,historical=null,clock=Date.now}={}){
 if(!db||!base||!REF.test(ref??"")||!Array.isArray(indexedPaths)||!indexedPaths.length||indexedPaths.some(p=>!permit(p))||new Set(indexedPaths).size!==indexedPaths.length)throw fail();
 const paths=new Set(indexedPaths),tx=fn=>{db.exec("BEGIN IMMEDIATE");try{const v=fn();db.exec("COMMIT");return v;}catch(e){db.exec("ROLLBACK");throw e;}};
 db.exec("PRAGMA foreign_keys=ON; CREATE TABLE IF NOT EXISTS hosted_fabric_chat_scope(chat_id TEXT PRIMARY KEY,subject TEXT NOT NULL,ref TEXT,kind TEXT NOT NULL CHECK(kind IN ('selected','recorded','unknown','mixed')),CHECK((kind IN ('selected','recorded') AND ref IS NOT NULL) OR (kind IN ('unknown','mixed') AND ref IS NULL)),FOREIGN KEY(chat_id,subject) REFERENCES demo_chats(id,subject) ON DELETE CASCADE);CREATE INDEX IF NOT EXISTS hosted_fabric_chat_scope_owner ON hosted_fabric_chat_scope(subject,ref)");
 const insert=db.prepare("INSERT INTO hosted_fabric_chat_scope VALUES(?,?,?,?)");
 // One transaction, preserve IDs and source data. Newly seen rows (e.g. a
 // rollback legacy chat) are classified without reassigning existing bindings.
 tx(()=>{for(const chat of db.prepare("SELECT c.id,c.subject FROM demo_chats c LEFT JOIN hosted_fabric_chat_scope s ON s.chat_id=c.id WHERE s.chat_id IS NULL").all()){
  const result=classify(db.prepare("SELECT result_json,mode FROM demo_chat_turns WHERE chat_id=? AND subject=? ORDER BY created_at,rowid").all(chat.id,chat.subject),ref,paths);insert.run(chat.id,chat.subject,result.ref,result.kind);
 }
 if(db.prepare("PRAGMA foreign_key_check(hosted_fabric_chat_scope)").get())throw fail();
 for(const r of db.prepare("SELECT chat_id,subject,ref,kind FROM hosted_fabric_chat_scope").all()){
  if(!["selected","recorded"].includes(r.kind))continue;
  if(!REF.test(r.ref??""))throw fail();
  // A rollback may have appended via the legacy handler. Never expose
  // unexpected citation refs as active just because the chat had a binding.
  const rows=db.prepare("SELECT result_json,mode FROM demo_chat_turns WHERE chat_id=? AND subject=? ORDER BY created_at,rowid").all(r.chat_id,r.subject);
  let invalid=null;for(const row of rows){const value=activeResult(row);if(!value){invalid="unknown";break;}
   if(!Array.isArray(value?.citations)||value.status==="grounded-ai"&&!value.citations.length){invalid="unknown";break;}
   if(value.citations.some(c=>!c||!permit(c.path)||c.ref!==r.ref)){invalid="mixed";break;}
   if(r.ref===ref&&value.citations.some(c=>!paths.has(c.path))){invalid="unknown";break;}
  }
  if(r.kind==="recorded"&&!invalid){const reclassified=classify(rows,ref,paths);if(reclassified.kind!=="recorded"||reclassified.ref!==r.ref)invalid=reclassified.kind==="mixed"?"mixed":"unknown";}
  if(invalid)db.prepare("UPDATE hosted_fabric_chat_scope SET ref=NULL,kind=? WHERE chat_id=? AND subject=?").run(invalid,r.chat_id,r.subject);
 }
 });
 const binding=(identity,id)=>{if(!UUID.test(id??""))throw fail();const s=db.prepare("SELECT ref,kind FROM hosted_fabric_chat_scope WHERE chat_id=? AND subject=?").get(id,own(identity));if(!s)throw fail();return s;};
 const isCurrent=s=>s.ref===ref&&["selected","recorded"].includes(s.kind);
 const guard=(i,id)=>{if(!isCurrent(binding(i,id)))throw fail();};
 const shape=v=>({id:v.id,title:safeText(v.title,80),pinned:v.pinned===1,createdAt:v.created_at,updatedAt:v.updated_at});
 function list(i){return db.prepare("SELECT c.* FROM demo_chats c JOIN hosted_fabric_chat_scope s ON s.chat_id=c.id AND s.subject=c.subject WHERE c.subject=? AND s.ref=? AND s.kind IN ('selected','recorded') ORDER BY c.pinned DESC,c.updated_at DESC,c.id LIMIT 100").all(own(i),ref).map(shape);}
 function allocate(i,title,turns=[]){const subject=own(i),id=randomUUID(),now=clock();return tx(()=>{
  if(db.prepare("SELECT count(*) n FROM demo_chats WHERE subject=?").get(subject).n>=500||db.prepare("SELECT count(*) n FROM hosted_fabric_chat_scope WHERE subject=? AND ref=?").get(subject,ref).n>=100)throw fail();
  db.prepare("INSERT INTO demo_chats(id,subject,title,created_at,updated_at) VALUES(?,?,?,?,?)").run(id,subject,title,now,now);insert.run(id,subject,ref,"selected");
  const append=db.prepare("INSERT INTO demo_chat_turns VALUES(?,?,?,?,?,?,?,?)");for(const turn of turns)append.run(randomUUID(),id,subject,randomUUID(),safeText(turn.question,1000),"retrieval",JSON.stringify({status:"imported-transcript",answer:safeText(turn.answer,16000),citations:[],graph:[],vectorMode:""}),now);
  return shape(db.prepare("SELECT * FROM demo_chats WHERE id=? AND subject=?").get(id,subject));
 });}
 const history={list,create:i=>allocate(i,"New chat"),importTranscript(i,{format,text}={}){own(i);const parsed=parseChatImport(text,format);return allocate(i,safeText(parsed.title,80),parsed.turns);}};
 for(const method of ["rename","pin","remove","removeTurn","removeTurns","ensureCapacity"])history[method]=(i,id,...args)=>{guard(i,id);return base[method](i,id,...args);};
 const quarantine=(i,id)=>{db.prepare("UPDATE hosted_fabric_chat_scope SET ref=NULL,kind='unknown' WHERE chat_id=? AND subject=?").run(id,own(i));throw fail();};
 function checkedRows(i,id,clause="",args=[]){const rows=db.prepare("SELECT result_json,mode FROM demo_chat_turns WHERE chat_id=? AND subject=? "+clause).all(id,own(i),...args);for(const row of rows){const r=activeResult(row);if(!r||r.citations.some(c=>c.ref!==ref||!paths.has(c.path)))quarantine(i,id);}}
 history.read=(i,id)=>{guard(i,id);checkedRows(i,id);return base.read(i,id);};
 history.completed=(i,id,requestId)=>{guard(i,id);if(!UUID.test(requestId??""))throw fail();checkedRows(i,id,"AND request_id=?",[requestId]);return base.completed(i,id,requestId);};
 history.context=(i,id,requested)=>{guard(i,id);if(requested!==ref)return [];checkedRows(i,id,"ORDER BY created_at DESC,rowid DESC LIMIT 8");return base.context(i,id,ref);};
 history.append=(i,id,requestId,q,mode,result)=>{guard(i,id);if(!Array.isArray(result?.citations)||result.citations.some(c=>!c||c.ref!==ref||!paths.has(c.path))||result.status==="grounded-ai"&&!result.citations.length)throw fail();db.prepare("UPDATE hosted_fabric_chat_scope SET kind='selected' WHERE chat_id=? AND subject=? AND ref=? AND kind='recorded'").run(id,own(i),ref);return base.append(i,id,requestId,q,mode,result);};
 function archived(i,id){const s=binding(i,id);if(isCurrent(s))throw fail();return s;}
 function hasCitation(i,id,p,requested){for(const row of db.prepare("SELECT result_json FROM demo_chat_turns WHERE chat_id=? AND subject=?").iterate(id,own(i))){if(archivedProjection(row.result_json).citations.some(c=>c.path===p&&c.ref===requested))return true;}return false;}
 const archive=Object.freeze({
  list(i,offset=0){if(!Number.isSafeInteger(offset)||offset<0||offset>500||offset%100!==0)throw fail();const subject=own(i),predicate="c.subject=? AND (s.ref IS NULL OR s.ref<>?)";const count=db.prepare("SELECT count(*) n FROM demo_chats c JOIN hosted_fabric_chat_scope s ON s.chat_id=c.id AND s.subject=c.subject WHERE "+predicate).get(subject,ref).n;
   return {total:count,offset,chats:db.prepare("SELECT c.*,s.ref,s.kind FROM demo_chats c JOIN hosted_fabric_chat_scope s ON s.chat_id=c.id AND s.subject=c.subject WHERE "+predicate+" ORDER BY c.updated_at DESC,c.id LIMIT 100 OFFSET ?").all(subject,ref,offset).map(r=>({...shape(r),ref:r.ref,provenance:r.kind,readOnly:true}))};
  },
  read(i,id,offset=0){const s=archived(i,id),subject=own(i);if(!Number.isSafeInteger(offset)||offset<0||offset>500||offset%20!==0)throw fail();const chat=shape(db.prepare("SELECT * FROM demo_chats WHERE id=? AND subject=?").get(id,subject)),total=db.prepare("SELECT count(*) n FROM demo_chat_turns WHERE chat_id=? AND subject=?").get(id,subject).n;
   const turns=db.prepare("SELECT request_id,question,mode,result_json,created_at FROM demo_chat_turns WHERE chat_id=? AND subject=? ORDER BY created_at,rowid LIMIT 20 OFFSET ?").all(id,subject,offset).map(v=>({requestId:v.request_id,question:safeText(v.question,1000),mode:v.mode,result:archivedProjection(v.result_json),createdAt:v.created_at}));
   return {scope:{slug:F,ref:s.ref,provenance:s.kind,readOnly:true,currentCitationRef:typeof readPage==="function"?ref:null,historicalCitationRefs:historical?historical.refs().filter(r=>r!==ref):[]},chat,total,offset,turns};},
  page(i,id,p,requested){archived(i,id);if(typeof readPage!=="function"||requested!==ref||!paths.has(p)||!hasCitation(i,id,p,requested))throw fail();const result=readPage(F,p,requested);if(result?.path!==p||result.ref!==requested)throw fail();return result;},
  async historicalPage(i,id,p,requested,opts){archived(i,id);if(!historical||requested===ref||!permit(p)||!REF.test(requested??"")||!hasCitation(i,id,p,requested))throw fail();return historical.open(F,p,requested,opts);}

 });
 return Object.freeze({history:Object.freeze(history),archive});
}
module.exports={createFabricHistory,archivedProjection};
