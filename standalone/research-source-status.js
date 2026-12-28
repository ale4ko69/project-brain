"use strict";
const {readSelectedSession,readSelectedBody}=require("./selected-history-http"),
 {canonicalSourcePath}=require("../shared/source-access-policy"),
 {researchWeek}=require("../shared/research-week"),{containsCredential}=require("../runtime/history");
const PREFIX="/local/researcher/",UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/,REF=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const fail=()=>Error("Selected Researcher source unavailable"),keys=(v,k)=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).sort().join(",")===k;
const states={jobs:["queued","running","complete","failed","cancelled","interrupted"],schedules:["active","paused","blocked","exhausted"],occurrences:["running","complete","failed","cancelled","interrupted","skipped"]};
function counts(rows,allowed){const out=Object.fromEntries(allowed.map(k=>[k,0]));for(const row of rows){if(!Object.hasOwn(out,row.state)||!Number.isSafeInteger(row.n)||row.n<0)throw fail();out[row.state]=row.n;}return out;}
function actualResearchStatus(db,{subject,slug,ref,weekStart}){
 const {start,end}=researchWeek(weekStart),expected=[subject,slug,ref];
 const manifest=db.prepare("SELECT ref,file_count FROM local_index_manifest WHERE slug=?").get(slug),cp=db.prepare("SELECT ref,state FROM local_knowledge_checkpoint WHERE slug=?").get(slug);
 if(cp?.state!=="ready"||cp.ref!==ref||manifest?.ref!==ref||!Number.isSafeInteger(manifest.file_count)||manifest.file_count<1||manifest.file_count>1000)throw fail();
 const files=db.prepare("SELECT path FROM local_index_files WHERE slug=? ORDER BY path LIMIT 1001").all(slug).map(row=>row.path);
 if(files.length!==manifest.file_count||files.some(p=>typeof p!=="string"||p.length>512||canonicalSourcePath(p)!==slug||containsCredential(p)))throw fail();
 const currentJobs=counts(db.prepare("SELECT state,count(*) n FROM local_research_jobs WHERE owner=? AND slug=? AND ref=? GROUP BY state").all(...expected),states.jobs);
 const currentSchedules=counts(db.prepare("SELECT state,count(*) n FROM local_research_schedules WHERE owner=? AND slug=? AND ref=? GROUP BY state").all(...expected),states.schedules);
 const weeklyJobs=counts(db.prepare("SELECT state,count(*) n FROM local_research_jobs WHERE owner=? AND slug=? AND ref=? AND created_at>=? AND created_at<? GROUP BY state").all(...expected,start,end),states.jobs);
 const weeklyOccurrences=counts(db.prepare("SELECT r.state,sum(r.occurrences) n FROM local_research_schedule_runs r JOIN local_research_schedules s ON s.id=r.schedule_id WHERE s.owner=? AND s.slug=? AND s.ref=? AND r.due_at>=? AND r.due_at<? GROUP BY r.state").all(...expected,start,end),states.occurrences);
 return {files,indexedFileCount:files.length,jobs:currentJobs,schedules:currentSchedules,week:{weekStartUtc:weekStart,jobs:weeklyJobs,occurrences:weeklyOccurrences}};
}
// Read-only selected-source status. The primary remains on its established
// job and scheduler endpoints. No candidate job, model or scan is started.
function createResearchSourceStatus({db,auth,source,authority}){
 if(typeof auth?.verifyPasswordSession!=="function"||typeof authority?.available!=="function"||typeof authority?.authorize!=="function"||!REF.test(source?.ref??"")||canonicalSourcePath(source.slug+"/file")!==source.slug)throw fail();
 const times=[];let active=0;
 const safe=({sourceId,slug,ref,label,kind,branch,branchState,indexMode})=>({sourceId,slug,ref,label,kind,branch,branchState,indexMode,primary:false});
 return {async handle(req,res){
  const list=req.url===PREFIX+"source-catalog";if(!list&&req.url!==PREFIX+"source-status")return false;
  const send=(status,data)=>{if(!res.destroyed&&!res.writableEnded){res.writeHead(status,{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'none'","Referrer-Policy":"no-referrer","Cross-Origin-Resource-Policy":"same-origin"});res.end(JSON.stringify(data));}return true;},deny=(status=403)=>send(status,{error:"Selected Researcher source unavailable or not authorized."});
  if(req.method!=="POST"){req.resume();return deny(405);}
  let input,owner;try{auth.checkRequest(req);input=readSelectedSession(req,auth);owner=auth.verifyPasswordSession(input);if(owner.subject!==auth.getAdminSubject())throw fail();}catch{req.resume();return deny(401);}
  const currentOwner=()=>{try{const s=auth.verifyPasswordSession(input);return s.subject===owner.subject&&s.generation===owner.generation;}catch{return false;}};
  if(req.headers["content-type"]!=="application/json"||req.headers["content-encoding"]!==undefined){req.resume();return deny(415);}
  const limit=req.headers["content-length"];if(limit!==undefined&&(!/^\d+$/.test(limit)||Number(limit)>4096)){req.resume();return deny(413);}
  const now=Date.now();while(times.length&&times[0]<now-60000)times.shift();if(times.length>=60||active>=4){req.resume();return deny(429);}times.push(now);active++;
  try{const body=await readSelectedBody(req,4096,AbortSignal.timeout(10000));if(!currentOwner())return deny(401);
   if(list){if(!keys(body,""))return deny(400);const sources=authority.available(input).map(safe);if(!currentOwner())return deny(401);return send(200,{sources:[{sourceId:null,slug:source.slug,ref:source.ref,label:source.slug,kind:source.kind==="local-folder"?"local-folder":"git",primary:true},...sources]});}
   if(!keys(body,"ref,sourceId,weekStart")||typeof body.sourceId!=="string"||!UUID.test(body.sourceId)||typeof body.ref!=="string"||!REF.test(body.ref))return deny(400);
   try{researchWeek(body.weekStart);}catch{return deny(400);}
   const selected=authority.authorize(input,body.sourceId,body.ref);if(!selected)return deny();
   const fresh=()=>{const value=authority.authorize(input,body.sourceId,body.ref);return currentOwner()&&value&&value.sourceId===selected.sourceId&&value.slug===selected.slug&&value.ref===selected.ref&&value.version===selected.version&&value.indexMode===selected.indexMode&&JSON.stringify(value.vectorProof)===JSON.stringify(selected.vectorProof);};
   if(!fresh())return deny();const status=actualResearchStatus(db,{subject:owner.subject,slug:selected.slug,ref:selected.ref,weekStart:body.weekStart});if(!fresh())return deny();
   return send(200,{source:safe(selected),...status,capabilities:{manualExecution:false,scheduling:false,reason:"Candidate Researcher dispatch is not yet configured. Indexed-file inventory and exact stored history only."}});
  }catch{return deny(403);}finally{active--;}
 }};
}
module.exports={createResearchSourceStatus,actualResearchStatus};
