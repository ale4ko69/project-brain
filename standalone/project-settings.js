"use strict";
const path=require("node:path"),fs=require("node:fs");
const {createAuthHttp}=require("../runtime/auth-http");
const {createPublicInfo}=require("../runtime/public-info");
const {createLocalWorkloadSettings}=require("../shared/local-workload-settings");
const {containsCredential}=require("../runtime/history");
const html=fs.readFileSync(path.join(__dirname,"ui-settings.html"),"utf8");
const script=fs.readFileSync(path.join(__dirname,"ui-settings.js"),"utf8");
const css=fs.readFileSync(path.join(__dirname,"ui-settings.css"),"utf8");
const PATHS=new Set(["/settings","/local/settings/get","/local/settings/save","/local-assets/settings.js","/local-assets/settings.css"]);
const publicInfo=createPublicInfo("production");
const roleLabels={chat:"Chat",researcher:"Researcher"};
function safeSettings(all,chatCapability=null,researcherCapability=null,researcherWorker=null){
 const out={};
 for(const role of Object.keys(roleLabels)){
  const {available,...details}=all[role];
  const capability=role==="chat"?chatCapability:researcherCapability;
  out[role]={...details,configurationComplete:available===true,runtimeEnabled:capability?.available===true,externallyVerified:false,...(role==="researcher"?{scheduleWorkerEnabled:researcherWorker?.enabled===true,scheduleWorkerState:researcherWorker?.state||"disabled"}:{}),...(capability?.available===true?{remainingRequests:capability.remainingRequests,tokenBudgetAvailable:capability.tokenBudgetAvailable}:{})};
 }
 return out;
}
function createProjectSettings({db,auth,knowledge,source,vectorMode,vectorHealth=null,runtimeDir,env=process.env,workloads=null,chat=null,researcher=null,researcherWorker=null}={}){
 const security=createAuthHttp({adapter:auth});
 workloads=workloads||createLocalWorkloadSettings(db,{getAdminSubject:auth.getAdminSubject,env,credentialDirectory:path.join(runtimeDir,"credentials"),request:async()=>{throw Error("Workload runtime not enabled");}});
 function durableOwner(identity){return auth.status().passwordSetupRequired===false&&identity?.verified===true&&identity.role==="admin"&&identity.clientId==="ai-brain"&&identity.identityProvider==="local-owner"&&identity.email==null&&identity.subject===auth.getAdminSubject();}
 async function view(identity,authInput){
  if(!durableOwner(identity))throw Error("Administrator required");
  const health=vectorHealth?await vectorHealth():{status:vectorMode==="disabled"?"disabled":"unavailable",mode:vectorMode};
  if(!durableOwner(identity))throw Error("Administrator required");
  const state=knowledge.checkpoint.get(source.slug),manifest=knowledge.indexManifest?.(source.slug);
  return {workloads:safeSettings(workloads.inspect(identity),chat?.capability(identity),researcher?.capability(authInput),researcherWorker?.status()),source:{kind:source.kind==="local-folder"?"local-folder":"git",slug:source.slug,ref:source.ref,indexStatus:state?.ref===source.ref&&state.state==="ready"?"ready":"unavailable",vectorMode,vectorHealth:health,indexChanges:manifest?.ref===source.ref?{baselineAvailable:manifest.baselineAvailable,counts:manifest.counts,fileCount:manifest.fileCount,ftsDelta:manifest.ftsDelta,graphParse:manifest.graphParse}:null},authentication:{method:"local-owner-password",otpEnabled:auth.status().methods?.includes("email-otp")===true,settingsPath:"/local/settings/smtp/get"}};
 }
 async function readJson(req){
  if(req.headers["content-type"]!=="application/json")throw Error("JSON required");
  let raw="";for await(const chunk of req){raw+=chunk;if(Buffer.byteLength(raw)>8192)throw Error("Request too large");}
  const data=JSON.parse(raw);if(!data||typeof data!=="object"||Array.isArray(data))throw Error("Invalid settings request");return data;
 }
 async function handle(req,res){
  if(!PATHS.has(req.url))return false;
  res.setHeader("Cache-Control","no-store"); res.setHeader("X-Content-Type-Options","nosniff");res.setHeader("Referrer-Policy","no-referrer");
  res.setHeader("Content-Security-Policy","default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  function send(status,body,type="application/json"){res.writeHead(status,{"Content-Type":type+"; charset=utf-8"});res.end(type==="application/json"?JSON.stringify(body):body);return true;}
  try{auth.checkRequest(req);}catch{return send(403,{error:"Local access required"});}
  if(req.method==="GET"&&req.url==="/local-assets/settings.js")return send(200,script,"application/javascript");
  if(req.method==="GET"&&req.url==="/local-assets/settings.css")return send(200,css,"text/css");
  if(req.method==="GET"&&req.url==="/settings"){
   try{const resumed=await security.resumeRequest(req);if(durableOwner(resumed.identity))return send(200,publicInfo.renderShell(html,{kind:"local-owner",route:req.url}),"text/html");}catch{}
   res.writeHead(302,{Location:"/","Cache-Control":"no-store"});res.end();return true;
  }
  if(req.method!=="POST"||!["/local/settings/get","/local/settings/save"].includes(req.url))return send(405,{error:"Method not allowed"});
  let identity;try{identity=await security.authenticateRequest(req);}catch{return send(401,{error:"Authentication required"});}
  try{if(!durableOwner(identity))return send(403,{error:"Password-authenticated local owner required"});}catch{return send(503,{error:"Local owner unavailable"});}
  let data;try{data=await readJson(req);}catch{return send(400,{error:"Invalid or oversized settings request"});}
  try{
   const fresh=await security.authenticateRequest(req);
   if(fresh.subject!==identity.subject||!durableOwner(fresh))return send(403,{error:"Password-authenticated local owner required"});
   let authInput;try{
    const cookies=(req.headers.cookie||"").split(";").map(x=>x.trim()).filter(x=>x.startsWith(auth.cookieName+"="));
    if(cookies.length!==1)throw Error("Password session required");
    authInput={sessionId:cookies[0].slice(auth.cookieName.length+1),csrf:req.headers["x-ai-brain-csrf"],requestOrigin:req.headers.origin};auth.verifyPasswordSession(authInput);
   }catch{return send(403,{error:"Password-authenticated local owner required"});}
   if(req.url==="/local/settings/get"){if(Object.keys(data).length)return send(400,{error:"Invalid read request"});const result=await view(fresh,authInput),current=await security.authenticateRequest(req);if(current.subject!==fresh.subject||!durableOwner(current))return send(403,{error:"Password-authenticated local owner required"});return send(200,result);}
   if(Object.keys(data).sort().join(",")!=="role,settings,version"||!Object.hasOwn(roleLabels,data.role)||!Number.isSafeInteger(data.version)||data.version<0||!data.settings||containsCredential(JSON.stringify(data.settings)))return send(400,{error:"Invalid settings. Credentials must remain in the local environment or private file."});
   try{workloads.configure(fresh,data);}catch(error){
    if(error.message==="Stale workload configuration")return send(409,{error:"Settings changed in another session. Reload before saving."});
    return send(422,{error:"Invalid settings or missing role credential. Check the endpoint, model, budgets and the selected local credential. Previous settings are unchanged."});
   }
   const result=await view(fresh,authInput),current=await security.authenticateRequest(req);
   if(current.subject!==fresh.subject||!durableOwner(current))return send(403,{error:"Password-authenticated local owner required"});
   return send(200,result);
  }catch{return send(503,{error:"Settings unavailable. Reload and retry."});}
 }
 return {handle};
}
module.exports={createProjectSettings};
