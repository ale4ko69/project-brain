"use strict";
const fs=require("node:fs"),path=require("node:path"),{createPublicInfo}=require("../runtime/public-info");
const html=fs.readFileSync(path.join(__dirname,"ui-dashboard.html"),"utf8"),script=fs.readFileSync(path.join(__dirname,"ui-dashboard.js"),"utf8"),publicInfo=createPublicInfo("production");
const routes=new Set(["/dashboard","/local/dashboard/status","/local-assets/dashboard.js"]);
const roles=["chat","researcher"],token=/^[A-Za-z0-9_-]{43}$/;
function cookie(req,name){
 const raw=req.headers.cookie;if(typeof raw!=="string"||raw.length>4096)throw Error("Invalid session");
 const values=raw.split(";").map(x=>x.trim()).filter(x=>x.startsWith(name+"="));
 const value=values[0]?.slice(name.length+1);if(values.length!==1||!token.test(value||""))throw Error("Invalid session");return value;
}
async function emptyJson(req){
 if(req.headers["content-type"]!=="application/json"||req.headers["content-encoding"]!==undefined)throw Error("Invalid JSON");
 let raw="";for await(const chunk of req){raw+=chunk;if(Buffer.byteLength(raw)>256)throw Error("Invalid body");}
 const body=JSON.parse(raw);if(!body||typeof body!=="object"||Array.isArray(body)||Object.keys(body).length!==0)throw Error("Empty object required");
}
function createLocalDashboard({db,auth,knowledge,source,vectorMode,vectorHealth,workloads,worker,clock=()=>new Date()}={}){
 const table=name=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
 const count=(sql,...params)=>db.prepare(sql).get(...params).n;
 const ready=()=>{const state=knowledge.checkpoint.get(source.slug);return state?.state==="ready"&&state.ref===source.ref;};
 const numeric=n=>Number.isSafeInteger(n)&&n>=0?n:null;
 function grouped(rows,states,key="n"){const result={};for(const state of states)result[state]=0;for(const row of rows)if(Object.hasOwn(result,row.state))result[row.state]=numeric(row[key]);return result;}
 function knowledgeCounts(){
  const manifest=knowledge.indexManifest?.(source.slug);
  if(!ready()||manifest?.ref!==source.ref)return {state:"unavailable",files:null,ftsPages:null,graphNodes:null,graphEdges:null,graphSymbols:null,typedRelations:null,baselineAvailable:null,changes:null};
  const {slug,ref}=source;
  return {state:"ready",files:numeric(manifest.fileCount),
   ftsPages:count("SELECT count(*) n FROM wiki_search WHERE path LIKE ?",slug+"/%"),
   graphNodes:count("SELECT count(*) n FROM demo_graph_nodes WHERE slug=?",slug),
   graphEdges:count("SELECT count(*) n FROM demo_graph_edges WHERE slug=?",slug),
   graphSymbols:table("demo_graph_search")?count("SELECT count(*) n FROM demo_graph_search WHERE slug=? AND ref=?",slug,ref):null,
   typedRelations:table("local_graph_symbol_relations")?count("SELECT count(*) n FROM local_graph_symbol_relations WHERE slug=? AND ref=?",slug,ref):null,
   baselineAvailable:manifest.baselineAvailable===true,changes:manifest.counts?Object.fromEntries(["added","modified","removed","renamed","unchanged"].map(k=>[k,numeric(manifest.counts[k])])):null};
 }
 function usage(role,principal,day){
  // Intentionally no ledger construction/recovery. Reading this page must
  // never create a reservation, alter a lease, or contact a paid provider.
  if(!table("local_workload_ledger"))return {ledgerAvailable:false,attempts:null,reserved:null,complete:null,failed:null,activeAllDays:null,measuredRequests:null,inputTokens:null,outputTokens:null,cachedMeasuredRequests:null,cachedInputTokens:null,reservationBoundRequests:null,reservedTokenBounds:null};
  const totals=db.prepare("SELECT count(*) attempts, COALESCE(sum(status='reserved'),0) reserved, COALESCE(sum(status='complete'),0) complete, COALESCE(sum(status='failed'),0) failed, count(CASE WHEN actual_input_tokens IS NOT NULL AND actual_output_tokens IS NOT NULL THEN 1 END) measuredRequests, sum(CASE WHEN actual_input_tokens IS NOT NULL AND actual_output_tokens IS NOT NULL THEN actual_input_tokens END) inputTokens, sum(CASE WHEN actual_input_tokens IS NOT NULL AND actual_output_tokens IS NOT NULL THEN actual_output_tokens END) outputTokens, count(cached_input_tokens) cachedMeasuredRequests, sum(cached_input_tokens) cachedInputTokens, count(CASE WHEN input_token_bound IS NOT NULL AND output_token_bound IS NOT NULL THEN 1 END) reservationBoundRequests, sum(CASE WHEN input_token_bound IS NOT NULL AND output_token_bound IS NOT NULL THEN input_token_bound+output_token_bound END) reservedTokenBounds FROM local_workload_ledger WHERE role=? AND principal=? AND day=?").get(role,principal,day);
  return {ledgerAvailable:true,...Object.fromEntries(Object.entries(totals).map(([key,value])=>[key,numeric(value)])),activeAllDays:count("SELECT count(*) n FROM local_workload_ledger WHERE role=? AND principal=? AND status='reserved'",role,principal)};
 }
 function authInput(req){return {sessionId:cookie(req,auth.cookieName),csrf:req.headers["x-ai-brain-csrf"],requestOrigin:req.headers.origin};}
 function owner(input){const value=auth.verifyPasswordSession(input);if(value.subject!==auth.getAdminSubject())throw Error("Owner required");return value;}
 function aggregate(ownerSubject){
  const {slug,ref}=source;
  return {jobs:grouped(db.prepare("SELECT state,count(*) n FROM local_research_jobs WHERE owner=? AND slug=? AND ref=? GROUP BY state").all(ownerSubject,slug,ref),["queued","running","complete","failed","cancelled","interrupted"]),
   schedules:grouped(db.prepare("SELECT state,count(*) n FROM local_research_schedules WHERE owner=? AND slug=? AND ref=? GROUP BY state").all(ownerSubject,slug,ref),["active","paused","blocked","exhausted"]),
   occurrences:grouped(db.prepare("SELECT r.state,sum(r.occurrences) n FROM local_research_schedule_runs r JOIN local_research_schedules s ON s.id=r.schedule_id WHERE s.owner=? AND s.slug=? AND s.ref=? GROUP BY r.state").all(ownerSubject,slug,ref),["running","complete","failed","cancelled","interrupted","skipped"])};
 }
 async function snapshot(input,initial){
  const before=ready(),mode=["disabled","lexical-chroma","semantic-bge"].includes(vectorMode)?vectorMode:"unknown";
  let vectors={status:mode==="disabled"?"disabled":"unavailable",mode,count:null};let timer;
  try{if(before&&mode!=="disabled"&&typeof vectorHealth==="function"){
   const health=await Promise.race([Promise.resolve(vectorHealth()),new Promise(resolve=>{timer=setTimeout(()=>resolve(null),4000);timer.unref?.();})]);
   if(health?.status==="ready"&&health.mode===mode&&numeric(health.count)!==null)vectors={status:"ready",mode,count:numeric(health.count)};
  }}catch{}finally{if(timer)clearTimeout(timer);}
  const fresh=owner(input);if(fresh.subject!==initial.subject||fresh.generation!==initial.generation)throw Error("Owner changed");
  const indexed=knowledgeCounts();if(!before||indexed.state!=="ready")vectors={status:mode==="disabled"?"disabled":"unavailable",mode,count:null};
  const checked=clock().toISOString(),day=checked.slice(0,10);
  const settings=workloads.inspect({verified:true,role:"admin",clientId:"ai-brain",subject:fresh.subject});
  const ai={};
  for(const role of roles){const setting=settings[role];ai[role]={enabled:setting.enabled===true,credentialConfigured:setting.credentialConfigured===true,externallyVerified:false,budget:setting.enabled===true&&setting.budget?Object.fromEntries(["perDeployment","perPrincipal","maxInputTokens","maxOutputTokens","maxDailyTokens"].map(k=>[k,numeric(setting.budget[k])])):null,usage:usage(role,role==="chat"?fresh.subject:"system",day)};}
  const w=worker.status(),workerState=["disabled","stopping","stopped","not-started","running","waiting"].includes(w.state)?w.state:"unavailable",lastTick=["disabled","idle","busy","recovery-required","blocked","skipped","complete","failed","cancelled","stopped","unavailable"].includes(w.lastTick)?w.lastTick:null;
  return {checkedAt:checked,usageDayUtc:day,source:{slug:source.slug,ref:source.ref,kind:source.kind==="local-folder"?"local-folder":"git"},index:indexed,vectors,workloads:ai,researcher:{...aggregate(fresh.subject),worker:{enabled:w.enabled===true,state:workerState,lastTick,lastCheckedAt:numeric(w.lastCheckedAt)}},runtime:{uptimeSeconds:Math.floor(process.uptime()),rssBytes:process.memoryUsage().rss}};
 }
 async function handle(req,res){
  if(!routes.has(req.url))return false;
  const send=(status,data,type="application/json")=>{if(!res.destroyed){res.writeHead(status,{"Content-Type":type+"; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer","Content-Security-Policy":type==="text/html"?"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'":"default-src 'none'"});res.end(type==="application/json"?JSON.stringify(data):data);}return true;};
  try{auth.checkRequest(req);}catch{return send(403,{error:"Local access required"});}
  if(req.method==="GET"&&req.url==="/local-assets/dashboard.js")return send(200,script,"application/javascript");
  if(req.method==="GET"&&req.url==="/dashboard"){
   try{const {identity}=await auth.resume({sessionId:cookie(req,auth.cookieName)});if(auth.status().passwordSetupRequired===false&&identity?.verified===true&&identity.role==="admin"&&identity.identityProvider==="local-owner"&&identity.email===null&&identity.subject===auth.getAdminSubject())return send(200,publicInfo.renderShell(html,{kind:"local-owner",route:req.url}),"text/html");}catch{}
   return send(403,"Sign in with the local owner password to view the Dashboard.","text/plain");
  }
  if(req.method!=="POST"||req.url!=="/local/dashboard/status")return send(405,{error:"Method not allowed"});
  let input,initial;try{input=authInput(req);initial=owner(input);}catch{return send(401,{error:"Password-authenticated owner required"});}
  try{await emptyJson(req);}catch{return send(400,{error:"Invalid read request"});}
  try{const verified=owner(input);if(verified.subject!==initial.subject||verified.generation!==initial.generation)return send(401,{error:"Password-authenticated owner required"});const data=await snapshot(input,initial);const final=owner(input);if(final.subject!==initial.subject||final.generation!==initial.generation)return send(401,{error:"Password-authenticated owner required"});return send(200,data);}catch{return send(503,{error:"Dashboard unavailable. Sign in again if your session expired, or retry manually."});}
 }
 return {handle};
}
module.exports={createLocalDashboard};
