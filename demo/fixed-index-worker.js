"use strict";
// Hosted Phase 1: one deterministic verification queue for both EXISTING
// reviewed fixed pins. No indexing, Git fetch, source registration or AI.
const fs=require("node:fs"),path=require("node:path"),{randomUUID,createHash}=require("node:crypto");
const {canonicalSourcePath}=require("../shared/source-access-policy"),{splitEmbeddingChunks,semanticChunkLimit}=require("../runtime/semantic"),{researchWeek}=require("../shared/research-week"),{createResearcherWorker}=require("../standalone/researcher-worker");
const FABRIC="ai-agent-fabric",BRAIN="project-brain",REF=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/,SHA=/^[a-f0-9]{64}$/;
const hash=v=>createHash("sha256").update(typeof v==="string"?v:JSON.stringify(v)).digest("hex"),fail=()=>Error("Fixed pin verification unavailable"),match=(v,r)=>typeof v==="string"&&r.test(v),count=(v,max)=>Number.isSafeInteger(v)&&v>=0&&v<=max;
function tryPinnedScanLock(root){
 const file=path.join(root,".pinned-scan.lock");let fd;
 try{fd=fs.openSync(file,"wx",0o600);}catch(e){if(e?.code==="EEXIST")return null;throw e;}
 const original=fs.fstatSync(fd);let released=false;
 return ()=>{if(released)return;released=true;try{const current=fs.lstatSync(file);if(current.dev===original.dev&&current.ino===original.ino&&!current.isSymbolicLink())fs.unlinkSync(file);}finally{fs.closeSync(fd);}};
}
// Legacy Fabric's actual FTS/graph rows and vector count are checked against
// the pinned checkpoint. This is not the strict immutable secondary proof.
function createFixedVerifiers({db,knowledgeDb=db,knowledge,vector,sourcePolicy,fabricRef,secondary,fabricPublication=null}){
 if(!match(fabricRef,REF)||!match(secondary?.ref,REF)||typeof secondary.verifyCurrent!=="function")throw fail();
 function fabricProof(){
  const policy=sourcePolicy.record(FABRIC),cp=knowledgeDb.prepare("SELECT slug,ref,state,lease FROM local_knowledge_checkpoint WHERE slug=?").get(FABRIC);
  if(policy?.state!=="active"||!Number.isSafeInteger(policy.version)||cp?.state!=="ready"||cp.ref!==fabricRef||knowledge.checkpoint.get(FABRIC)?.ref!==fabricRef)return null;
  if(fabricPublication){const p=fabricPublication.currentProof();if(p?.ref!==fabricRef)return null;return hash([FABRIC,policy.version,p]);}return hash([FABRIC,policy.version,cp]);
 }
 function brainProof(){const p=secondary.currentProof();return p?.slug===BRAIN&&p.ref===secondary.ref&&secondary.knowledge.checkpoint.get(BRAIN)?.state==="ready"?hash(p):null;}
 return [
  {slug:FABRIC,ref:fabricRef,proof:fabricProof,async verify(signal){
   const before=fabricProof();if(!before||signal?.aborted)throw fail();
   if(fabricPublication){const value=await fabricPublication.verifyCurrent({signal});if(signal?.aborted||fabricProof()!==before||!value)throw fail();return {files:value.indexedFiles,graphNodes:value.graphNodes,graphEdges:value.graphEdges,vectors:value.vectorCount,proofLevel:"immutable-publication-proof"};}
   const pages=knowledgeDb.prepare("SELECT path,title,category,content,teams FROM wiki_search WHERE path LIKE ? ORDER BY path LIMIT 1001").all(FABRIC+"/%");
   const hashes=knowledgeDb.prepare("SELECT path,hash FROM wiki_page_hashes WHERE path LIKE ? ORDER BY path LIMIT 1001").all(FABRIC+"/%");
   const nodes=knowledgeDb.prepare("SELECT file_path FROM demo_graph_nodes WHERE slug=? ORDER BY file_path LIMIT 1001").all(FABRIC),edges=knowledgeDb.prepare("SELECT source,target FROM demo_graph_edges WHERE slug=? LIMIT 20001").all(FABRIC);
   if(!pages.length||pages.length>1000||hashes.length!==pages.length||nodes.length!==pages.length||edges.length>20000)throw fail();
   const byPath=new Set(pages.map(p=>p.path));let sourceBytes=0,expectedVectors=0;
   for(const [i,p] of pages.entries()){if(canonicalSourcePath(p.path)!==FABRIC||hashes[i].path!==p.path||hashes[i].hash!==hash([p.title,p.category,p.content,p.teams])||nodes[i].file_path!==p.path||!p.content.startsWith("Source ref: "+fabricRef+"\nSHA256: "))throw fail();const end=p.content.indexOf("\n\n");if(end<0||!SHA.test(p.content.slice(("Source ref: "+fabricRef+"\nSHA256: ").length,end)))throw fail();sourceBytes+=Buffer.byteLength(p.content);if(sourceBytes>10*1024*1024)throw fail();expectedVectors+=String(vector.mode).startsWith("semantic")?splitEmbeddingChunks(p.content).length:1;}
   if(byPath.size!==pages.length||edges.some(e=>!byPath.has(e.source)||!byPath.has(e.target)))throw fail();
   const detail=await vector.describe(FABRIC,fabricRef,{signal});if(signal?.aborted||fabricProof()!==before||detail?.status!=="ready"||detail.ref!==fabricRef||!count(detail.count,2600)||detail.count!==expectedVectors)throw fail();
   return {files:pages.length,graphNodes:nodes.length,graphEdges:edges.length,vectors:detail.count,proofLevel:"legacy-pinned-integrity"};
  }},
  {slug:BRAIN,ref:secondary.ref,vectorLimit:semanticChunkLimit(BRAIN,secondary.brainMaxChunks),proof:brainProof,async verify(signal){const before=brainProof();if(!before||signal?.aborted)throw fail();const value=await secondary.verifyCurrent({signal});if(signal?.aborted||brainProof()!==before||!value||!count(value.indexedFiles,1000)||value.indexedFiles<1||!count(value.graphNodes,100000)||!count(value.graphEdges,100000)||!count(value.vectorCount,semanticChunkLimit(BRAIN,secondary.brainMaxChunks)))throw fail();return {files:value.indexedFiles,graphNodes:value.graphNodes,graphEdges:value.graphEdges,vectors:value.vectorCount,proofLevel:"immutable-publication-proof"};}}
 ];
}
function createFixedIndexQueue({db,sources,root,intervalMinutes=60,clock=()=>new Date()}){
 if(!Array.isArray(sources)||sources.length!==2||sources.map(s=>s.slug).sort().join(",")!==FABRIC+","+BRAIN||sources.some(s=>!match(s.ref,REF)||typeof s.proof!=="function"||typeof s.verify!=="function")||!Number.isSafeInteger(intervalMinutes)||intervalMinutes<60||intervalMinutes>10080||typeof root!=="string")throw fail();
 const allowedReasons=new Set(["PUBLICATION_UNAVAILABLE","PIN_CHANGED_REVIEW_REQUIRED","APPROVAL_OR_PUBLICATION_CHANGED","INTERRUPTED_REVIEW_REQUIRED","VERIFICATION_UNAVAILABLE","HISTORY_LIMIT_REVIEW_REQUIRED"]),interval=intervalMinutes*60000,now=()=>clock().getTime(),map=new Map(sources.map(s=>[s.slug,s]));
 db.exec("CREATE TABLE IF NOT EXISTS demo_fixed_index_queue(slug TEXT PRIMARY KEY,ref TEXT NOT NULL,approval TEXT,state TEXT NOT NULL CHECK(state IN ('waiting','queued','running','held')),next_due INTEGER,last_checked INTEGER,last_success INTEGER,reason TEXT,lease TEXT,proof_level TEXT,files INTEGER,graph_nodes INTEGER,graph_edges INTEGER,vectors INTEGER); CREATE TABLE IF NOT EXISTS demo_fixed_index_checks(id TEXT PRIMARY KEY,slug TEXT NOT NULL,ref TEXT NOT NULL,trigger TEXT NOT NULL CHECK(trigger IN ('scheduled','manual')),state TEXT NOT NULL CHECK(state IN ('running','verified_unchanged','held','interrupted')),started INTEGER NOT NULL,finished INTEGER,reason TEXT,proof_level TEXT,files INTEGER,graph_nodes INTEGER,graph_edges INTEGER,vectors INTEGER); CREATE INDEX IF NOT EXISTS demo_fixed_index_checks_scope ON demo_fixed_index_checks(slug,ref,started)");
 const tx=fn=>{db.exec("BEGIN IMMEDIATE");try{const v=fn();db.exec("COMMIT");return v;}catch(e){db.exec("ROLLBACK");throw e;}};
 const row=slug=>db.prepare("SELECT * FROM demo_fixed_index_queue WHERE slug=?").get(slug);
 tx(()=>{for(const s of sources){const proof=s.proof(),valid=match(proof,SHA);if(!row(s.slug))db.prepare("INSERT INTO demo_fixed_index_queue(slug,ref,approval,state,next_due,reason) VALUES(?,?,?,?,?,?)").run(s.slug,s.ref,valid?proof:null,valid?"waiting":"held",valid?now():null,valid?null:"PUBLICATION_UNAVAILABLE");}});
 function status(slug,ref){
  const s=map.get(slug),q=row(slug);if(!s||s.ref!==ref||!q)return null;
  if(q.ref!==ref)return {enabled:true,policy:"fixed-pin",state:"held",reason:"PIN_CHANGED_REVIEW_REQUIRED",nextDue:null,lastCheckedAt:null,lastSuccessAt:null,proofLevel:null,filesChecked:null,filesChanged:null,vectorWrites:null};
  return {enabled:true,policy:"fixed-pin",state:q.state,reason:allowedReasons.has(q.reason)?q.reason:null,nextDue:q.next_due,lastCheckedAt:q.last_checked,lastSuccessAt:q.last_success,proofLevel:q.proof_level,filesChecked:q.files,filesChanged:q.last_success!==null?0:null,vectorWrites:q.last_success!==null?0:null};
 }
 function weekly(slug,ref,weekStart){
  const {start,end}=researchWeek(weekStart),counts={running:0,verified_unchanged:0,held:0,interrupted:0};
  if(!map.has(slug)||map.get(slug).ref!==ref)return null;
  for(const r of db.prepare("SELECT state,count(*) n FROM demo_fixed_index_checks WHERE slug=? AND ref=? AND started>=? AND started<? GROUP BY state").all(slug,ref,start,end))if(Object.hasOwn(counts,r.state))counts[r.state]=r.n;
  return {weekStart,mode:"fixed-pin-verification",available:true,counts};
 }
 function enqueue(slug,ref){
  const s=map.get(slug),proof=s?.proof();if(!s||s.ref!==ref||!match(proof,SHA))throw fail();
  return tx(()=>{const q=row(slug);if(!q||q.ref!==ref||q.state==="running")throw fail();if(q.state!=="queued")db.prepare("UPDATE demo_fixed_index_queue SET state='queued',approval=?,next_due=?,reason=NULL WHERE slug=?").run(proof,now(),slug);return status(slug,ref);});
 }
 const hasWork=()=>!!db.prepare("SELECT 1 FROM demo_fixed_index_queue WHERE state='running' OR state IN ('queued','waiting') AND next_due<=? LIMIT 1").get(now());
 async function tick({signal}={}){
  if(signal?.aborted)return {status:"stopped"};
  const release=tryPinnedScanLock(root);if(!release)return {status:"busy"};
  try{
   // Lock acquisition proves no live manual/worker holder. An abandoned
   // durable running claim is held, never re-executed automatically.
   const abandoned=db.prepare("SELECT * FROM demo_fixed_index_queue WHERE state='running'").all();
   if(abandoned.length){tx(()=>{for(const q of abandoned){db.prepare("UPDATE demo_fixed_index_checks SET state='interrupted',finished=?,reason='INTERRUPTED_REVIEW_REQUIRED' WHERE id=? AND state='running'").run(now(),q.lease);db.prepare("UPDATE demo_fixed_index_queue SET state='held',next_due=NULL,lease=NULL,reason='INTERRUPTED_REVIEW_REQUIRED',last_checked=? WHERE slug=?").run(now(),q.slug);}});return {status:"recovery-required"};}
   const q=db.prepare("SELECT * FROM demo_fixed_index_queue WHERE state IN ('queued','waiting') AND next_due<=? ORDER BY CASE state WHEN 'queued' THEN 0 ELSE 1 END,next_due,slug LIMIT 1").get(now());if(!q)return {status:"idle"};
   const s=map.get(q.slug),proof=s?.proof();if(!s||q.ref!==s.ref||!match(proof,SHA)||proof!==q.approval){db.prepare("UPDATE demo_fixed_index_queue SET state='held',next_due=NULL,reason='APPROVAL_OR_PUBLICATION_CHANGED',last_checked=? WHERE slug=?").run(now(),q.slug);return {status:"blocked"};}
   if(db.prepare("SELECT count(*) n FROM demo_fixed_index_checks").get().n>=20000){db.prepare("UPDATE demo_fixed_index_queue SET state='held',next_due=NULL,reason='HISTORY_LIMIT_REVIEW_REQUIRED' WHERE slug=?").run(q.slug);return {status:"blocked"};}
   const id=randomUUID(),time=now();tx(()=>{if(db.prepare("SELECT 1 FROM demo_fixed_index_queue WHERE state='running' LIMIT 1").get()||db.prepare("UPDATE demo_fixed_index_queue SET state='running',lease=?,reason=NULL WHERE slug=? AND state=? AND approval=?").run(id,q.slug,q.state,proof).changes!==1)throw fail();db.prepare("INSERT INTO demo_fixed_index_checks(id,slug,ref,trigger,state,started) VALUES(?,?,?,?,'running',?)").run(id,q.slug,q.ref,q.state==="queued"?"manual":"scheduled",time);});
   try{
    const value=await s.verify(signal);if(signal?.aborted||s.proof()!==proof||!count(value?.files,1000)||value.files<1||!count(value.graphNodes,100000)||!count(value.graphEdges,100000)||!count(value.vectors,semanticChunkLimit(s.slug,s.vectorLimit))||!["legacy-pinned-integrity","immutable-publication-proof"].includes(value.proofLevel))throw fail();
    const finished=now();tx(()=>{if(db.prepare("UPDATE demo_fixed_index_queue SET state='waiting',lease=NULL,next_due=?,last_checked=?,last_success=?,proof_level=?,files=?,graph_nodes=?,graph_edges=?,vectors=?,reason=NULL WHERE slug=? AND state='running' AND lease=? AND approval=?").run(finished+interval,finished,finished,value.proofLevel,value.files,value.graphNodes,value.graphEdges,value.vectors,q.slug,id,proof).changes!==1||db.prepare("UPDATE demo_fixed_index_checks SET state='verified_unchanged',finished=?,proof_level=?,files=?,graph_nodes=?,graph_edges=?,vectors=? WHERE id=? AND state='running'").run(finished,value.proofLevel,value.files,value.graphNodes,value.graphEdges,value.vectors,id).changes!==1)throw fail();});
    return {status:"complete"};
   }catch{const reason=signal?.aborted?"INTERRUPTED_REVIEW_REQUIRED":s.proof()!==proof?"APPROVAL_OR_PUBLICATION_CHANGED":"VERIFICATION_UNAVAILABLE",finished=now();tx(()=>{db.prepare("UPDATE demo_fixed_index_checks SET state=?,finished=?,reason=? WHERE id=? AND state='running'").run(signal?.aborted?"interrupted":"held",finished,reason,id);db.prepare("UPDATE demo_fixed_index_queue SET state='held',lease=NULL,next_due=NULL,last_checked=?,reason=? WHERE slug=? AND lease=?").run(finished,reason,q.slug,id);});return {status:"failed"};}
  }finally{release();}
 }
 function prepareSourceSwap(next,previousRef){
  const selected=next?.slug,previous=map.get(selected),proof=next?.proof?.();if(![FABRIC,BRAIN].includes(selected)||previous?.ref!==previousRef||!match(next.ref,REF)||next.ref===previousRef||!match(proof,SHA)||typeof next.verify!=="function")throw fail();
  return Object.freeze({persist(){if(!db.isTransaction||map.get(selected)!==previous||next.proof()!==proof||db.prepare("SELECT 1 FROM demo_fixed_index_queue WHERE state='running' LIMIT 1").get())throw fail();
   if(db.prepare("UPDATE demo_fixed_index_queue SET ref=?,approval=?,state='waiting',next_due=?,last_checked=NULL,last_success=NULL,reason=NULL,lease=NULL,proof_level=NULL,files=NULL,graph_nodes=NULL,graph_edges=NULL,vectors=NULL WHERE slug=? AND ref=? AND state!='running'").run(next.ref,proof,now(),selected,previousRef).changes!==1)throw fail();
  },apply(){map.set(selected,next);}});
 }
 return Object.freeze({tick,hasWork,status,weekly,enqueue,prepareSourceSwap,prepareFabricSwap:prepareSourceSwap});
}
function createHostedFixedWorker(options){
 const queue=createFixedIndexQueue(options),tracking=new Map();let cursor=0,fixedBurst=0;
 // Give initial/proof checks priority, but never more than two consecutive
 // fixed dispatches while a tracked source is due. Busy lock attempts count
 // toward the burst too; both queues use the same lock and cannot overlap.
 const combined={hasWork:()=>queue.hasWork()||[...tracking.values()].some(v=>v.hasWork()),async tick(opts){
  const values=[...tracking.values()],trackedDue=values.some(v=>v.hasWork());if(!trackedDue)fixedBurst=0;
  if(queue.hasWork()&&(!trackedDue||fixedBurst<2)){const result=await queue.tick(opts);if(result.status!=="idle"){if(trackedDue)fixedBurst++;return result;}}
  for(let i=0;i<values.length;i++){const index=(cursor+i)%values.length,v=values[index];if(v.hasWork()){cursor=(index+1)%values.length;fixedBurst=0;return v.tick(opts);}}
  if(queue.hasWork()){fixedBurst=0;return queue.tick(opts);}return {status:"idle"};
 }};
 const worker=createResearcherWorker({enabled:true,indexQueue:combined,schedules:{tick:async()=>({status:"idle"})},clock:options.clock,pollMs:options.pollMs??30000,...(options.timers||{})});
 return Object.freeze({...queue,status(slug,ref){const s=queue.status(slug,ref),t=tracking.get(slug);return s&&t?{...s,tracking:t.status()}:s;},trackingStatuses(){return [...tracking.entries()].map(([slug,t])=>({slug,...t.status()}));},trackingWeekly(slug,ref,weekStart){return queue.status(slug,ref)&&tracking.get(slug)?.weekly?.(weekStart)||null;},attachTracking(value,slug=FABRIC){if(![FABRIC,BRAIN].includes(slug)||tracking.has(slug)||typeof value?.hasWork!=="function"||typeof value?.tick!=="function"||typeof value?.status!=="function")throw fail();tracking.set(slug,value);worker.wake();},start:worker.start,stop:worker.stop,workerStatus:worker.status});
}
module.exports={createFixedVerifiers,createFixedIndexQueue,createHostedFixedWorker,tryPinnedScanLock};
