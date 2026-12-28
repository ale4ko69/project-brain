"use strict";
const {randomUUID,createHash}=require("node:crypto");
const {canonicalSourcePath}=require("../shared/source-access-policy");
const {readLocalOwnerBinding}=require("../shared/local-owner-auth");
const {createWorkloadLedger}=require("../shared/workload-ledger");
const {estimateInputTokens}=require("../runtime/ai-provider");
const {containsCredential}=require("../runtime/history");
const inactiveChat={perPrincipal:1,perDeployment:1,maxInputBytes:1,maxConcurrent:1};
const ID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const hash=text=>createHash("sha256").update(text).digest("hex");
const problem=code=>Object.assign(Error(code),{code});
const question="Create a concise technical note from this bounded indexed source excerpt. Explain its purpose and verified behavior; explicitly mark omitted or uncertain content. Do not invent implementation details.";
const MAX_PENDING=20,MAX_JOBS=1000;
const terminal=["complete","failed","cancelled","interrupted"];
const {researchWeek}=require("../shared/research-week");
// Single exclusively locked standalone runtime. No background worker or
// automatic paid calls. Caller must supply live server-side source approval.
function createLocalResearcher({db,auth,knowledge,source,workloads,sourceAllowed,clock=()=>new Date(),scheduledExecution=false,ownerDirectory=null,heartbeatMs=5000}={}){
 if(!Number.isSafeInteger(heartbeatMs)||heartbeatMs<10||heartbeatMs>60000||!db||typeof auth?.verifyPasswordSession!=="function"||typeof knowledge?.readIndexedFile!=="function"||typeof workloads?.prepare!=="function"||typeof sourceAllowed!=="function"||typeof clock!=="function"||typeof scheduledExecution!=="boolean"||scheduledExecution&&typeof ownerDirectory!=="string"||source?.approvedSource!==true||canonicalSourcePath(source.slug+"/file")!==source.slug||!(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(source.ref||"")))throw problem("RESEARCHER_UNAVAILABLE");
 const active=new Map();let indexLease=null,indexPriority=()=>false,indexPriorityBound=false;
 const dispatchBusy=()=>indexLease!==null||active.size>0||!!db.prepare("SELECT 1 FROM local_research_jobs WHERE state='running' LIMIT 1").get();
 db.exec("CREATE TABLE IF NOT EXISTS local_research_jobs (id TEXT PRIMARY KEY,owner TEXT NOT NULL,slug TEXT NOT NULL,ref TEXT NOT NULL,path TEXT NOT NULL,evidence_hash TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('queued','running','complete','failed','cancelled','interrupted')),stage TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,lease TEXT,reason TEXT,provider TEXT,model TEXT); CREATE INDEX IF NOT EXISTS local_research_jobs_scope ON local_research_jobs(owner,slug,created_at); CREATE TABLE IF NOT EXISTS local_research_artifacts (job_id TEXT PRIMARY KEY,owner TEXT NOT NULL,slug TEXT NOT NULL,ref TEXT NOT NULL,path TEXT NOT NULL,evidence_hash TEXT NOT NULL,summary TEXT NOT NULL,citations_json TEXT NOT NULL,provider TEXT NOT NULL,model TEXT NOT NULL,created_at INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS local_research_schedule_jobs (occurrence_id TEXT PRIMARY KEY,schedule_id TEXT NOT NULL,job_id TEXT NOT NULL UNIQUE); CREATE TABLE IF NOT EXISTS local_research_retries (previous_id TEXT PRIMARY KEY,job_id TEXT NOT NULL UNIQUE); CREATE TABLE IF NOT EXISTS local_research_heartbeats (job_id TEXT PRIMARY KEY,at INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS local_research_wiki(job_id TEXT PRIMARY KEY,owner TEXT NOT NULL,slug TEXT NOT NULL,ref TEXT NOT NULL,path TEXT NOT NULL,evidence_hash TEXT NOT NULL,note_hash TEXT NOT NULL,title TEXT NOT NULL,category TEXT NOT NULL,published_at INTEGER NOT NULL,withdrawn_at INTEGER)");
 db.exec("CREATE TABLE IF NOT EXISTS local_research_job_bindings(job_id TEXT PRIMARY KEY,source_id TEXT NOT NULL,activation_version INTEGER NOT NULL,source_proof TEXT NOT NULL,owner_proof TEXT NOT NULL,workload_version INTEGER NOT NULL)");
 const now=()=>clock().getTime();
 function scope(approved,scopeAllowed,binding=null){
 if(approved?.approvedSource!==true||canonicalSourcePath(approved.slug+"/file")!==approved.slug||!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(approved.ref||""))throw problem("SOURCE_UNAVAILABLE");
 const approvedSource=Object.freeze({...approved}),slug=approvedSource.slug,ref=approvedSource.ref;
 function currentBinding(input,principal,{workload=false}={}){
  if(!binding)return null;const value=binding(input,principal);if(!value||!ID.test(value.sourceId||"")||!Number.isSafeInteger(value.version)||value.version<1||!/^[a-f0-9]{64}$/.test(value.sourceProof||"")||typeof principal.generation!=="string")throw problem("SOURCE_UNAVAILABLE");
  const prepared=workload?workloads.prepare("researcher"):null;if(workload&&(prepared.role!=="researcher"||!prepared.isCurrent()||!Number.isSafeInteger(prepared.version)))throw problem("RESEARCHER_UNAVAILABLE");
  return {source_id:value.sourceId,activation_version:value.version,source_proof:value.sourceProof,owner_proof:hash("local-research-job-owner\u0000"+principal.generation),...(workload?{workload_version:prepared.version}:{})};
 }
 function boundRow(input,principal,job,{workload=false}={}){
  const saved=db.prepare("SELECT source_id,activation_version,source_proof,owner_proof,workload_version FROM local_research_job_bindings WHERE job_id=?").get(job.id);
  if(!binding){if(saved)throw problem("JOB_UNAVAILABLE");return true;}
  const current=currentBinding(input,principal,{workload});if(!saved||job.ref!==ref||Object.keys(current).some(k=>saved[k]!==current[k]))throw problem("JOB_UNAVAILABLE");return true;
 }
 function stale(input,principal,job){
  if(!binding)return false;const saved=db.prepare("SELECT source_id,activation_version,source_proof,owner_proof,workload_version FROM local_research_job_bindings WHERE job_id=?").get(job.id),current=currentBinding(input,principal);
  // Foreign/corrupt source IDs are not stale metadata and must never be disclosed.
  if(saved&&saved.source_id!==current.source_id)throw problem("JOB_UNAVAILABLE");
  if(!saved||job.ref!==ref||Object.keys(current).some(k=>saved[k]!==current[k]))return true;
  return job.state==="queued"&&saved.workload_version!==(db.prepare("SELECT version FROM local_workload_settings WHERE role='researcher'").get()?.version??0);
 }
 function pendingCount(input,principal){const rows=db.prepare("SELECT * FROM local_research_jobs WHERE owner=? AND slug=? AND state IN ('queued','running') LIMIT 1001").all(principal.subject,slug);return rows.filter(job=>!binding||!stale(input,principal,job)||job.state==="running").length;}
 function staleMetadata(input){const principal=owner(input);if(!binding)throw problem("JOB_UNAVAILABLE");const rows=db.prepare("SELECT * FROM local_research_jobs WHERE owner=? AND slug=? ORDER BY created_at DESC,id DESC LIMIT 1001").all(principal.subject,slug);if(rows.length>1000)throw problem("QUEUE_LIMIT");const held=rows.filter(job=>stale(input,principal,job));return {count:held.length,queued:held.filter(j=>j.state==="queued").length,jobs:held.slice(0,100).map(j=>({id:j.id,ref:j.ref,state:j.state,createdAt:j.created_at,updatedAt:j.updated_at}))};}
 function cancelStale(input,{approved=false}={}){const principal=owner(input);if(!binding||approved!==true)throw problem("EXPLICIT_APPROVAL_REQUIRED");return transaction(()=>{const fresh=owner(input);if(fresh.subject!==principal.subject||fresh.generation!==principal.generation)throw problem("UNAUTHORIZED");const rows=db.prepare("SELECT * FROM local_research_jobs WHERE owner=? AND slug=? AND state='queued' LIMIT 1001").all(principal.subject,slug);if(rows.length>1000)throw problem("QUEUE_LIMIT");let count=0;for(const j of rows)if(stale(input,fresh,j))count+=db.prepare("UPDATE local_research_jobs SET state='cancelled',stage='cancelled',reason='STALE_APPROVAL',lease=NULL,updated_at=? WHERE id=? AND owner=? AND slug=? AND state='queued'").run(now(),j.id,fresh.subject,slug).changes;return count;});}
 function insertBinding(input,principal,id){if(!binding)return;const v=currentBinding(input,principal,{workload:true});db.prepare("INSERT INTO local_research_job_bindings VALUES(?,?,?,?,?,?)").run(id,v.source_id,v.activation_version,v.source_proof,v.owner_proof,v.workload_version);}
 function owner(input){
  try{
   const verified=auth.verifyPasswordSession(input);
   if(!verified?.subject||verified.subject!==auth.getAdminSubject()||!ID.test(verified.subject)||scopeAllowed(verified,approvedSource,input)!==true)throw problem("UNAUTHORIZED");
   return verified;
  }catch{throw problem("UNAUTHORIZED");}
 }
 function ready(){const current=knowledge.checkpoint.get(slug);return current?.state==="ready"&&current.ref===ref;}
 function indexed(path){
  if(!ready()||typeof path!=="string"||path.length>512||canonicalSourcePath(path)!==slug)throw problem("SOURCE_UNAVAILABLE");
  const file=knowledge.readIndexedFile(slug,path,ref);
  if(file?.path!==path||file.ref!==ref||typeof file.text!=="string"||!file.text.trim()||containsCredential(file.text))throw problem("SOURCE_UNAVAILABLE");
  return {text:file.text,digest:hash(file.text)};
 }
 function row(subject,id){
  if(typeof id!=="string"||!ID.test(id))throw problem("JOB_UNAVAILABLE");
  const found=db.prepare("SELECT * FROM local_research_jobs WHERE id=? AND owner=? AND slug=?").get(id,subject,slug);
  if(!found)throw problem("JOB_UNAVAILABLE");return found;
 }
 function link(id){return db.prepare("SELECT occurrence_id,schedule_id FROM local_research_schedule_jobs WHERE job_id=?").get(id);}
 function view(r){const scheduled=link(r.id),retry=db.prepare("SELECT previous_id FROM local_research_retries WHERE job_id=?").get(r.id),successor=db.prepare("SELECT job_id FROM local_research_retries WHERE previous_id=?").get(r.id),beat=db.prepare("SELECT at FROM local_research_heartbeats WHERE job_id=?").get(r.id);return {heartbeatAt:beat?.at??null,...(retry?{retryOf:retry.previous_id}:{}),...(successor?{retryQueued:successor.job_id}:{}),id:r.id,source:r.slug,ref:r.ref,path:r.path,state:r.state,stage:r.stage,createdAt:r.created_at,updatedAt:r.updated_at,reason:r.reason,provider:r.provider,model:r.model,...(scheduled?{scheduleId:scheduled.schedule_id,occurrenceId:scheduled.occurrence_id}:{})};}
 function transaction(fn){db.exec("BEGIN IMMEDIATE");try{const out=fn();db.exec("COMMIT");return out;}catch(e){db.exec("ROLLBACK");throw e;}}
 function enqueue(input,{path,ref:requestedRef,approved=false}={}){
  const principal=owner(input);
  if(approved!==true||requestedRef!==ref)throw problem("EXPLICIT_APPROVAL_REQUIRED");
  const evidence=indexed(path),id=randomUUID(),time=now();
  transaction(()=>{
   if(!ready())throw problem("SOURCE_UNAVAILABLE");
   const n=pendingCount(input,principal);
   const total=db.prepare("SELECT count(*) AS n FROM local_research_jobs WHERE owner=? AND slug=?").get(principal.subject,slug).n;
   if(n>=MAX_PENDING||total>=MAX_JOBS)throw problem("QUEUE_LIMIT");
   db.prepare("INSERT INTO local_research_jobs VALUES(?,?,?,?,?,?,?,?,?,?,NULL,NULL,NULL,NULL)").run(id,principal.subject,slug,ref,path,evidence.digest,"queued","queued",time,time);insertBinding(input,principal,id);
  });
  return view(row(principal.subject,id));
 }
 // Retry creates a new immutable attempt lineage, never replays an uncertain
 // request. The new job is queued, and needs its own explicit Run approval.
 function retry(input,{id,approved=false}={}){
  const principal=owner(input),previous=row(principal.subject,id);boundRow(input,principal,previous);
  if(approved!==true||!["failed","interrupted"].includes(previous.state)||link(id)||previous.ref!==ref||indexed(previous.path).digest!==previous.evidence_hash)throw problem("EXPLICIT_APPROVAL_REQUIRED");
  const nextId=randomUUID(),time=now();
  transaction(()=>{
   if(!ready()||!["failed","interrupted"].includes(row(principal.subject,id).state)||db.prepare("SELECT 1 FROM local_research_retries WHERE previous_id=?").get(id))throw problem("EXPLICIT_APPROVAL_REQUIRED");
   const n=pendingCount(input,principal),total=db.prepare("SELECT count(*) AS n FROM local_research_jobs WHERE owner=? AND slug=?").get(principal.subject,slug).n;
   if(n>=MAX_PENDING||total>=MAX_JOBS)throw problem("QUEUE_LIMIT");
   db.prepare("INSERT INTO local_research_jobs VALUES(?,?,?,?,?,?,?,?,?,?,NULL,NULL,NULL,NULL)").run(nextId,principal.subject,slug,ref,previous.path,previous.evidence_hash,"queued","queued",time,time);
   insertBinding(input,principal,nextId);db.prepare("INSERT INTO local_research_retries VALUES(?,?)").run(id,nextId);
  });
  return view(row(principal.subject,nextId));
 }
 function capability(input){
  owner(input);const unavailable={available:false,remainingRequests:0,tokenBudgetAvailable:false,concurrencyAvailable:false};
  try{
   if(!ready())return unavailable;
   const prepared=workloads.prepare("researcher");
   if(prepared.role!=="researcher"||!prepared.isCurrent())return unavailable;
   const budget=createWorkloadLedger(db,{clock,limits:{chat:inactiveChat,researcher:prepared.limits}}).remaining("researcher");
   return {available:true,remainingRequests:budget.requests,tokenBudgetAvailable:budget.tokenBudgetAvailable,concurrencyAvailable:budget.concurrencyAvailable&&!dispatchBusy()&&!indexPriority(),provider:prepared.provider,model:prepared.model};
  }catch{return unavailable;}
 }
 function list(input){const principal=owner(input);return db.prepare("SELECT * FROM local_research_jobs WHERE owner=? AND slug=? ORDER BY created_at DESC,id DESC LIMIT 1001").all(principal.subject,slug).filter(job=>{try{return boundRow(input,principal,job)&&!stale(input,principal,job);}catch{return false;}}).slice(0,100).map(view);}
 function weekly(input,weekStart){
  const principal=owner(input),{start,end}=researchWeek(weekStart);
  const rows=db.prepare("SELECT * FROM local_research_jobs WHERE owner=? AND slug=? AND created_at>=? AND created_at<? ORDER BY created_at,id LIMIT 1001").all(principal.subject,slug,start,end);
  if(rows.length>1000)throw problem("WEEK_LIMIT");
  return rows.filter(job=>{try{return boundRow(input,principal,job);}catch{return false;}}).map(view);
 }
 function get(input,id){const principal=owner(input),job=row(principal.subject,id);boundRow(input,principal,job);return view(job);}
 function artifact(input,id){
  const principal=owner(input),job=row(principal.subject,id);boundRow(input,principal,job);
  if(job.state!=="complete"||job.ref!==ref||indexed(job.path).digest!==job.evidence_hash)throw problem("ARTIFACT_UNAVAILABLE");
  const stored=db.prepare("SELECT * FROM local_research_artifacts WHERE job_id=? AND owner=? AND slug=? AND ref=? AND path=? AND evidence_hash=?").get(id,principal.subject,slug,ref,job.path,job.evidence_hash);
  if(!stored||typeof stored.summary!=="string"||containsCredential(stored.summary))throw problem("ARTIFACT_UNAVAILABLE");
  const citations=JSON.parse(stored.citations_json);if(!Array.isArray(citations)||citations.length!==1||citations[0]!==job.path)throw problem("ARTIFACT_UNAVAILABLE");
  return {jobId:id,source:slug,ref,path:job.path,summary:stored.summary,citations,provider:stored.provider,model:stored.model,createdAt:stored.created_at,kind:"generated-research-note"};
 }
 // Generated Wiki is deliberately separate from approved source evidence.
 // The body stays in the already validated private artifact store. Every
 // current read revalidates source and fingerprint plus publication digest.
 const wikiCategories=new Set(["general","architecture","module","api"]);
 function wikiTitle(value){return typeof value==="string"&&value===value.trim()&&value.length>=1&&value.length<=100&&/^[\p{L}\p{N} _.,()/-]+$/u.test(value)&&!containsCredential(value);}
 function wikiRow(subject,id){if(typeof id!=="string"||!ID.test(id))throw problem("WIKI_UNAVAILABLE");const value=db.prepare("SELECT * FROM local_research_wiki WHERE job_id=? AND owner=? AND slug=?").get(id,subject,slug);if(!value)throw problem("WIKI_UNAVAILABLE");return value;}
 function wikiProjection(r,state){return {id:r.job_id,source:r.slug,ref:r.ref,path:r.path,title:r.title,category:r.category,publishedAt:r.published_at,withdrawnAt:r.withdrawn_at,state,kind:"generated-research-wiki"};}
 function wikiInspect(input,principal,r){
  if(!wikiTitle(r.title)||!wikiCategories.has(r.category)||canonicalSourcePath(r.path)!==slug||!ID.test(r.job_id)||!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(r.ref))throw problem("WIKI_UNAVAILABLE");
  if(r.withdrawn_at!==null)return {page:wikiProjection(r,"withdrawn")};
  if(r.ref!==ref||!ready())return {page:wikiProjection(r,"held-stale")};
  try{
   const j=row(principal.subject,r.job_id),note=artifact(input,r.job_id);
   if(j.path!==r.path||j.ref!==r.ref||j.evidence_hash!==r.evidence_hash||hash(note.summary)!==r.note_hash||note.summary.length>16000||!note.summary.trim()||note.citations[0]!==r.path)throw problem("WIKI_UNAVAILABLE");
   return {page:wikiProjection(r,"published"),note};
  }catch{return {page:wikiProjection(r,"held-invalid")};}
 }
 function wikiPublish(input,{id,title,category,approved=false}={}){
  const principal=owner(input);
  if(approved!==true||!wikiTitle(title)||!wikiCategories.has(category))throw problem("EXPLICIT_APPROVAL_REQUIRED");
  const j=row(principal.subject,id),note=artifact(input,id);
  if(!note.summary.trim()||note.summary.length>16000)throw problem("WIKI_UNAVAILABLE");
  transaction(()=>{
   const prior=db.prepare("SELECT * FROM local_research_wiki WHERE job_id=?").get(id);
   if(prior){
    if(prior.owner===principal.subject&&prior.slug===slug&&prior.ref===ref&&prior.path===j.path&&prior.evidence_hash===j.evidence_hash&&prior.note_hash===hash(note.summary)&&prior.title===title&&prior.category===category&&prior.withdrawn_at===null)return;
    throw problem("WIKI_UNAVAILABLE");
   }
   if(db.prepare("SELECT count(*) n FROM local_research_wiki WHERE owner=? AND slug=?").get(principal.subject,slug).n>=100)throw problem("WIKI_LIMIT");
   db.prepare("INSERT INTO local_research_wiki VALUES(?,?,?,?,?,?,?,?,?,?,NULL)").run(id,principal.subject,slug,ref,j.path,j.evidence_hash,hash(note.summary),title,category,now());
  });
  return wikiInspect(input,principal,wikiRow(principal.subject,id)).page;
 }
 function wikiList(input,{query=""}={}){
  const principal=owner(input);
  if(typeof query!=="string"||query.length>100||containsCredential(query))throw problem("WIKI_UNAVAILABLE");
  const q=query.trim().toLocaleLowerCase("en"),rows=db.prepare("SELECT * FROM local_research_wiki WHERE owner=? AND slug=? ORDER BY published_at DESC,job_id LIMIT 101").all(principal.subject,slug);
  if(rows.length>100)throw problem("WIKI_LIMIT");
  const counts={published:0,"held-stale":0,"held-invalid":0,withdrawn:0},pages=[];
  for(const r of rows){const {page,note}=wikiInspect(input,principal,r);counts[page.state]++;
   if(!q||note&&[page.title,page.category,page.path,note.summary].some(v=>v.toLocaleLowerCase("en").includes(q)))pages.push(page);
  }
  return {source:slug,ref,counts,pages,kind:"generated-research-wiki"};
 }
 function wikiRead(input,id){
  const principal=owner(input),{page,note}=wikiInspect(input,principal,wikiRow(principal.subject,id));
  if(!note)throw problem("WIKI_UNAVAILABLE");
  return {...page,summary:note.summary,citations:note.citations.map(path=>({path,ref:page.ref})),provider:note.provider,model:note.model};
 }
 function wikiWithdraw(input,{id,approved=false}={}){
  const principal=owner(input);if(approved!==true)throw problem("EXPLICIT_APPROVAL_REQUIRED");wikiRow(principal.subject,id);
  db.prepare("UPDATE local_research_wiki SET withdrawn_at=? WHERE job_id=? AND owner=? AND slug=? AND withdrawn_at IS NULL").run(now(),id,principal.subject,slug);
  return wikiInspect(input,principal,wikiRow(principal.subject,id)).page;
 }
 function cancel(input,id){
  const principal=owner(input),job=row(principal.subject,id);boundRow(input,principal,job);
  if(terminal.includes(job.state))return view(job);
  db.prepare("UPDATE local_research_jobs SET state='cancelled',stage='cancelled',reason='CANCELLED',updated_at=?,lease=NULL WHERE id=? AND owner=? AND state IN ('queued','running')").run(now(),id,principal.subject);
  active.get(id)?.abort();return view(row(principal.subject,id));
 }
 // Explicit operator recovery after a previous worker is confirmed stopped,
 // under the actual standalone workspace lock; never automatically re-run.
 function recoverInterrupted(input,{previousWorkerStopped=false}={}){
  const principal=owner(input);
  if(binding||previousWorkerStopped!==true||active.size||indexLease!==null)throw problem("EXPLICIT_RECOVERY_REQUIRED");
  return db.prepare("UPDATE local_research_jobs SET state='interrupted',stage='interrupted',reason='WORKER_INTERRUPTED',lease=NULL,updated_at=? WHERE owner=? AND state='running' AND id NOT IN (SELECT job_id FROM local_research_schedule_jobs)").run(now(),principal.subject).changes;
 }
 async function run(input,{id,approved=false,signal}={}){
  const principal=owner(input),queued=row(principal.subject,id);boundRow(input,principal,queued,{workload:true});
  if(approved!==true||queued.state!=="queued"||link(id))throw problem("EXPLICIT_APPROVAL_REQUIRED");
  const result=await runBound({principal,queued,signal,authorized:()=>{const fresh=owner(input);return fresh.subject===principal.subject&&boundRow(input,fresh,queued,{workload:true});}});
  owner(input); // A revoked session receives no job metadata or artifact.
  return result;
 }
 async function runBound({principal,queued,signal,authorized,preparedOverride=null,commitCompleted=null}){
  const id=queued.id;
  if(active.size||indexLease!==null||indexPriority())throw problem("JOB_BUSY");
  if(queued.ref!==ref||!ready()||authorized()!==true)throw problem("SOURCE_UNAVAILABLE");
  const lease=randomUUID(),controller=new AbortController();
  transaction(()=>{
   if(db.prepare("SELECT 1 FROM local_research_jobs WHERE state='running'").get())throw problem("JOB_BUSY");
   const change=db.prepare("UPDATE local_research_jobs SET state='running',stage='validating',lease=?,updated_at=? WHERE id=? AND owner=? AND state='queued'").run(lease,now(),id,principal.subject);
   if(change.changes!==1)throw problem("JOB_BUSY");
  });
  active.set(id,controller);
  const abortSignal=signal?AbortSignal.any([signal,controller.signal]):controller.signal;
  let heartbeat=null,prepared,ledger,reservation,usage=null,reason="RESEARCHER_UNAVAILABLE",result;
  // Source checkpoint and exact evidence are checked before model dispatch
  // and again before publication, as are owner session and provider version.
  const stillCurrent=()=>{
   try{return !abortSignal.aborted&&authorized()===true&&ready()&&indexed(queued.path).digest===queued.evidence_hash&&prepared?.isCurrent()===true&&row(principal.subject,id).lease===lease&&row(principal.subject,id).state==="running";}catch{return false;}
  };
  function stage(name){
   if(!stillCurrent())throw problem("AUTH_OR_SOURCE_CHANGED");
   db.prepare("UPDATE local_research_jobs SET stage=?,updated_at=?,provider=?,model=? WHERE id=? AND lease=? AND state='running'").run(name,now(),prepared.provider,prepared.model,id,lease);
  }
  try{
   if(indexed(queued.path).digest!==queued.evidence_hash)throw problem("SOURCE_UNAVAILABLE");
   prepared=preparedOverride||workloads.prepare("researcher");
   if(prepared.role!=="researcher"||!stillCurrent())throw problem("AUTH_OR_SOURCE_CHANGED");
   stage("retrieving");
   const evidence=[{path:queued.path,content:indexed(queued.path).text.slice(0,8000)}];
   const estimate=()=>estimateInputTokens({question,evidence,role:"researcher"});
   while(evidence[0].content.length>128&&estimate()>prepared.limits.maxInputTokens)evidence[0].content=evidence[0].content.slice(0,Math.floor(evidence[0].content.length*.7));
   if(!evidence[0].content.trim()||estimate()>prepared.limits.maxInputTokens)throw problem("QUOTA_EXCEEDED");
   ledger=createWorkloadLedger(db,{clock,limits:{chat:inactiveChat,researcher:prepared.limits}});
   const remaining=ledger.remaining("researcher");if(remaining.requests<=0||!remaining.tokenBudgetAvailable||!remaining.concurrencyAvailable)throw problem("QUOTA_EXCEEDED");
   if(!stillCurrent())throw problem("AUTH_OR_SOURCE_CHANGED");
   const runner={role:"researcher",provider:prepared.provider,model:prepared.model,secretRef:prepared.secretRef};
   reservation=ledger.reserve({role:"researcher",runner,questionChars:question.length,evidenceBytes:Buffer.byteLength(evidence[0].content),inputTokenBound:estimate()});
   if(!reservation.allowed)throw problem("QUOTA_EXCEEDED");
   stage("analyzing");
   function beat(){
    try{
     // The timestamp is proof of a live local lease, not provider progress.
     if(!stillCurrent()){controller.abort();return;}
     const changed=db.prepare("INSERT INTO local_research_heartbeats(job_id,at) SELECT id,? FROM local_research_jobs WHERE id=? AND owner=? AND lease=? AND state='running' ON CONFLICT(job_id) DO UPDATE SET at=MAX(at,excluded.at)").run(now(),id,principal.subject,lease);
     if(changed.changes!==1)controller.abort();
    }catch{controller.abort();}
   }
   beat();heartbeat=setInterval(beat,heartbeatMs);heartbeat.unref?.();
   reason="PROVIDER_FAILED";
   result=await prepared.answer({question,evidence,runner,reservation,signal:abortSignal,authorizeDispatch:stillCurrent});
   clearInterval(heartbeat);heartbeat=null;
   usage=result.usage||null;
   reason="INVALID_RESULT";
   if(typeof result.text!=="string"||!result.text.trim()||result.text.length>16000||containsCredential(result.text)||!Array.isArray(result.citations)||result.citations.length!==1||result.citations[0]!==queued.path)throw problem("INVALID_RESULT");
   stage("validating-result");
   // Finalize the reservation before committing a durable artifact. If
   // persistence fails afterward, the attempt remains charged, no retry.
   if(!ledger.finalize(reservation,"complete",usage))throw problem("LEDGER_UNAVAILABLE");
   reservation=null;
   reason="PERSISTENCE_FAILED";
   transaction(()=>{
    if(!stillCurrent())throw problem("AUTH_OR_SOURCE_CHANGED");
    db.prepare("INSERT INTO local_research_artifacts VALUES(?,?,?,?,?,?,?,?,?,?,?)").run(id,principal.subject,slug,ref,queued.path,queued.evidence_hash,result.text,JSON.stringify(result.citations),prepared.provider,prepared.model,now());
    const changed=db.prepare("UPDATE local_research_jobs SET state='complete',stage='complete',lease=NULL,reason=NULL,updated_at=? WHERE id=? AND lease=? AND state='running'").run(now(),id,lease);
    if(changed.changes!==1)throw problem("AUTH_OR_SOURCE_CHANGED");
    // A scheduled completion is part of this exact SQLite transaction.
    // Failure to bind the occurrence rolls back both job and artifact.
    if(commitCompleted&&commitCompleted(id)!==true)throw problem("AUTH_OR_SOURCE_CHANGED");
   });
   return view(row(principal.subject,id));
  }catch(e){
   if(e?.usage)usage=e.usage;
   if(reservation?.allowed)try{ledger.finalize(reservation,"failed",usage);}catch{}
   const safe=["SOURCE_UNAVAILABLE","AUTH_OR_SOURCE_CHANGED","QUOTA_EXCEEDED","INVALID_RESULT","LEDGER_UNAVAILABLE"].includes(e?.code)?e.code:reason;
   db.prepare("UPDATE local_research_jobs SET state=?,stage=?,reason=?,lease=NULL,updated_at=? WHERE id=? AND lease=? AND state='running'").run(abortSignal.aborted?"cancelled":"failed",abortSignal.aborted?"cancelled":"failed",abortSignal.aborted?"CANCELLED":safe,now(),id,lease);
   return view(row(principal.subject,id));
  }finally{clearInterval(heartbeat);active.delete(id);}
 }
 // Internal typed scheduled dispatcher. Only available to a trusted runtime
 // that explicitly opts in; never exposed as a password/session bypass route.
 async function executeScheduled(item,{authorize,signal,prepared,commitCompleted}={}){
  if(binding||!scheduledExecution||!item||Object.keys(item).sort().join(",")!=="evidenceHash,model,occurrenceId,owner,path,provider,ref,scheduleId,source,workloadVersion"||
     !ID.test(item.occurrenceId||"")||!ID.test(item.scheduleId||"")||!ID.test(item.owner||"")||item.source!==slug||item.ref!==ref||
     typeof authorize!=="function"||typeof commitCompleted!=="function"||!prepared||prepared.role!=="researcher"||
     prepared.provider!==item.provider||prepared.model!==item.model||prepared.version!==item.workloadVersion)throw problem("SCHEDULE_UNAVAILABLE");
  function allowed(){
   try{
    if(signal?.aborted||authorize()!==true||auth.status().passwordSetupRequired!==false||auth.getAdminSubject()!==item.owner||
       scopeAllowed({subject:item.owner},approvedSource)!==true||!prepared.isCurrent()||indexed(item.path).digest!==item.evidenceHash)return false;
    const binding=readLocalOwnerBinding({directory:ownerDirectory});
    if(!binding.passwordConfigured||binding.subject!==item.owner)return false;
    const claim=db.prepare("SELECT r.state AS run_state,s.state AS schedule_state,s.owner,s.owner_proof,s.slug,s.ref,s.path,s.evidence_hash,s.workload_version,s.provider,s.model,s.limits_proof FROM local_research_schedule_runs r JOIN local_research_schedules s ON s.id=r.schedule_id WHERE r.id=? AND s.id=?").get(item.occurrenceId,item.scheduleId);
    return claim?.run_state==="running"&&claim.schedule_state==="active"&&claim.owner===item.owner&&claim.owner_proof===hash("local-research-schedule-owner\0"+binding.generation)&&claim.limits_proof===hash(JSON.stringify(Object.keys(prepared.limits).sort().map(key=>[key,prepared.limits[key]])))&&claim.slug===slug&&claim.ref===ref&&claim.path===item.path&&claim.evidence_hash===item.evidenceHash&&claim.workload_version===item.workloadVersion&&claim.provider===item.provider&&claim.model===item.model;
   }catch{return false;}
  }
  if(!allowed())throw problem("AUTH_OR_SOURCE_CHANGED");
  const jobId=randomUUID(),time=now(),principal={subject:item.owner};
  transaction(()=>{
   if(!allowed())throw problem("AUTH_OR_SOURCE_CHANGED");
   // One occurrence, one local job forever. Never resume a queued/running
   // uncertain scheduled job, even if a caller accidentally repeats it.
   if(db.prepare("SELECT 1 FROM local_research_schedule_jobs WHERE occurrence_id=?").get(item.occurrenceId))throw problem("DUPLICATE_OCCURRENCE");
   const pending=db.prepare("SELECT count(*) n FROM local_research_jobs WHERE owner=? AND slug=? AND state IN ('queued','running')").get(item.owner,slug).n;
   const total=db.prepare("SELECT count(*) n FROM local_research_jobs WHERE owner=? AND slug=?").get(item.owner,slug).n;
   if(pending>=MAX_PENDING||total>=MAX_JOBS)throw problem("QUEUE_LIMIT");
   db.prepare("INSERT INTO local_research_jobs VALUES(?,?,?,?,?,?,?,?,?,?,NULL,NULL,NULL,NULL)").run(jobId,item.owner,slug,ref,item.path,item.evidenceHash,"queued","queued",time,time);
   db.prepare("INSERT INTO local_research_schedule_jobs VALUES(?,?,?)").run(item.occurrenceId,item.scheduleId,jobId);
  });
  try{
   const job=await runBound({principal,queued:row(item.owner,jobId),signal,authorized:allowed,preparedOverride:prepared,commitCompleted});
   return {jobId:job.id,state:job.state};
  }catch{
   db.prepare("UPDATE local_research_jobs SET state='failed',stage='failed',reason='SCHEDULE_UNAVAILABLE',updated_at=? WHERE id=? AND state='queued'").run(now(),jobId);
   return {jobId,state:row(item.owner,jobId).state};
  }
 }
 return Object.freeze({capability,enqueue,retry,list,weekly,get,artifact,...(binding?{staleMetadata,cancelStale}:{}),wikiPublish,wikiList,wikiRead,wikiWithdraw,run,cancel,recoverInterrupted,...(scheduledExecution&&!binding?{executeScheduled}:{})});
 }
 const primary=scope(source,sourceAllowed);
 // Scoped facade shares one coordinator, active lease map and DB ledger. No worker/timer per source.
 function forSource(input,access,authority){
  if(!access||access.slug===source.slug||typeof authority?.authorize!=="function"||typeof authority?.issueMachineBinding!=="function")throw problem("SOURCE_UNAVAILABLE");
  const check=(request)=>{const cur=authority.authorize(request,access.sourceId,access.ref),proof=authority.issueMachineBinding(request,access.sourceId,access.ref);if(!cur||!proof||cur.slug!==access.slug||cur.version!==access.version||proof.version!==access.version||proof.slug!==access.slug||proof.ref!==access.ref)return null;return proof;};
  if(!check(input))throw problem("SOURCE_UNAVAILABLE");
  return scope({approvedSource:true,slug:access.slug,ref:access.ref},(_principal,_source,request)=>Boolean(check(request)),check);
 }
 function tryIndexLease(){if(dispatchBusy())return null;const lease=randomUUID();indexLease=lease;return ()=>{if(indexLease===lease)indexLease=null;};}
 function bindIndexPriority(check){if(indexPriorityBound||typeof check!=="function")throw problem("JOB_UNAVAILABLE");indexPriorityBound=true;indexPriority=check;}
 return Object.freeze({...primary,forSource,dispatchBusy,tryIndexLease,bindIndexPriority});
}
function verifyResearchJobBindings(db,{ownerSubject,ownerGeneration,primarySlug}={}){
 const has=name=>Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
 if(!ID.test(ownerSubject??"")||canonicalSourcePath(primarySlug+"/file")!==primarySlug)throw problem("JOB_UNAVAILABLE");
 if(!has("local_research_job_bindings")){if(has("local_research_jobs")&&db.prepare("SELECT 1 FROM local_research_jobs WHERE slug<>? LIMIT 1").get(primarySlug)||has("local_research_artifacts")&&db.prepare("SELECT 1 FROM local_research_artifacts WHERE slug<>? LIMIT 1").get(primarySlug))throw problem("JOB_UNAVAILABLE");return true;}
 const sha=/^[a-f0-9]{64}$/,refPattern=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
 const rows=db.prepare("SELECT * FROM local_research_job_bindings LIMIT 50001").all();if(rows.length>50000)throw problem("JOB_UNAVAILABLE");
 if(has("local_research_jobs")&&db.prepare("SELECT 1 FROM local_research_jobs j LEFT JOIN local_research_job_bindings b ON b.job_id=j.id WHERE j.slug<>? AND b.job_id IS NULL LIMIT 1").get(primarySlug))throw problem("JOB_UNAVAILABLE");
 if(has("local_research_artifacts")&&db.prepare("SELECT 1 FROM local_research_artifacts a LEFT JOIN local_research_job_bindings b ON b.job_id=a.job_id WHERE a.slug<>? AND b.job_id IS NULL LIMIT 1").get(primarySlug))throw problem("JOB_UNAVAILABLE");
 if(!rows.length)return true;
 if(!["local_research_jobs","local_source_registry","local_source_activation","local_research_artifacts","local_research_schedule_jobs"].every(has))throw problem("JOB_UNAVAILABLE");
 for(const b of rows){
  const job=db.prepare("SELECT * FROM local_research_jobs WHERE id=?").get(b.job_id),source=db.prepare("SELECT id,slug,state,descriptor_json FROM local_source_registry WHERE id=?").get(b.source_id),activation=db.prepare("SELECT * FROM local_source_activation WHERE source_id=?").get(b.source_id);
  if(!ID.test(b.job_id??"")||!ID.test(b.source_id??"")||!Number.isSafeInteger(b.activation_version)||b.activation_version<1||!Number.isSafeInteger(b.workload_version)||b.workload_version<1||!sha.test(b.source_proof??"")||!sha.test(b.owner_proof??"")||!job||job.owner!==ownerSubject||!source||source.state==="primary"||source.slug!==job.slug||canonicalSourcePath(job.path)!==job.slug||!refPattern.test(job.ref??"")||!sha.test(job.evidence_hash??"")||!activation||activation.owner_subject!==ownerSubject||activation.source_slug!==job.slug||!Number.isSafeInteger(activation.version)||activation.version<b.activation_version||db.prepare("SELECT 1 FROM local_research_schedule_jobs WHERE job_id=?").get(b.job_id))throw problem("JOB_UNAVAILABLE");
  if(activation.version===b.activation_version){
   if(activation.source_ref!==job.ref||activation.source_proof!==b.source_proof)throw problem("JOB_UNAVAILABLE");
   if(typeof ownerGeneration==="string"&&activation.owner_proof===hash("project-brain/source-activation/v1\u0000"+ownerSubject+"\u0000"+ownerGeneration)&&b.owner_proof!==hash("local-research-job-owner\u0000"+ownerGeneration))throw problem("JOB_UNAVAILABLE");
  }
  const artifact=db.prepare("SELECT owner,slug,ref,path,evidence_hash FROM local_research_artifacts WHERE job_id=?").get(b.job_id);
  if((job.state==="complete")!==Boolean(artifact)||artifact&&["owner","slug","ref","path","evidence_hash"].some(k=>artifact[k]!==job[k]))throw problem("JOB_UNAVAILABLE");
 }
 return true;
}
module.exports={createLocalResearcher,researchWeek,verifyResearchJobBindings};
