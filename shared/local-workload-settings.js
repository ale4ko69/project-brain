"use strict";
const fs=require("node:fs"),path=require("node:path"),{createHash}=require("node:crypto");
const {providerEndpoint}=require("./provider-endpoint");
const {createChatProvider}=require("../runtime/ai-provider");
const {containsCredential}=require("../runtime/history");
const leaks=(settings,credential)=>settings.enabled&&(settings.model===credential||settings.endpoint===credential||credential.length>=8&&(settings.model.includes(credential)||settings.endpoint.includes(credential)));
const ROLES=["chat","researcher"],PROVIDERS=["openai","openai-compatible"];
const MODEL=/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/;
const deny=()=>Error("Workload configuration or credential unavailable");
const keys=(x,expected)=>x&&typeof x==="object"&&!Array.isArray(x)&&Object.keys(x).sort().join(",")===expected;
const range=(n,min,max)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
function validateRole(role){if(!ROLES.includes(role))throw deny();}
function normalized(role,input){
 validateRole(role);
 if(keys(input,"enabled")&&input.enabled===false)return {enabled:false};
 if(!keys(input,"allowHttpLoopback,budget,credential,enabled,endpoint,model,provider,timeoutMs")||input.enabled!==true||!PROVIDERS.includes(input.provider)||typeof input.model!=="string"||!MODEL.test(input.model)||typeof input.allowHttpLoopback!=="boolean"||!range(input.timeoutMs,1000,120000)||!["environment","private-file"].includes(input.credential))throw deny();
 if(containsCredential(input.model)||containsCredential(input.endpoint))throw deny();
 const url=providerEndpoint(input.endpoint,{allowHttpLoopback:input.allowHttpLoopback});
 if(input.provider==="openai"&&(url.origin!=="https://api.openai.com"||url.pathname!=="/v1/chat/completions"||input.allowHttpLoopback))throw deny();
 const budget=input.budget;
 if(!keys(budget,"maxDailyTokens,maxInputTokens,maxOutputTokens,perDeployment,perPrincipal")||!range(budget.perDeployment,1,role==="chat"?1000:100)||!range(budget.perPrincipal,1,Math.min(300,budget.perDeployment))||!range(budget.maxInputTokens,512,64000)||!range(budget.maxOutputTokens,64,4096)||!range(budget.maxDailyTokens,budget.maxOutputTokens+1,100000000))throw deny();
 return {enabled:true,provider:input.provider,model:input.model,endpoint:url.href,allowHttpLoopback:input.allowHttpLoopback,credential:input.credential,timeoutMs:input.timeoutMs,budget:{perDeployment:budget.perDeployment,perPrincipal:budget.perPrincipal,maxInputTokens:budget.maxInputTokens,maxOutputTokens:budget.maxOutputTokens,maxDailyTokens:budget.maxDailyTokens}};
}
function readCredential(role,kind,{env,credentialDirectory}){
 const field=role==="chat"?"CHAT_AI_API_KEY":"RESEARCHER_AI_API_KEY";
 let value;
 if(kind==="environment")value=env[field];
 else if(kind==="private-file"){
  // Fixed role-specific name under trusted canonical POSIX owner-only directory.
  // No paths or env var names are accepted from requests/configuration.
  if(process.platform==="win32"||typeof process.getuid!=="function"||typeof credentialDirectory!=="string"||!path.isAbsolute(credentialDirectory))throw deny();
  const dir=path.resolve(credentialDirectory),stat=fs.lstatSync(dir);
  if(fs.realpathSync(dir)!==dir||!stat.isDirectory()||stat.uid!==process.getuid()||(stat.mode&0o077)!==0)throw deny();
  const fd=fs.openSync(path.join(dir,role+".credential"),fs.constants.O_RDONLY|fs.constants.O_NONBLOCK|fs.constants.O_NOFOLLOW);
  try{const s=fs.fstatSync(fd);if(!s.isFile()||s.uid!==process.getuid()||s.nlink!==1||(s.mode&0o077)!==0||s.size<1||s.size>4096)throw deny();value=fs.readFileSync(fd,"utf8").replace(/\r?\n$/,"");}finally{fs.closeSync(fd);}
 }else throw deny();
 if(typeof value!=="string"||!value||value.length>4096||!/^[A-Za-z0-9._~+\/=-]+$/.test(value))throw deny();
 return value;
}
function createLocalWorkloadSettings(db,{getAdminSubject,env={},credentialDirectory=null,request=fetch}={}){
 if(typeof getAdminSubject!=="function"||typeof request!=="function")throw deny();
 db.exec("CREATE TABLE IF NOT EXISTS local_workload_settings(role TEXT PRIMARY KEY CHECK(role IN ('chat','researcher')), version INTEGER NOT NULL, settings_json TEXT NOT NULL)");
 function admin(identity){if(!identity||identity.verified!==true||identity.role!=="admin"||identity.clientId!=="ai-brain"||!identity.subject||identity.subject!==getAdminSubject())throw Error("Administrator required");}
 function current(role){
  validateRole(role);const row=db.prepare("SELECT version,settings_json FROM local_workload_settings WHERE role=?").get(role);
  if(!row)return {version:0,settings:{enabled:false}};
  if(!range(row.version,1,Number.MAX_SAFE_INTEGER)||typeof row.settings_json!=="string"||row.settings_json.length>4096)throw deny();
  return {version:row.version,settings:normalized(role,JSON.parse(row.settings_json))};
 }
 const secret=(role,kind)=>{try{return readCredential(role,kind,{env,credentialDirectory});}catch{throw deny();}};
 function inspect(identity){
  admin(identity);const safe=role=>{const {version,settings}=current(role);let credentialConfigured=false;if(settings.enabled){try{const value=secret(role,settings.credential);if(leaks(settings,value))return {version,enabled:false,credentialConfigured:false,available:false};credentialConfigured=true;}catch{}}
   return {version,...settings,credentialConfigured,available:settings.enabled&&credentialConfigured};
  };return {chat:safe("chat"),researcher:safe("researcher")};
 }
 function configure(identity,{role,version,settings}={}){
  admin(identity);validateRole(role);const next=normalized(role,settings);
  // Fail closed: a malformed/missing new credential must not replace the
  // current working configuration. No outbound probe is a side effect here.
  if(next.enabled&&leaks(next,secret(role,next.credential)))throw deny();
  db.exec("BEGIN IMMEDIATE");
  try{const old=current(role);if(!range(version,0,Number.MAX_SAFE_INTEGER-1)||old.version!==version)throw Error("Stale workload configuration");
   db.prepare("INSERT INTO local_workload_settings(role,version,settings_json) VALUES(?,?,?) ON CONFLICT(role) DO UPDATE SET version=excluded.version,settings_json=excluded.settings_json").run(role,version+1,JSON.stringify(next));db.exec("COMMIT");
  }catch(e){db.exec("ROLLBACK");throw e;}
  return inspect(identity);
 }
 function prepare(role){
  validateRole(role);const {version,settings}=current(role);if(!settings.enabled)throw deny();
  const initial=secret(role,settings.credential);if(leaks(settings,initial))throw deny();
  const fingerprint=value=>createHash("sha256").update(value).digest("hex"),credentialFingerprint=fingerprint(initial);
  const secretRef="local-workload:"+role+":"+settings.credential;
  function stillCurrent(){try{const fresh=current(role);return fresh.version===version&&fresh.settings.enabled&&fingerprint(secret(role,settings.credential))===credentialFingerprint;}catch{return false;}}
  const answer=async input=>{
   const r=input?.reservation;
   if(!stillCurrent()||typeof input?.authorizeDispatch!=="function"||!range(r?.inputTokenBound,1,settings.budget.maxInputTokens)||!range(r?.outputTokenBound,1,settings.budget.maxOutputTokens)||r.inputTokenBound+r.outputTokenBound>settings.budget.maxDailyTokens)throw deny();
   // Capture only the actual credential used by this dispatch; do not keep
   // it in a cached runner or expose raw transport errors/response echoes.
   let dispatchedSecret;
   try{
    const call=createChatProvider({role,providerName:settings.provider,model:settings.model,endpoint:settings.endpoint,allowHttpLoopback:settings.allowHttpLoopback,timeoutMs:settings.timeoutMs,request,resolveSecret:(ref,runner)=>{
     if(!stillCurrent()||ref!==secretRef||runner.role!==role||runner.model!==settings.model||runner.provider!==settings.provider)throw deny();
     dispatchedSecret=secret(role,settings.credential);
     if(fingerprint(dispatchedSecret)!==credentialFingerprint)throw deny();
     const payload=JSON.stringify({question:input.question,evidence:input.evidence,context:input.context,graphContext:input.graphContext,personalInstructions:input.personalInstructions});
     if(dispatchedSecret.length>=8&&payload.includes(dispatchedSecret))throw deny();
     return dispatchedSecret;
    }});
    const allowed=async()=>await input.authorizeDispatch()===true&&stillCurrent();
    const onSection=role==="chat"&&settings.provider==="openai"&&typeof input.onSection==="function"?async(section,index)=>{
     const encoded=JSON.stringify(section);
     if(!dispatchedSecret||encoded.includes(dispatchedSecret)||section.text.includes(dispatchedSecret)||containsCredential(section.text)||!await allowed())throw deny();
     await input.onSection(section,index);
    }:null;
    const result=await call({...input,onSection,authorizeDispatch:allowed});
    if(!await allowed()||!dispatchedSecret||JSON.stringify(result).includes(dispatchedSecret)||result.text.includes(dispatchedSecret)||containsCredential(result.text))throw Object.assign(deny(),{usage:result.usage});
    return result;
   }catch(e){const error=deny(),u=e?.usage;if(u&&range(u.input,0,100000000)&&range(u.output,0,100000000))error.usage={input:u.input,output:u.output,cachedInput:range(u.cachedInput,0,u.input)?u.cachedInput:null};throw error;}
  };
  return Object.freeze({role,version,provider:settings.provider,model:settings.model,secretRef,streaming:role==="chat"&&settings.provider==="openai"?"grounded-sections":"complete-only",limits:Object.freeze({...settings.budget,maxConcurrent:1,maxInputBytes:24000}),isCurrent:stillCurrent,answer});
 }
 return Object.freeze({inspect,configure,prepare});
}
module.exports={createLocalWorkloadSettings};
