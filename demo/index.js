"use strict";
const {normalizeConfigEnv}=require("./config-env");
const {DatabaseSync}=require("node:sqlite");
const {createHash,timingSafeEqual}=require("node:crypto");
const fs=require("node:fs"),path=require("node:path"),http=require("node:http");
const {loadApprovedGitSource}=require("../shared/approved-git-source");
const {createKnowledge}=require("./knowledge");
const {createPrivateChroma}=require("./vector");
const {createBgeEmbedding}=require("./semantic");
const {createDemoChat}=require("./chat");
const {createDemoResearcher}=require("./researcher");const {createManualEnrichment}=require("./researcher-enrichment");
const {LOCAL_OWNER_METHOD}=require("../shared/local-owner-auth");
const {canonicalSourcePath}=require("../shared/source-access-policy");
const {createAuthHttp}=require("./auth-http");const {createDemoProfiles}=require("./profiles");const {createSourcePolicy}=require("./source-policy");const {createPinnedScanner}=require("./scanner");const {createProviderSettings}=require("./provider-settings");const {createDemoObservability}=require("./guest-observability");
const {createAuthAdapter}=require("./auth-adapter");
const {createDemoInvitations}=require("./invitations");
const {createAdminObservability}=require("./admin-observability");
const {createDemoHistory,safeText,containsCredential}=require("./history");
const {createNotificationOutbox}=require("./notifications");
const {createPublicInfo}=require("./public-info");
const shoelaceAssets=new Set(require("./shoelace-assets.json"));
const slug="ai-agent-fabric";
function config(env){
 env=normalizeConfigEnv(env);
 const root=env.DATA_DIR;
 if(!root||!path.isAbsolute(root))throw Error("Explicit DATA_DIR required");
 const actual=fs.realpathSync(root);
 if(!fs.statSync(actual).isDirectory()||path.basename(actual)!=="ai-brain-demo-runtime")throw Error("Use dedicated ai-brain-demo-runtime directory outside project");
 const repo=fs.realpathSync(path.resolve(__dirname,".."));
 if(actual===repo||actual.startsWith(repo+path.sep))throw Error("Demo data must be outside source tree");
 const mode=env.VECTOR_MODE||"lexical";if(!["lexical","bge"].includes(mode))throw Error("Explicit vector mode required");
 const vector=createPrivateChroma(env.CHROMA_INTERNAL_HTTP_URL||"",{embedding:mode==="bge"?createBgeEmbedding(env.EMBEDDING_INTERNAL_HTTP_URL||""):null});
 return {actual,vector,port:8080};
}
// Hosted demonstration is intentionally pinned to a single explicitly approved origin.
const demoSourceOrigin="https://github.com/ale4ko69/ai-agent-fabric.git";
async function runIndex(env,c,knowledge,allowed=()=>true){
 env=normalizeConfigEnv(env);
 if(!allowed())throw Error("Source disabled");const lock=path.join(c.actual,".pinned-scan.lock");const fd=fs.openSync(lock,"wx",0o600);try{
 const source=env.SOURCE_CHECKOUT_DIR,ref=env.SOURCE_PINNED_REF;
 if(!source||!path.isAbsolute(source))throw Error("Explicit approved source directory required");
 const dir=fs.realpathSync(source);
 const scan=await loadApprovedGitSource({approvedSource:true,slug,sourceRoot:path.dirname(dir),checkoutDir:dir,ref,expectedOrigin:demoSourceOrigin},{maxFiles:1000,maxBytes:128*1024,allowed});
 if(!allowed())throw Error("Source disabled");const result=await knowledge.index(scan.slug,scan.files,scan.ref);
 return {status:result.state,source:scan.slug,ref:scan.ref,indexedFiles:scan.files.length,skipped:scan.skipped};
 }finally{fs.closeSync(fd);fs.unlinkSync(lock);}
}
function digest(value){return createHash("sha256").update(String(value)).digest();}
function createHandler({token,knowledge,chat=null,auth=null,invitations=null,adminApi=null,history=null,profiles=null,sourcePolicy=null,scanner=null,providerSettings=null,guestObservability=null,notifications=null,retrievalFallback=false,originalLoginPreview=false,localWorkspace=null}){
 if(!auth&&(typeof token!=="string"||!/^[a-f0-9]{64}$/.test(token)))throw Error("Generate ephemeral 32-byte hex demo access token");
 if(localWorkspace!==null&&(auth?.method!==LOCAL_OWNER_METHOD||auth.otp&&localWorkspace.allowLocalOtp!==true||typeof localWorkspace.sourceSlug!=="string"||canonicalSourcePath(localWorkspace.sourceSlug+"/file")!==localWorkspace.sourceSlug||typeof localWorkspace.loginHtml!=="string"||typeof localWorkspace.setupHtml!=="string"||typeof auth.status!=="function"||typeof localWorkspace.renderChat!=="function"||!history||chat&&(chat.kind!=="local-grounded-chat"||chat.sourceSlug!==localWorkspace.sourceSlug||typeof chat.resultCurrent!=="function")||sourcePolicy||invitations||adminApi||scanner||providerSettings||guestObservability||notifications||originalLoginPreview||retrievalFallback||token))throw Error("Explicit local-only retrieval workspace required");
 const slug=localWorkspace?.sourceSlug||"ai-agent-fabric";
 const publicInfo=createPublicInfo();
 const authHttp=createAuthHttp({adapter:auth,invitations,adminApi,history,profiles,sourcePolicy,scanner,chatProvider:chat,providerSettings,guestObservability,notifications,capabilities:{retrievalAvailable:true,aiAnswerAvailable:Boolean(chat)}});
 const proof=auth?null:digest("Bearer "+token);const expiresAt=Date.now()+2*60*60*1000;let busy=false;
 const retrievalWindowMs=60000,retrievalSubjectLimit=10,retrievalProjectLimit=20;let retrievalWindowStart=0,retrievalTotal=0;const retrievalSubjects=new Map();
 function admitRetrieval(subject){const now=Date.now();if(now-retrievalWindowStart>=retrievalWindowMs||now<retrievalWindowStart){retrievalWindowStart=now;retrievalTotal=0;retrievalSubjects.clear();}const n=retrievalSubjects.get(subject)||0;if(n>=retrievalSubjectLimit||retrievalTotal>=retrievalProjectLimit)return false;retrievalSubjects.set(subject,n+1);retrievalTotal++;return true;}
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
  if(req.method==="GET"&&req.url==="/original-login"){
   if(auth||!originalLoginPreview)return send(404,{error:"Not found"});
   res.setHeader("Content-Security-Policy","default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; form-action 'none'");
   try{return send(200,publicInfo.renderShell(fs.readFileSync(path.join(__dirname,"ui-original-login.html"),"utf8")),"text/html");}catch{return send(503,{error:"Visual preview unavailable"});}
  }
  if(req.method==="GET"&&auth&&["/","/login","/preview","/admin","/dashboard","/researcher","/researcher-stats"].includes(req.url)){
   let identity=null;try{identity=(await authHttp.resumeRequest(req)).identity;}catch(e){if(e?.publicCode==="unavailable")return send(503,"Authentication service temporarily unavailable. Please reload this page to retry.","text/plain");}
   const redirect=location=>{res.writeHead(302,{Location:location,"Cache-Control":"no-store"});res.end();};
   if(req.url==="/preview"&&!identity)return redirect("/login");
   const adminPage=["/admin","/dashboard","/researcher","/researcher-stats"].includes(req.url);
   if(adminPage&&!identity)return redirect("/login");
   if(req.url==="/admin"&&identity.role!=="admin")return send(403,{error:"Administrator required"});if(adminPage&&identity.role==="demo"&&!guestObservability)return send(503,{error:"Demo view unavailable"});
   if(req.url==="/login"&&identity)return redirect("/");
   const pageMap={"/admin":"ui-admin.html","/dashboard":"ui-dashboard.html","/researcher":"ui-researcher.html","/researcher-stats":"ui-researcher-stats.html"};
   if(adminPage&&req.url!=="/admin"&&!adminApi)return send(503,{error:"Administration unavailable"});
   const guestPages={"/dashboard":"ui-demo-dashboard.html","/researcher":"ui-demo-researcher.html","/researcher-stats":"ui-demo-stats.html"};const file=(identity?.role==="demo"?guestPages[req.url]:null)||pageMap[req.url]||(identity?"ui-chat.html":"ui-login.html");
   res.setHeader("Content-Security-Policy","default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' data:; frame-ancestors 'none'; form-action 'none'");
   try{let html=localWorkspace&&!identity?localWorkspace.loginHtml:fs.readFileSync(path.join(__dirname,file),"utf8");if(localWorkspace&&identity)html=setupRequired?localWorkspace.setupHtml:localWorkspace.renderChat(html);return send(200,publicInfo.renderShell(html),"text/html");}
   catch{return send(503,{error:"Interface unavailable"});}
  }
  if(req.method==="GET"&&req.url.startsWith("/preview-assets/shoelace/")){
   const relative=req.url.slice("/preview-assets/shoelace/".length);
   if(!shoelaceAssets.has(relative))return send(404,{error:"Not found"});
   const type=relative.endsWith(".css")?"text/css":"application/javascript";
   try{return send(200,fs.readFileSync(path.join(__dirname,"../ui/assets/vendor/shoelace",relative),"utf8"),type);}catch{return send(404,{error:"Component unavailable"});}
  }
  if(req.method==="GET"){
   const previewFiles=new Map([
    ["/preview",["ui-preview.html","text/html"]],
    ["/preview-assets/shell.css",["ui-shell.css","text/css"]],
    ["/preview-assets/preview.css",["ui-preview.css","text/css"]],
    ["/preview-assets/preview.js",["ui-preview.js","application/javascript"]],
    ["/preview-assets/style.css",["../ui/assets/style.css","text/css"]],
    ["/preview-assets/app-header.css",["../ui/assets/app-header.css","text/css"]],["/preview-assets/researcher-settings.css",["../ui/assets/researcher-settings.css","text/css"]],["/preview-assets/gridjs.css",["../ui/assets/vendor/gridjs/mermaid.min.css","text/css"]],["/preview-assets/gridjs.js",["../ui/assets/vendor/gridjs/gridjs.umd.js","application/javascript"]],["/preview-assets/marked.js",["../ui/assets/vendor/marked.min.js","application/javascript"]],["/preview-assets/dompurify.js",["../ui/assets/vendor/dompurify.min.js","application/javascript"]],["/preview-assets/mermaid.js",["../ui/assets/vendor/mermaid.min.js","application/javascript"]],
    ["/preview-assets/auth.css",["ui-auth.css","text/css"]],
    ["/preview-assets/components.js",["ui-components.js","application/javascript"]],
    ["/preview-assets/login.js",["ui-login.js","application/javascript"]],
    ["/preview-assets/chat.js",["ui-chat.js","application/javascript"]],
    ["/preview-assets/admin.js",["ui-admin.js","application/javascript"]],
    ["/preview-assets/admin-observability.js",["ui-admin-observability.js","application/javascript"]],["/preview-assets/demo-observability.js",["ui-demo-observability.js","application/javascript"]],
    ["/preview-assets/project-brain.svg",["../ui/assets/project-brain.svg","image/svg+xml"]],
    ["/preview-assets/project-brain-favicon.svg",["../ui/assets/project-brain-favicon.svg","image/svg+xml"]],
    ["/preview-assets/project-brain-favicon.png",["../ui/assets/project-brain-favicon.png","image/png"]]
   ]);
   const asset=previewFiles.get(req.url);
   if(asset){
    res.setHeader("Content-Security-Policy","default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' data:; frame-ancestors 'none'; form-action 'none'");
    try{const content=fs.readFileSync(path.join(__dirname,asset[0]),asset[1]==="image/png"?undefined:"utf8");return send(200,asset[1]==="text/html"?publicInfo.renderShell(content):content,asset[1]);}
    catch{return send(404,{error:"Preview asset not installed"});}
   }
  }
  if(req.method==="GET"&&req.url==="/"){if(auth){res.writeHead(302,{Location:"/preview","Cache-Control":"no-store"});res.end();return;}return send(200,publicInfo.renderShell(HTML),"text/html");}
  let identity=null;
  if(auth){try{identity=await authHttp.authenticateRequest(req);}catch(e){return send(e?.publicCode==="unavailable"?503:401,{error:e?.publicCode==="unavailable"?"Authentication service temporarily unavailable. Please retry.":"Authentication required"});}}
  else if(Date.now()>=expiresAt||!timingSafeEqual(digest(req.headers.authorization||""),proof))return send(401,{error:"Authentication required"});
  if(req.method!=="POST"||!["/search","/source/read"].includes(req.url))return send(404,{error:"Not found"});const accessVersion=sourcePolicy?sourcePolicy.proof(identity,slug):null;if(sourcePolicy&&accessVersion==null)return send(403,{error:"Source access unavailable"});
  if(busy)return send(429,{error:"One search at a time"});
  if(req.headers["content-type"]!=="application/json")return send(415,{error:"JSON required"});
  busy=true;let accessFailure=0;const sendRetrievalLimit=()=>{if(!streaming)res.setHeader("Retry-After",String(Math.max(1,Math.ceil((retrievalWindowStart+retrievalWindowMs-Date.now())/1000))));return send(429,{error:"Knowledge retrieval request limit reached. Please retry in a minute."});};const sendAccessFailure=()=>send(accessFailure||403,{error:accessFailure===503?"Authentication service temporarily unavailable. The incomplete response was not saved. Please retry when available.":accessFailure===401?"Authentication required":"Source access unavailable"});
  try{
   let raw="";for await(const chunk of req){raw+=chunk;if(Buffer.byteLength(raw)>4096){req.destroy();return;}}
   let body;try{body=JSON.parse(raw);}catch{return send(400,{error:"Invalid JSON"});}
   if(req.url==="/source/read"){
    if(!body||typeof body.path!=="string"||typeof body.ref!=="string")return send(400,{error:"Invalid indexed file request"});
    try{if(sourcePolicy&&sourcePolicy.proof(identity,slug)!==accessVersion)return send(403,{error:"Source access unavailable"});const result=knowledge.readIndexedFile(slug,body.path,body.ref);if(auth){let fresh;try{fresh=await authHttp.authenticateRequest(req);}catch(e){return send(e?.publicCode==="unavailable"?503:401,{error:e?.publicCode==="unavailable"?"Authentication service temporarily unavailable. Please retry.":"Authentication required"});}if(fresh.subject!==identity.subject||fresh.role!==identity.role)return send(401,{error:"Authentication required"});if(sourcePolicy&&sourcePolicy.proof(fresh,slug)!==accessVersion)return send(403,{error:"Source access unavailable"});}const state=knowledge.checkpoint.get(slug);if(state?.state!=="ready"||state.ref!==body.ref)return send(404,{error:"Indexed source unavailable"});return send(200,result);}catch{return send(404,{error:"Indexed source unavailable"});}
   }
   const q=body?.question;
   if(typeof q!=="string"||!q.trim()||q.length>1000)return send(400,{error:"Invalid question"});
   if(containsCredential(q))return send(400,{error:"Remove credentials or verification codes before submitting a question."});
   const authorized=async()=>{if(accessFailure)return false;if(!auth){if(Date.now()<expiresAt&&timingSafeEqual(digest(req.headers.authorization||""),proof))return true;accessFailure=401;return false;}try{const fresh=await authHttp.authenticateRequest(req);if(fresh.subject!==identity.subject||fresh.role!==identity.role){accessFailure=401;return false;}if(fresh.dailyLimit!==identity.dailyLimit||sourcePolicy&&sourcePolicy.proof(fresh,slug)!==accessVersion){accessFailure=403;return false;}return true;}catch(e){accessFailure=e?.publicCode==="unavailable"?503:401;return false;}};
   const controller=new AbortController();if(typeof res.once==="function")res.once("close",()=>controller.abort());if(res.destroyed)controller.abort();
   const selected=body?.mode||"retrieval";if(!["retrieval","ai"].includes(selected))return send(400,{error:"Invalid answer mode"});const aiUnavailable=selected==="ai"&&(!chat||chat.capability&&identity&&!chat.capability(identity).available);if(aiUnavailable&&!(retrievalFallback||chat?.capability&&identity&&chat.capability(identity).retrievalFallback===true))return send(503,{error:"AI answer mode is not configured for this account"});
   if(!await authorized())return sendAccessFailure();if(auth&&history){
    try{
     const existing=history.completed(identity,body.chatId,body.requestId);
     if(existing){if(existing.question!==safeText(q,1000)||existing.mode!==selected)return send(409,{error:"Request identifier conflict"});return send(200,existing.result);}
     history.ensureCapacity(identity,body.chatId);
    }catch{return send(404,{error:"Chat unavailable"});}
   }
   const requestSignal=AbortSignal.any([controller.signal,AbortSignal.timeout(selected==="ai"?(localWorkspace?140000:75000):20000)]);const retrievalPermit=()=>localWorkspace?true:admitRetrieval(identity?.subject||"operator");if(requestSignal.aborted)return send(503,{error:"Request cancelled or timed out."});
   if((selected==="retrieval"||aiUnavailable)&&!retrievalPermit())return sendRetrievalLimit();
   const result=selected==="ai"&&!aiUnavailable?await chat.answer(q,{authorized,signal:requestSignal,admitRetrieval:retrievalPermit,identity,responseDetailLevel:identity&&profiles?profiles.get(identity).response_detail_level:"standard",context:auth&&history&&history.context?history.context(identity,body.chatId,knowledge.checkpoint?.get(slug)?.ref):[],personalInstructions:identity&&profiles?.getInstructions?profiles.getInstructions(identity):"",onSection:!localWorkspace&&req.headers.accept==="application/x-ndjson"&&typeof res.write==="function"?async(section)=>{if(!await authorized()||requestSignal.aborted||res.destroyed)throw Error("Stream access revoked");if(!streaming){res.writeHead(200,{"Content-Type":"application/x-ndjson; charset=utf-8","X-Accel-Buffering":"no","Cache-Control":"no-store, no-transform"});streaming=true;}res.write(JSON.stringify({type:"section",text:safeText(section.text,6000),citations:section.citations})+"\n");}:null}):await knowledge.search(slug,q,{authorized,signal:AbortSignal.any([requestSignal,AbortSignal.timeout(15000)])});if(aiUnavailable&&["retrieval-only","no-evidence"].includes(result.status))result.fallbackReason="ai-unavailable";
   if(requestSignal.aborted)return send(503,{error:"Request cancelled or timed out."});if(!await authorized())return sendAccessFailure();if(requestSignal.aborted)return send(503,{error:"Request cancelled or timed out."});
   if(localWorkspace&&selected==="ai"&&!chat.resultCurrent(result,identity))return send(503,{error:"Chat configuration or source changed; answer withheld."});
   if(auth&&history&&result.status!=="unavailable"){try{return send(200,history.append(identity,body.chatId,body.requestId,q,selected,result));}catch{return send(409,{error:"Conversation update failed; result not saved"});}}
   return send(result.status==="unavailable"?503:200,result);
  }catch(error){if(accessFailure)return sendAccessFailure();if(error?.code==="CREDENTIAL_INPUT")return send(400,{error:"Remove credentials or verification codes before submitting a question."});if(error?.code==="RETRIEVAL_LIMIT")return sendRetrievalLimit();if(error?.code==="QUOTA_EXCEEDED")return send(429,{error:"Configured daily AI limit reached"});if(error?.code==="UNAUTHORIZED")return send(401,{error:"Authentication required"});return send(503,{error:chat?"Configured AI or approved source unavailable; no fallback attempted":"Knowledge source unavailable"});}
  finally{busy=false;}
 };
}
const HTML='<!doctype html><html lang="en"><meta charset="utf-8"><title>Project Brain</title><link rel="icon" href="/preview-assets/project-brain-favicon.svg" type="image/svg+xml"><style>body{font:16px system-ui;max-width:850px;margin:40px auto;padding:0 20px}input{padding:8px;margin:5px;width:70%}pre{white-space:pre-wrap;background:#eee;padding:12px}</style><h1>Project Brain</h1><div class="db-release-version" id="deployedVersion" hidden aria-label="Deployed version"></div><p>Single approved source; retrieval-only unless an administrator explicitly configures AI Chat. Answers include source citations.</p><label>Temporary access token <input id="token" type="password" autocomplete="off"></label><br><label>Search question <input id="question" maxlength="1000"></label><button id="go">Search</button><pre id="out"></pre><script>document.getElementById("go").onclick=async()=>{const out=document.getElementById("out");out.textContent="SearchingÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬Ãƒâ€šÃ‚Â¦";try{const response=await fetch("/search",{method:"POST",headers:{"Content-Type":"application/json","Authorization":"Bearer "+document.getElementById("token").value},body:JSON.stringify({question:document.getElementById("question").value})});out.textContent=JSON.stringify(await response.json(),null,2);}catch{out.textContent="Unavailable";}};</script></html>';
async function main(){
 const command=process.argv[2],env=normalizeConfigEnv(process.env);
 if(!["index","serve","research","enrich"].includes(command))throw Error("Use index, serve, research or explicit enrichment on the authorized VM");

 const c=config(env),filename=path.join(c.actual,"demo-knowledge.sqlite");
 if(command!=="index"&&!fs.existsSync(filename))throw Error("Demo index not created");
 const db=new DatabaseSync(filename);db.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;");
 const knowledge=createKnowledge(db,{vectorAdapter:c.vector});
 const sourceActive=()=>!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='demo_source_acl'").get()||db.prepare("SELECT state FROM demo_source_acl WHERE slug=?").get(slug)?.state==="active";
 if(command==="index"){try{console.log(JSON.stringify(await runIndex(env,c,knowledge,sourceActive)));}finally{db.close();}return;}
 if(command==="enrich"){
  try{if(env.DEMO_RESEARCHER_ENRICHMENT_ACK!=="public-fabric-manual-delta")throw Error("Manual enrichment not approved");const count=Number(process.argv[3]||1),researcher=createDemoResearcher({db,knowledge,env});const permitted=()=>sourceActive()&&db.prepare("SELECT scope FROM demo_source_acl WHERE slug=?").get(slug)?.scope==="public-demo";const enrichment=createManualEnrichment(db,{knowledge,researcher});console.log(JSON.stringify(await enrichment.enrich({approved:true,count,sourceAllowed:permitted})));}finally{db.close();}return;
 }
 if(command==="research"){
  try {const researcher=createDemoResearcher({db,knowledge,env});if(!researcher)throw Error("Researcher not configured");
   const report=await researcher.analyze(process.argv.slice(3).join(" "),{operatorApproved:true,sourceAllowed:sourceActive});
   const output=path.join(c.actual,"research-"+Date.now()+"-"+require("node:crypto").randomUUID()+".json");
   fs.writeFileSync(output,JSON.stringify(report,null,2),{mode:0o600,flag:"wx"});console.log(JSON.stringify({status:report.status,role:report.role,artifact:path.basename(output)}));
  }finally{db.close();}return;
 }
 let invitations=null,notifications=null;const providerSettings=createProviderSettings(db,{env,getAdminSubject:()=>invitations?.getAdminSubject()});const chat=createDemoChat({db,knowledge,env,providerSettings});
 if(env.AUTH_CENTER_ENABLED==="true"){
  notifications=createNotificationOutbox(db,{env,getAdminSubject:()=>invitations?.getAdminSubject()});
  invitations=createDemoInvitations(db,{onGrant:notifications.enqueueInvitation,defaultDailyLimit:Number(env.DEMO_GUEST_DEFAULT_DAILY_REQUESTS||30),maxDailyLimit:Number(env.DEMO_GUEST_MAX_DAILY_REQUESTS||100)});
 }
 const auth=createAuthAdapter({env,lookupInvitation:invitations?.lookupInvitation,bindIdentity:invitations?.bindIdentity,getAdminSubject:invitations?.getAdminSubject,diagnostic:event=>console.log(JSON.stringify(event))});
 const sourcePolicy=auth?createSourcePolicy(db,{getAdminSubject:invitations.getAdminSubject}):null;const scanner=auth?createPinnedScanner(db,{sourcePolicy,getAdminSubject:invitations.getAdminSubject,configured:env.SCANNER_UI_ENABLED==="true"&&Boolean(env.SOURCE_CHECKOUT_DIR),ref:env.SOURCE_PINNED_REF,run:({allowed})=>runIndex(env,c,knowledge,allowed)}):null;const adminApi=auth?createAdminObservability({db,vector:c.vector,getAdminSubject:invitations.getAdminSubject,sourcePolicy,scanner,providerSettings,env,readDbBytes:()=>fs.statSync(filename).size}):null;
 const guestObservability=auth?createDemoObservability({db,sourcePolicy,vector:c.vector}):null;let history=null,profiles=null;
 if(auth){
  const historyFile=path.join(c.actual,"demo-chat.sqlite");
  if(!fs.existsSync(historyFile)){const fd=fs.openSync(historyFile,"wx",0o600);fs.closeSync(fd);}
  const info=fs.lstatSync(historyFile);if(!info.isFile()||info.isSymbolicLink())throw Error("Dedicated private chat database required");
  if(process.platform!=="win32"&&(info.mode&0o077)!==0)throw Error("Chat database permissions must be owner-only");
  const historyDb=new DatabaseSync(historyFile);historyDb.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;");
  history=createDemoHistory(historyDb);profiles=createDemoProfiles(historyDb);
 }
 const handler=createHandler({token:env.DEMO_ACCESS_TOKEN,knowledge,chat,auth,invitations,adminApi,history,profiles,sourcePolicy,scanner,providerSettings,guestObservability,notifications,retrievalFallback:env.CHAT_AI_RETRIEVAL_FALLBACK==="true",originalLoginPreview:env.DEMO_ORIGINAL_LOGIN_PREVIEW==="true"});
 const server=http.createServer(handler);server.requestTimeout=15000;server.headersTimeout=10000;
 server.listen(c.port,"127.0.0.1",()=>console.log("Project Brain retrieval demo listening on VM loopback port 8080"));
}
if(require.main===module)main().catch(()=>{console.error("Demo startup/index failed; verify configuration and approved source. No legacy runtime started.");process.exitCode=1;});
module.exports={createHandler,config,runIndex};
