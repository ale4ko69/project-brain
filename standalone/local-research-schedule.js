"use strict";
const {randomUUID,createHash}=require("node:crypto");
const {readLocalOwnerBinding}=require("../shared/local-owner-auth");
const {canonicalSourcePath}=require("../shared/source-access-policy");
const {createWorkloadLedger}=require("../shared/workload-ledger");
const {containsCredential}=require("../runtime/history");
const {researchWeek}=require("./local-researcher");
const ID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const hash=v=>createHash("sha256").update(v).digest("hex"),error=code=>Object.assign(Error(code),{code});
const inactiveChat={perPrincipal:1,perDeployment:1,maxInputBytes:1,maxConcurrent:1};
const MINUTE=60000,GRACE=5*MINUTE,MAX_SCHEDULES=20,MAX_RECORDS=500;
const finite=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
const ownerProof=generation=>hash("local-research-schedule-owner\0"+generation);
const limitsProof=limits=>hash(JSON.stringify(Object.keys(limits).sort().map(key=>[key,limits[key]])));
const safeReason=new Set(["SOURCE_CHANGED","OWNER_CHANGED","WORKLOAD_CHANGED","BUDGET_EXHAUSTED","MISSED_INTERVAL","PROVIDER_FAILED","CANCELLED","WORKER_INTERRUPTED"]);
// Optional durable scheduling primitive. No timers, no network, no provider
// calls in this module. A future exclusively locked runtime must explicitly
// inject the approved typed Researcher dispatcher and enable the worker.
function createLocalResearchSchedule({db,auth,ownerDirectory,knowledge,source,workloads,sourceAllowed,exclusiveRuntime=false,workerEnabled=false,execute=null,atomicCommitRequired=false,dispatchBusy=()=>false,clock=()=>new Date()}={}){
 if(exclusiveRuntime!==true||typeof workerEnabled!=="boolean"||typeof atomicCommitRequired!=="boolean"||workerEnabled&&typeof execute!=="function"||!db||typeof auth?.verifyPasswordSession!=="function"||typeof knowledge?.readIndexedFile!=="function"||source?.approvedSource!==true||canonicalSourcePath(source.slug+"/file")!==source.slug||!(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(source.ref||""))||typeof workloads?.prepare!=="function"||typeof sourceAllowed!=="function")throw error("SCHEDULER_UNAVAILABLE");
 const approvedSource=Object.freeze({...source}),slug=source.slug,ref=source.ref;let active=null;
 db.exec("CREATE TABLE IF NOT EXISTS local_research_schedules (id TEXT PRIMARY KEY,owner TEXT NOT NULL,owner_proof TEXT NOT NULL,slug TEXT NOT NULL,ref TEXT NOT NULL,path TEXT NOT NULL,evidence_hash TEXT NOT NULL,workload_version INTEGER NOT NULL,provider TEXT NOT NULL,model TEXT NOT NULL,limits_proof TEXT NOT NULL,interval_ms INTEGER NOT NULL,next_due INTEGER NOT NULL,remaining INTEGER NOT NULL,version INTEGER NOT NULL,state TEXT NOT NULL CHECK(state IN ('active','paused','blocked','exhausted')),reason TEXT,created_at INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS local_research_schedules_due ON local_research_schedules(state,next_due); CREATE TABLE IF NOT EXISTS local_research_schedule_runs (id TEXT PRIMARY KEY,schedule_id TEXT NOT NULL,due_at INTEGER NOT NULL,state TEXT NOT NULL CHECK(state IN ('running','complete','failed','cancelled','interrupted','skipped')),reason TEXT,lease TEXT,job_id TEXT,occurrences INTEGER NOT NULL,created_at INTEGER NOT NULL,finished_at INTEGER,UNIQUE(schedule_id,due_at))");
 function now(){const value=clock().getTime();if(!Number.isSafeInteger(value)||value<0)throw error("CLOCK_UNAVAILABLE");return value;}
 function binding(){return readLocalOwnerBinding({directory:ownerDirectory});}
 function managementOwner(input){
  try{const session=auth.verifyPasswordSession(input),current=binding();if(!current.passwordConfigured||session.subject!==current.subject||session.generation!==current.generation||!ID.test(session.subject)||sourceAllowed({subject:session.subject},approvedSource)!==true)throw error("UNAUTHORIZED");return session;}catch{throw error("UNAUTHORIZED");}
 }
 function ready(){const cp=knowledge.checkpoint.get(slug);return cp?.state==="ready"&&cp.ref===ref;}
 function fingerprint(filePath){
  if(!ready()||typeof filePath!=="string"||filePath.length>512||canonicalSourcePath(filePath)!==slug)throw error("SOURCE_CHANGED");
  const file=knowledge.readIndexedFile(slug,filePath,ref);if(file?.path!==filePath||file.ref!==ref||typeof file.text!=="string"||!file.text.trim()||containsCredential(file.text))throw error("SOURCE_CHANGED");
  return hash(file.text);
 }
 function transaction(fn){db.exec("BEGIN IMMEDIATE");try{const out=fn();db.exec("COMMIT");return out;}catch(e){db.exec("ROLLBACK");throw e;}}
 function row(id){if(typeof id!=="string"||!ID.test(id))throw error("SCHEDULE_UNAVAILABLE");const r=db.prepare("SELECT * FROM local_research_schedules WHERE id=?").get(id);if(!r)throw error("SCHEDULE_UNAVAILABLE");return r;}
 function scoped(owner,id){const r=row(id);if(r.owner!==owner.subject||r.slug!==slug)throw error("SCHEDULE_UNAVAILABLE");return r;}
 function view(r){return {id:r.id,source:r.slug,ref:r.ref,path:r.path,provider:r.provider,model:r.model,intervalMinutes:r.interval_ms/MINUTE,nextDueAt:r.next_due,remainingOccurrences:r.remaining,version:r.version,state:r.state,reason:r.reason,createdAt:r.created_at};}
 function runView(r){return {id:r.id,scheduleId:r.schedule_id,dueAt:r.due_at,state:r.state,reason:r.reason,jobId:r.job_id,occurrences:r.occurrences,createdAt:r.created_at,finishedAt:r.finished_at};}
 function list(input){const owner=managementOwner(input);return {workerEnabled,schedules:db.prepare("SELECT * FROM local_research_schedules WHERE owner=? AND slug=? ORDER BY created_at DESC,id DESC LIMIT 100").all(owner.subject,slug).map(view),runs:db.prepare("SELECT r.* FROM local_research_schedule_runs r JOIN local_research_schedules s ON s.id=r.schedule_id WHERE s.owner=? AND s.slug=? ORDER BY r.created_at DESC,r.id DESC LIMIT 100").all(owner.subject,slug).map(runView)};}
 function weekly(input,weekStart){
  const owner=managementOwner(input),{start,end}=researchWeek(weekStart);
  const rows=db.prepare("SELECT r.*,s.slug,s.ref,s.path FROM local_research_schedule_runs r JOIN local_research_schedules s ON s.id=r.schedule_id WHERE s.owner=? AND s.slug=? AND r.due_at>=? AND r.due_at<? ORDER BY r.due_at,r.id LIMIT 1001").all(owner.subject,slug,start,end);
  if(rows.length>1000)throw error("WEEK_LIMIT");
  return rows.map(r=>({...runView(r),source:r.slug,ref:r.ref,path:r.path}));
 }
 function approve(input,{approved=false,path,ref:requestedRef,intervalMinutes,maxOccurrences}={}){
  const owner=managementOwner(input);
  if(approved!==true||requestedRef!==ref||!finite(intervalMinutes,60,10080)||!finite(maxOccurrences,1,100)||intervalMinutes*maxOccurrences>90*24*60)throw error("EXPLICIT_APPROVAL_REQUIRED");
  const evidence=fingerprint(path),prepared=workloads.prepare("researcher");
  if(prepared.role!=="researcher"||!prepared.isCurrent())throw error("WORKLOAD_CHANGED");
  const time=now(),interval=intervalMinutes*MINUTE,id=randomUUID();
  transaction(()=>{
   if(db.prepare("SELECT count(*) n FROM local_research_schedules WHERE owner=? AND slug=?").get(owner.subject,slug).n>=MAX_RECORDS||db.prepare("SELECT count(*) n FROM local_research_schedules WHERE owner=? AND slug=? AND state='active'").get(owner.subject,slug).n>=MAX_SCHEDULES)throw error("SCHEDULE_LIMIT");
   if(db.prepare("SELECT 1 FROM local_research_schedules WHERE owner=? AND slug=? AND ref=? AND path=? AND state='active'").get(owner.subject,slug,ref,path))throw error("DUPLICATE_SCHEDULE");
   db.prepare("INSERT INTO local_research_schedules VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?, ?,1,'active',NULL,?)").run(id,owner.subject,ownerProof(owner.generation),slug,ref,path,evidence,prepared.version,prepared.provider,prepared.model,limitsProof(prepared.limits),interval,time+interval,maxOccurrences,time);
  });return view(row(id));
 }
 function pause(input,{id,version}={}){
  const owner=managementOwner(input);
  transaction(()=>{const r=scoped(owner,id);if(version!==r.version||r.state!=="active")throw error("STALE_SCHEDULE");db.prepare("UPDATE local_research_schedules SET state='paused',version=version+1,reason='CANCELLED' WHERE id=?").run(id);});
  if(active?.scheduleId===id)active.controller.abort();return view(row(id));
 }
 function validate(r){
  try{
   const current=binding();
   if(!current.passwordConfigured||current.subject!==r.owner||ownerProof(current.generation)!==r.owner_proof||sourceAllowed({subject:current.subject},approvedSource)!==true)return {reason:"OWNER_CHANGED"};
  }catch{return {reason:"OWNER_CHANGED"};}
  try{if(r.slug!==slug||r.ref!==ref||fingerprint(r.path)!==r.evidence_hash)return {reason:"SOURCE_CHANGED"};}catch{return {reason:"SOURCE_CHANGED"};}
  try{
   const prepared=workloads.prepare("researcher");
   if(prepared.role!=="researcher"||prepared.version!==r.workload_version||prepared.provider!==r.provider||prepared.model!==r.model||limitsProof(prepared.limits)!==r.limits_proof||!prepared.isCurrent())return {reason:"WORKLOAD_CHANGED"};
   return {prepared};
  }catch{return {reason:"WORKLOAD_CHANGED"};}
 }
 function ledgerBudget(prepared){const ledger=createWorkloadLedger(db,{clock,limits:{chat:inactiveChat,researcher:prepared.limits}});const remaining=ledger.remaining("researcher");return remaining.requests>0&&remaining.tokenBudgetAvailable&&remaining.concurrencyAvailable;}
 function recordSkip(r,reason,count,time){
  db.prepare("INSERT INTO local_research_schedule_runs VALUES(?,?,?,'skipped',?,NULL,NULL,?,?,?)").run(randomUUID(),r.id,r.next_due,reason,count,time,time);
  const remaining=r.remaining-count;
  db.prepare("UPDATE local_research_schedules SET next_due=?,remaining=?,state=?,reason=? WHERE id=? AND version=?").run(r.next_due+count*r.interval_ms,remaining,remaining===0?"exhausted":"active",reason,r.id,r.version);
 }
 async function tick({signal}={}){
  if(!workerEnabled)return {status:"disabled"};
  if(signal?.aborted)return {status:"stopped"};
  if(active)return {status:"busy"};
  // A durable in-flight claim may have reached the provider before a crash.
  // Never replay it or start another until explicit stopped-worker recovery.
  if(db.prepare("SELECT 1 FROM local_research_schedule_runs WHERE state='running' LIMIT 1").get())return {status:"recovery-required"};
  if(dispatchBusy())return {status:"busy"};
  const time=now(),due=db.prepare("SELECT * FROM local_research_schedules WHERE slug=? AND state='active' AND remaining>0 AND next_due<=? ORDER BY next_due,id LIMIT 1").get(slug,time);
  if(!due)return {status:"idle"};
  const valid=validate(due);
  if(valid.reason){transaction(()=>db.prepare("UPDATE local_research_schedules SET state='blocked',reason=?,version=version+1 WHERE id=? AND version=? AND state='active'").run(valid.reason,due.id,due.version));return {status:"blocked",reason:valid.reason};}
  if(time-due.next_due>GRACE){
   const count=Math.min(due.remaining,Math.floor((time-due.next_due)/due.interval_ms)+1);
   transaction(()=>{const fresh=row(due.id);if(fresh.version!==due.version||fresh.next_due!==due.next_due||fresh.state!=="active")throw error("STALE_SCHEDULE");recordSkip(fresh,"MISSED_INTERVAL",count,time);});
   return {status:"skipped",reason:"MISSED_INTERVAL",occurrences:count};
  }
  if(!ledgerBudget(valid.prepared)){
   transaction(()=>{const fresh=row(due.id);if(fresh.version!==due.version||fresh.next_due!==due.next_due||fresh.state!=="active")throw error("STALE_SCHEDULE");recordSkip(fresh,"BUDGET_EXHAUSTED",1,time);});return {status:"skipped",reason:"BUDGET_EXHAUSTED",occurrences:1};
  }
  const runId=randomUUID(),lease=randomUUID(),controller=new AbortController();
  transaction(()=>{
   const fresh=row(due.id);
   if(fresh.version!==due.version||fresh.next_due!==due.next_due||fresh.state!=="active"||db.prepare("SELECT 1 FROM local_research_schedule_runs WHERE state='running' LIMIT 1").get())throw error("STALE_SCHEDULE");
   db.prepare("INSERT INTO local_research_schedule_runs VALUES(?,?,?,'running',NULL,?,NULL,1,?,NULL)").run(runId,due.id,due.next_due,lease,time);
   db.prepare("UPDATE local_research_schedules SET next_due=?,remaining=remaining-1,reason=NULL WHERE id=?").run(due.next_due+due.interval_ms,due.id);
  });
  active={scheduleId:due.id,controller};
  const dispatchSignal=signal?AbortSignal.any([signal,controller.signal]):controller.signal;
  const authorize=()=>{
   try{
    const fresh=row(due.id),run=db.prepare("SELECT state,lease FROM local_research_schedule_runs WHERE id=?").get(runId);
    return !dispatchSignal.aborted&&fresh.version===due.version&&fresh.state==="active"&&run?.state==="running"&&run.lease===lease&&!validate(fresh).reason&&valid.prepared.isCurrent();
   }catch{return false;}
  };
  function linkedJob(id){
   if(!ID.test(id||"")||!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='local_research_schedule_jobs'").get())return null;
   return db.prepare("SELECT j.id,j.state,j.owner,j.slug,j.ref,j.path,j.evidence_hash,j.provider,j.model FROM local_research_schedule_jobs l JOIN local_research_jobs j ON j.id=l.job_id WHERE l.occurrence_id=? AND l.schedule_id=? AND j.id=?").get(runId,due.id,id);
  }
  // Called only from the real Researcher artifact transaction on the same
  // DB connection, after its note and job are written. This binds completion
  // to the occurrence atomically; a process crash cannot replay paid work.
  function commitCompleted(id){
   if(!authorize())return false;
   const job=linkedJob(id);
   if(!job||job.state!=="complete"||job.owner!==due.owner||job.slug!==slug||job.ref!==ref||job.path!==due.path||job.evidence_hash!==due.evidence_hash||job.provider!==due.provider||job.model!==due.model||
     !db.prepare("SELECT 1 FROM local_research_artifacts WHERE job_id=? AND owner=? AND slug=? AND ref=? AND path=? AND evidence_hash=? AND provider=? AND model=?").get(id,due.owner,slug,ref,due.path,due.evidence_hash,due.provider,due.model))return false;
   const changed=db.prepare("UPDATE local_research_schedule_runs SET state='complete',reason=NULL,lease=NULL,job_id=?,finished_at=? WHERE id=? AND lease=? AND state='running'").run(id,now(),runId,lease);
   if(changed.changes!==1)return false;
   db.prepare("UPDATE local_research_schedules SET state='exhausted' WHERE id=? AND version=? AND state='active' AND remaining=0").run(due.id,due.version);
   return true;
  }
  const committed=()=>db.prepare("SELECT state,job_id FROM local_research_schedule_runs WHERE id=?").get(runId);
  let state="failed",reason="PROVIDER_FAILED",jobId=null;
  try{
   if(!authorize())throw error("WORKLOAD_CHANGED");
   // The dispatcher is trusted runtime code, not user input. It must use
   // the same Researcher ledger reservation and authorize at dispatch and
   // atomic artifact commit. No arbitrary task or credentials are passed.
   const result=await execute(Object.freeze({scheduleId:due.id,occurrenceId:runId,owner:due.owner,source:slug,ref,path:due.path,evidenceHash:due.evidence_hash,provider:due.provider,model:due.model,workloadVersion:due.workload_version}),{authorize,signal:dispatchSignal,prepared:valid.prepared,commitCompleted});
   const saved=committed();
   if(saved?.state==="complete"&&ID.test(saved.job_id||"")){state="complete";reason=null;jobId=saved.job_id;}
   else if(!authorize()){state="cancelled";reason="CANCELLED";}
   else if(!atomicCommitRequired&&result?.state==="complete"&&ID.test(result.jobId||"")){state="complete";reason=null;jobId=result.jobId;}
   else if(result?.state==="cancelled"){state="cancelled";reason="CANCELLED";}
   if(!jobId&&linkedJob(result?.jobId))jobId=result.jobId;
  }catch(e){
   const saved=committed();
   if(saved?.state==="complete"&&ID.test(saved.job_id||"")){state="complete";reason=null;jobId=saved.job_id;}
   else if(dispatchSignal.aborted||!authorize()){state="cancelled";reason="CANCELLED";}
   else if(safeReason.has(e?.code))reason=e.code;
  }
  finally{
   try{transaction(()=>{
    db.prepare("UPDATE local_research_schedule_runs SET state=?,reason=?,lease=NULL,job_id=?,finished_at=? WHERE id=? AND lease=? AND state='running'").run(state,reason,jobId,now(),runId,lease);
    const latest=row(due.id);
    if(latest.version===due.version&&latest.state==="active"){
     const invalid=validate(latest).reason;
     if(invalid)db.prepare("UPDATE local_research_schedules SET state='blocked',reason=?,version=version+1 WHERE id=? AND version=?").run(invalid,due.id,due.version);
     else db.prepare("UPDATE local_research_schedules SET state='exhausted' WHERE id=? AND version=? AND state='active' AND remaining=0").run(due.id,due.version);
    }
   });}finally{active=null;}
  }
  return {status:state,runId,jobId};
 }
 function recoverInterrupted(input,{previousWorkerStopped=false}={}){
  const owner=managementOwner(input);if(previousWorkerStopped!==true||active)throw error("EXPLICIT_RECOVERY_REQUIRED");
  return transaction(()=>{
   const ids=db.prepare("SELECT r.id,r.schedule_id FROM local_research_schedule_runs r JOIN local_research_schedules s ON s.id=r.schedule_id WHERE r.state='running' AND s.owner=? AND s.slug=?").all(owner.subject,slug);
   for(const r of ids){
    let jobId=null;
    if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='local_research_schedule_jobs'").get()){
     const job=db.prepare("SELECT j.id,j.state FROM local_research_schedule_jobs l JOIN local_research_jobs j ON j.id=l.job_id WHERE l.occurrence_id=? AND l.schedule_id=? AND j.owner=? AND j.slug=?").get(r.id,r.schedule_id,owner.subject,slug);
     if(job){jobId=job.id;db.prepare("UPDATE local_research_jobs SET state='interrupted',stage='interrupted',reason='WORKER_INTERRUPTED',lease=NULL,updated_at=? WHERE id=? AND state IN ('queued','running')").run(now(),jobId);}
    }
    db.prepare("UPDATE local_research_schedule_runs SET state='interrupted',reason='WORKER_INTERRUPTED',lease=NULL,job_id=?,finished_at=? WHERE id=?").run(jobId,now(),r.id);
    db.prepare("UPDATE local_research_schedules SET state='paused',reason='WORKER_INTERRUPTED',version=version+1 WHERE id=?").run(r.schedule_id);
   }
   return ids.length;
  });
 }
 return Object.freeze({list,weekly,approve,pause,tick,recoverInterrupted});
}
module.exports={createLocalResearchSchedule};
