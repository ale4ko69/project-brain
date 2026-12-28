"use strict";
const fs=require("node:fs"),path=require("node:path"),{createPublicInfo}=require("../runtime/public-info"),{canonicalSourcePath}=require("../shared/source-access-policy");
const html=fs.readFileSync(path.join(__dirname,"ui-researcher.html"),"utf8"),script=fs.readFileSync(path.join(__dirname,"ui-researcher.js"),"utf8");
const publicInfo=createPublicInfo("production"),PREFIX="/local/researcher/",actions=new Set(["wiki-publish","wiki-list","wiki-read","wiki-withdraw","weekly","status","enqueue","retry","run","cancel","note","recover","schedule-approve","schedule-pause","schedule-recover"]),TOKEN=/^[A-Za-z0-9_-]{43}$/;
function cookie(req,name){
 const raw=req.headers.cookie;if(typeof raw!=="string"||raw.length>4096)throw Error("Invalid cookie");
 const matches=raw.split(";").map(v=>v.trim()).filter(v=>v.startsWith(name+"="));
 const value=matches[0]?.slice(name.length+1);
 if(matches.length!==1||!TOKEN.test(value||""))throw Error("Invalid cookie");return value;
}
async function json(req){
 if(req.headers["content-type"]!=="application/json"||req.headers["content-encoding"]!==undefined)throw Error("Invalid JSON");
 let raw="";for await(const chunk of req){raw+=chunk;if(Buffer.byteLength(raw)>4096)throw Error("Request too large");}
 const data=JSON.parse(raw);if(!data||typeof data!=="object"||Array.isArray(data))throw Error("Invalid JSON");return data;
}
function createResearcherHttp({auth,researcher,schedules=null,worker=null,knowledge,source,snapshotFiles,exclusiveRuntime=false}={}){
 if(exclusiveRuntime!==true||!Array.isArray(snapshotFiles)||snapshotFiles.length>5000)throw Error("Explicit approved snapshot from locked workspace required");
 const files=Object.freeze([...new Set(snapshotFiles.map(f=>source.slug+"/"+f.relativePath))].filter(p=>p.length<=512&&canonicalSourcePath(p)===source.slug).sort()),permitted=new Set(files);
 async function handle(req,res){
  const action=req.url.startsWith(PREFIX)?req.url.slice(PREFIX.length):null;
  if(req.url!=="/researcher"&&req.url!=="/local-assets/researcher.js"&&!actions.has(action))return false;
  function send(status,data,type="application/json"){
   if(res.destroyed)return true;
   res.writeHead(status,{"Content-Type":type+"; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer","Content-Security-Policy":type==="text/html"?"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'":"default-src 'none'"});
   res.end(type==="application/json"?JSON.stringify(data):data);return true;
  }
  try{auth.checkRequest(req);}catch{return send(403,{error:"Local access required"});}
  if(req.url==="/local-assets/researcher.js"&&req.method==="GET")return send(200,script,"application/javascript");
  if(req.url==="/researcher"&&req.method==="GET"){
   try{
    const session=await auth.resume({sessionId:cookie(req,auth.cookieName)});
    if(auth.status().passwordSetupRequired===false&&session.identity?.email===null&&session.identity.subject===auth.getAdminSubject()&&session.identity.role==="admin")return send(200,publicInfo.renderShell(html,{kind:"local-owner",route:req.url}),"text/html");
   }catch{}
   return send(403,"Sign in with the owner password to manage Researcher jobs.","text/plain");
  }
  if(req.method!=="POST"||!actions.has(action))return send(405,{error:"Method not allowed"});
  let input;
  try{input={sessionId:cookie(req,auth.cookieName),csrf:req.headers["x-ai-brain-csrf"],requestOrigin:req.headers.origin};auth.verifyPasswordSession(input);}catch{return send(401,{error:"Password-authenticated owner required"});}
  let body;
  try{body=await json(req);auth.verifyPasswordSession(input);}catch{return send(400,{error:"Invalid request"});}
  const expected=action==="wiki-publish"?"approved,category,id,title":action==="wiki-list"?"query":action==="wiki-withdraw"?"approved,id":action==="weekly"?"weekStart":action==="status"?"":action==="enqueue"?"approved,path,ref":(action==="run"||action==="retry")?"approved,id":action==="recover"||action==="schedule-recover"?"previousWorkerStopped":action==="schedule-approve"?"approved,intervalMinutes,maxOccurrences,path,ref":action==="schedule-pause"?"id,version":"id";
  if(Object.keys(body).sort().join(",")!==expected)return send(400,{error:"Invalid request"});
  try{
   if(action==="wiki-list")return send(200,researcher.wikiList(input,body));
   if(action==="wiki-read")return send(200,{page:researcher.wikiRead(input,body.id)});
   if(action==="wiki-publish")return send(201,{page:researcher.wikiPublish(input,body)});
   if(action==="wiki-withdraw")return send(200,{page:researcher.wikiWithdraw(input,body)});
   if(action==="weekly"){
    const jobs=researcher.weekly(input,body.weekStart),occurrences=schedules?schedules.weekly(input,body.weekStart):[];
    return send(200,{format:"project-brain-researcher-week",version:1,weekStartUtc:body.weekStart,generatedAtUtc:new Date().toISOString(),source:source.slug,schedulingHistoryAvailable:Boolean(schedules),jobs,occurrences});
   }
   if(action==="status"){
    const cp=knowledge.checkpoint.get(source.slug),ready=cp?.state==="ready"&&cp.ref===source.ref;
    return send(200,{source:{slug:source.slug,ref:source.ref,ready},files:ready?files:[],capability:researcher.capability(input),jobs:researcher.list(input),scheduling:{worker:worker?.status()||{enabled:false,state:"disabled"},...(schedules?schedules.list(input):{workerEnabled:false,schedules:[],runs:[]})}});
   }
   if(action.startsWith("schedule-")){
    if(!schedules)return send(503,{error:"Scheduling unavailable"});
    if(action==="schedule-approve"){
     if(body.approved!==true||body.ref!==source.ref||!permitted.has(body.path))return send(422,{error:"Explicitly approve the selected indexed file, revision, schedule and possible cost."});
     return send(201,{schedule:schedules.approve(input,body)});
    }
    if(action==="schedule-pause")return send(200,{schedule:schedules.pause(input,body)});
    if(body.previousWorkerStopped!==true)return send(422,{error:"Confirm the previous worker has stopped. No occurrence will be retried."});
    return send(200,{recovered:schedules.recoverInterrupted(input,body)});
   }
   if(action==="enqueue"){
    if(body.approved!==true||body.ref!==source.ref||!permitted.has(body.path))return send(422,{error:"Select an approved indexed file and revision."});
    return send(201,{job:researcher.enqueue(input,body)});
   }
   if(action==="retry"){
    if(body.approved!==true)return send(422,{error:"Explicit queue retry approval required."});
    return send(201,{job:researcher.retry(input,body)});
   }
   if(action==="run"){
    if(body.approved!==true)return send(422,{error:"Explicit Run approval required."});
    const controller=new AbortController(),onClose=()=>{if(!res.writableEnded)controller.abort();};res.on("close",onClose);
    try{
     const job=await researcher.run(input,{...body,signal:controller.signal});auth.verifyPasswordSession(input);
     return send(200,{job});
    }finally{res.removeListener("close",onClose);}
   }
   if(action==="cancel")return send(200,{job:researcher.cancel(input,body.id)});
   if(action==="note")return send(200,{note:researcher.artifact(input,body.id)});
   if(action==="recover"){
    if(body.previousWorkerStopped!==true)return send(422,{error:"Confirm the previous worker has stopped. No jobs will be retried."});
    return send(200,{recovered:researcher.recoverInterrupted(input,body)});
   }
  }catch(e){
   if(e?.code==="UNAUTHORIZED")return send(403,{error:"Researcher access revoked"});
   if(e?.code==="WIKI_LIMIT")return send(422,{error:"The private generated Wiki is limited to 100 publication records per source, including withdrawn and held pages."});
   if(e?.code==="WEEK_LIMIT")return send(422,{error:"This UTC week exceeds the supported 1,000-job or 1,000-occurrence report bound. No partial export was produced."});
   if(e?.code==="INVALID_WEEK")return send(422,{error:"Choose a valid Monday UTC date (YYYY-MM-DD)."});
   if(e?.code==="JOB_BUSY")return send(409,{error:"A Researcher job is already running."});
   return send(422,{error:"Researcher request unavailable. Check the approved source, job state, and independent Researcher settings."});
  }
  return send(405,{error:"Method not allowed"});
 }
 return {handle};
}
module.exports={createResearcherHttp};
