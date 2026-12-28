"use strict";
const {randomUUID,createHash}=require("node:crypto");const {validSuggestions}=require("./ai-provider");const {parseChatImport}=require("./chat-import");
const {canonicalSourcePath}=require("../shared/source-access-policy");
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Dedicated private SQLite database. No legacy history or auth token migration.
const secretPattern=/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|\bre_[A-Za-z0-9_-]{20,}|\bBearer\s+[A-Za-z0-9._~-]{24,}|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{12,}\b|\botp\s+(?:code\s+)?[0-9]{6}\b|sk-[A-Za-z0-9_-]{20,}|AIza[A-Za-z0-9_-]{30,}|AKIA[A-Z0-9]{16}|\b(?:otp|password|api[_ -]?key|access[_ -]?token)\s*[:=]\s*[^\s]{4,}/gi;
function safeText(value,max){if(typeof value!=="string")return "";return value.slice(0,max).replace(secretPattern,"[redacted]");}
function containsCredential(value){return typeof value==="string"&&safeText(value,value.length)!==value;}
function own(identity){if(identity?.verified!==true||!["admin","demo"].includes(identity.role)||identity.clientId!=="ai-brain"||!uuid.test(identity.subject))throw Error("Verified account required");return identity.subject;}
function validId(value){if(!uuid.test(value||""))throw Error("Invalid chat or request identifier");return value;}
// Artifacts are descriptors of completed, already-redacted answer text.
// No user/model-provided artifact metadata, secondary payload or SVG is stored.
function deriveMermaidArtifacts(answer){
 if(typeof answer!=="string"||answer.length>16000)return [];
 const descriptors=[];let fence=null,offset=0;
 for(const line of answer.match(/[^\n]*\n|[^\n]+$/g)||[]){
  const text=line.replace(/\r?\n$/,""),end=offset+line.length;
  if(fence){
   const closer=/^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(text);
   if(closer&&closer[1][0]===fence.marker&&closer[1].length>=fence.length){
    const code=answer.slice(fence.start,offset);
    if(fence.diagram&&descriptors.length<8&&code.length<=8000&&/^\s*(?:flowchart|graph|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|gantt|journey|pie|mindmap|timeline)\b/u.test(code)&&!/%%\s*\{|^\s*---\s*$|\b(?:click|href|link|image|callback)\b|<[^>]*>/imu.test(code)){
     descriptors.push({kind:"mermaid",ordinal:descriptors.length,start:fence.start,end:offset,sha256:createHash("sha256").update(code,"utf8").digest("hex")});
    }
    fence=null;
   }
  }else{
   const opener=/^ {0,3}(`{3,}|~{3,})[ \t]*([^\r\n]*)$/.exec(text);
   if(opener&&!(opener[1][0]==="`"&&opener[2].includes("`")))fence={marker:opener[1][0],length:opener[1].length,start:end,diagram:/^(?:mermaid|mmd)[ \t]*$/i.test(opener[2])};
  }
  offset=end;
 }
 return descriptors;
}
function hydrateHistoryArtifacts(result){
 if(!result||typeof result!=="object")throw Error("Invalid stored conversation");
 const descriptors=result.status==="grounded-ai"?deriveMermaidArtifacts(result.answer):[];
 const manifest={version:1,items:descriptors};
 if(result.artifacts!==undefined){
  if(!descriptors.length||JSON.stringify(result.artifacts)!==JSON.stringify(manifest))throw Error("Invalid stored artifact manifest");
 }else if(descriptors.length)result.artifacts=manifest; // legacy read only
 return result;
}
function validateResult(result,mode,permittedPath,relationRef=null){
 if(!result||!["retrieval-only","grounded-ai","no-evidence"].includes(result.status)||mode==="retrieval"&&result.status==="grounded-ai")throw Error("Only completed authorized results may be stored");
 // An AI answer may incorporate foreign evidence into free text; reject rather than
 // merely removing foreign citations. Retrieval-only excerpts are filtered individually.
 if(result.status==="grounded-ai"&&Array.isArray(result.citations)&&result.citations.some(c=>!c||!permittedPath(c.path)))throw Error("Conversation source scope mismatch");
 const citations=(Array.isArray(result.citations)?result.citations:[]).slice(0,8).filter(c=>c&&permittedPath(c.path)&&/^[a-f0-9]{40,64}$/.test(c.ref||"")).map(c=>({path:c.path,title:safeText(c.title,512),ref:c.ref,excerpt:safeText(c.excerpt,2000),...(Array.isArray(c.channels)?{channels:[...new Set(c.channels.filter(v=>["fts","vector","graph"].includes(v)))]}:{} )}));
 const graph=(Array.isArray(result.graph)?result.graph:[]).slice(0,30).filter(e=>e&&permittedPath(e.source)&&permittedPath(e.target)).map(e=>({source:e.source,target:e.target,...(["python-import","relative-js-import"].includes(e.kind)?{kind:e.kind}:{})}));
 const pathList=v=>Array.isArray(v)?v.filter(permittedPath).slice(0,20):[];
 const stored={status:result.status,answer:result.status==="grounded-ai"?safeText(result.answer,16000):null,citations,graph,vectorMode:safeText(result.vectorMode,120),retrievalSources:{fts:pathList(result.retrievalSources?.fts),vector:pathList(result.retrievalSources?.vector),graph:pathList(result.retrievalSources?.graph)},retrievalStatus:{fts:result.retrievalStatus?.fts==="ready"?"ready":"unknown",vector:["ready","unavailable"].includes(result.retrievalStatus?.vector)?result.retrievalStatus.vector:"unknown",graph:["ready","unavailable"].includes(result.retrievalStatus?.graph)?result.retrievalStatus.graph:"unknown"}};
 // Only the local runtime explicitly opts in, with its pinned revision.
 // Preserve the same result for authenticated request-id retries. Imported
 // transcripts and hosted results cannot add these typed graph facts.
 if(relationRef!==null){
  const approved=new Set(citations.filter(c=>c.ref===relationRef).map(c=>c.path));
  const validName=v=>typeof v==="string"&&v.length>0&&v.length<=180&&/^[\p{L}\p{N}\p{M}_.]+$/u.test(v)&&safeText(v,180)===v;
  const line=v=>Number.isSafeInteger(v)&&v>=1&&v<=8*1024*1024;
  stored.symbolRelations=(Array.isArray(result.symbolRelations)?result.symbolRelations:[]).slice(0,30).filter(e=>e&&approved.has(e.source)&&approved.has(e.target)&&((["python-static-call","python-static-inheritance"].includes(e.kind)||e.kind==="js-static-named-call"&&/\.[cm]?[jt]sx?$/.test(e.source)&&/\.[cm]?[jt]sx?$/.test(e.target))||e.kind==="typescript-declared-implements"&&e.source===e.target&&/\.[cm]?ts$/.test(e.source))&&validName(e.sourceSymbol)&&validName(e.targetSymbol)&&line(e.sourceLine)&&line(e.line)&&line(e.targetLine)&&Number.isSafeInteger(e.column)&&e.column>=0&&e.column<=8*1024*1024).map(e=>({source:e.source,sourceSymbol:e.sourceSymbol,sourceLine:e.sourceLine,line:e.line,column:e.column,target:e.target,targetSymbol:e.targetSymbol,targetLine:e.targetLine,kind:e.kind,ref:relationRef}));
  const c=result.symbolRelationCoverage;
  const a=result.jsAstCoverage;if(a!==undefined)stored.jsAstCoverage=a&&["parsed","skipped","observed","dynamic","unresolved","resolved"].every(k=>Number.isSafeInteger(a[k])&&a[k]>=0&&a[k]<=8*1024*1024)&&a.observed===a.dynamic+a.unresolved+a.resolved?{parsed:a.parsed,skipped:a.skipped,observed:a.observed,dynamic:a.dynamic,unresolved:a.unresolved,resolved:a.resolved}:null;
  const t=result.tsRelationCoverage;
  if(t!==undefined)stored.tsRelationCoverage=t&&["eligible","skipped","observed","unresolved","resolved"].every(k=>Number.isSafeInteger(t[k])&&t[k]>=0&&t[k]<=8*1024*1024)&&t.observed===t.unresolved+t.resolved?{eligible:t.eligible,skipped:t.skipped,observed:t.observed,unresolved:t.unresolved,resolved:t.resolved}:null;
  stored.symbolRelationCoverage=c&&["calls","inheritance","dynamic","unresolved","resolved"].every(k=>Number.isSafeInteger(c[k])&&c[k]>=0&&c[k]<=8*1024*1024)&&c.calls+c.inheritance===c.dynamic+c.unresolved+c.resolved?{calls:c.calls,inheritance:c.inheritance,dynamic:c.dynamic,unresolved:c.unresolved,resolved:c.resolved}:null;
 }
 if(["ai-unavailable","quota-exhausted","provider-unavailable","input-limit"].includes(result.fallbackReason))stored.fallbackReason=result.fallbackReason;if(result.status==="grounded-ai"){stored.provider=safeText(result.provider,120);stored.model=safeText(result.model,120);const questions=validSuggestions(result.relatedQuestions);if(questions.length)stored.relatedQuestions=questions;}
 hydrateHistoryArtifacts(stored);const json=JSON.stringify(stored);if(Buffer.byteLength(json)>128*1024)throw Error("Conversation result exceeds storage bound");return json;
}
// sourceSlug is an immutable deployment-side source assignment, never a request field.
function createDemoHistory(db,{clock=()=>Date.now(),sourceSlug,relationRef=null,legacySourceSlug=null}={}){
 if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='local_history_scope'").get())throw Error("Source-scoped local history requires its authorized store");
 if(relationRef!==null&&(typeof relationRef!=="string"||! /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(relationRef)))throw Error("Invalid local relation revision");
 if(typeof sourceSlug!=="string"||canonicalSourcePath(sourceSlug+"/file")!==sourceSlug)throw Error("Invalid history source scope");
 if(legacySourceSlug!==null&&(legacySourceSlug!==sourceSlug||relationRef!==null))throw Error("Invalid legacy history source scope");
 const assertLegacy=()=>{if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='local_history_scope'").get())throw Error("Source-scoped local history requires its authorized store");};
 const permittedPath=value=>typeof value==="string"&&value.length<=512&&canonicalSourcePath(value)===sourceSlug;
 // Bind a database to one source, preventing a configuration change from replaying
 // previously stored answers under another source. Only an explicit deployment
 // legacy binding can authorize a historically unbound database.
 db.exec("BEGIN IMMEDIATE");try{
  const legacy=Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='demo_chats'").get());
  db.exec("CREATE TABLE IF NOT EXISTS demo_history_source_scope(singleton INTEGER PRIMARY KEY CHECK(singleton=1), source_slug TEXT NOT NULL)");
  const binding=db.prepare("SELECT source_slug FROM demo_history_source_scope WHERE singleton=1").get();
  if(binding?binding.source_slug!==sourceSlug:legacy&&legacySourceSlug!==sourceSlug)throw Error("History database source scope mismatch");
  if(!binding)db.prepare("INSERT INTO demo_history_source_scope VALUES(1,?)").run(sourceSlug);
  db.exec("COMMIT");
 }catch(e){db.exec("ROLLBACK");throw e;}
 db.exec("PRAGMA foreign_keys=ON; CREATE TABLE IF NOT EXISTS demo_chats(id TEXT PRIMARY KEY,subject TEXT NOT NULL,title TEXT NOT NULL,pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN(0,1)),created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,UNIQUE(id,subject)); CREATE INDEX IF NOT EXISTS demo_chat_owner ON demo_chats(subject,pinned,updated_at); CREATE TABLE IF NOT EXISTS demo_chat_turns(id TEXT PRIMARY KEY,chat_id TEXT NOT NULL,subject TEXT NOT NULL,request_id TEXT NOT NULL,question TEXT NOT NULL,mode TEXT NOT NULL CHECK(mode IN('retrieval','ai')),result_json TEXT NOT NULL,created_at INTEGER NOT NULL,UNIQUE(chat_id,subject,request_id),FOREIGN KEY(chat_id,subject) REFERENCES demo_chats(id,subject) ON DELETE CASCADE); CREATE INDEX IF NOT EXISTS demo_turn_owner ON demo_chat_turns(chat_id,subject,created_at)");
 function row(identity,id){assertLegacy();const subject=own(identity);validId(id);const v=db.prepare("SELECT id,title,pinned,created_at,updated_at FROM demo_chats WHERE id=? AND subject=?").get(id,subject);if(!v)throw Error("Chat unavailable");return {id:v.id,title:v.title,pinned:v.pinned===1,createdAt:v.created_at,updatedAt:v.updated_at};}
 function list(identity){assertLegacy();const subject=own(identity);return db.prepare("SELECT id,title,pinned,created_at,updated_at FROM demo_chats WHERE subject=? ORDER BY pinned DESC,updated_at DESC,id LIMIT 100").all(subject).map(v=>({id:v.id,title:v.title,pinned:v.pinned===1,createdAt:v.created_at,updatedAt:v.updated_at}));}
 function create(identity){
  assertLegacy();const subject=own(identity);if(db.prepare("SELECT count(*) n FROM demo_chats WHERE subject=?").get(subject).n>=100)throw Error("Chat limit reached");const id=randomUUID(),now=clock();
  db.prepare("INSERT INTO demo_chats(id,subject,title,created_at,updated_at) VALUES(?,?,?,?,?)").run(id,subject,"New chat",now,now);return row(identity,id);
 }
 function read(identity,id){
  const chat=row(identity,id),subject=own(identity);
  return {chat,turns:db.prepare("SELECT request_id,question,mode,result_json,created_at FROM demo_chat_turns WHERE chat_id=? AND subject=? ORDER BY created_at,rowid LIMIT 500").all(id,subject).map(v=>({requestId:v.request_id,question:v.question,mode:v.mode,result:hydrateHistoryArtifacts(JSON.parse(v.result_json)),createdAt:v.created_at}))};
 }
 function rename(identity,id,title){row(identity,id);const cleaned=safeText(title,80).trim();if(!cleaned)throw Error("Invalid chat title");db.prepare("UPDATE demo_chats SET title=?,updated_at=? WHERE id=? AND subject=?").run(cleaned,clock(),id,own(identity));return row(identity,id);}
 function pin(identity,id,pinned){row(identity,id);if(typeof pinned!=="boolean")throw Error("Invalid pin value");db.prepare("UPDATE demo_chats SET pinned=? WHERE id=? AND subject=?").run(pinned?1:0,id,own(identity));return row(identity,id);}
 function remove(identity,id){row(identity,id);db.prepare("DELETE FROM demo_chats WHERE id=? AND subject=?").run(id,own(identity));return true;}
 function importTranscript(identity,{format,text}={}){assertLegacy();const subject=own(identity),parsed=parseChatImport(text,format),id=randomUUID(),now=clock();db.exec("BEGIN IMMEDIATE");try{if(db.prepare("SELECT count(*) n FROM demo_chats WHERE subject=?").get(subject).n>=100)throw Error("Chat limit reached");db.prepare("INSERT INTO demo_chats(id,subject,title,created_at,updated_at) VALUES(?,?,?,?,?)").run(id,subject,safeText(parsed.title,80),now,now);const insert=db.prepare("INSERT INTO demo_chat_turns VALUES(?,?,?,?,?,?,?,?)");for(const turn of parsed.turns){const answer=safeText(turn.answer,16000),question=safeText(turn.question,1000);insert.run(randomUUID(),id,subject,randomUUID(),question,"retrieval",JSON.stringify({status:"imported-transcript",answer,citations:[],graph:[],vectorMode:""}),now);}db.exec("COMMIT");return row(identity,id);}catch(e){db.exec("ROLLBACK");throw e;}}
 function removeTurns(identity,id,requestIds){row(identity,id);const subject=own(identity);if(!Array.isArray(requestIds)||!requestIds.length||requestIds.length>40||new Set(requestIds).size!==requestIds.length)throw Error("Invalid selection");for(const requestId of requestIds)validId(requestId);db.exec("BEGIN IMMEDIATE");try{const found=db.prepare("SELECT 1 FROM demo_chat_turns WHERE chat_id=? AND subject=? AND request_id=?"),del=db.prepare("DELETE FROM demo_chat_turns WHERE chat_id=? AND subject=? AND request_id=?");for(const requestId of requestIds)if(!found.get(id,subject,requestId))throw Error("Conversation turn unavailable");for(const requestId of requestIds)del.run(id,subject,requestId);db.exec("COMMIT");return requestIds.length;}catch(e){db.exec("ROLLBACK");throw e;}}
 function removeTurn(identity,id,requestId){row(identity,id);validId(requestId);const subject=own(identity);const result=db.prepare("DELETE FROM demo_chat_turns WHERE chat_id=? AND subject=? AND request_id=?").run(id,subject,requestId);if(!result.changes)throw Error("Conversation turn unavailable");return true;} function completed(identity,id,requestId){row(identity,id);validId(requestId);const v=db.prepare("SELECT question,mode,result_json FROM demo_chat_turns WHERE chat_id=? AND subject=? AND request_id=?").get(id,own(identity),requestId);return v?{question:v.question,mode:v.mode,result:hydrateHistoryArtifacts(JSON.parse(v.result_json))}:null;}
 function context(identity,id,ref){row(identity,id);if(!/^[a-f0-9]{40,64}$/.test(ref||""))return [];const turns=[];let remaining=3600;for(const v of db.prepare("SELECT question,result_json FROM demo_chat_turns WHERE chat_id=? AND subject=? ORDER BY created_at DESC,rowid DESC LIMIT 8").all(id,own(identity))){const r=hydrateHistoryArtifacts(JSON.parse(v.result_json));if(r.status!=="grounded-ai"||!Array.isArray(r.citations)||!r.citations.length||r.citations.some(c=>!permittedPath(c.path)||c.ref!==ref))continue;const question=safeText(v.question,600),answer=safeText(r.answer,1200);const bytes=Buffer.byteLength(JSON.stringify({question,answer}));if(bytes>remaining)break;turns.unshift({question,answer});remaining-=bytes;if(turns.length===3)break;}return turns;}
 function ensureCapacity(identity,id){row(identity,id);if(db.prepare("SELECT count(*) n FROM demo_chat_turns WHERE chat_id=? AND subject=?").get(id,own(identity)).n>=500)throw Error("Chat message limit reached");}
 function append(identity,id,requestId,question,mode,result){
  const subject=own(identity);validId(requestId);if(typeof question!=="string"||!question.trim()||question.length>1000||!["retrieval","ai"].includes(mode))throw Error("Invalid conversation turn");
  const redacted=safeText(question,1000),serialized=validateResult(result,mode,permittedPath,relationRef);
  db.exec("BEGIN IMMEDIATE");
  try{
   const existing=completed(identity,id,requestId);
   if(existing){if(existing.question!==redacted||existing.mode!==mode)throw Error("Request id conflict");db.exec("COMMIT");return existing.result;}
   ensureCapacity(identity,id);const now=clock();
   const current=row(identity,id);db.prepare("INSERT INTO demo_chat_turns VALUES(?,?,?,?,?,?,?,?)").run(randomUUID(),id,subject,requestId,redacted,mode,serialized,now);
   const title=current.title==="New chat"?redacted.replace(/\s+/g," ").trim().slice(0,60)||"New chat":current.title;
   db.prepare("UPDATE demo_chats SET title=?,updated_at=? WHERE id=? AND subject=?").run(title,now,id,subject);
   db.exec("COMMIT");return JSON.parse(serialized);
  }catch(e){db.exec("ROLLBACK");throw e;}
 }
 return {list,create,read,rename,pin,remove,removeTurn,removeTurns,importTranscript,completed,append,ensureCapacity,context};
}
module.exports={createDemoHistory,safeText,containsCredential,serializeHistoryResult:validateResult,deriveMermaidArtifacts,hydrateHistoryArtifacts};