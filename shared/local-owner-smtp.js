"use strict";
const fs=require("node:fs"),path=require("node:path");
const {randomBytes,createHmac,timingSafeEqual}=require("node:crypto");
const {normalizeOwnerEmail}=require("./local-owner-otp");
const fail=()=>Error("Configured SMTP delivery unavailable");
const keys=(v,k)=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).sort().join(",")===k;
const int=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
function mailbox(value){
 // Conservative single ASCII mailbox; reject address-list/group/comment syntax.
 return typeof value==="string"&&/^[A-Za-z0-9][A-Za-z0-9._+%-]{0,63}@[A-Za-z0-9.-]+$/.test(value)?normalizeOwnerEmail(value):null;
}
function normalizeSmtpSettings(input){
 if(keys(input,"enabled")&&input.enabled===false)return {enabled:false};
 if(!keys(input,"credential,enabled,host,port,sender,timeoutMs,tlsMode,username")||input.enabled!==true||
    typeof input.host!=="string"||input.host.length>253||!input.host.split(".").every(x=>/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(x))||
    /^[0-9.]+$/.test(input.host)||!["implicit","starttls"].includes(input.tlsMode)||!int(input.port,1,65535)||!int(input.timeoutMs,1000,8000)||
    !mailbox(input.sender)||typeof input.username!=="string"||!input.username||input.username.length>254||/[\p{Cc}\p{Cf}]/u.test(input.username)||!["environment","private-file"].includes(input.credential))throw fail();
 return {enabled:true,host:input.host.toLowerCase(),port:input.port,tlsMode:input.tlsMode,sender:mailbox(input.sender),username:input.username,credential:input.credential,timeoutMs:input.timeoutMs};
}
function smtpCredential(kind,{env,credentialDirectory}){
 let value;
 if(kind==="environment")value=env.SMTP_AUTH_PASSWORD;
 else if(kind==="private-file"){
  if(process.platform==="win32"||typeof process.getuid!=="function"||typeof credentialDirectory!=="string"||!path.isAbsolute(credentialDirectory))throw fail();
  const dir=path.resolve(credentialDirectory),stat=fs.lstatSync(dir);
  if(fs.realpathSync(dir)!==dir||!stat.isDirectory()||stat.uid!==process.getuid()||(stat.mode&0o077)!==0)throw fail();
  const fd=fs.openSync(path.join(dir,"smtp.credential"),fs.constants.O_RDONLY|fs.constants.O_NONBLOCK|fs.constants.O_NOFOLLOW);
  try{const s=fs.fstatSync(fd);if(!s.isFile()||s.uid!==process.getuid()||s.nlink!==1||(s.mode&0o077)!==0||s.size<1||s.size>4096)throw fail();value=fs.readFileSync(fd,"utf8").replace(/\r?\n$/,"");}finally{fs.closeSync(fd);}
 }else throw fail();
 if(typeof value!=="string"||!value||Buffer.byteLength(value)>4096||/[\p{Cc}\p{Cf}]/u.test(value))throw fail();
 return value;
}
function pinnedTransport(options){
 // Optional dependency deliberately separate from default application startup.
 const nodemailer=require("./smtp-runtime/node_modules/nodemailer");
 if(require("./smtp-runtime/node_modules/nodemailer/package.json").version!=="11.4.1")throw fail();
 return nodemailer.createTransport(options);
}
// Only the trusted local operator can construct this module; no user-controlled
// URLs, recipients, TLS options, attachment paths or outbound probe endpoints.
function createLocalOwnerSmtp({settings={enabled:false},ownerEmail,env={},credentialDirectory=null,createTransport=pinnedTransport}={}){
 const config=normalizeSmtpSettings(settings);
 if(!config.enabled)return null;
 const approved=mailbox(ownerEmail);
 if(!approved||typeof createTransport!=="function")throw fail();
 if(createTransport===pinnedTransport){
  try{require.resolve("./smtp-runtime/node_modules/nodemailer");if(require("./smtp-runtime/node_modules/nodemailer/package.json").version!=="11.4.1")throw fail();}
  catch{throw fail();}
 }
 const resolve=()=>{
  try{
   const value=smtpCredential(config.credential,{env,credentialDirectory});
   // A password accidentally pasted into a host/mailbox/username field
   // must never be persisted, projected or used as SMTP metadata. Host and
   // domains are canonicalized, so compare case-insensitively as well.
   const lower=value.toLowerCase();
   if([config.host,config.sender,config.username,approved].some(field=>field.toLowerCase().includes(lower)))throw fail();
   return value;
  }catch{throw fail();}
 };
 // Reject missing credentials before activating a candidate. A caller must keep
 // its prior working sign-in when config validation fails. No connection yet.
 const credentialKey=randomBytes(32);
 const fingerprint=()=>createHmac("sha256",credentialKey).update(resolve()).digest();
 const initialFingerprint=fingerprint();
 let credentialInvalidated=false;
 function credentialUnchanged(){
  if(credentialInvalidated)return false;
  try{if(!timingSafeEqual(initialFingerprint,fingerprint()))credentialInvalidated=true;}catch{credentialInvalidated=true;}
  return !credentialInvalidated;
 }
 let busy=false;
 function inspect(){try{resolve();return {...config,credentialConfigured:true};}catch{return {enabled:true,credentialConfigured:false};}}
 async function sendCode({to,code,expiresInSeconds}={}){
  if(mailbox(to)!==approved||typeof code!=="string"||!/^[0-9]{6}$/.test(code)||!int(expiresInSeconds,1,300)||busy)throw fail();
  busy=true;
  let transport,timer;
  const controller=new AbortController();
  try{
   const options={host:config.host,port:config.port,secure:config.tlsMode==="implicit",requireTLS:config.tlsMode==="starttls",ignoreTLS:false,opportunisticTLS:false,
    tls:{minVersion:"TLSv1.2",rejectUnauthorized:true,servername:config.host},auth:{user:config.username,pass:resolve()},authMethod:"PLAIN",pool:false,
    connectionTimeout:config.timeoutMs,greetingTimeout:config.timeoutMs,socketTimeout:config.timeoutMs,dnsTimeout:config.timeoutMs,
    logger:false,debug:false,disableFileAccess:true,disableUrlAccess:true,maxRecipients:1};
   transport=createTransport(options);
   const message={from:{name:"Project Brain",address:config.sender},to:{name:"",address:approved},
    envelope:{from:config.sender,to:[approved]},subject:"Project Brain verification code",text:"Your verification code is "+code+". It expires in "+expiresInSeconds+" seconds. If you did not request this code, ignore this message.",
    signal:controller.signal,disableFileAccess:true,disableUrlAccess:true};
   const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(fail());},config.timeoutMs);});
   const result=await Promise.race([Promise.resolve().then(()=>transport.sendMail(message)),timeout]);
   if(controller.signal.aborted||!Array.isArray(result?.accepted)||result.accepted.length!==1||mailbox(result.accepted[0])!==approved||result.rejected?.length)throw fail();
   // A successful SMTP acceptance is not proof of inbox delivery.
  }catch{throw fail();}
  finally{clearTimeout(timer);controller.abort();try{transport?.close();}catch{}busy=false;}
 }
 return Object.freeze({inspect,sendCode,credentialUnchanged});
}
module.exports={normalizeSmtpSettings,createLocalOwnerSmtp};
