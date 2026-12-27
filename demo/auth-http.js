"use strict";
const {randomBytes}=require("node:crypto");
const {LOCAL_OWNER_METHOD,LOCAL_OWNER_COOKIE}=require("../shared/local-owner-auth");
const paths=new Set(["/auth/status","/auth/local/login","/auth/local/password/setup","/auth/local/password/login","/auth/local/password/change","/auth/start","/auth/resend","/auth/verify","/auth/logout","/auth/session","/auth/invitations/list","/auth/invitations/create","/auth/invitations/revoke","/auth/invitations/limit","/auth/admin/dashboard","/auth/admin/sources/list","/auth/admin/sources/register","/auth/admin/sources/rename","/auth/admin/sources/remove","/auth/chats/list","/auth/chats/create","/auth/chats/get","/auth/chats/rename","/auth/chats/pin","/auth/chats/delete","/auth/chats/delete-turn","/auth/chats/delete-turns","/auth/chats/import","/auth/access-request","/auth/notifications/list","/auth/notifications/retry","/auth/profile/get","/auth/profile/save","/auth/profile/instructions/get","/auth/profile/instructions/save","/auth/admin/sources/policy","/auth/admin/teams/list","/auth/admin/teams/save","/auth/admin/teams/membership","/auth/admin/scanner/start","/auth/admin/scanner/status","/auth/provider/status","/auth/provider/choose","/auth/provider/connect","/auth/provider/disconnect","/auth/admin/models/list","/auth/admin/models/select","/auth/demo/observability"]);
const names=new Set(["__Host-ai-brain-otp","__Host-ai-brain-session"]);
function cookies(header,localCookieName=null,localOtpName=null){
 const found=new Map();
 if(typeof header!=="string"||header.length>4096)return found;
 for(const item of header.split(";")){
  const at=item.indexOf("=");if(at<0)continue;
  const key=item.slice(0,at).trim(),value=item.slice(at+1).trim();
  if(localCookieName?key!==localCookieName&&key!==localOtpName:!names.has(key))continue;
  if(found.has(key)||!(/^[A-Za-z0-9_-]{43}$/).test(value))throw Error("Invalid cookies");
  found.set(key,value);
 }
 return found;
}
async function json(req,maxBytes=2048){
 if(req.headers["content-type"]!=="application/json")throw Error("Invalid content type");
 let body="";for await(const part of req){body+=part;if(Buffer.byteLength(body)>maxBytes)throw Error("Body too large");}
 const parsed=JSON.parse(body);if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))throw Error("Invalid JSON");return parsed;
}
// Never read forwarding headers here. Deployment-specific ingress may provide a
// separately verified requestKey callback; the default uses the actual socket.
function createAuthHttp({adapter=null,invitations=null,adminApi=null,history=null,profiles=null,sourcePolicy=null,scanner=null,chatProvider=null,providerSettings=null,guestObservability=null,notifications=null,capabilities={retrievalAvailable:true,aiAnswerAvailable:false},requestKey=req=>req.socket?.remoteAddress||""}={}){
 const localOwner=adapter?.method===LOCAL_OWNER_METHOD;
 const localCookieName=localOwner?adapter.cookieName:null;
 if(localOwner&&!(typeof localCookieName==="string"&&localCookieName.startsWith(LOCAL_OWNER_COOKIE+"-")&&/^[1-9][0-9]{3,4}$/.test(localCookieName.slice(LOCAL_OWNER_COOKIE.length+1))))throw Error("Invalid local owner cookie policy");
 const localOtp=localOwner?adapter.otp:null;
 const otpName=localOtp?localOtp.cookieName:"__Host-ai-brain-otp";
 if(localOtp&&otpName!==LOCAL_OWNER_COOKIE+"-otp-"+localCookieName.slice(LOCAL_OWNER_COOKIE.length+1))throw Error("Invalid local owner OTP cookie policy");
 const sessionName=localOwner?localCookieName:"__Host-ai-brain-session";
 function checkLocalRequest(req){if(localOwner)adapter.checkRequest(req);}
 async function authenticateRequest(req){
  if(!adapter)throw Error("Auth disabled");
  checkLocalRequest(req);const jar=cookies(req.headers.cookie,localCookieName,localOtp?otpName:null);
  return adapter.authenticate({sessionId:jar.get(sessionName),csrf:req.headers["x-ai-brain-csrf"],requestOrigin:req.headers.origin});
 }
 async function resumeRequest(req){if(!adapter||req.headers["sec-fetch-site"]==="cross-site"||req.headers["sec-fetch-site"]==="same-site")throw Error("Session unavailable");checkLocalRequest(req);const jar=cookies(req.headers.cookie,localCookieName,localOtp?otpName:null);return adapter.resume({sessionId:jar.get(sessionName)});}
 async function handle(req,res){
  if(!paths.has(req.url))return false;
  const send=(status,body,setCookie)=>{
   const headers={"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"};
   if(setCookie)headers["Set-Cookie"]=setCookie;
   res.writeHead(status,headers);res.end(JSON.stringify(body));return true;
  };
  if(req.url.startsWith("/auth/local/")&&!localOwner)return send(404,{error:"Not found"});
  if(!adapter)return send(503,{status:"not-provisioned",message:"Email authentication is not available."});
  if(localOwner){
   try{checkLocalRequest(req);}catch{return send(403,{error:"Local access required"});}
   // Hosted admission and notifications are not part of local-owner mode.
   if((!localOtp&&["/auth/start","/auth/resend","/auth/verify"].includes(req.url))||["/auth/access-request","/auth/demo/observability"].includes(req.url)||req.url.startsWith("/auth/invitations/")||req.url.startsWith("/auth/notifications/"))return send(404,{error:"Not found"});
  }
  if(req.url==="/auth/status"&&req.method==="GET"){
   try{return send(200,localOwner?adapter.status():{status:"available",method:"email-otp"});}
   catch{return send(503,{status:"unavailable"});}
  }
  if(req.url==="/auth/session"&&req.method==="GET"){try{const resumed=await resumeRequest(req);return send(200,{status:"authenticated",csrf:resumed.csrf,role:resumed.identity.role,displayName:profiles?profiles.get(resumed.identity).displayName:resumed.identity.displayName||resumed.identity.email,email:resumed.identity.email,dailyLimit:resumed.identity.dailyLimit,answerModes:{retrievalAvailable:true,aiAnswerAvailable:chatProvider?.capability?(()=>{try{return chatProvider.capability(resumed.identity).available===true;}catch{return false;}})():capabilities.aiAnswerAvailable===true}});}catch(e){return send(e?.publicCode==="unavailable"?503:401,{error:e?.publicCode==="unavailable"?"Authentication service temporarily unavailable. Please retry.":"Authentication required"});}}
  if(req.method!=="POST")return send(405,{error:"Method not allowed"});
  try{
   const jar=cookies(req.headers.cookie,localCookieName,localOtp?otpName:null),requestOrigin=req.headers.origin;
   if(req.url==="/auth/local/login"){
    const body=await json(req);if(Object.keys(body).length!==1||!Object.hasOwn(body,"accessKey"))throw Error("Invalid local sign-in");
    const outcome=await adapter.login({accessKey:body.accessKey,requestOrigin,sessionId:jar.get(sessionName)});
    return send(200,{status:"authenticated",csrf:outcome.csrf,role:outcome.role,expiresAt:outcome.expiresAt},outcome.cookie);
   }
   if(req.url.startsWith("/auth/local/password/")){
    const body=await json(req,4096),sessionId=jar.get(sessionName),csrf=req.headers["x-ai-brain-csrf"];
    const expected=req.url.endsWith("/change")?"currentPassword,password":"password";
    if(Object.keys(body).sort().join(",")!==expected)throw Error("Invalid password request");
    if(req.url.endsWith("/login")){
     const result=await adapter.loginPassword({password:body.password,requestOrigin,sessionId});
     return send(200,{status:"authenticated",csrf:result.csrf,role:result.role,expiresAt:result.expiresAt},result.cookie);
    }
    const operation=req.url.endsWith("/setup")?adapter.setupPassword:adapter.changePassword;
    const result=await operation({password:body.password,currentPassword:body.currentPassword,sessionId,csrf,requestOrigin});
    return send(200,{status:"sign-in-required"},result.cookie);
   }
   if(req.url==="/auth/access-request"){
    if(!notifications)return send(503,{status:"unavailable"});
    const body=await json(req);
    const event=notifications.requestAccess({visitorEmail:body.email,message:body.message,honeypot:body.website,requestOrigin,requestKey:requestKey(req)});
    if(event.created&&notifications.configured)await notifications.deliver(event.id);
    return send(202,{status:"received"});
   }
   if(req.url.startsWith("/auth/notifications/")){
    if(!notifications)throw Error("Notifications unavailable");
    const identity=await authenticateRequest(req);
    if(identity.role!=="admin")return send(403,{error:"Administrator required"});
    if(req.url.endsWith("/list"))return send(200,notifications.list(identity));
    const body=await json(req),fresh=await authenticateRequest(req);
    if(fresh.subject!==identity.subject||fresh.role!=="admin"||typeof body.id!=="string"||body.id.length>128)throw Error("Administrator required");
    return send(200,{delivery:await notifications.retry(fresh,body.id)});
   }   if(req.url==="/auth/start"){
    const body=await json(req);
    // Uniform response for eligible and ineligible emails; never reveal account
    // or eligibility through response shape. Rate/timing still need ingress test.
    const result=await (localOtp||adapter).start({email:body.email,language:body.language,requestOrigin,requestKey:requestKey(req),...(localOtp?{handle:jar.get(otpName)}:{})});
    return send(202,{status:"pending"},result.cookie);
   }
   if(req.url==="/auth/resend"){const result=await (localOtp||adapter).resend({handle:jar.get(otpName),requestOrigin});return send(202,{status:"pending"},result?.cookie);}
   if(req.url==="/auth/verify"){
    const body=await json(req);
    const outcome=await (localOtp||adapter).verify({handle:jar.get(otpName),code:body.code,requestOrigin,...(localOtp?{sessionId:jar.get(sessionName)}:{})});
    return send(200,{status:"authenticated",csrf:outcome.csrf,role:outcome.role,expiresAt:outcome.expiresAt},[outcome.clearChallenge,outcome.cookie]);
   }
   if(req.url==="/auth/session"){const identity=await authenticateRequest(req);return send(200,{status:"authenticated",role:identity.role,dailyLimit:identity.dailyLimit});}
   if(req.url.startsWith("/auth/provider/")){
    const identity=await authenticateRequest(req);
    if(!chatProvider?.capability){if(req.url.endsWith("/status"))return send(200,{provider:{available:false,options:[],mode:"none",personalConnected:false,choiceAllowed:false}});return send(503,{error:"Chat provider not configured"});}
    if(req.url.endsWith("/status"))return send(200,{provider:chatProvider.capability(identity)});
    const body=await json(req),fresh=await authenticateRequest(req);if(fresh.subject!==identity.subject||fresh.role!==identity.role)throw Error("Provider access unavailable");
    if(req.url.endsWith("/choose"))return send(200,{provider:chatProvider.choose(fresh,body)});
    if(req.url.endsWith("/connect"))return send(200,{provider:chatProvider.connect(fresh,body)});
    if(req.url.endsWith("/disconnect"))return send(200,{provider:chatProvider.disconnect(fresh)});
    return send(404,{error:"Not found"});
   }
   if(req.url.startsWith("/auth/profile/")){
    if(!profiles)throw Error("Profile unavailable");
    const identity=await authenticateRequest(req);
    if(req.url==="/auth/profile/instructions/get")return send(200,{instructions:profiles.getInstructions(identity)});
    if(req.url.endsWith("/get"))return send(200,{profile:{...profiles.get(identity),projectAccess:sourcePolicy?sourcePolicy.ownMembership(identity):null}});
    const body=await json(req),fresh=await authenticateRequest(req);
    if(fresh.subject!==identity.subject||fresh.role!==identity.role)throw Error("Profile unavailable");
    if(req.url==="/auth/profile/instructions/save")return send(200,{instructions:profiles.saveInstructions(fresh,body)});
    return send(200,{profile:{...profiles.save(fresh,body),projectAccess:sourcePolicy?sourcePolicy.ownMembership(fresh):null}});
   }
   if(req.url.startsWith("/auth/chats/")){
    if(!history)throw Error("Chat history unavailable");
    const identity=await authenticateRequest(req);
    if(req.url.endsWith("/list"))return send(200,{chats:history.list(identity)});if(req.url.endsWith("/import")){if(sourcePolicy&&sourcePolicy.proof(identity,"ai-agent-fabric")==null)return send(403,{error:"Source access unavailable"});const body=await json(req,135000),fresh=await authenticateRequest(req);if(fresh.subject!==identity.subject||fresh.role!==identity.role||sourcePolicy&&sourcePolicy.proof(fresh,"ai-agent-fabric")==null)throw Error("Chat unavailable");if(Object.keys(body).some(k=>!["format","text"].includes(k)))throw Error("Invalid transcript");return send(200,{chat:history.importTranscript(fresh,body)});}
    const body=await json(req),fresh=await authenticateRequest(req);
    if(fresh.subject!==identity.subject||fresh.role!==identity.role)throw Error("Chat unavailable");
    if(req.url.endsWith("/create"))return send(200,{chat:history.create(fresh)});
    if(req.url.endsWith("/get")){if(sourcePolicy&&sourcePolicy.proof(fresh,"ai-agent-fabric")==null)return send(403,{error:"Source access unavailable"});return send(200,history.read(fresh,body.id));}
    if(req.url.endsWith("/rename"))return send(200,{chat:history.rename(fresh,body.id,body.title)});
    if(req.url.endsWith("/pin"))return send(200,{chat:history.pin(fresh,body.id,body.pinned)});
    if(req.url.endsWith("/delete-turns"))return send(200,{deleted:history.removeTurns(fresh,body.id,body.requestIds)});if(req.url.endsWith("/delete-turn"))return send(200,{deleted:history.removeTurn(fresh,body.id,body.requestId)});if(req.url.endsWith("/delete"))return send(200,{deleted:history.remove(fresh,body.id)});
    return send(404,{error:"Not found"});
   }
   if(req.url==="/auth/demo/observability"){
    if(!guestObservability||!sourcePolicy)throw Error("Demo view unavailable");
    const identity=await authenticateRequest(req);if(identity.role!=="demo")return send(403,{error:"Demo viewer required"});
    const version=sourcePolicy.proof(identity,"ai-agent-fabric"),result=await guestObservability.view(identity);
    const fresh=await authenticateRequest(req);if(fresh.subject!==identity.subject||fresh.role!=="demo")throw Error("Demo access unavailable");
    if(sourcePolicy.proof(fresh,"ai-agent-fabric")!==version)return send(403,{error:"Demo access changed"});
    return send(200,result);
   }
   if(req.url.startsWith("/auth/admin/")){
    if(!adminApi)throw Error("Administration unavailable");
    const identity=await authenticateRequest(req);
    if(identity.role!=="admin")return send(403,{error:"Administrator required"});
    let result;
    if(req.url==="/auth/admin/dashboard")result=await adminApi.dashboard(identity);
    else if(req.url.startsWith("/auth/admin/models/")){if(!providerSettings)throw Error("Provider settings unavailable");if(req.url.endsWith("/list"))result=providerSettings.inspect(identity);else {const body=await json(req),fresh=await authenticateRequest(req);if(fresh.subject!==identity.subject||fresh.role!=="admin")throw Error("Administrator required");result=providerSettings.select(fresh,body);}}
    else if(req.url.startsWith("/auth/admin/scanner/")){if(!scanner)throw Error("Scanner unavailable");if(req.url.endsWith("/status"))result=scanner.status(identity);else {await json(req);const fresh=await authenticateRequest(req);if(fresh.subject!==identity.subject||fresh.role!=="admin")throw Error("Administrator required");result=scanner.start(fresh);}}
    else if(req.url==="/auth/admin/sources/policy"||req.url.startsWith("/auth/admin/teams/")){
     if(!sourcePolicy)throw Error("Source policy unavailable");
     if(req.url.endsWith("/list"))result={teams:sourcePolicy.listTeams(identity)};
     else {const body=await json(req),fresh=await authenticateRequest(req);if(fresh.subject!==identity.subject||fresh.role!=="admin")throw Error("Administrator required");
      if(req.url.endsWith("/policy")){sourcePolicy.change(fresh,body);result=adminApi.listSources(fresh);}
      else if(req.url.endsWith("/save"))result={teams:sourcePolicy.saveTeam(fresh,body)};
      else if(req.url.endsWith("/membership"))result={teams:sourcePolicy.membership(fresh,body)};
      else return send(404,{error:"Not found"});
     }
    }
    else if(req.url==="/auth/admin/sources/list")result=adminApi.listSources(identity);
    else if(req.url==="/auth/admin/sources/register"){const body=await json(req),fresh=await authenticateRequest(req);if(fresh.subject!==identity.subject||fresh.role!=="admin")throw Error("Administrator required");result=adminApi.registerSource(fresh,body);}
    else if(req.url==="/auth/admin/sources/rename"){const body=await json(req),fresh=await authenticateRequest(req);if(fresh.subject!==identity.subject||fresh.role!=="admin")throw Error("Administrator required");result=adminApi.renameSource(fresh,body);}
    else if(req.url==="/auth/admin/sources/remove"){const body=await json(req),fresh=await authenticateRequest(req);if(fresh.subject!==identity.subject||fresh.role!=="admin")throw Error("Administrator required");result=adminApi.removeSource(fresh,body);}else return send(404,{error:"Not found"});
    const fresh=await authenticateRequest(req);
    if(fresh.subject!==identity.subject||fresh.role!=="admin")throw Error("Administrator required");
    return send(200,result);
   }
   if(req.url.startsWith("/auth/invitations/")){
    if(!invitations)throw Error("Invitations unavailable");const identity=await authenticateRequest(req);if(identity.role!=="admin")return send(403,{error:"Administrator required"});
    if(req.url.endsWith("/list"))return send(200,{invitations:invitations.list(identity),limits:invitations.limits});
    const body=await json(req);const fresh=await authenticateRequest(req);if(fresh.subject!==identity.subject||fresh.role!=="admin")throw Error("Administrator required");if(req.url.endsWith("/create")){const invitation=invitations.create(fresh,body);let delivery=null;if(notifications&&invitation.grantId){const eventId="invite/"+invitation.grantId;delivery=invitation.created?await notifications.deliver(eventId):{configured:notifications.configured,state:notifications.state(eventId)?.state||"not-queued"};}return send(200,{invitation,delivery});}
    if(req.url.endsWith("/revoke"))return send(200,{revoked:invitations.revoke(fresh,body.email)});if(req.url.endsWith("/limit"))return send(200,{invitation:invitations.updateLimit(fresh,body)});
   }
   if(req.url==="/auth/logout"){
    const outcome=await adapter.logout({sessionId:jar.get(sessionName),csrf:req.headers["x-ai-brain-csrf"],requestOrigin});
    return send(200,{status:"signed-out"},outcome.cookie);
   }
   return send(405,{error:"Method not allowed"});
  }catch(e){
   if(req.url==="/auth/verify"){const code=["not-verified","challenge-unavailable","unavailable"].includes(e?.publicCode)?e.publicCode:"not-verified";return send(code==="unavailable"?503:401,{error:"Authentication unavailable or access denied",code});}
   if(req.url==="/auth/access-request")return send(202,{status:"received"});
   if(req.url==="/auth/start"&&localOtp)return send(202,{status:"pending"},localOtp.decoyCookie());
   if(req.url==="/auth/start")return send(202,{status:"pending"},"__Host-ai-brain-otp="+randomBytes(32).toString("base64url")+"; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=600");
   if(req.url==="/auth/resend")return send(202,{status:"pending"});
   return send(e?.publicCode==="unavailable"?503:401,{error:e?.publicCode==="unavailable"?"Authentication service temporarily unavailable. Please retry.":"Authentication unavailable or access denied"});
  }
 }
 return {handle,authenticateRequest,resumeRequest};
}
module.exports={createAuthHttp};