"use strict";
const {randomUUID,createHash}=require("node:crypto");
const {canonicalSourcePath}=require("../shared/source-access-policy");
const {createWorkloadLedger}=require("../shared/workload-ledger");
const {estimateInputTokens}=require("../demo/ai-provider");
const {containsCredential}=require("../demo/history");
const inactiveChat={perPrincipal:1,perDeployment:1,maxInputBytes:1,maxConcurrent:1};
const ID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const hash=text=>createHash("sha256").update(text).digest("hex");
const problem=code=>Object.assign(Error(code),{code});
const question="Create a concise technical note from this bounded indexed source excerpt. Explain its purpose and verified behavior; explicitly mark omitted or uncertain content. Do not invent implementation details.";
const MAX_PENDING=20,MAX_JOBS=1000;
const terminal=["complete","failed","cancelled","interrupted"];
// Single exclusively locked standalone runtime. No background worker or
// automatic paid calls. Caller must supply live server-side source approval.
function createLocalResearcher({db,auth,knowledge,source,workloads,sourceAllowed,clock=()=>new Date()}={}){
 if(!db||typeof auth?.verifyPasswordSession!=="function"||typeof knowledge?.readIndexedFile!=="function"||typeof workloads?.prepare!=="function"||typeof sourceAllowed!=="function"||typeof clock!=="function"||source?.approvedSource!==true||canonicalSourcePath(source.slug+"/file")!==source.slug||!(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(source.ref||"")))throw problem("RESEARCHER_UNAVAILABLE");
 const approvedSource=Object.freeze({...source}),slug=approvedSource.slug,ref=approvedSource.ref,active=new Map();
 db.exec("CREATE TABLE IF NOT EXISTS local_research_jobs (id TEXT PRIMARY KEY,owner TEXT NOT NULL,slug TEXT NOT NULL,ref TEXT NOT NULL,path TEXT NOT NULL,evidence_hash TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('queued','running','complete','failed','cancelled','interrupted')),stage TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,lease TEXT,reason TEXT,provider TEXT,model TEXT); CREATE INDEX IF NOT EXISTS local_research_jobs_scope ON local_research_jobs(owner,slug,created_at); CREATE TABLE IF NOT EXISTS local_research_artifacts (job_id TEXT PRIMARY KEY,owner TEXT NOT NULL,slug TEXT NOT NULL,ref TEXT NOT NULL,path TEXT NOT NULL,evidence_hash TEXT NOT NULL,summary TEXT NOT NULL,citations_json TEXT NOT NULL,provider TEXT NOT NULL,model TEXT NOT NULL,created_at INTEGER NOT NULL)");
 const now=()=>clock().getTime();
 function owner(input){
  try{
   const verified=auth.verifyPasswordSession(input);
   if(!verified?.subject||verified.subject!==auth.getAdminSubject()||!ID.test(verified.subject)||sourceAllowed(verified,approvedSource)!==true)throw problem("UNAUTHORIZED");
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
 function view(r){return {id:r.id,source:r.slug,ref:r.ref,path:r.path,state:r.state,stage:r.stage,createdAt:r.created_at,updatedAt:r.updated_at,reason:r.reason,provider:r.provider,model:r.model};}
 function transaction(fn){db.exec("BEGIN IMMEDIATE");try{const out=fn();db.exec("COMMIT");return out;}catch(e){db.exec("ROLLBACK");throw e;}}
 function enqueue(input,{path,ref:requestedRef,approved=false}={}){
  const principal=owner(input);
  if(approved!==true||requestedRef!==ref)throw problem("EXPLICIT_APPROVAL_REQUIRED");
  const evidence=indexed(path),id=randomUUID(),time=now();
  transaction(()=>{
   if(!ready())throw problem("SOURCE_UNAVAILABLE");
   const n=db.prepare("SELECT count(*) AS n FROM local_research_jobs WHERE owner=? AND slug=? AND state IN ('queued','running')").get(principal.subject,slug).n;
   const total=db.prepare("SELECT count(*) AS n FROM local_research_jobs WHERE owner=? AND slug=?").get(principal.subject,slug).n;
   if(n>=MAX_PENDING||total>=MAX_JOBS)throw problem("QUEUE_LIMIT");
   db.prepare("INSERT INTO local_research_jobs VALUES(?,?,?,?,?,?,?,?,?,?,NULL,NULL,NULL,NULL)").run(id,principal.subject,slug,ref,path,evidence.digest,"queued","queued",time,time);
  });
  return view(row(principal.subject,id));
 }
 function capability(input){
  owner(input);const unavailable={available:false,remainingRequests:0,tokenBudgetAvailable:false,concurrencyAvailable:false};
  try{
   if(!ready())return unavailable;
   const prepared=workloads.prepare("researcher");
   if(prepared.role!=="researcher"||!prepared.isCurrent())return unavailable;
   const budget=createWorkloadLedger(db,{clock,limits:{chat:inactiveChat,researcher:prepared.limits}}).remaining("researcher");
   return {available:true,remainingRequests:budget.requests,tokenBudgetAvailable:budget.tokenBudgetAvailable,concurrencyAvailable:budget.concurrencyAvailable,provider:prepared.provider,model:prepared.model};
  }catch{return unavailable;}
 }
 function list(input){const principal=owner(input);return db.prepare("SELECT * FROM local_research_jobs WHERE owner=? AND slug=? ORDER BY created_at DESC,id DESC LIMIT 100").all(principal.subject,slug).map(view);}
 function get(input,id){const principal=owner(input);return view(row(principal.subject,id));}
 function artifact(input,id){
  const principal=owner(input),job=row(principal.subject,id);
  if(job.state!=="complete"||job.ref!==ref||indexed(job.path).digest!==job.evidence_hash)throw problem("ARTIFACT_UNAVAILABLE");
  const stored=db.prepare("SELECT * FROM local_research_artifacts WHERE job_id=? AND owner=? AND slug=? AND ref=? AND path=? AND evidence_hash=?").get(id,principal.subject,slug,ref,job.path,job.evidence_hash);
  if(!stored||typeof stored.summary!=="string"||containsCredential(stored.summary))throw problem("ARTIFACT_UNAVAILABLE");
  const citations=JSON.parse(stored.citations_json);if(!Array.isArray(citations)||citations.length!==1||citations[0]!==job.path)throw problem("ARTIFACT_UNAVAILABLE");
  return {jobId:id,source:slug,ref,path:job.path,summary:stored.summary,citations,provider:stored.provider,model:stored.model,createdAt:stored.created_at,kind:"generated-research-note"};
 }
 function cancel(input,id){
  const principal=owner(input),job=row(principal.subject,id);
  if(terminal.includes(job.state))return view(job);
  db.prepare("UPDATE local_research_jobs SET state='cancelled',stage='cancelled',reason='CANCELLED',updated_at=?,lease=NULL WHERE id=? AND owner=? AND state IN ('queued','running')").run(now(),id,principal.subject);
  active.get(id)?.abort();return view(row(principal.subject,id));
 }
 // Explicit operator recovery after a previous worker is confirmed stopped,
 // under the actual standalone workspace lock; never automatically re-run.
 function recoverInterrupted(input,{previousWorkerStopped=false}={}){
  const principal=owner(input);
  if(previousWorkerStopped!==true||active.size)throw problem("EXPLICIT_RECOVERY_REQUIRED");
  return db.prepare("UPDATE local_research_jobs SET state='interrupted',stage='interrupted',reason='WORKER_INTERRUPTED',lease=NULL,updated_at=? WHERE owner=? AND slug=? AND state='running'").run(now(),principal.subject,slug).changes;
 }
 async function run(input,{id,approved=false,signal}={}){
  const principal=owner(input),queued=row(principal.subject,id);
  if(approved!==true||queued.state!=="queued")throw problem("EXPLICIT_APPROVAL_REQUIRED");
  if(queued.ref!==ref||!ready())throw problem("SOURCE_UNAVAILABLE");
  const lease=randomUUID(),controller=new AbortController();
  transaction(()=>{
   if(db.prepare("SELECT 1 FROM local_research_jobs WHERE owner=? AND slug=? AND state='running'").get(principal.subject,slug))throw problem("JOB_BUSY");
   const change=db.prepare("UPDATE local_research_jobs SET state='running',stage='validating',lease=?,updated_at=? WHERE id=? AND owner=? AND state='queued'").run(lease,now(),id,principal.subject);
   if(change.changes!==1)throw problem("JOB_BUSY");
  });
  active.set(id,controller);
  const abortSignal=signal?AbortSignal.any([signal,controller.signal]):controller.signal;
  let prepared,ledger,reservation,usage=null,reason="RESEARCHER_UNAVAILABLE",result;
  // Source checkpoint and exact evidence are checked before model dispatch
  // and again before publication, as are owner session and provider version.
  const stillCurrent=()=>{
   try{return !abortSignal.aborted&&owner(input).subject===principal.subject&&ready()&&indexed(queued.path).digest===queued.evidence_hash&&prepared?.isCurrent()===true&&row(principal.subject,id).lease===lease&&row(principal.subject,id).state==="running";}catch{return false;}
  };
  function stage(name){
   if(!stillCurrent())throw problem("AUTH_OR_SOURCE_CHANGED");
   db.prepare("UPDATE local_research_jobs SET stage=?,updated_at=?,provider=?,model=? WHERE id=? AND lease=? AND state='running'").run(name,now(),prepared.provider,prepared.model,id,lease);
  }
  try{
   if(indexed(queued.path).digest!==queued.evidence_hash)throw problem("SOURCE_UNAVAILABLE");
   prepared=workloads.prepare("researcher");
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
   reason="PROVIDER_FAILED";
   result=await prepared.answer({question,evidence,runner,reservation,signal:abortSignal,authorizeDispatch:stillCurrent});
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
   });
   return view(row(principal.subject,id));
  }catch(e){
   if(e?.usage)usage=e.usage;
   if(reservation?.allowed)try{ledger.finalize(reservation,"failed",usage);}catch{}
   const safe=["SOURCE_UNAVAILABLE","AUTH_OR_SOURCE_CHANGED","QUOTA_EXCEEDED","INVALID_RESULT","LEDGER_UNAVAILABLE"].includes(e?.code)?e.code:reason;
   db.prepare("UPDATE local_research_jobs SET state=?,stage=?,reason=?,lease=NULL,updated_at=? WHERE id=? AND lease=? AND state='running'").run(abortSignal.aborted?"cancelled":"failed",abortSignal.aborted?"cancelled":"failed",abortSignal.aborted?"CANCELLED":safe,now(),id,lease);
   owner(input); // A revoked session receives no job metadata or artifact.
   return view(row(principal.subject,id));
  }finally{active.delete(id);}
 }
 return Object.freeze({capability,enqueue,list,get,artifact,run,cancel,recoverInterrupted});
}
module.exports={createLocalResearcher};
