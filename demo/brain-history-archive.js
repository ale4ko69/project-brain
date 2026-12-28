"use strict";
// Brain has always stored each exact revision in a separate private history
// database. Archive reads those approved old stores, never copies/rebinds IDs.
const fs=require("node:fs"),path=require("node:path"),{DatabaseSync}=require("node:sqlite"),{safeText,containsCredential}=require("../runtime/history"),{canonicalSourcePath}=require("../shared/source-access-policy"),{archivedProjection}=require("./fabric-history");
const B="project-brain",REF=/^[a-f0-9]{40}$/,UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,fail=()=>Error("Archived Brain conversation unavailable");
const own=i=>{if(i?.verified!==true||i.clientId!=="ai-brain"||!["admin","demo"].includes(i.role)||!UUID.test(i.subject??""))throw fail();return i.subject;},shape=(r,ref)=>({id:r.id,title:safeText(r.title,80),pinned:r.pinned===1,createdAt:r.created_at,updatedAt:r.updated_at,ref,provenance:"recorded",readOnly:true});
function createBrainHistoryArchive({root,registry,activeRef,loadHistorical}={}){
 if(!REF.test(activeRef??"")||typeof registry?.descriptorFor!=="function"||typeof registry?.snapshots!=="function"||typeof loadHistorical!=="function")throw fail();
 const oldDescriptor=ref=>{if(!REF.test(ref??"")||ref===activeRef)throw fail();const d=registry.descriptorFor(ref);if(!d||d.expected?.ref!==ref)throw fail();return d;};
 function open(ref,{optional=false,descriptor=null}={}){
  if(descriptor){if(ref===activeRef||descriptor.expected?.ref!==ref)throw fail();}else oldDescriptor(ref);const file=path.join(root,"project-brain-chat-"+ref+".sqlite");let s;try{s=fs.lstatSync(file);}catch(e){if(optional&&e.code==="ENOENT")return null;throw e;}
  if(!s.isFile()||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o077)!==0||s.nlink!==1||fs.realpathSync(file)!==file)throw fail();
  for(const suffix of ["-wal","-shm"]){const q=file+suffix;if(fs.existsSync(q)){const a=fs.lstatSync(q);if(!a.isFile()||a.isSymbolicLink()||a.uid!==process.getuid()||(a.mode&0o077)!==0||a.nlink!==1)throw fail();}}const db=new DatabaseSync(file,{readOnly:true});try{const opened=fs.lstatSync(file);if(opened.dev!==s.dev||opened.ino!==s.ino||opened.size!==s.size||opened.mtimeMs!==s.mtimeMs)throw fail();db.exec("PRAGMA query_only=ON;PRAGMA trusted_schema=OFF");if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='local_history_scope'").get()||db.prepare("SELECT source_slug FROM demo_history_source_scope WHERE singleton=1").get()?.source_slug!==B||db.prepare("SELECT ref FROM hosted_secondary_history_ref WHERE singleton=1").get()?.ref!==ref)throw fail();return db;}catch(e){db.close();throw e;}
 }
 function list(i,offset){const subject=own(i);if(!Number.isSafeInteger(offset)||offset<0||offset>3000||offset%100!==0)throw fail();const chats=[],unavailableRefs=[];let total=0;
  for(const {ref,descriptor} of registry.snapshots().filter(r=>r.ref!==activeRef)){let db;try{db=open(ref,{optional:true,descriptor});}catch{unavailableRefs.push(ref);continue;}if(!db){unavailableRefs.push(ref);continue;}try{const count=db.prepare("SELECT count(*) n FROM demo_chats WHERE subject=?").get(subject).n;if(count>100)throw fail();total+=count;for(const r of db.prepare("SELECT id,title,pinned,created_at,updated_at FROM demo_chats WHERE subject=? ORDER BY updated_at DESC,id LIMIT 100").all(subject))chats.push(shape(r,ref));}finally{db.close();}}
  chats.sort((a,b)=>b.updatedAt-a.updatedAt||a.id.localeCompare(b.id));return {total,offset,chats:chats.slice(offset,offset+100),unavailableRefs};
 }
 function read(i,ref,id,offset){const subject=own(i);if(!UUID.test(id??"")||!Number.isSafeInteger(offset)||offset<0||offset>500||offset%20!==0)throw fail();const db=open(ref);try{
  const r=db.prepare("SELECT id,title,pinned,created_at,updated_at FROM demo_chats WHERE id=? AND subject=?").get(id,subject);if(!r)throw fail();const total=db.prepare("SELECT count(*) n FROM demo_chat_turns WHERE chat_id=? AND subject=?").get(id,subject).n;if(total>500)throw fail();
  const turns=db.prepare("SELECT request_id,question,mode,result_json,created_at FROM demo_chat_turns WHERE chat_id=? AND subject=? ORDER BY created_at,rowid LIMIT 20 OFFSET ?").all(id,subject,offset).map(v=>({requestId:v.request_id,question:safeText(v.question,1000),mode:v.mode,result:archivedProjection(v.result_json,B),createdAt:v.created_at}));
  return {scope:{slug:B,ref,provenance:"recorded",readOnly:true,currentCitationRef:ref},chat:shape(r,ref),total,offset,turns};
 }finally{db.close();}}
 async function page(i,ref,id,p,{signal=null,authorize=()=>true}={}){const subject=own(i);if(!UUID.test(id??"")||typeof p!=="string"||p.length>512||canonicalSourcePath(p)!==B||containsCredential(p)||signal?.aborted||authorize()!==true)throw fail();
  const descriptor=oldDescriptor(ref),db=open(ref);let cited=false;try{if(!db.prepare("SELECT 1 FROM demo_chats WHERE id=? AND subject=?").get(id,subject))throw fail();for(const r of db.prepare("SELECT result_json FROM demo_chat_turns WHERE chat_id=? AND subject=? LIMIT 500").iterate(id,subject))if(archivedProjection(r.result_json,B).citations.some(c=>c.path===p&&c.ref===ref)){cited=true;break;}}finally{db.close();}if(!cited)throw fail();
  let loaded;try{loaded=await loadHistorical(descriptor,{signal,authorize});if(!loaded||loaded.currentProof()?.ref!==ref||signal?.aborted||authorize()!==true)throw fail();const result=loaded.knowledge.readIndexedFile(B,p,ref);if(result.path!==p||result.ref!==ref)throw fail();const retained=loaded;
   return {result,verify:()=>{try{return !signal?.aborted&&authorize()===true&&retained.currentProof()?.ref===ref&&JSON.stringify(oldDescriptor(ref))===JSON.stringify(descriptor);}catch{return false;}},close:()=>retained.close()};
  }catch(e){loaded?.close();throw e;}
 }
 return Object.freeze({list,read,page});
}
module.exports={createBrainHistoryArchive};
