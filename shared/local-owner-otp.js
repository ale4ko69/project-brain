"use strict";
const {randomBytes,randomInt,createHmac,timingSafeEqual}=require("node:crypto");
const TOKEN=/^[A-Za-z0-9_-]{43}$/;
const token=()=>randomBytes(32).toString("base64url");
const deny=()=>Object.assign(Error("Authentication unavailable or access denied"),{code:"AUTH_DENIED"});
const TTL=5*60*1000, COOLDOWN=60*1000, WINDOW=60*60*1000, MAX_SENDS=5, MAX_ATTEMPTS=5, MAX_VERIFY=20;
function normalizeOwnerEmail(value){
 // Intentionally bounded ASCII mailbox syntax. Never accept headers/display names.
 if(typeof value!=="string"||value.length>254||value!==value.trim())return null;
 const match=/^([A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64})@([A-Za-z0-9.-]+)$/.exec(value);
 if(!match||match[1].startsWith(".")||match[1].endsWith(".")||match[1].includes("..")||!match[2].includes(".")||match[2].split(".").some(x=>!x||x.length>63||x.startsWith("-")||x.endsWith("-")))return null;
 return match[1]+"@"+match[2].toLowerCase();
}
// Single active owner challenge per adapter process, no plaintext OTP stored or
// returned. Trusted injected transport must deliver only to the bound mailbox.
function createLocalOwnerOtp({mailTransport,clock,sameOrigin,cookieName,readOwner,issueSession}){
 const secret=randomBytes(32),sends=[],verifications=[];let challenge=null;
 const revision=()=>typeof mailTransport.revision==="function"?mailTransport.revision():"static";
 const digest=(domain,v)=>createHmac("sha256",secret).update(domain+"\0"+v).digest("hex");
 const cookie=(v,age)=>cookieName+"="+v+"; Path=/; HttpOnly; SameSite=Strict; Max-Age="+age;
 const pending=handle=>({cookie:cookie(handle,TTL/1000)});
 function state(){try{return readOwner();}catch{throw deny();}}
 function active(handle){
  const now=clock(),owner=state(),policyRevision=revision();
  if(!challenge||policyRevision===null||challenge.revision!==policyRevision||challenge.expires<=now||challenge.generation!==owner.generation||challenge.subject!==owner.subject||challenge.email!==owner.email||typeof handle!=="string"||!TOKEN.test(handle)||digest("handle",handle)!==challenge.handle)return null;
  return challenge;
 }
 function prune(list,now){while(list.length&&list[0]+WINDOW<=now)list.shift();}
 async function deliver(owner,handle){
  const now=clock(),policyRevision=revision();prune(sends,now);
  if(policyRevision===null)return;
  if(sends.length>=MAX_SENDS||sends.length&&sends.at(-1)+COOLDOWN>now||challenge?.delivering)return;
  sends.push(now);
  const code=String(randomInt(0,1000000)).padStart(6,"0");
  const entry={revision:policyRevision,handle:digest("handle",handle),code:digest("code",handle+":"+code),subject:owner.subject,generation:owner.generation,email:owner.email,expires:now+TTL,attempts:0,delivering:true};
  challenge=entry;
  // A transport may fail or delay: no verifiable challenge until confirmed.
  // No automatic retries or additional sends. Ignore late delivery completion.
  let timeout;
  try{
   await Promise.race([Promise.resolve().then(()=>mailTransport.sendCode({to:owner.email,code,expiresInSeconds:TTL/1000})),new Promise((_,reject)=>{timeout=setTimeout(()=>reject(deny()),10000);})]);
   if(challenge===entry)entry.delivering=false;
  }catch{if(challenge===entry)challenge=null;}finally{clearTimeout(timeout);}
 }
 async function start({email,handle,requestOrigin}={}){
  sameOrigin(requestOrigin);const next=token(),owner=state();
  if(owner.email&&normalizeOwnerEmail(email)===owner.email){
   const previous=active(handle);
   await deliver(owner,next);
   // A repeated same-browser start during cooldown must not overwrite a
   // still-valid handle. No handle, wrong email or stale handle gets a decoy.
   // Recheck after async delivery in case owner binding changed concurrently.
   if(previous&&challenge===previous&&active(handle)===previous)return pending(handle);
  }
  return pending(next);
 }
 async function resend({handle,requestOrigin}={}){
  sameOrigin(requestOrigin);const next=token(),entry=active(handle),owner=state();
  if(entry&&!entry.delivering){const old=challenge;await deliver(owner,next);if(challenge===old&&active(handle)===old)return pending(handle);}
  return pending(next);
 }
 async function verify({handle,code,requestOrigin,sessionId}={}){
  sameOrigin(requestOrigin);const now=clock();prune(verifications,now);
  if(verifications.length>=MAX_VERIFY)throw deny();
  verifications.push(now);
  const entry=active(handle);
  if(!entry||entry.delivering||entry.attempts>=MAX_ATTEMPTS)throw deny();
  entry.attempts++;
  if(typeof code!=="string"||!/^\d{6}$/.test(code)||!timingSafeEqual(Buffer.from(digest("code",handle+":"+code)),Buffer.from(entry.code)))throw deny();
  // Consume before issuing session; a valid OTP cannot be reused, even if
  // the session limit is reached or the owner has since been reconfigured.
  challenge=null;
  const owner=state();if(owner.generation!==entry.generation||owner.subject!==entry.subject||owner.email!==entry.email)throw deny();
  return {...issueSession(owner,sessionId,owner.email),clearChallenge:cookie("",0)};
 }
 return Object.freeze({cookieName,start,resend,verify,decoyCookie:()=>pending(token()).cookie});
}
module.exports={normalizeOwnerEmail,createLocalOwnerOtp};
