"use strict";
const {randomUUID,createHash}=require("node:crypto"),{safeText,containsCredential}=require("../runtime/history"),{validateSelectedRetrieval}=require("./selected-source-http"),{validateDependencyProjection}=require("./group-dependencies");
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/,REF=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/,SHA=/^[a-f0-9]{64}$/,SLUG=/^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_CHATS=100,MAX_TURNS=200,MAX_TOTAL_TURNS=1000,MAX_BYTES=192*1024,MAX_CHAT_BYTES=2*1024*1024;
const fail=()=>Error("Private group history unavailable or changed"),table=(db,n)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(n),matches=(v,r)=>typeof v==="string"&&r.test(v),keys=(v,k)=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).sort().join(",")===k;
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==="object"?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
const same=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b)),hash=s=>createHash("sha256").update(s).digest("hex");
const integer=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
function checkedTitle(v,max=80){if(typeof v!=="string"||!v.trim()||v.length>max||containsCredential(v)||/[\p{Cc}\p{Cf}]/u.test(v))throw fail();return v;}
function checkedQuestion(v){if(typeof v!=="string"||v!==v.trim()||v.length<2||v.length>1000||Buffer.byteLength(v)>4000||containsCredential(v))throw fail();return v;}
function validateScope(db,scope){
 if(!keys(scope,"groupId,groupVersion,mainSourceId,scopeDigest,sources")||!matches(scope.groupId,UUID)||!matches(scope.mainSourceId,UUID)||!matches(scope.scopeDigest,SHA)||!integer(scope.groupVersion,1,Number.MAX_SAFE_INTEGER)||!Array.isArray(scope.sources)||scope.sources.length<2||scope.sources.length>8||scope.sources[0]?.sourceId!==scope.mainSourceId||!db.prepare("SELECT 1 FROM local_project_groups WHERE id=? AND version>=?").get(scope.groupId,scope.groupVersion))throw fail();
 const ids=new Set(),slugs=new Set();
 for(const [i,s] of scope.sources.entries()){
  if(!keys(s,"indexMode,ref,slug,sourceId,sourceRole")||!matches(s.sourceId,UUID)||!matches(s.ref,REF)||!matches(s.slug,SLUG)||ids.has(s.sourceId)||slugs.has(s.slug)||!["fts-only","semantic-bge","lexical-chroma"].includes(s.indexMode)||s.sourceRole!==(i===0?"main":"related")||!db.prepare("SELECT 1 FROM local_source_registry WHERE id=? AND slug=?").get(s.sourceId,s.slug))throw fail();ids.add(s.sourceId);slugs.add(s.slug);
 }
 return scope;
}
function snapshotDigest(scope){return hash(JSON.stringify(["project-brain/group-history-snapshot/v1",scope.groupId,scope.mainSourceId,canonical(scope.sources)]));}
function validateGroupHistoryResult(db,result,scope){
 if(result?.status==="grounded-ai"){
  if(!keys(result,"answer,citations,coverage,dependencies,graph,model,provider,retrievalStatusBySource,scope,status,symbolRelations")||typeof result.answer!=="string"||!result.answer.trim()||result.answer.length>16000||containsCredential(result.answer)||!["openai","openai-compatible"].includes(result.provider)||typeof result.model!=="string"||! /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/.test(result.model)||containsCredential(result.model)||!result.citations?.length)throw fail();
  const {provider,model,...rest}=result;validateGroupHistoryResult(db,{...rest,status:"retrieval-only",answer:null},scope);return result;
 }
 if(result?.status==="no-evidence"){if(result.answer!==null||result.citations?.length!==0)throw fail();validateGroupHistoryResult(db,{...result,status:"retrieval-only"},scope);return result;}
 validateScope(db,scope);
 if(!keys(result,"answer,citations,coverage,dependencies,graph,retrievalStatusBySource,scope,status,symbolRelations")||result.status!=="retrieval-only"||result.answer!==null||!same(result.scope,scope)||!Array.isArray(result.citations)||result.citations.length>8||!Array.isArray(result.graph)||!Array.isArray(result.symbolRelations)||result.graph.length+result.symbolRelations.length>30||!Array.isArray(result.retrievalStatusBySource)||result.retrievalStatusBySource.length!==scope.sources.length)throw fail();
 const byId=new Map(scope.sources.map(s=>[s.sourceId,s])),seen=new Set();
 for(const c of result.citations){const source=byId.get(c?.sourceId);if(!source||source.slug!==c.slug||source.ref!==c.ref||typeof c.excerpt!=="string"||typeof c.path!=="string")throw fail();const k=source.sourceId+":"+c.path;if(seen.has(k))throw fail();seen.add(k);}
 const bytes=result.citations.reduce((n,c)=>n+Buffer.byteLength(c.excerpt),0);if(bytes>16384)throw fail();
 for(const e of [...result.graph,...result.symbolRelations]){const s=byId.get(e?.sourceId);if(!s||s.slug!==e.slug||s.ref!==e.ref||e.targetSourceId!==s.sourceId||e.targetRef!==s.ref)throw fail();}
 for(const [i,s] of scope.sources.entries()){
  const st=result.retrievalStatusBySource[i];if(!keys(st,"indexMode,jsAstCoverage,ref,retrievalStatus,slug,sourceId,sourceRole,symbolRelationCoverage,tsRelationCoverage,vectorMode")||!Object.keys(s).every(k=>s[k]===st[k]))throw fail();
  const cites=result.citations.filter(c=>c.sourceId===s.sourceId).map(({sourceId,slug,...rest})=>rest),edges=result.graph.filter(e=>e.sourceId===s.sourceId).map(({sourceId,slug,ref,targetSourceId,targetRef,...rest})=>rest),relations=result.symbolRelations.filter(e=>e.sourceId===s.sourceId).map(({sourceId,slug,targetSourceId,targetRef,...rest})=>rest);
  const input={status:"retrieval-only",answer:null,citations:cites,graph:edges,symbolRelations:relations,retrievalStatus:st.retrievalStatus,vectorMode:st.vectorMode,symbolRelationCoverage:st.symbolRelationCoverage,tsRelationCoverage:st.tsRelationCoverage,jsAstCoverage:st.jsAstCoverage},checked=validateSelectedRetrieval(input,s);
  for(const k of Object.keys(checked))if(!same(input[k],checked[k]))throw fail();
 }
 const coverage=result.coverage;if(!keys(coverage,"candidateCitations,dependencyEvidence,excerptBytes,returnedCitations,sourcesSearched")||coverage.sourcesSearched!==scope.sources.length||coverage.returnedCitations!==result.citations.length||coverage.excerptBytes!==bytes||!integer(coverage.candidateCitations,result.citations.length,scope.sources.length*8))throw fail();
 validateDependencyProjection(db,{dependencies:result.dependencies,dependencyCoverage:coverage.dependencyEvidence},scope);
 return result;
}
function bindingCheck(db,binding){
 const present=["local_group_history_meta","local_group_chats","local_group_chat_turns"].map(n=>table(db,n));if(!present.some(Boolean))return false;if(!present.every(Boolean))throw fail();
 const meta=db.prepare("SELECT * FROM local_group_history_meta").all();if(meta.length!==1||meta[0].singleton!==1||![1,2].includes(meta[0].format)||meta[0].owner_subject!==binding.ownerSubject||meta[0].workspace_identity!==binding.workspaceIdentity)throw fail();if((meta[0].format===2)!==table(db,"local_group_ai_attempts"))throw fail();return true;
}
function parseChat(db,row,binding){
 if(!row||!matches(row.id,UUID)||row.owner_subject!==binding.ownerSubject||!matches(row.group_id,UUID)||!matches(row.scope_digest,SHA)||typeof row.scope_json!=="string"||Buffer.byteLength(row.scope_json)>8192||hash(row.scope_json)!==row.scope_hash||!integer(row.created_at,0,Number.MAX_SAFE_INTEGER)||!integer(row.updated_at,row.created_at,Number.MAX_SAFE_INTEGER)||![0,1].includes(row.pinned))throw fail();
 checkedTitle(row.title);const scope=validateScope(db,JSON.parse(row.scope_json));if(scope.groupId!==row.group_id||scope.groupVersion!==row.group_version||snapshotDigest(scope)!==row.scope_digest)throw fail();return scope;
}
function validateStoredTurn(db,result,scope){if(!result?.scope||snapshotDigest(validateScope(db,result.scope))!==snapshotDigest(scope))throw fail();return validateGroupHistoryResult(db,result,result.scope);}
function parseTurn(db,row,scope){
 if(!row||!matches(row.id,UUID)||!matches(row.request_id,UUID)||!integer(row.created_at,0,Number.MAX_SAFE_INTEGER)||typeof row.result_json!=="string"||Buffer.byteLength(row.result_json)>MAX_BYTES||hash(row.result_json)!==row.result_hash||!["retrieval","ai"].includes(row.mode))throw fail();
 checkedQuestion(row.question);const result=validateStoredTurn(db,JSON.parse(row.result_json),scope);if(row.mode==="retrieval"?result.status!=="retrieval-only":!["grounded-ai","no-evidence"].includes(result.status))throw fail();
 if(row.mode==="ai"&&result.status==="grounded-ai"){if(!table(db,"local_group_ai_attempts")||!db.prepare("SELECT 1 FROM local_group_ai_attempts WHERE chat_id=? AND request_id=? AND question_hash=?").get(row.chat_id,row.request_id,hash(row.question)))throw fail();}
 return {requestId:row.request_id,question:row.question,mode:row.mode,result,createdAt:row.created_at};
}
function verifyGroupHistory(db,binding){
 if(!bindingCheck(db,binding))return false;
 const chats=db.prepare("SELECT * FROM local_group_chats LIMIT ?").all(MAX_CHATS+1),turns=db.prepare("SELECT * FROM local_group_chat_turns LIMIT ?").all(MAX_TOTAL_TURNS+1);if(chats.length>MAX_CHATS||turns.length>MAX_TOTAL_TURNS)throw fail();
 const scopes=new Map();for(const r of chats)scopes.set(r.id,parseChat(db,r,binding));
 const counts=new Map(),sizes=new Map();for(const r of turns){const scope=scopes.get(r.chat_id);if(!scope||!integer((counts.get(r.chat_id)||0)+1,1,MAX_TURNS))throw fail();counts.set(r.chat_id,(counts.get(r.chat_id)||0)+1);const size=(sizes.get(r.chat_id)||0)+Buffer.byteLength(r.result_json);if(size>MAX_CHAT_BYTES)throw fail();sizes.set(r.chat_id,size);parseTurn(db,r,scope);}
 if(table(db,"local_group_ai_attempts")){const attempts=db.prepare("SELECT * FROM local_group_ai_attempts LIMIT ?").all(MAX_TOTAL_TURNS+1);if(attempts.length>MAX_TOTAL_TURNS)throw fail();const counts=new Map();for(const a of attempts){if(!scopes.has(a.chat_id)||!matches(a.request_id,UUID)||!matches(a.question_hash,SHA)||!integer(a.created_at,0,Number.MAX_SAFE_INTEGER)||(counts.get(a.chat_id)||0)>=MAX_TURNS)throw fail();counts.set(a.chat_id,(counts.get(a.chat_id)||0)+1);const turn=turns.find(t=>t.chat_id===a.chat_id&&t.request_id===a.request_id);if(turn&&(turn.mode!=="ai"||hash(turn.question)!==a.question_hash||JSON.parse(turn.result_json).status!=="grounded-ai"))throw fail();}}
 return true;
}
function createGroupHistory(db,{ownerSubject,workspaceIdentity,clock=Date.now}){
 const binding={ownerSubject,workspaceIdentity};
 function init(){if(bindingCheck(db,binding))return;db.exec("CREATE TABLE local_group_history_meta(singleton INTEGER PRIMARY KEY CHECK(singleton=1),format INTEGER NOT NULL,owner_subject TEXT NOT NULL,workspace_identity TEXT NOT NULL); CREATE TABLE local_group_chats(id TEXT PRIMARY KEY,owner_subject TEXT NOT NULL,group_id TEXT NOT NULL,group_version INTEGER NOT NULL,scope_digest TEXT NOT NULL,scope_json TEXT NOT NULL,scope_hash TEXT NOT NULL,title TEXT NOT NULL,pinned INTEGER NOT NULL CHECK(pinned IN (0,1)),created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,FOREIGN KEY(group_id) REFERENCES local_project_groups(id)); CREATE INDEX local_group_chats_scope ON local_group_chats(owner_subject,group_id,scope_digest); CREATE TABLE local_group_chat_turns(id TEXT PRIMARY KEY,chat_id TEXT NOT NULL,request_id TEXT NOT NULL,question TEXT NOT NULL,mode TEXT NOT NULL CHECK(mode='retrieval'),result_json TEXT NOT NULL,result_hash TEXT NOT NULL,created_at INTEGER NOT NULL,UNIQUE(chat_id,request_id),FOREIGN KEY(chat_id) REFERENCES local_group_chats(id))");db.prepare("INSERT INTO local_group_history_meta VALUES(1,1,?,?)").run(ownerSubject,workspaceIdentity);}
 function upgradeAI(){
  const format=db.prepare("SELECT format FROM local_group_history_meta WHERE singleton=1").get().format;if(format===2)return;
  verifyGroupHistory(db,binding);
  db.exec("CREATE TABLE local_group_chat_turns_v2(id TEXT PRIMARY KEY,chat_id TEXT NOT NULL,request_id TEXT NOT NULL,question TEXT NOT NULL,mode TEXT NOT NULL CHECK(mode IN ('retrieval','ai')),result_json TEXT NOT NULL,result_hash TEXT NOT NULL,created_at INTEGER NOT NULL,UNIQUE(chat_id,request_id),FOREIGN KEY(chat_id) REFERENCES local_group_chats(id)); INSERT INTO local_group_chat_turns_v2 SELECT * FROM local_group_chat_turns; DROP TABLE local_group_chat_turns; ALTER TABLE local_group_chat_turns_v2 RENAME TO local_group_chat_turns; CREATE TABLE local_group_ai_attempts(chat_id TEXT NOT NULL,request_id TEXT NOT NULL,question_hash TEXT NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(chat_id,request_id),FOREIGN KEY(chat_id) REFERENCES local_group_chats(id)); UPDATE local_group_history_meta SET format=2 WHERE singleton=1");
 }
 function deleteTurns(id){if(table(db,"local_group_ai_attempts"))db.prepare("DELETE FROM local_group_ai_attempts WHERE chat_id=?").run(id);db.prepare("DELETE FROM local_group_chat_turns WHERE chat_id=?").run(id);}
 const publicRow=r=>({id:r.id,title:r.title,pinned:r.pinned===1,createdAt:r.created_at,updatedAt:r.updated_at,groupId:r.group_id,groupVersion:r.group_version,snapshotDigest:r.scope_digest});
 function open(context){
  const scope=validateScope(db,context.scope),current=()=>{if(context.current()!==true)throw fail();};current();
  function row(id){current();if(!matches(id,UUID)||!bindingCheck(db,binding))throw fail();const r=db.prepare("SELECT * FROM local_group_chats WHERE id=? AND owner_subject=? AND group_id=? AND scope_digest=?").get(id,ownerSubject,scope.groupId,snapshotDigest(scope));if(!r||snapshotDigest(parseChat(db,r,binding))!==snapshotDigest(scope))throw fail();return r;}
  function transaction(fn){current();db.exec("BEGIN IMMEDIATE");try{init();current();const result=fn();current();db.exec("COMMIT");return result;}catch{db.exec("ROLLBACK");throw fail();}}
  function list(){current();if(!bindingCheck(db,binding))return [];const rows=db.prepare("SELECT * FROM local_group_chats WHERE owner_subject=? AND group_id=? AND scope_digest=? ORDER BY pinned DESC,updated_at DESC,id LIMIT ?").all(ownerSubject,scope.groupId,snapshotDigest(scope),MAX_CHATS+1);if(rows.length>MAX_CHATS||rows.some(r=>snapshotDigest(parseChat(db,r,binding))!==snapshotDigest(scope)))throw fail();current();return rows.map(publicRow);}
  function create(){return transaction(()=>{if(db.prepare("SELECT count(*) n FROM local_group_chats").get().n>=MAX_CHATS)throw fail();const id=randomUUID(),json=JSON.stringify(scope),now=clock();db.prepare("INSERT INTO local_group_chats VALUES(?,?,?,?,?,?,?,'New group chat',0,?,?)").run(id,ownerSubject,scope.groupId,scope.groupVersion,snapshotDigest(scope),json,hash(json),now,now);return publicRow(row(id));});}
  function read(id){const chat=row(id),turns=db.prepare("SELECT * FROM local_group_chat_turns WHERE chat_id=? ORDER BY created_at,rowid LIMIT ?").all(id,MAX_TURNS+1);if(turns.length>MAX_TURNS||turns.reduce((n,t)=>n+Buffer.byteLength(t.result_json),0)>MAX_CHAT_BYTES)throw fail();const result={chat:publicRow(chat),turns:turns.map(v=>parseTurn(db,v,scope))};current();return result;}
  function priorDialogue(id){
   row(id);let remaining=3598;const result=[];
   const rows=db.prepare("SELECT * FROM local_group_chat_turns WHERE chat_id=? ORDER BY created_at DESC,rowid DESC LIMIT 8").all(id);
   for(const r of rows){const turn=parseTurn(db,r,scope);if(turn.mode!=="ai"||turn.result.status!=="grounded-ai")continue;
    const pair={question:safeText(turn.question,600),answer:safeText(turn.result.answer,1200)},bytes=Buffer.byteLength(JSON.stringify(pair))+1;if(bytes>remaining)break;
    remaining-=bytes;result.unshift(pair);if(result.length>=3)break;
   }
   current();return result;
  }
  function completed(id,requestId){row(id);if(!matches(requestId,UUID))throw fail();const r=db.prepare("SELECT * FROM local_group_chat_turns WHERE chat_id=? AND request_id=?").get(id,requestId);return r?parseTurn(db,r,scope):null;}
  function capacity(id){row(id);if(db.prepare("SELECT count(*) n FROM local_group_chat_turns WHERE chat_id=?").get(id).n>=MAX_TURNS||db.prepare("SELECT count(*) n FROM local_group_chat_turns").get().n>=MAX_TOTAL_TURNS)throw fail();}
  function attempted(id,requestId){row(id);if(!matches(requestId,UUID))throw fail();return table(db,"local_group_ai_attempts")&&!!db.prepare("SELECT 1 FROM local_group_ai_attempts WHERE chat_id=? AND request_id=?").get(id,requestId);}
 function beginAttempt(id,requestId,question){return transaction(()=>{row(id);checkedQuestion(question);if(!matches(requestId,UUID)||completed(id,requestId)||attempted(id,requestId))throw fail();capacity(id);upgradeAI();if(db.prepare("SELECT count(*) n FROM local_group_ai_attempts WHERE chat_id=?").get(id).n>=MAX_TURNS||db.prepare("SELECT count(*) n FROM local_group_ai_attempts").get().n>=MAX_TOTAL_TURNS)throw fail();db.prepare("INSERT INTO local_group_ai_attempts VALUES(?,?,?,?)").run(id,requestId,hash(question),clock());});}
 function append(id,requestId,question,mode,result){return transaction(()=>{row(id);if(!matches(requestId,UUID)||!["retrieval","ai"].includes(mode))throw fail();if(mode==="ai")upgradeAI();if(result.status==="grounded-ai"){if(mode!=="ai"||!attempted(id,requestId))throw fail();}else if(attempted(id,requestId)||mode==="retrieval"&&result.status!=="retrieval-only"||mode==="ai"&&result.status!=="no-evidence")throw fail();checkedQuestion(question);if(completed(id,requestId))throw fail();capacity(id);const json=JSON.stringify(validateGroupHistoryResult(db,result,scope));if(Buffer.byteLength(json)>MAX_BYTES||db.prepare("SELECT coalesce(sum(length(CAST(result_json AS BLOB))),0) n FROM local_group_chat_turns WHERE chat_id=?").get(id).n+Buffer.byteLength(json)>MAX_CHAT_BYTES)throw fail();const chat=row(id),now=Math.max(clock(),chat.updated_at);db.prepare("INSERT INTO local_group_chat_turns VALUES(?,?,?,?,?,?,?,?)").run(randomUUID(),id,requestId,question,mode,json,hash(json),now);
   const title=chat.title==="New group chat"?safeText(question.replace(/[\p{Cc}\p{Cf}]/gu," ").trim(),80).trim():chat.title;db.prepare("UPDATE local_group_chats SET title=?,updated_at=? WHERE id=?").run(title||"New group chat",now,id);return parseTurn(db,db.prepare("SELECT * FROM local_group_chat_turns WHERE chat_id=? AND request_id=?").get(id,requestId),scope);});}
  function mutate(action,id,value){return transaction(()=>{const r=row(id),now=Math.max(clock(),r.updated_at);if(action==="rename")db.prepare("UPDATE local_group_chats SET title=?,updated_at=? WHERE id=?").run(checkedTitle(value),now,id);else if(action==="pin"){if(typeof value!=="boolean")throw fail();db.prepare("UPDATE local_group_chats SET pinned=?,updated_at=? WHERE id=?").run(value?1:0,now,id);}else if(action==="delete"){deleteTurns(id);db.prepare("DELETE FROM local_group_chats WHERE id=?").run(id);return {deleted:true};}else throw fail();return publicRow(row(id));});}
  return Object.freeze({scope,snapshotDigest:snapshotDigest(scope),list,create,read,context:priorDialogue,completed,capacity,attempted,beginAttempt,append,mutate});
 }
 function manage(authorized,action,id){
  if(authorized()!==true)throw fail();if(!bindingCheck(db,binding))return action==="list"?[]:(()=>{throw fail();})();
  if(action==="list"){const rows=db.prepare("SELECT * FROM local_group_chats WHERE owner_subject=? ORDER BY updated_at DESC,id LIMIT ?").all(ownerSubject,MAX_CHATS+1);if(rows.length>MAX_CHATS)throw fail();return rows.map(r=>{const scope=parseChat(db,r,binding);return {id:r.id,groupId:r.group_id,groupVersion:r.group_version,snapshotDigest:r.scope_digest,sourceCount:scope.sources.length,createdAt:r.created_at,updatedAt:r.updated_at};});}
  if(action!=="delete"||!matches(id,UUID))throw fail();db.exec("BEGIN IMMEDIATE");try{if(authorized()!==true)throw fail();const r=db.prepare("SELECT * FROM local_group_chats WHERE id=? AND owner_subject=?").get(id,ownerSubject);parseChat(db,r,binding);deleteTurns(id);db.prepare("DELETE FROM local_group_chats WHERE id=? AND owner_subject=?").run(id,ownerSubject);if(authorized()!==true)throw fail();db.exec("COMMIT");return {deleted:true};}catch{db.exec("ROLLBACK");throw fail();}
 }
 return Object.freeze({open,manage});
}
module.exports={createGroupHistory,verifyGroupHistory,validateScope,validateGroupHistoryResult,snapshotDigest};
