"use strict";
const fs=require("node:fs"),path=require("node:path");
const {createLocalOwnerOtp,normalizeOwnerEmail}=require("./local-owner-otp");
const {randomBytes,randomUUID,createHash,timingSafeEqual}=require("node:crypto");
const {validatePasswordRecord,validateNewPassword,hashPassword,verifyPassword}=require("./local-owner-password");
const METHOD="local-owner-key",COOKIE="pb-local-session";
const TOKEN=/^[A-Za-z0-9_-]{43}$/,UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/,HASH=/^[a-f0-9]{64}$/;
const STATE="local-owner.json",LOCK=".local-owner.lock",PASSWORD_METHOD="local-owner-password";
const token=()=>randomBytes(32).toString("base64url");
const hash=(domain,v)=>createHash("sha256").update("project-brain-local/"+domain+"\0").update(v).digest("hex");
const deny=()=>Object.assign(Error("Authentication unavailable or access denied"),{code:"AUTH_DENIED"});
const equal=(a,b)=>typeof a==="string"&&typeof b==="string"&&a.length===b.length&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
function privateDirectory(raw){
 // Initial standalone contract is POSIX owner-only. Windows ACL support is
 // a distinct future installer requirement; do not pretend mode bits suffice.
 if(typeof process.getuid!=="function"||process.platform==="win32")throw Error("Local owner storage requires verified POSIX owner permissions");
 if(typeof raw!=="string"||!path.isAbsolute(raw))throw Error("Explicit private local owner directory required");
 const dir=path.resolve(raw),stat=fs.lstatSync(dir);
 if(fs.realpathSync(dir)!==dir||stat.isSymbolicLink()||!stat.isDirectory()||stat.uid!==process.getuid()||(stat.mode&0o077)!==0)
  throw Error("Local owner directory must be canonical and owner-only");
 return dir;
}
function readOwner(directory){
 const dir=privateDirectory(directory),file=path.join(dir,STATE);
 const flags=fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK;
 const fd=fs.openSync(file,flags);
 try{
  const stat=fs.fstatSync(fd);
  if(!stat.isFile()||stat.uid!==process.getuid()||stat.nlink!==1||(stat.mode&0o077)!==0||stat.size<1||stat.size>1024)
   throw Error("Private local owner record required");
  const record=JSON.parse(fs.readFileSync(fd,"utf8"));
  if(!record||typeof record!=="object"||typeof record.subject!=="string"||!UUID.test(record.subject)||typeof record.generation!=="string"||!TOKEN.test(record.generation))
   throw Error("Invalid local owner record");
  const keys=Object.keys(record).sort().join(",");
  const emailValid=typeof record.email==="string"&&normalizeOwnerEmail(record.email)===record.email;
  const keyValid=typeof record.keyHash==="string"&&HASH.test(record.keyHash);
  if(!((record.version===1&&keys==="generation,keyHash,subject,version"&&keyValid)||
       (record.version===2&&keys==="email,generation,keyHash,subject,version"&&emailValid&&keyValid)||
       (record.version===3&&(keys==="generation,password,subject,version"||keys==="email,generation,password,subject,version"&&emailValid)&&validatePasswordRecord(record.password))))
   throw Error("Invalid local owner record");
  return record;
 }finally{fs.closeSync(fd);}
}
// Internal owner binding projection for optional local authentication adapters.
function readLocalOwnerBinding({directory}={}){
 const record=readOwner(directory);
 return Object.freeze({subject:record.subject,generation:record.generation,email:record.email||null,passwordConfigured:record.version===3});
}
function writeNewFile(filename,record){
 const fd=fs.openSync(filename,fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW,0o600);
 try{fs.writeFileSync(fd,JSON.stringify(record)+"\n");fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
}
function syncDir(dir){const fd=fs.openSync(dir,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY);try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function withOwnerLock(directory,fn){
 const dir=privateDirectory(directory),lock=path.join(dir,LOCK);
 const fd=fs.openSync(lock,fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW,0o600);
 try{return fn(dir);}finally{fs.closeSync(fd);fs.unlinkSync(lock);}
}
function makeOwner(subject){
 const accessKey=token();
 return {accessKey,record:{version:1,subject,generation:token(),keyHash:hash("owner-key",accessKey)}};
}
// Operator/installer only (never expose either operation as a web route).
// Returns a generated secret exactly once. Caller owns safe one-time delivery,
// e.g. an owner-only local prompt/file; never log or put it in a URL or .env.
function initializeLocalOwner({directory}={}){
 return withOwnerLock(directory,dir=>{
  const {accessKey,record}=makeOwner(randomUUID());
  writeNewFile(path.join(dir,STATE),record);
  syncDir(dir);
  return {subject:record.subject,accessKey};
 });
}
function replaceOwner(dir,record){
 const tmp=path.join(dir,".owner-"+randomUUID()+".tmp");
 let written=false;
 try{writeNewFile(tmp,record);written=true;fs.renameSync(tmp,path.join(dir,STATE));written=false;syncDir(dir);}
 finally{if(written)fs.unlinkSync(tmp);}
}
// Trusted operator only. Explicit binding revokes previous sessions/challenges;
// an already configured address can never be changed by a browser request.
function configureLocalOwnerEmail({directory,email}={}){
 const normalized=email===null?null:normalizeOwnerEmail(email);
 if(email!==null&&!normalized)throw Error("Explicit valid owner email required");
 return withOwnerLock(directory,dir=>{
  const current=readOwner(dir),record={version:current.version===3?3:(normalized?2:1),subject:current.subject,generation:token(),...(current.version===3?{password:current.password}:{keyHash:current.keyHash}),...(normalized?{email:normalized}:{})};
  replaceOwner(dir,record);return {subject:record.subject,email:normalized};
 });
}
function rotateLocalOwnerKey({directory}={}){
 return withOwnerLock(directory,dir=>{
  const current=readOwner(dir);
  if(current.version===3)throw Error("Password owner requires explicit recovery reset");
  const {accessKey,record}=makeOwner(current.subject);
  if(current.email){record.version=2;record.email=current.email;}
  replaceOwner(dir,record);
  return {subject:record.subject,accessKey};
 });
}
// Explicit local recovery only; no HTTP route, no password bypass or retained
// temporary key. This invalidates all prior credentials except configured OTP.
function resetLocalOwnerPassword({directory}={}){
 return withOwnerLock(directory,dir=>{
  const current=readOwner(dir);
  if(current.version!==3)throw Error("No durable password to reset");
  const {accessKey,record}=makeOwner(current.subject);
  if(current.email){record.version=2;record.email=current.email;}
  replaceOwner(dir,record);
  return {subject:record.subject,accessKey};
 });
}
function loopbackOrigin(raw){
 if(typeof raw!=="string")throw Error("Explicit local owner HTTP origin required");
 const match=/^http:\/\/127\.0\.0\.1:([1-9][0-9]{3,4})$/.exec(raw),port=match?Number(match[1]):0;
 if(port<1024||port>65535||raw!=="http://127.0.0.1:"+port)throw Error("Local owner mode requires an explicit non-privileged 127.0.0.1 HTTP port");
 return {origin:raw,host:"127.0.0.1:"+port,port};
}
// The distinct cookie deliberately lacks Secure only for exact HTTP loopback.
// Hosted HTTPS must keep its existing __Host-* secure cookies and adapter.
const cookie=(name,value,maxAge)=>name+"="+value+"; Path=/; HttpOnly; SameSite=Strict; Max-Age="+maxAge;
function createLocalOwnerAuth({directory,origin:rawOrigin,clock=()=>Date.now(),mailTransport=null}={}){
 const dir=privateDirectory(directory),{origin,host,port}=loopbackOrigin(rawOrigin);
 const cookieName=COOKIE+"-"+port;
 // Startup never creates, repairs or replaces the identity.
 const initialState=readOwner(dir);
 if(mailTransport!==null&&(!initialState.email||typeof mailTransport.sendCode!=="function"))throw Error("Explicit owner email and mail transport required");
 const sessions=new Map(),attempts=[];
 const SESSION_MS=2*60*60*1000,MAX_SESSIONS=16,WINDOW_MS=60*1000,MAX_ATTEMPTS=8;
 function checkRequest(req){
  const headers=req?.headers||{},socket=req?.socket;
  if(socket?.remoteAddress!=="127.0.0.1"||socket?.localAddress!=="127.0.0.1"||socket?.localPort!==port||
     headers.host!==host||Object.keys(headers).some(k=>/^(?:forwarded|x-forwarded-.*|x-real-ip)$/i.test(k))||
     headers["sec-fetch-site"]!==undefined&&!["same-origin","none"].includes(headers["sec-fetch-site"])||
     (req.method==="POST"?headers.origin!==origin:headers.origin!==undefined&&headers.origin!==origin))throw deny();
 }
 function sameOrigin(value){if(value!==origin)throw deny();}
 function prune(){
  const now=clock();
  for(const [id,session] of sessions)if(session.expires<=now)sessions.delete(id);
  while(attempts.length&&attempts[0]+WINDOW_MS<=now)attempts.shift();
 }
 function rate(){prune();if(attempts.length>=MAX_ATTEMPTS)throw deny();attempts.push(clock());}
 function verifiedSession(sessionId,csrfRequired=false,csrf=null){
  prune();
  if(typeof sessionId!=="string"||!TOKEN.test(sessionId))throw deny();
  const id=hash("session",sessionId),session=sessions.get(id);
  if(!session||(csrfRequired&&(typeof csrf!=="string"||!TOKEN.test(csrf)||!equal(csrf,session.csrf))))throw deny();
  let state;try{state=readOwner(dir);}catch{sessions.delete(id);throw deny();}
  if(state.subject!==session.subject||state.generation!==session.generation||session.kind==="otp"&&typeof mailTransport?.revision==="function"&&(session.otpRevision===null||session.otpRevision!==mailTransport.revision())){sessions.delete(id);throw deny();}
  return {id,state,kind:session.kind,identity:Object.freeze({subject:state.subject,role:"admin",verified:true,clientId:"ai-brain",identityProvider:"local-owner",displayName:"Local owner",email:session.verifiedEmail||null,dailyLimit:null,invitationExpiresAt:null}),csrf:session.csrf};
 }
 async function login({accessKey,requestOrigin,sessionId}={}){
  sameOrigin(requestOrigin);rate();
  if(typeof accessKey!=="string"||!TOKEN.test(accessKey))throw deny();
  let state;try{state=readOwner(dir);}catch{throw deny();}
  if(state.version===3||!equal(hash("owner-key",accessKey),state.keyHash))throw deny();
  return issueSession(state,sessionId,null,"bootstrap");
 }
 function issueSession(state,sessionId,verifiedEmail=null,kind="otp"){
  prune();
  // An explicit credential rotation invalidates all older sessions, including
  // those not yet used again; do not let stale entries prevent recovery.
  for(const [id,session] of sessions)if(session.subject!==state.subject||session.generation!==state.generation)sessions.delete(id);
  if(typeof sessionId==="string"&&TOKEN.test(sessionId))sessions.delete(hash("session",sessionId));
  if(sessions.size>=MAX_SESSIONS)throw deny();
  const otpRevision=kind==="otp"&&typeof mailTransport?.revision==="function"?mailTransport.revision():null;
  if(kind==="otp"&&typeof mailTransport?.revision==="function"&&otpRevision===null)throw deny();
  const id=token(),csrf=token(),expires=clock()+SESSION_MS;
  sessions.set(hash("session",id),{subject:state.subject,generation:state.generation,csrf,expires,verifiedEmail,kind,otpRevision});
  return {cookie:cookie(cookieName,id,SESSION_MS/1000),csrf,role:"admin",expiresAt:expires};
 }
 function status(){
  const current=readOwner(dir),method=current.version===3?PASSWORD_METHOD:METHOD;
  return {status:"available",method,methods:[method,...(mailTransport&&current.email&&(typeof mailTransport.revision!=="function"||mailTransport.revision()!==null)?["email-otp"]:[])],passwordSetupRequired:current.version!==3};
 }
 async function loginPassword({password,requestOrigin,sessionId}={}){
  sameOrigin(requestOrigin);rate();
  let current;try{current=readOwner(dir);}catch{throw deny();}
  if(current.version!==3||!await verifyPassword(password,current.password))throw deny();
  const fresh=readOwner(dir);
  if(fresh.subject!==current.subject||fresh.generation!==current.generation)throw deny();
  return issueSession(fresh,sessionId,null,"password");
 }
 async function transitionPassword({sessionId,csrf,requestOrigin,currentPassword,password},setup){
  sameOrigin(requestOrigin);rate();
  const before=verifiedSession(sessionId,true,csrf);
  if(setup?(before.kind!=="bootstrap"||before.state.version===3):(before.kind!=="password"||before.state.version!==3))throw deny();
  if(!validateNewPassword(password))throw deny();
  if(!setup&&!await verifyPassword(currentPassword,before.state.password))throw deny();
  const nextPassword=await hashPassword(password);
  // No await inside the writer lock. Verify credential, generation, and
  // session again at commit, so concurrent reset/logout/replay cannot win.
  withOwnerLock(dir,locked=>{
   const fresh=verifiedSession(sessionId,true,csrf),latest=readOwner(locked);
   if(fresh.state.generation!==before.state.generation||latest.generation!==before.state.generation||fresh.state.subject!==before.state.subject||latest.subject!==before.state.subject)throw deny();
   const record={version:3,subject:latest.subject,generation:token(),password:nextPassword,...(latest.email?{email:latest.email}:{})};
   replaceOwner(locked,record);
  });
  sessions.clear();
  return {cookie:cookie(cookieName,"",0)};
 }
 const setupPassword=input=>transitionPassword(input||{},true);
 const changePassword=input=>transitionPassword(input||{},false);
 async function resume({sessionId}={}){const result=verifiedSession(sessionId);return {identity:result.identity,csrf:result.csrf};}
 async function authenticate({sessionId,csrf,requestOrigin}={}){sameOrigin(requestOrigin);return verifiedSession(sessionId,true,csrf).identity;}
 function verifyPasswordSession({sessionId,csrf,requestOrigin}={}){
  sameOrigin(requestOrigin);const {state,kind}=verifiedSession(sessionId,true,csrf);
  if(kind!=="password"||state.version!==3)throw deny();
  return Object.freeze({subject:state.subject,generation:state.generation,email:state.email||null});
 }
 async function logout({sessionId,csrf,requestOrigin}={}){sameOrigin(requestOrigin);const {id}=verifiedSession(sessionId,true,csrf);sessions.delete(id);return {cookie:cookie(cookieName,"",0)};}
 // Internal machine-credential authority only: no generation secret crosses HTTP.
 function currentApiGrantOwner(){const state=readLocalOwnerBinding({directory:dir});if(!state.passwordConfigured)throw deny();return Object.freeze({subject:state.subject,generationProof:hash("api-grant-owner",state.generation)});}
 function apiGrantOwner({sessionId,csrf,requestOrigin}={}){sameOrigin(requestOrigin);const current=verifiedSession(sessionId,true,csrf);if(current.state.version!==3||current.kind!=="password")throw deny();return Object.freeze({subject:current.state.subject,generationProof:hash("api-grant-owner",current.state.generation)});}
 const otp=mailTransport===null?null:createLocalOwnerOtp({mailTransport,clock,sameOrigin,cookieName:COOKIE+"-otp-"+port,readOwner:()=>readOwner(dir),issueSession});
 return Object.freeze({method:METHOD,cookieName,checkRequest,status,login,loginPassword,setupPassword,changePassword,resume,authenticate,verifyPasswordSession,logout,apiGrantOwner,currentApiGrantOwner,getAdminSubject:()=>readOwner(dir).subject,...(otp?{otp}: {})});
}
module.exports={readLocalOwnerBinding,initializeLocalOwner,rotateLocalOwnerKey,resetLocalOwnerPassword,configureLocalOwnerEmail,createLocalOwnerAuth,LOCAL_OWNER_METHOD:METHOD,LOCAL_OWNER_PASSWORD_METHOD:PASSWORD_METHOD,LOCAL_OWNER_COOKIE:COOKIE};
