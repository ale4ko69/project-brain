"use strict";
const {createHash}=require("node:crypto");
const {createLocalOwnerOtp}=require("./local-owner-otp");
const {createLocalOwnerSmtp,normalizeSmtpSettings}=require("./local-owner-smtp");
const {readLocalOwnerBinding}=require("./local-owner-auth");
const deny=()=>Error("SMTP settings or verification unavailable");
const bounded=n=>Number.isSafeInteger(n)&&n>=0&&n<Number.MAX_SAFE_INTEGER;
const digest=v=>createHash("sha256").update(v).digest("hex");
const WINDOW=60*60*1000,COOLDOWN=60000,MAX_SEND=5,MAX_VERIFY=20;
function createLocalSmtpSettings(db,{ownerDirectory,accessAuth,origin,env={},credentialDirectory=null,createTransport,clock=Date.now}={}){
 if(typeof accessAuth!=="function"||typeof origin!=="string"||!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{3,4}$/.test(origin)||Number(new URL(origin).port)>65535)throw deny();
 const port=new URL(origin).port,testCookieName="pb-local-smtp-test-"+port;
 db.exec("CREATE TABLE IF NOT EXISTS local_smtp_settings (slot INTEGER PRIMARY KEY CHECK(slot=1),version INTEGER NOT NULL,candidate_json TEXT,active_json TEXT,active_revision INTEGER NOT NULL)");
 const binding=()=>readLocalOwnerBinding({directory:ownerDirectory});
 function auth(input){
  const verified=accessAuth().verifyPasswordSession(input);
  const actual=binding();
  if(!actual.passwordConfigured||verified.subject!==actual.subject||verified.generation!==actual.generation||verified.email!==actual.email)throw deny();
  return actual;
 }
 function decode(raw){
  if(raw===null)return null;
  if(typeof raw!=="string"||raw.length>4096)throw deny();
  const parsed=JSON.parse(raw);
  if(!parsed||Object.keys(parsed).sort().join(",")!=="email,settings,subject"||typeof parsed.subject!=="string"||typeof parsed.email!=="string")throw deny();
  const settings=normalizeSmtpSettings(parsed.settings);
  if(!settings.enabled)throw deny();
  return {subject:parsed.subject,email:parsed.email,settings};
 }
 function current(){
  const row=db.prepare("SELECT version,candidate_json,active_json,active_revision FROM local_smtp_settings WHERE slot=1").get();
  if(!row)return {version:0,candidate:null,active:null,activeRevision:0};
  if(!bounded(row.version)||!bounded(row.active_revision)||row.active_revision>row.version)throw deny();
  return {version:row.version,candidate:decode(row.candidate_json),active:decode(row.active_json),activeRevision:row.active_revision};
 }
 function matches(record,owner){return !!record&&!!owner.email&&record.subject===owner.subject&&record.email===owner.email;}
 function transport(record,owner){
  if(!matches(record,owner))throw deny();
  return createLocalOwnerSmtp({settings:record.settings,ownerEmail:record.email,env,credentialDirectory,...(createTransport?{createTransport}:{})});
 }
 function safe(record,owner){
  if(!matches(record,owner))return null;
  try{return transport(record,owner).inspect();}catch{return {enabled:true,credentialConfigured:false};}
 }
 function inspect(input){
  const owner=auth(input),state=current(),active=safe(state.active,owner);
  if(active&&activeSnapshot?.revision===state.activeRevision&&!activeSnapshot.target.credentialUnchanged())active.credentialConfigured=false;
  return {version:state.version,ownerEmail:owner.email,candidate:safe(state.candidate,owner),active,activeRevision:state.activeRevision};
 }
 function write(old,candidate,active,activeRevision){
  db.prepare("INSERT INTO local_smtp_settings VALUES(1,?,?,?,?) ON CONFLICT(slot) DO UPDATE SET version=excluded.version,candidate_json=excluded.candidate_json,active_json=excluded.active_json,active_revision=excluded.active_revision").run(old.version+1,candidate?JSON.stringify(candidate):null,active?JSON.stringify(active):null,activeRevision);
 }
 function transaction(fn){db.exec("BEGIN IMMEDIATE");try{const result=fn();db.exec("COMMIT");return result;}catch(e){db.exec("ROLLBACK");throw e;}}
 let testState=null,activeSnapshot=null;const sends=[],verifies=[];
 function prune(list,now){while(list.length&&list[0]+WINDOW<=now)list.shift();}
 function saveCandidate(input,{version,settings}={}){
  const owner=auth(input),next=normalizeSmtpSettings(settings);
  if(!next.enabled||!owner.email)throw deny();
  const candidate={subject:owner.subject,email:owner.email,settings:next};
  // Configuration validation only. No send, network probe or activation.
  transport(candidate,owner);
  transaction(()=>{const old=current();if(!bounded(version)||version!==old.version)throw deny();write(old,candidate,old.active,old.activeRevision);});
  testState=null;return inspect(input);
 }
 function discardCandidate(input,{version}={}){
  auth(input);transaction(()=>{const old=current();if(!bounded(version)||version!==old.version)throw deny();write(old,null,old.active,old.activeRevision);});
  testState=null;return inspect(input);
 }
 function disable(input,{version}={}){
  const owner=auth(input);transaction(()=>{const old=current();if(!bounded(version)||version!==old.version||!matches(old.active,owner))throw deny();write(old,old.candidate,null,old.version+1);});
  testState=null;return inspect(input);
 }
 function getTest(input,{version}={}){
  const owner=auth(input),state=current();
  if(!bounded(version)||version!==state.version||!matches(state.candidate,owner))throw deny();
  const session=digest(input.sessionId),fingerprint=digest(JSON.stringify(state.candidate));
  if(testState&&testState.session===session&&testState.version===version&&testState.generation===owner.generation&&testState.fingerprint===fingerprint)return testState;
  const target=transport(state.candidate,owner);
  const scope={version,session,generation:owner.generation,fingerprint,subject:owner.subject,email:owner.email,otp:null,target,credentialUnchanged:target.credentialUnchanged};
  const check=()=>{
   const actual=binding(),fresh=current();
   if(!actual.passwordConfigured||actual.subject!==scope.subject||actual.generation!==scope.generation||actual.email!==scope.email||fresh.version!==scope.version||!matches(fresh.candidate,actual)||digest(JSON.stringify(fresh.candidate))!==scope.fingerprint)throw deny();
   return {subject:scope.subject,generation:scope.generation,email:scope.email};
  };
  // Reuse production OTP challenge generation/hash/expiry/one-time semantics,
  // but issue no session whatsoever. The success marker is internal only.
  scope.otp=createLocalOwnerOtp({clock,cookieName:testCookieName,sameOrigin:value=>{if(value!==origin)throw deny();},readOwner:check,
   issueSession:()=>({verified:true}),mailTransport:{sendCode:async message=>{
    check();if(!scope.credentialUnchanged())throw deny();const now=clock();prune(sends,now);
    if(sends.length>=MAX_SEND||sends.length&&sends.at(-1)+COOLDOWN>now)throw deny();
    sends.push(now);await target.sendCode(message);if(!scope.credentialUnchanged())throw deny();
   }}});
  testState=scope;return scope;
 }
 async function startTest(input,{version,handle}={}){
  const scope=getTest(input,{version});
  // This is the only initial send operation, explicitly requested by the
  // password-authenticated owner. No automatic send on save/restart.
  return scope.otp.start({email:scope.email,handle,requestOrigin:input.requestOrigin});
 }
 async function resendTest(input,{version,handle}={}){
  const scope=getTest(input,{version});
  return scope.otp.resend({handle,requestOrigin:input.requestOrigin});
 }
 async function verifyAndActivate(input,{version,handle,code}={}){
  const scope=getTest(input,{version}),now=clock();prune(verifies,now);
  if(verifies.length>=MAX_VERIFY)throw deny();verifies.push(now);
  const result=await scope.otp.verify({handle,code,requestOrigin:input.requestOrigin});
  if(result.verified!==true||testState!==scope||!scope.credentialUnchanged())throw deny();
  const owner=auth(input);
  transaction(()=>{
   const old=current();
   if(old.version!==scope.version||owner.generation!==scope.generation||!matches(old.candidate,owner)||digest(JSON.stringify(old.candidate))!==scope.fingerprint)throw deny();
   // Recheck credentials at commit; never replace a working active record
   // when the candidate's credential vanished after delivery.
   transport(old.candidate,owner);
   write(old,null,old.candidate,old.version+1);
  });
  activeSnapshot={revision:scope.version+1,target:scope.target};
  testState=null;
  return {...inspect(input),clearChallenge:result.clearChallenge};
 }
 // Trusted startup-only loader. No password session is needed to construct
 // a previously verified transport. Unusable/corrupt optional configuration
 // returns null; it must never prevent the independent password adapter.
 function activeTransport(){
  try{
   const owner=binding(),state=current();
   if(!owner.passwordConfigured||!matches(state.active,owner))return null;
   const revision=state.activeRevision;
   // Keep the exact verified credential snapshot in this runtime. On restart
   // a new snapshot is taken from the operator-managed credential reference.
   if(!activeSnapshot||activeSnapshot.revision!==revision)activeSnapshot={revision,target:transport(state.active,owner)};
   const target=activeSnapshot.target;
   if(!target.credentialUnchanged())return null;
   return Object.freeze({revision:()=>{
    try{const now=binding(),fresh=current();return now.passwordConfigured&&matches(fresh.active,now)&&fresh.activeRevision===revision&&target.credentialUnchanged()?String(revision):null;}catch{return null;}
   },sendCode:async message=>{
    const fresh=current(),actual=binding();
    if(!actual.passwordConfigured||!matches(fresh.active,actual)||fresh.activeRevision!==revision||!target.credentialUnchanged())throw deny();
    return target.sendCode(message);
   }});
  }catch{return null;}
 }
 return Object.freeze({inspect,saveCandidate,discardCandidate,disable,startTest,resendTest,verifyAndActivate,activeTransport,testCookieName});
}
module.exports={createLocalSmtpSettings};
