"use strict";
// One explicitly approved ordinary-public Fabric tracking policy. All
// candidate data stays private; shared scanner lock excludes either source.
const fs=require("node:fs"),path=require("node:path"),{createHash,randomUUID,randomBytes}=require("node:crypto");
const {readPointer}=require("./fabric-publication"),{tryPinnedScanLock}=require("./fixed-index-worker"),{stageTrackedFabricCandidate}=require("../tools/stage-public-project-brain");
const F="ai-agent-fabric",SOURCE_ID="ce762f36-7c48-474d-a15e-cac2aa01ec02",ORIGIN="https://github.com/ale4ko69/ai-agent-fabric.git",REF=/^[a-f0-9]{40}$/,SHA=/^[a-f0-9]{64}$/;
const fail=()=>Error("Hosted Fabric tracking unavailable"),hash=v=>createHash("sha256").update(v).digest("hex"),exact=(v,k)=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).sort().join(",")===k,eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b),count=(v,max)=>Number.isSafeInteger(v)&&v>=0&&v<=max;
function privateStat(p,dir=false){const s=fs.lstatSync(p);if(!(dir?s.isDirectory():s.isFile())||s.isSymbolicLink()||fs.realpathSync(p)!==p||s.uid!==process.getuid()||(s.mode&0o077)!==0||!dir&&s.nlink!==1)throw fail();return s;}
const unchanged=(a,b)=>["dev","ino","size","mtimeMs","ctimeMs"].every(k=>a[k]===b[k]);
function readTrackingPolicy({env,root}={}){
 if(env?.DEMO_FABRIC_TRACKING_ENABLED!=="true")return null;
 if(env.DEMO_FABRIC_PUBLICATION_ENABLED!=="true"||!SHA.test(env.DEMO_FABRIC_TRACKING_POLICY_SHA256??"")||typeof root!=="string"||!path.isAbsolute(root)||path.resolve(root)!==root)throw fail();privateStat(root,true);
 const file=path.join(root,"fabric-tracking-policy.json"),s=privateStat(file);if(s.size<1||s.size>4096)throw fail();const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));let bytes;try{if(!unchanged(s,fs.fstatSync(fd)))throw fail();bytes=fs.readFileSync(fd);if(!unchanged(s,fs.fstatSync(fd))||bytes.length!==s.size||hash(bytes)!==env.DEMO_FABRIC_TRACKING_POLICY_SHA256)throw fail();}finally{fs.closeSync(fd);}
 const p=JSON.parse(bytes),{pointer,descriptor}=readPointer(root,env.DEMO_FABRIC_PUBLICATION_POINTER_SHA256),pointerFile=path.join(root,"fabric-active.json"),pointerStat=privateStat(pointerFile);
 if(!exact(p,"basePointerSha256,baseRef,branch,intervalMinutes,maxGenerations,origin,policyVersion,schemaVersion,sourceId")||p.schemaVersion!==1||p.origin!==ORIGIN||p.sourceId!==SOURCE_ID||p.branch!=="main"||p.basePointerSha256!==env.DEMO_FABRIC_PUBLICATION_POINTER_SHA256||p.baseRef!==pointer.expected.ref||p.baseRef!==env.SOURCE_PINNED_REF||p.policyVersion!==pointer.policyVersion||!count(p.intervalMinutes,10080)||p.intervalMinutes<60||!count(p.maxGenerations,30)||p.maxGenerations<2)throw fail();
 const current=()=>{try{return unchanged(s,privateStat(file))&&unchanged(pointerStat,privateStat(pointerFile));}catch{return false;}};
 return Object.freeze({policy:Object.freeze(p),policyHash:hash(bytes),baseDescriptor:descriptor,current});
}
function validDescriptor(d,root,ref){
 const e=d?.expected;
 return exact(d,"directory,expected,proofSha256")&&typeof d.directory==="string"&&path.dirname(d.directory)===root&&/^fabric-publication-[a-f0-9]{32}$/.test(path.basename(d.directory))&&SHA.test(d.proofSha256??"")&&exact(e,"bodyChunks,combinedManifest,files,origin,ref,slug")&&e.slug===F&&e.origin===ORIGIN&&e.ref===ref&&REF.test(ref??"")&&SHA.test(e.combinedManifest??"")&&count(e.files,1000)&&e.files>=1&&count(e.bodyChunks,2600)&&e.bodyChunks>=1;
}
function createTrackingRegistry({db,root,approval,sourcePolicy,clock=()=>Date.now()}={}){
 const p=approval?.policy,policyHash=approval?.policyHash,base=approval?.baseDescriptor,policyCurrent=()=>approval?.current()===true&&sourcePolicy?.record(F)?.state==="active"&&sourcePolicy.record(F)?.version===p.policyVersion;
 if(!db||!p||!SHA.test(policyHash??"")||!validDescriptor(base,root,p.baseRef)||!policyCurrent())throw fail();
 db.exec("CREATE TABLE IF NOT EXISTS demo_fabric_generations(ref TEXT PRIMARY KEY,parent_ref TEXT,descriptor TEXT NOT NULL,policy_hash TEXT NOT NULL,created INTEGER NOT NULL);CREATE TABLE IF NOT EXISTS demo_fabric_tracking(singleton INTEGER PRIMARY KEY CHECK(singleton=1),policy_hash TEXT NOT NULL,active_ref TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('waiting','running','held')),lease TEXT,next_due INTEGER,last_checked INTEGER,last_success INTEGER,last_outcome TEXT,reason TEXT,observed_ref TEXT,files_changed INTEGER,blob_reads INTEGER,blob_reused INTEGER,vectors_embedded INTEGER,vectors_reused INTEGER,pending_descriptor TEXT,pending_result TEXT,pending_attempt TEXT);CREATE TABLE IF NOT EXISTS demo_fabric_tracking_attempts(id TEXT PRIMARY KEY,from_ref TEXT NOT NULL,started INTEGER NOT NULL,finished INTEGER,state TEXT NOT NULL CHECK(state IN ('running','deferred','unchanged','published','held','interrupted')),candidate_ref TEXT,reason TEXT)");
 const tx=fn=>{db.exec("BEGIN IMMEDIATE");try{const v=fn();db.exec("COMMIT");return v;}catch(e){db.exec("ROLLBACK");throw e;}};
 const state=()=>db.prepare("SELECT * FROM demo_fabric_tracking WHERE singleton=1").get(),generation=ref=>db.prepare("SELECT * FROM demo_fabric_generations WHERE ref=?").get(ref);
 const decode=row=>{if(!row||row.policy_hash!==policyHash)throw fail();const d=JSON.parse(row.descriptor);if(!validDescriptor(d,root,row.ref))throw fail();return d;};
 tx(()=>{if(!state()){if(db.prepare("SELECT count(*) n FROM demo_fabric_generations").get().n)throw fail();db.prepare("INSERT INTO demo_fabric_generations VALUES(?,NULL,?,?,?)").run(p.baseRef,JSON.stringify(base),policyHash,clock());db.prepare("INSERT INTO demo_fabric_tracking(singleton,policy_hash,active_ref,state,next_due) VALUES(1,?,?,'waiting',?)").run(policyHash,p.baseRef,clock());}});
 function active(){const s=state();if(!s||s.policy_hash!==policyHash||!REF.test(s.active_ref??""))throw fail();
  let row=generation(s.active_ref),seen=new Set(),result=decode(row);while(row){if(seen.has(row.ref)||seen.size>=p.maxGenerations)throw fail();seen.add(row.ref);decode(row);if(row.parent_ref===null){if(row.ref!==p.baseRef||!eq(decode(row),base))throw fail();break;}if(!REF.test(row.parent_ref??""))throw fail();row=generation(row.parent_ref);if(!row)throw fail();}
  if(seen.size!==db.prepare("SELECT count(*) n FROM demo_fabric_generations").get().n)throw fail();return result;
 }active();
 const authorized=(lease,ref)=>{try{const s=state();return policyCurrent()&&s.policy_hash===policyHash&&s.active_ref===ref&&(lease===null||s.state==="running"&&s.lease===lease);}catch{return false;}};
 const reasons=new Set(["POLICY_CHANGED","INTERRUPTED_REVIEW_REQUIRED","TRACKING_UNAVAILABLE","CANDIDATE_LIMIT_REVIEW_REQUIRED","CANDIDATE_REVIEW_REQUIRED","DRAIN_BUSY"]);
 function status(){const s=state();return {enabled:true,policy:"approved-public-main",state:s.state,activeRef:s.active_ref,observedRef:REF.test(s.observed_ref??"")?s.observed_ref:null,candidateRef:s.pending_result?JSON.parse(s.pending_result).ref:null,reason:reasons.has(s.reason)?s.reason:null,nextDue:s.next_due,lastCheckedAt:s.last_checked,lastSuccessAt:s.last_success,lastOutcome:["unchanged","published"].includes(s.last_outcome)?s.last_outcome:null,filesChanged:s.files_changed,blobReads:s.blob_reads,blobReused:s.blob_reused,vectorsEmbedded:s.vectors_embedded,vectorsReused:s.vectors_reused};}
 function recover(){const s=state();if(s.state!=="running")return false;tx(()=>{db.prepare("UPDATE demo_fabric_tracking_attempts SET state='interrupted',finished=?,reason='INTERRUPTED_REVIEW_REQUIRED' WHERE id=? AND state='running'").run(clock(),s.lease);db.prepare("UPDATE demo_fabric_tracking SET state='held',lease=NULL,next_due=NULL,last_checked=?,reason='INTERRUPTED_REVIEW_REQUIRED' WHERE singleton=1").run(clock());});return true;}
 function hold(lease,reason){if(!reasons.has(reason))throw fail();const s=state();tx(()=>{if(lease!==null)db.prepare("UPDATE demo_fabric_tracking_attempts SET state='held',finished=?,reason=? WHERE id=? AND state='running'").run(clock(),reason,lease);if(db.prepare("UPDATE demo_fabric_tracking SET state='held',lease=NULL,next_due=NULL,last_checked=?,reason=? WHERE singleton=1 AND active_ref=? AND state=? AND lease IS ?").run(clock(),reason,s.active_ref,s.state,lease).changes!==1)throw fail();});}
 function claim(){const s=state();if(s.state!=="waiting"||s.next_due>clock())return null;if(!authorized(null,s.active_ref)){hold(null,"POLICY_CHANGED");return null;}
  if(db.prepare("SELECT count(*) n FROM demo_fabric_generations").get().n>=p.maxGenerations||db.prepare("SELECT count(*) n FROM demo_fabric_tracking_attempts").get().n>=20000){hold(null,"CANDIDATE_LIMIT_REVIEW_REQUIRED");return null;}
  const id=s.pending_attempt??randomUUID(),time=clock(),pending=s.pending_descriptor?{descriptor:JSON.parse(s.pending_descriptor),result:JSON.parse(s.pending_result)}:null;
  if(pending&&(!validDescriptor(pending.descriptor,root,pending.result.ref)||pending.result.ref===s.active_ref||!s.pending_attempt))throw fail();
  tx(()=>{if(db.prepare("UPDATE demo_fabric_tracking SET state='running',lease=?,reason=NULL WHERE singleton=1 AND active_ref=? AND state='waiting'").run(id,s.active_ref).changes!==1)throw fail();
   if(pending){if(db.prepare("UPDATE demo_fabric_tracking_attempts SET state='running' WHERE id=? AND state='deferred' AND from_ref=?").run(id,s.active_ref).changes!==1)throw fail();}
   else db.prepare("INSERT INTO demo_fabric_tracking_attempts(id,from_ref,started,state) VALUES(?,?,?,'running')").run(id,s.active_ref,time);
  });return {lease:id,ref:s.active_ref,descriptor:active(),pending};
 }
 function finish(claim,result,descriptor=null,persist=null){const {lease,ref}=claim,changed=descriptor!==null,now=clock(),outcome=changed?"published":"unchanged";if(!authorized(lease,ref)||!count(result.filesChanged,2000)||!count(result.blobReads?.read,1000)||!count(result.blobReads?.reused,1000)||!count(result.indexChanges?.embedded,2600)||!count(result.indexChanges?.reused,2600)||changed&&(!validDescriptor(descriptor,root,result.ref)||result.ref===ref||generation(result.ref)))throw fail();if(!changed&&(result.ref!==ref||result.filesChanged!==0||result.blobReads.read!==0||result.indexChanges.embedded!==0||result.indexChanges.reused!==0))throw fail();
  tx(()=>{if(!authorized(lease,ref))throw fail();if(changed){db.prepare("INSERT INTO demo_fabric_generations VALUES(?,?,?,?,?)").run(result.ref,ref,JSON.stringify(descriptor),policyHash,now);if(persist){const done=persist();if(done?.then||!db.isTransaction)throw fail();}}
   if(db.prepare("UPDATE demo_fabric_tracking SET active_ref=?,state='waiting',lease=NULL,next_due=?,last_checked=?,last_success=?,last_outcome=?,reason=NULL,observed_ref=?,files_changed=?,blob_reads=?,blob_reused=?,vectors_embedded=?,vectors_reused=?,pending_descriptor=NULL,pending_result=NULL,pending_attempt=NULL WHERE singleton=1 AND state='running' AND active_ref=? AND lease=?").run(result.ref,now+p.intervalMinutes*60000,now,now,outcome,result.ref,result.filesChanged,result.blobReads.read,result.blobReads.reused,result.indexChanges.embedded,result.indexChanges.reused,ref,lease).changes!==1||db.prepare("UPDATE demo_fabric_tracking_attempts SET state=?,finished=?,candidate_ref=? WHERE id=? AND state='running'").run(outcome,now,changed?result.ref:null,lease).changes!==1)throw fail();
  });
 }
 function defer(claim,result,descriptor){
  const {lease,ref}=claim;if(!authorized(lease,ref)||!validDescriptor(descriptor,root,result.ref)||result.ref===ref)throw fail();
  const saved={state:"staged",ref:result.ref,filesChanged:result.filesChanged,blobReads:result.blobReads,indexChanges:result.indexChanges};
  tx(()=>{if(!authorized(lease,ref)||db.prepare("UPDATE demo_fabric_tracking SET state='waiting',lease=NULL,next_due=?,reason='DRAIN_BUSY',observed_ref=?,pending_descriptor=?,pending_result=?,pending_attempt=? WHERE singleton=1 AND lease=? AND active_ref=?").run(clock()+60000,result.ref,JSON.stringify(descriptor),JSON.stringify(saved),lease,lease,ref).changes!==1||db.prepare("UPDATE demo_fabric_tracking_attempts SET state='deferred',candidate_ref=?,reason='DRAIN_BUSY' WHERE id=? AND state='running'").run(result.ref,lease).changes!==1)throw fail();});
 }
 return Object.freeze({active,authorized,status,recover,claim,finish,hold,defer,hasWork:()=>{const s=state();return s.state==="running"||s.state==="waiting"&&s.next_due<=clock();},policy:p});
}
function createHostedTrackingQueue({registry,root,sourcePolicy,checkoutDir,vector,originSync,getActive,loadCandidate,promote,request,embeddingRequest,stage=stageTrackedFabricCandidate}={}){
 if(!registry||typeof originSync?.verifyObserved!=="function"||typeof getActive!=="function"||typeof loadCandidate!=="function"||typeof promote!=="function"||typeof stage!=="function")throw fail();
 async function tick({signal=null}={}){
  if(signal?.aborted)return {status:"stopped"};const unlock=tryPinnedScanLock(root);if(!unlock)return {status:"busy"};
  let claim,candidate,committed=false;
  try{
   if(registry.recover())return {status:"recovery-required"};claim=registry.claim();if(!claim)return {status:"idle"};
   const active=getActive(),live=()=>!signal?.aborted&&registry.authorized(claim.lease,claim.ref)&&getActive()===active&&active?.currentProof()?.ref===claim.ref;
   if(!live()||!eq(active.descriptor,claim.descriptor))throw fail();const bounded=signal?AbortSignal.any([signal,AbortSignal.timeout(15*60*1000)]):AbortSignal.timeout(15*60*1000),authorize=()=>!bounded.aborted&&live();
   let result,descriptor;if(claim.pending){({result,descriptor}=claim.pending);}else{const outputDir=path.join(root,"fabric-publication-"+randomBytes(16).toString("hex"));result=await stage({policy:{sourceId:SOURCE_ID,origin:ORIGIN,branch:"main",mode:"approved-ordinary-tracking"},previous:claim.descriptor,checkoutDir,outputDir,vector,originSync,authorize,signal:bounded,request,embeddingRequest});
    if(!authorize())throw fail();if(result.state==="unchanged"){registry.finish(claim,result);return {status:"complete"};}if(result.state!=="staged")throw fail();descriptor={directory:outputDir,expected:result.expected,proofSha256:result.proofSha256};}
   if(!authorize()||originSync.verifyObserved({sourceId:SOURCE_ID,ref:result.ref})!==true)throw fail();candidate=await loadCandidate(descriptor,{signal:bounded,authorize});if(!authorize()||!eq(candidate?.descriptor,descriptor)||candidate.currentProof()?.ref!==result.ref)throw fail();
   const promoted=await promote({candidate,previous:active,signal:bounded,authorize,commit(persist=null){if(committed||!authorize()||candidate.currentProof()?.ref!==result.ref||originSync.verifyObserved({sourceId:SOURCE_ID,ref:result.ref})!==true||!authorize())throw fail();registry.finish(claim,result,descriptor,persist);committed=true;}});
   if(promoted?.deferred===true&&!committed&&authorize()){registry.defer(claim,result,descriptor);return {status:"busy"};}
   if(!committed||getActive()!==candidate)throw fail();candidate=null;return {status:"complete"};
  }catch{if(committed)throw fail();if(claim)registry.hold(claim.lease,signal?.aborted?"INTERRUPTED_REVIEW_REQUIRED":registry.authorized(claim.lease,claim.ref)?"TRACKING_UNAVAILABLE":"POLICY_CHANGED");return {status:"failed"};}
  finally{if(candidate&&!committed)candidate.close();unlock();}
 }
 return Object.freeze({tick,hasWork:registry.hasWork,status:registry.status});
}
module.exports={readTrackingPolicy,createTrackingRegistry,createHostedTrackingQueue};
