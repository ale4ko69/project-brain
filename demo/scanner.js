"use strict";
const {randomUUID}=require("node:crypto");
const slug="ai-agent-fabric";
const {scanWeekly}=require("./scan-weekly");
const {currentResearchWeek}=require("../shared/research-week");
function createPinnedScanner(db,{sourcePolicy,getAdminSubject,run=null,configured=false,clock=Date.now,ref=null,fixedWorker=null,currentRef=()=>ref}={}){
 if(typeof getAdminSubject!=="function"||!sourcePolicy)throw Error("Scanner authority required");
 db.exec("CREATE TABLE IF NOT EXISTS demo_scan_cycles(id TEXT PRIMARY KEY,slug TEXT NOT NULL,ref TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('running','complete','failed','interrupted')),started_at INTEGER NOT NULL,finished_at INTEGER,indexed_files INTEGER)");
 // A process cannot adopt work from a previous runtime after interruption.
 db.prepare("UPDATE demo_scan_cycles SET state='interrupted',finished_at=? WHERE state='running'").run(clock());
 const enabled=configured===true&&typeof run==="function"&&/^[a-f0-9]{40,64}$/.test(ref||"");
 function admin(identity){if(identity?.verified!==true||identity.clientId!=="ai-brain"||identity.role!=="admin"||identity.subject!==getAdminSubject())throw Error("Administrator required");}
 function trackingStatus(){return fixedWorker?.status(slug,currentRef())?.tracking??null;}
 function status(identity){admin(identity);const tracking=trackingStatus(),trackingSources=fixedWorker?.trackingStatuses?.()??[];return {configured:enabled,mode:trackingSources.length?"shared-fixed-and-tracking":fixedWorker?"fixed-pin-verification":"manual-pinned",...(tracking?{tracking}:{}),...(trackingSources.length?{trackingSources}:{}),schedulerEnabled:Boolean(fixedWorker),running:fixedWorker?fixedWorker.workerStatus().state==="running":db.prepare("SELECT count(*) n FROM demo_scan_cycles WHERE state='running'").get().n===1,cycles:db.prepare("SELECT id,slug,ref,state,started_at AS startedAt,finished_at AS finishedAt,indexed_files AS indexedFiles FROM demo_scan_cycles ORDER BY started_at DESC LIMIT 50").all()};}
 let pending=null;
 function start(identity){
  admin(identity);if(!enabled)throw Error("Pinned scanner not configured");
  if(fixedWorker){fixedWorker.enqueue(slug,currentRef());return {state:"queued"};}
  if(sourcePolicy.record(slug)?.state!=="active")throw Error("Source not enabled");
  if(pending||db.prepare("SELECT 1 FROM demo_scan_cycles WHERE state='running'").get())throw Error("Scanner already running");
  const id=randomUUID();db.prepare("INSERT INTO demo_scan_cycles VALUES(?,?,?,?,?,NULL,NULL)").run(id,slug,ref,"running",clock());
  const allowed=()=>sourcePolicy.record(slug)?.state==="active";
  // Never wait for indexing on a user HTTP request. No automatic retries or network fetch.
  pending=Promise.resolve().then(async()=>{
   if(!allowed())throw Error("Source disabled");
   const result=await run({slug,ref,allowed});
   if(!allowed()||result?.status!=="ready"||result.ref!==ref||!Number.isSafeInteger(result.indexedFiles)||result.indexedFiles<1)throw Error("Scan incomplete");
   db.prepare("UPDATE demo_scan_cycles SET state='complete',finished_at=?,indexed_files=? WHERE id=? AND state='running'").run(clock(),result.indexedFiles,id);
  }).catch(()=>{db.prepare("UPDATE demo_scan_cycles SET state='failed',finished_at=? WHERE id=? AND state='running'").run(clock(),id);}).finally(()=>{pending=null;});
  return {id,state:"running"};
 }
 function weekly(identity,weekStart){admin(identity);if(sourcePolicy.proof(identity,slug)==null)throw Error("Source unavailable");return scanWeekly(db,{slug,weekStart:weekStart??currentResearchWeek(clock())});}
 function verify(identity,{slug,ref,approved}={}){admin(identity);if(!enabled||!fixedWorker||approved!==true)throw Error("Explicit fixed-pin verification required");return {state:fixedWorker.enqueue(slug,ref).state};}
 return {status,trackingStatus,weekly,start,verify,wait:()=>pending||Promise.resolve()};
}
module.exports={createPinnedScanner};
