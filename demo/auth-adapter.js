"use strict";
const {normalizeConfigEnv}=require("./config-env");
const {randomBytes,createHash,timingSafeEqual}=require("node:crypto");
const clientId="ai-brain";
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const opaque=/^[A-Za-z0-9_-]{43}$/;
const emailPattern=/^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const normalizeEmail=v=>typeof v==="string"?v.trim().toLowerCase():"";
const secret=()=>randomBytes(32).toString("base64url");
const hash=v=>createHash("sha256").update(v).digest("hex");
const error=()=>Object.assign(Error("Authentication unavailable or access denied"),{code:"AUTH_DENIED"});
function base(value){
 const url=new URL(value);
 if(url.protocol!=="https:"||url.username||url.password||url.search||url.hash||url.pathname!=="/")throw Error("Explicit private HTTPS origin required");
 return url.origin;
}
function cookie(name,value,maxAge){
 return name+"="+value+"; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age="+maxAge;
}
function createAuthAdapter({env={},request=fetch,lookupInvitation,bindIdentity=null,getAdminSubject=()=>null,clock=()=>Date.now(),diagnostic=()=>{},wait=ms=>new Promise(resolve=>setTimeout(resolve,ms)),jitter=()=>Math.floor(Math.random()*150)}={}){
 env=normalizeConfigEnv(env);
 if(!env.AUTH_CENTER_ENABLED||env.AUTH_CENTER_ENABLED==="false")return null;
 // Never enable based merely on endpoint presence: dedicated client and live
 // contract must be confirmed by a separate operator acceptance procedure.
 if(env.AUTH_CENTER_ENABLED!=="true"||env.AUTH_CENTER_CONTRACT_ACK!=="ai-brain-dedicated-client-verified"||typeof lookupInvitation!=="function")throw Error("Dedicated Auth Center client contract not verified");
 const auth=base(env.AUTH_BASE_URL),introspect=base(env.AUTH_INTROSPECT_BASE_URL),origin=base(env.APP_PUBLIC_ORIGIN);
 const issuer=env.AUTH_ISSUER,serviceCredential=env.AUTH_INTROSPECT_SERVICE_TOKEN;
 const admin=normalizeEmail(env.ADMIN_EMAIL),adminSubject=env.ADMIN_SUBJECT||null,adminDailyLimit=Number(env.AUTH_ADMIN_SESSION_DAILY_REQUESTS||30);if(!Number.isSafeInteger(adminDailyLimit)||adminDailyLimit<1||adminDailyLimit>300)throw Error("Invalid administrator daily request cap");
 if(!issuer||typeof serviceCredential!=="string"||serviceCredential.length<32||/[\r\n]/.test(serviceCredential)||!emailPattern.test(admin)||(adminSubject&&!uuid.test(adminSubject)))throw Error("Missing dedicated credential or local admin identity");
 const pending=new Map(),sessions=new Map(),limits=new Map(),introspectionInFlight=new Map();let introspectionRetryAt=0;
 function sameOrigin(value){if(value!==origin)throw error();}
 function rate(key,max,windowMs){
  const now=clock();for(const [k,v] of limits)if(v.expires<=now)limits.delete(k);
  if(limits.size>=2048&&!limits.has(key))throw error();
  const v=limits.get(key)||{count:0,expires:now+windowMs};if(v.count>=max)throw error();v.count++;limits.set(key,v);
 }
 function prune(map){const now=clock();for(const [k,v] of map)if(v.expires<=now)map.delete(k);}
 async function eligibility(email,subject=null){
  if(email===admin){const pinned=adminSubject||getAdminSubject();return !pinned||subject===null||subject===pinned?{role:"admin",expires:Infinity,dailyLimit:null}:null;}
  const invite=await lookupInvitation(email);
  if(!invite||invite.active!==true||!Number.isSafeInteger(invite.expiresAt)||invite.expiresAt<=clock()||invite.subject&&subject&&invite.subject!==subject)return null;
  return {role:"demo",expires:invite.expiresAt,dailyLimit:Number.isSafeInteger(invite.dailyLimit)&&invite.dailyLimit>0?invite.dailyLimit:1};
 }
 async function call(origin,path,body,authorization=null,timeoutMs=10000){
  const headers={"Content-Type":"application/json","X-Auth-Client":clientId};headers.Authorization="Bearer "+(authorization||serviceCredential);
  let response;try{response=await request(origin+path,{method:"POST",headers,body:JSON.stringify(body),redirect:"error",signal:AbortSignal.timeout(timeoutMs)});}catch(e){throw Object.assign(error(),{transport:"unavailable",publicCode:"unavailable"});}
  if(!response.ok){const raw=response.headers?.get("retry-after");let retryAfterMs=null;if(raw){const seconds=/^\d+$/.test(raw)?Number(raw):null;const ms=seconds===null?Date.parse(raw)-clock():seconds*1000;if(Number.isFinite(ms)&&ms>=0)retryAfterMs=Math.min(ms,120000);}throw Object.assign(error(),{upstreamStatus:response.status,retryAfterMs,publicCode:response.status>=500||response.status===429?"unavailable":"not-verified"});}
  try{return await response.json();}catch{throw Object.assign(error(),{transport:"invalid-response",publicCode:"unavailable"});}
 }
 async function validateToken(token,subject){
  if(!opaque.test(token)||!uuid.test(subject))throw error();
  const key=hash(token+"|"+subject);let work=introspectionInFlight.get(key);
  if(!work){
   work=(async()=>{const deadline=clock()+6500;let lastError;for(let attempt=0;attempt<3;attempt++){
    let pause;while((pause=Math.max(0,introspectionRetryAt-clock()))>0){if(pause+250>deadline-clock())throw Object.assign(error(),{publicCode:"unavailable",upstreamStatus:429});await wait(pause);}
    const remaining=deadline-clock();if(remaining<250)throw lastError||Object.assign(error(),{publicCode:"unavailable",transport:"unavailable"});
    try{return await call(introspect,"/ai-brain/v1/auth/session/introspect",{token},serviceCredential,Math.max(250,Math.min(2500,remaining)));}
    catch(e){lastError=Object.assign(e,{publicCode:"unavailable"});const retryable=e?.upstreamStatus===429||e?.upstreamStatus>=500||e?.transport==="unavailable"||e?.transport==="invalid-response";if(!retryable)throw lastError;
     const delay=e?.upstreamStatus===429?Math.max(1000,e.retryAfterMs??60000)+jitter():Math.max(250*(2**attempt),e.retryAfterMs??0)+jitter();
     if(e?.upstreamStatus===429)introspectionRetryAt=Math.max(introspectionRetryAt,clock()+delay);
     if(attempt===2||delay+250>deadline-clock())throw lastError;
     diagnostic({event:"session-introspection-retry",phase:"transient",upstreamStatus:Number.isInteger(e?.upstreamStatus)?e.upstreamStatus:null,attempt:attempt+1});
     await wait(delay);
    }
   }throw lastError;})();
   introspectionInFlight.set(key,work);
  }
  let result;try{result=await work;}finally{if(introspectionInFlight.get(key)===work)introspectionInFlight.delete(key);}
  if(!result||typeof result.active!=="boolean"||(result.active===true&&(!uuid.test(result.accountId)||typeof result.clientId!=="string"||typeof result.audience!=="string"||typeof result.issuer!=="string"||!Number.isSafeInteger(result.expiresAt))))throw Object.assign(error(),{transport:"invalid-response",publicCode:"unavailable"});
  if(result.active!==true||result.accountId!==subject||result.clientId!==clientId||result.audience!==clientId||result.issuer!==issuer||!Number.isSafeInteger(result.expiresAt)||result.expiresAt<=clock())throw error();
  return result.expiresAt;
 }
 // Start is invite-only. Central signup reuses existing account or creates identity verified by OTP.
 // Project roles remain local.
 async function start({email,language="en",requestOrigin,requestKey}={}){
  sameOrigin(requestOrigin);if(typeof requestKey!=="string"||!requestKey||requestKey.length>128)throw error();
  rate("ip:"+requestKey,10,600000);email=normalizeEmail(email);
  if(email.length>254||!emailPattern.test(email))throw error();
  rate("email:"+hash(email),3,600000);prune(pending);
  if(pending.size>=256)throw error();
  const permit=await eligibility(email);if(!permit)throw error();
  let result;try{result=await call(auth,"/ai-brain/v1/auth/email/challenges",{email,mode:"signup",language:language==="ru"?"ru":"en"});}catch(e){diagnostic({event:"otp-start",phase:"central-start",upstreamStatus:Number.isInteger(e?.upstreamStatus)?e.upstreamStatus:null,...(e?.transport?{transport:e.transport}:{})});throw e;}
  if(!uuid.test(result.challengeId)||!Number.isFinite(Date.parse(result.expiresAt))){diagnostic({event:"otp-start",phase:"challenge-contract"});throw error();}
  const handle=secret(),expires=Math.min(clock()+600000,Date.parse(result.expiresAt),permit.expires);
  if(expires<=clock())throw error();
  pending.set(hash(handle),{email,remoteId:result.challengeId,expires,attempts:0,busy:false});diagnostic({event:"otp-start",phase:"pending"});
  return {cookie:cookie("__Host-ai-brain-otp",handle,Math.floor((expires-clock())/1000)),expiresAt:expires};
 }
 async function resend({handle,requestOrigin}={}){
  sameOrigin(requestOrigin);prune(pending);if(!opaque.test(handle||""))throw error();
  const item=pending.get(hash(handle));if(!item||item.busy)throw error();const permit=await eligibility(item.email);if(!permit)throw error();
  rate("resend:"+hash(item.email),3,600000);item.busy=true;
  try{
   const result=await call(auth,"/ai-brain/v1/auth/email/challenges/"+item.remoteId+"/resend",{});
   if(!uuid.test(result.challengeId)||!Number.isFinite(Date.parse(result.expiresAt)))throw error();
   item.remoteId=result.challengeId;item.expires=Math.min(clock()+600000,Date.parse(result.expiresAt),permit.expires);if(item.expires<=clock())throw error();diagnostic({event:"otp-resend",phase:"pending"});return {expiresAt:item.expires,cookie:cookie("__Host-ai-brain-otp",handle,Math.floor((item.expires-clock())/1000))};
  }catch(e){diagnostic({event:"otp-resend",phase:"central-resend",upstreamStatus:Number.isInteger(e?.upstreamStatus)?e.upstreamStatus:null,...(e?.transport?{transport:e.transport}:{})});throw e;}finally{item.busy=false;}
 }
 async function verify({handle,code,requestOrigin}={}){
  sameOrigin(requestOrigin);prune(pending);if(!opaque.test(handle||"")||!/^\d{6}$/.test(code||"")){diagnostic({event:"otp-verify",phase:"input-invalid"});throw Object.assign(error(),{publicCode:"not-verified"});}
  const id=hash(handle),challenge=pending.get(id);
  if(!challenge||challenge.busy||challenge.attempts>=5){diagnostic({event:"otp-verify",phase:!challenge?"challenge-unavailable":"challenge-limited"});throw Object.assign(error(),{publicCode:"challenge-unavailable"});}
  challenge.attempts++;challenge.busy=true;
  let phase="admission";try{
   if(!await eligibility(challenge.email))throw error();
   phase="central-verify";const result=await call(auth,"/ai-brain/v1/auth/email/challenges/"+challenge.remoteId+"/verify",{code});phase="verified-contract";
   // The Auth response must bind OTP-verified email and subject; never trust
   // request email or external role field. Verify project-bound opaque token.
   if(normalizeEmail(result.email)!==challenge.email||!uuid.test(result.accountId)||!opaque.test(result.token)||!Number.isSafeInteger(result.expiresAt))throw error();
   phase="central-introspection";const tokenExpiry=await validateToken(result.token,result.accountId);phase="identity-admission";const permit=await eligibility(challenge.email,result.accountId);
   if(!permit||result.expiresAt<=clock())throw error();
   phase="local-binding";if(bindIdentity&&await bindIdentity({email:challenge.email,subject:result.accountId,role:permit.role})!==true)throw error();phase="local-session";
   prune(sessions);if(sessions.size>=256)throw error();
   const sessionId=secret(),csrf=secret(),expires=Math.min(clock()+7200000,result.expiresAt,tokenExpiry,permit.expires);
   sessions.set(hash(sessionId),{email:challenge.email,subject:result.accountId,role:permit.role,token:result.token,csrf,expires});
   pending.delete(id);diagnostic({event:"otp-verify",phase:"authenticated"});
   return {cookie:cookie("__Host-ai-brain-session",sessionId,Math.floor((expires-clock())/1000)),clearChallenge:cookie("__Host-ai-brain-otp","",0),csrf,role:permit.role,expiresAt:expires};
  }catch(e){diagnostic({event:"otp-verify",phase,upstreamStatus:Number.isInteger(e?.upstreamStatus)?e.upstreamStatus:null,...(e?.transport?{transport:e.transport}:{})});if(phase!=="central-verify"&&phase!=="admission")throw Object.assign(error(),{publicCode:"unavailable"});throw e;}finally{challenge.busy=false;if(challenge.attempts>=5)pending.delete(id);}
 }
 async function verifyLocalSession(sessionId,csrfRequired=false,csrf=null){
  prune(sessions);if(!opaque.test(sessionId||""))throw error();
  const key=hash(sessionId),session=sessions.get(key);
  if(!session||(csrfRequired&&(!opaque.test(csrf||"")||!timingSafeEqual(Buffer.from(csrf),Buffer.from(session.csrf)))))throw error();
  try{
   const expires=await validateToken(session.token,session.subject),permit=await eligibility(session.email,session.subject);
   if(sessions.get(key)!==session||!permit||permit.role!==session.role||Math.min(expires,permit.expires,session.expires)<=clock())throw error();
   return {identity:Object.freeze({subject:session.subject,email:session.email,role:permit.role,dailyLimit:permit.dailyLimit,invitationExpiresAt:permit.role==="demo"?permit.expires:null,verified:true,clientId}),csrf:session.csrf};
  }catch(e){const unavailable=e?.publicCode==="unavailable";diagnostic({event:"session-revalidation",phase:unavailable?"unavailable":"denied",upstreamStatus:Number.isInteger(e?.upstreamStatus)?e.upstreamStatus:null,...(e?.transport?{transport:e.transport}:{})});if(unavailable)throw e;sessions.delete(key);throw error();}
 }
 async function authenticate({sessionId,csrf,requestOrigin}={}){
  sameOrigin(requestOrigin);return (await verifyLocalSession(sessionId,true,csrf)).identity;
 }
 // Read-only page/session bootstrap; still requires fresh central introspection.
 // The HTTP layer accepts no cross-site bootstrap and sends no CORS headers.
 async function resume({sessionId}={}){return verifyLocalSession(sessionId);}
 async function logout(args){
  sameOrigin(args.requestOrigin);if(!opaque.test(args.sessionId||"")||!opaque.test(args.csrf||""))throw error();
  const key=hash(args.sessionId),session=sessions.get(key);if(!session||!timingSafeEqual(Buffer.from(args.csrf),Buffer.from(session.csrf)))throw error();
  sessions.delete(key);return {cookie:cookie("__Host-ai-brain-session","",0)};
 }
 return {start,resend,verify,authenticate,resume,logout};
}
module.exports={createAuthAdapter};