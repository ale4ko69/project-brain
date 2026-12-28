"use strict";
// The profile-independent HTTP handler is intentionally separate from hosted
// startup, admission configuration, database paths and service orchestration.
const fs=require("node:fs"),path=require("node:path");
const {createHash,timingSafeEqual}=require("node:crypto");
const {LOCAL_OWNER_METHOD}=require("../shared/local-owner-auth");
const {canonicalSourcePath}=require("../shared/source-access-policy");
const {createAuthHttp}=require("./auth-http");
const {safeText,containsCredential}=require("./history");
const {createPublicInfo}=require("./public-info");
// Shared browser assets resolve only by the fixed project-rooted route map
// and pinned Shoelace list; standalone needs no historical demo directory.
const assetRoot=path.resolve(__dirname,"..");
const shoelaceAssets=new Set(require("./shoelace-assets.json"));
function digest(value){return createHash("sha256").update(String(value)).digest();}
function createHandler({profile,sourceSlug,retrievalAdmission,token,knowledge,chat=null,auth=null,invitations=null,adminApi=null,history=null,profiles=null,sourcePolicy=null,scanner=null,providerSettings=null,guestObservability=null,notifications=null,retrievalFallback=false,originalLoginPreview=false,localWorkspace=null,hostedAssetResolver=null,hostedPageRenderer=null,hostedAdmissionRoutes=null,hostedSourceGuard=null,hostedGate=null}){
 if(!["local","hosted"].includes(profile)||typeof sourceSlug!=="string"||canonicalSourcePath(sourceSlug+"/file")!==sourceSlug)throw Error("Explicit runtime profile and approved source required");
 if(profile==="local"&&(!localWorkspace||retrievalAdmission!==null)||profile==="hosted"&&(localWorkspace!==null||!retrievalAdmission||typeof retrievalAdmission.admit!=="function"||typeof retrievalAdmission.retryAfterSeconds!=="function"))throw Error("Explicit profile-specific admission required; local-only workspace cannot use hosted admission");
 if(profile==="local"&&hostedAssetResolver!==null||profile==="hosted"&&typeof hostedAssetResolver!=="function")throw Error("Explicit profile-specific asset resolver required");
 if(profile==="local"&&hostedPageRenderer!==null||profile==="hosted"&&typeof hostedPageRenderer!=="function")throw Error("Explicit profile-specific page renderer required");
 if(profile==="local"&&hostedAdmissionRoutes!==null||profile==="hosted"&&hostedAdmissionRoutes===null)throw Error("Explicit profile-specific auth route adapter required");
 if(!auth&&(typeof token!=="string"||!/^[a-f0-9]{64}$/.test(token)))throw Error("Generate ephemeral 32-byte hex access token");
 if(localWorkspace!==null&&(auth?.method!==LOCAL_OWNER_METHOD||auth.otp&&localWorkspace.allowLocalOtp!==true||localWorkspace.sourceSlug!==sourceSlug||typeof localWorkspace.loginHtml!=="string"||typeof localWorkspace.setupHtml!=="string"||typeof auth.status!=="function"||typeof localWorkspace.renderChat!=="function"||!history||chat&&(chat.kind!=="local-grounded-chat"||chat.sourceSlug!==localWorkspace.sourceSlug||typeof chat.resultCurrent!=="function")||sourcePolicy||invitations||adminApi||scanner||providerSettings||guestObservability||notifications||originalLoginPreview||retrievalFallback||token))throw Error("Explicit local-only retrieval workspace required");
 if(profile==="local"&&(hostedSourceGuard!==null||hostedGate!==null)||hostedGate!==null&&typeof hostedGate.tryAcquire!=="function")throw Error("Explicit hosted source selection gate required");
 const slug=sourceSlug;
 const publicInfo=createPublicInfo(profile==="local"?"production":"demo");
 const authHttp=createAuthHttp({adapter:auth,history,profiles,sourcePolicy,sourceSlug:slug,chatProvider:chat,hostedAdmissionRoutes,hostedSourceGuard,capabilities:{retrievalAvailable:true,aiAnswerAvailable:Boolean(chat)}});
 const proof=auth?null:digest("Bearer "+token);const expiresAt=Date.now()+2*60*60*1000;let busy=false;
 return async(req,res)=>{
  res.setHeader("Cache-Control","no-store");res.setHeader("X-Content-Type-Options","nosniff");res.setHeader("Referrer-Policy","no-referrer");
  res.setHeader("Content-Security-Policy","default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'");
  let streaming=false;const send=(status,body,type="application/json")=>{if(res.destroyed)return;if(streaming){if(!res.destroyed)res.end(JSON.stringify({type:status>=400?"error":"final",status,result:body})+"\n");return;}res.writeHead(status,{"Content-Type":type+"; charset=utf-8"});res.end(type==="application/json"?JSON.stringify(body):body);};
  let setupRequired=false;
  if(localWorkspace){try{auth.checkRequest(req);}catch{return send(403,{error:"Local access required"});}
   try{setupRequired=auth.status().passwordSetupRequired===true;}catch{return send(503,{error:"Local owner unavailable"});}
   if(setupRequired&&req.method==="POST"&&(req.url==="/search"||req.url==="/source/read"||/^\/auth\/(?:chats|profile|provider)\//.test(req.url))){
    try{await authHttp.authenticateRequest(req);}catch{return send(401,{error:"Authentication required"});}
    return send(403,{error:"Set your local owner password before using the workspace"});
   }
   if(["/admin","/dashboard","/researcher","/researcher-stats","/original-login"].includes(req.url))return send(404,{error:"Not found"});
  }
  const publicPage=req.method==="GET"?publicInfo.route(req.url):null;
  if(publicPage){
   res.setHeader("Content-Security-Policy","default-src 'none'; style-src 'self'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
   return send(publicPage.status,publicPage.body,publicPage.type);
  }
  if(await authHttp.handle(req,res))return;
  if(hostedPageRenderer&&await hostedPageRenderer({req,res,send,publicInfo,authHttp}))return;
  if(req.method==="GET"&&localWorkspace&&["/","/login","/preview"].includes(req.url)){
   let identity=null;try{identity=(await authHttp.resumeRequest(req)).identity;}catch(e){if(e?.publicCode==="unavailable")return send(503,"Authentication service temporarily unavailable. Please reload this page to retry.","text/plain");}
   const redirect=location=>{res.writeHead(302,{Location:location,"Cache-Control":"no-store"});res.end();};
   if(req.url==="/preview"&&!identity)return redirect("/login");
   if(req.url==="/login"&&identity)return redirect("/");
   res.setHeader("Content-Security-Policy","default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' data:; frame-ancestors 'none'; form-action 'none'");
   try{let html=identity?fs.readFileSync(path.join(assetRoot,"ui/ui-chat.html"),"utf8"):localWorkspace.loginHtml;if(identity)html=setupRequired?localWorkspace.setupHtml:localWorkspace.renderChat(html);return send(200,publicInfo.renderShell(html,identity&&!setupRequired?{kind:identity.role==="admin"&&identity.email===null&&identity.identityProvider==="local-owner"?"local-owner":"local-otp",route:req.url}:null),"text/html");}
   catch{return send(503,{error:"Interface unavailable"});}
  }
  if(req.method==="GET"&&req.url.startsWith("/preview-assets/shoelace/")){
   const relative=req.url.slice("/preview-assets/shoelace/".length);
   if(!shoelaceAssets.has(relative))return send(404,{error:"Not found"});
   const type=relative.endsWith(".css")?"text/css":"application/javascript";
   try{return send(200,fs.readFileSync(path.join(assetRoot,"ui/assets/vendor/shoelace",relative),"utf8"),type);}catch{return send(404,{error:"Component unavailable"});}
  }
  if(req.method==="GET"){
   const previewFiles=new Map([
    ["/preview-assets/shell.css",["ui/assets/ui-shell.css","text/css"]],
    ["/preview-assets/preview.css",["ui/assets/ui-preview.css","text/css"]],
    ["/preview-assets/style.css",["ui/assets/style.css","text/css"]],
    ["/preview-assets/app-header.css",["ui/assets/app-header.css","text/css"]],["/preview-assets/researcher-settings.css",["ui/assets/researcher-settings.css","text/css"]],["/preview-assets/gridjs.css",["ui/assets/vendor/gridjs/mermaid.min.css","text/css"]],["/preview-assets/gridjs.js",["ui/assets/vendor/gridjs/gridjs.umd.js","application/javascript"]],["/preview-assets/marked.js",["ui/assets/vendor/marked.min.js","application/javascript"]],["/preview-assets/dompurify.js",["ui/assets/vendor/dompurify.min.js","application/javascript"]],["/preview-assets/mermaid.js",["ui/assets/vendor/mermaid.min.js","application/javascript"]],
    ["/preview-assets/auth.css",["ui/assets/ui-auth.css","text/css"]],
    ["/preview-assets/components.js",["ui/assets/ui-components.js","application/javascript"]],
    ["/preview-assets/group-chat.js",["ui/assets/ui-group-chat.js","application/javascript"]],
    ["/preview-assets/chat.js",["ui/assets/ui-chat.js","application/javascript"]],
    ["/preview-assets/navigation.js",["ui/assets/ui-navigation.js","application/javascript"]],
    ["/preview-assets/project-brain.svg",["ui/assets/project-brain.svg","image/svg+xml"]],
    ["/preview-assets/project-brain-favicon.svg",["ui/assets/project-brain-favicon.svg","image/svg+xml"]],
    ["/preview-assets/project-brain-favicon.png",["ui/assets/project-brain-favicon.png","image/png"]]
   ]);
   const shared=previewFiles.get(req.url);
   const asset=shared?{type:shared[1],read:()=>fs.readFileSync(path.join(assetRoot,shared[0]),shared[1]==="image/png"?undefined:"utf8")}:hostedAssetResolver?.(req.url);
   if(asset){
    res.setHeader("Content-Security-Policy","default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' data:; frame-ancestors 'none'; form-action 'none'");
    try{const content=asset.read();return send(200,asset.type==="text/html"?publicInfo.renderShell(content):content,asset.type);}
    catch{return send(404,{error:"Preview asset not installed"});}
   }
  }
  let identity=null;
  if(auth){try{identity=await authHttp.authenticateRequest(req);}catch(e){return send(e?.publicCode==="unavailable"?503:e?.publicCode==="source-unavailable"?403:401,{error:e?.publicCode==="unavailable"?"Authentication service temporarily unavailable. Please retry.":e?.publicCode==="source-unavailable"?"Source access unavailable":"Authentication required"});}}
  else if(Date.now()>=expiresAt||!timingSafeEqual(digest(req.headers.authorization||""),proof))return send(401,{error:"Authentication required"});
  if(req.method!=="POST"||!["/search","/source/read"].includes(req.url))return send(404,{error:"Not found"});const accessVersion=sourcePolicy?sourcePolicy.proof(identity,slug):null;if(sourcePolicy&&accessVersion==null)return send(403,{error:"Source access unavailable"});
  if(busy)return send(429,{error:"One search at a time"});
  if(req.headers["content-type"]!=="application/json")return send(415,{error:"JSON required"});
  // One shared local gate also covers explicitly selected source Chat.
  // Hosted admission and introspection behavior are unchanged.
  const gate=localWorkspace?.chatGate||hostedGate,releaseGate=gate?gate.tryAcquire():null;
  if(gate&&!releaseGate)return send(429,{error:"One search at a time"});
  busy=true;let accessFailure=0;const sendRetrievalLimit=()=>{if(!streaming)res.setHeader("Retry-After",String(retrievalAdmission?.retryAfterSeconds()??1));return send(429,{error:"Knowledge retrieval request limit reached. Please retry in a minute."});};const sendAccessFailure=()=>send(accessFailure||403,{error:accessFailure===503?"Authentication service temporarily unavailable. The incomplete response was not saved. Please retry when available.":accessFailure===401?"Authentication required":"Source access unavailable"});
  try{
   let raw="";for await(const chunk of req){raw+=chunk;if(Buffer.byteLength(raw)>4096){req.destroy();return;}}
   let body;try{body=JSON.parse(raw);}catch{return send(400,{error:"Invalid JSON"});}
   if(req.url==="/source/read"){
    if(!body||typeof body.path!=="string"||typeof body.ref!=="string")return send(400,{error:"Invalid indexed file request"});
    try{if(sourcePolicy&&sourcePolicy.proof(identity,slug)!==accessVersion)return send(403,{error:"Source access unavailable"});const result=knowledge.readIndexedFile(slug,body.path,body.ref);if(auth){let fresh;try{fresh=await authHttp.authenticateRequest(req);}catch(e){return send(e?.publicCode==="unavailable"?503:e?.publicCode==="source-unavailable"?403:401,{error:e?.publicCode==="unavailable"?"Authentication service temporarily unavailable. Please retry.":e?.publicCode==="source-unavailable"?"Source access unavailable":"Authentication required"});}if(fresh.subject!==identity.subject||fresh.role!==identity.role)return send(401,{error:"Authentication required"});if(sourcePolicy&&sourcePolicy.proof(fresh,slug)!==accessVersion)return send(403,{error:"Source access unavailable"});}const state=knowledge.checkpoint.get(slug);if(state?.state!=="ready"||state.ref!==body.ref)return send(404,{error:"Indexed source unavailable"});return send(200,result);}catch{return send(404,{error:"Indexed source unavailable"});}
   }
   const q=body?.question;
   if(typeof q!=="string"||!q.trim()||q.length>1000)return send(400,{error:"Invalid question"});
   if(containsCredential(q))return send(400,{error:"Remove credentials or verification codes before submitting a question."});
   const authorized=async()=>{if(accessFailure)return false;if(!auth){if(Date.now()<expiresAt&&timingSafeEqual(digest(req.headers.authorization||""),proof))return true;accessFailure=401;return false;}try{const fresh=await authHttp.authenticateRequest(req);if(fresh.subject!==identity.subject||fresh.role!==identity.role){accessFailure=401;return false;}if(fresh.dailyLimit!==identity.dailyLimit||sourcePolicy&&sourcePolicy.proof(fresh,slug)!==accessVersion){accessFailure=403;return false;}return true;}catch(e){accessFailure=e?.publicCode==="unavailable"?503:e?.publicCode==="source-unavailable"?403:401;return false;}};
   const controller=new AbortController();if(typeof res.once==="function")res.once("close",()=>controller.abort());if(res.destroyed)controller.abort();
   const selected=body?.mode||"retrieval";if(!["retrieval","ai"].includes(selected))return send(400,{error:"Invalid answer mode"});const aiUnavailable=selected==="ai"&&(!chat||chat.capability&&identity&&!chat.capability(identity).available);if(aiUnavailable&&!(retrievalFallback||chat?.capability&&identity&&chat.capability(identity).retrievalFallback===true))return send(503,{error:"AI answer mode is not configured for this account"});
   if(!await authorized())return sendAccessFailure();if(auth&&history){
    try{
     const existing=history.completed(identity,body.chatId,body.requestId);
     if(existing){if(existing.question!==safeText(q,1000)||existing.mode!==selected)return send(409,{error:"Request identifier conflict"});return send(200,existing.result);}
     history.ensureCapacity(identity,body.chatId);
    }catch{return send(404,{error:"Chat unavailable"});}
   }
   const requestSignal=AbortSignal.any([controller.signal,AbortSignal.timeout(selected==="ai"?(localWorkspace?140000:75000):20000)]);const retrievalPermit=()=>profile==="local"?true:retrievalAdmission.admit(identity?.subject||"operator");if(requestSignal.aborted)return send(503,{error:"Request cancelled or timed out."});
   if((selected==="retrieval"||aiUnavailable)&&!retrievalPermit())return sendRetrievalLimit();
   const localProgress=Boolean(localWorkspace&&selected==="ai"&&!aiUnavailable&&req.headers.accept==="application/x-ndjson"&&typeof res.write==="function");
   const writeLocalEvent=async event=>{
    if(requestSignal.aborted||res.destroyed||!await authorized()||requestSignal.aborted||res.destroyed)throw Error("Stream access revoked");
    if(!streaming){res.writeHead(200,{"Content-Type":"application/x-ndjson; charset=utf-8","X-Accel-Buffering":"no","Cache-Control":"no-store, no-transform"});streaming=true;}
    if(res.write(JSON.stringify(event)+"\n")===false)await new Promise((resolve,reject)=>{
     const cleanup=()=>{res.off("drain",drain);res.off("close",abort);requestSignal.removeEventListener("abort",abort);};
     const drain=()=>{cleanup();resolve();},abort=()=>{cleanup();reject(Error("Stream closed"));};
     res.once("drain",drain);res.once("close",abort);requestSignal.addEventListener("abort",abort,{once:true});if(requestSignal.aborted||res.destroyed)abort();
    });
   };
   const result=selected==="ai"&&!aiUnavailable?await chat.answer(q,{authorized,signal:requestSignal,admitRetrieval:retrievalPermit,identity,responseDetailLevel:identity&&profiles?profiles.get(identity).response_detail_level:"standard",context:auth&&history&&history.context?history.context(identity,body.chatId,knowledge.checkpoint?.get(slug)?.ref):[],personalInstructions:identity&&profiles?.getInstructions?profiles.getInstructions(identity):"",onStage:localProgress?stage=>writeLocalEvent({type:"stage",stage}):null,onSection:localProgress?section=>writeLocalEvent({type:"section",text:safeText(section.text,6000),citations:section.citations}):!localWorkspace&&req.headers.accept==="application/x-ndjson"&&typeof res.write==="function"?async(section)=>{if(!await authorized()||requestSignal.aborted||res.destroyed)throw Error("Stream access revoked");if(!streaming){res.writeHead(200,{"Content-Type":"application/x-ndjson; charset=utf-8","X-Accel-Buffering":"no","Cache-Control":"no-store, no-transform"});streaming=true;}res.write(JSON.stringify({type:"section",text:safeText(section.text,6000),citations:section.citations})+"\n");}:null}):await knowledge.search(slug,q,{authorized,signal:AbortSignal.any([requestSignal,AbortSignal.timeout(15000)])});if(aiUnavailable&&["retrieval-only","no-evidence"].includes(result.status))result.fallbackReason="ai-unavailable";
   if(requestSignal.aborted)return send(503,{error:"Request cancelled or timed out."});if(!await authorized())return sendAccessFailure();if(requestSignal.aborted)return send(503,{error:"Request cancelled or timed out."});
   if(localWorkspace&&selected==="ai"&&!chat.resultCurrent(result,identity))return send(503,{error:"Chat configuration or source changed; answer withheld."});
   if(localProgress&&result.status!=="unavailable"){await writeLocalEvent({type:"stage",stage:"saving"});if(!await authorized())return sendAccessFailure();if(requestSignal.aborted||!chat.resultCurrent(result,identity))return send(503,{error:"Chat configuration or source changed; answer withheld."});}
   if(auth&&history&&result.status!=="unavailable"){try{return send(200,history.append(identity,body.chatId,body.requestId,q,selected,result));}catch{return send(409,{error:"Conversation update failed; result not saved"});}}
   return send(result.status==="unavailable"?503:200,result);
  }catch(error){if(accessFailure)return sendAccessFailure();if(error?.code==="CREDENTIAL_INPUT")return send(400,{error:"Remove credentials or verification codes before submitting a question."});if(error?.code==="RETRIEVAL_LIMIT")return sendRetrievalLimit();if(error?.code==="QUOTA_EXCEEDED")return send(429,{error:"Configured daily AI limit reached"});if(error?.code==="UNAUTHORIZED")return send(401,{error:"Authentication required"});return send(503,{error:chat?"Configured AI or approved source unavailable; no fallback attempted":"Knowledge source unavailable"});}
  finally{busy=false;releaseGate?.();}
 };
}
module.exports={createHandler};
