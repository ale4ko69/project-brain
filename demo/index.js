"use strict";
const {normalizeConfigEnv}=require("./config-env");
const {DatabaseSync}=require("node:sqlite");
const fs=require("node:fs"),path=require("node:path"),http=require("node:http");
const {loadApprovedGitSource}=require("../shared/approved-git-source");
const {createKnowledge}=require("../runtime/knowledge");
const {createPrivateChroma}=require("../runtime/vector");
const {createBgeEmbedding}=require("../runtime/semantic");
const {createDemoChat}=require("./chat");
const {createDemoResearcher}=require("./researcher");const {createManualEnrichment}=require("./researcher-enrichment");
const {createDemoProfiles}=require("../runtime/profiles");const {createSourcePolicy}=require("./source-policy");const {createPinnedScanner}=require("./scanner");const {createProviderSettings}=require("./provider-settings");const {createDemoObservability}=require("./guest-observability");
const {createAuthAdapter}=require("./auth-adapter");
const {createDemoInvitations}=require("./invitations");
const {createAdminObservability}=require("./admin-observability");
const {createDemoHistory}=require("../runtime/history");
const {createNotificationOutbox}=require("./notifications");
const {createHandler:createRuntimeHandler}=require("../runtime/http-handler");
const {createHostedRetrievalAdmission}=require("./retrieval-admission");
const {resolveHostedAsset}=require("./browser-assets");
const {createHostedPageRenderer}=require("./browser-pages");
const {createHostedAdmissionRoutes}=require("./admission-http");
const {createHostedAdminRoutes}=require("./admin-http");
const slug="ai-agent-fabric";
// Hosted entrypoint owns the approved source and its admission policy. Neither
// can be overridden through generic handler options.
function createHandler(options){
 if(options?.localWorkspace!=null)throw Error("Hosted handler cannot use a local-only workspace");
 const admission=createHostedAdmissionRoutes({...options,sourceSlug:slug}),admin=createHostedAdminRoutes(options);
 const routeFor=url=>admission.matches(url)?admission:admin.matches(url)?admin:null;
 const hostedAdmissionRoutes=Object.freeze({matches:url=>Boolean(routeFor(url)),handle:context=>routeFor(context.req.url).handle(context),recover:context=>routeFor(context.req.url)?.recover(context)||false});
 return createRuntimeHandler({...options,profile:"hosted",sourceSlug:slug,retrievalAdmission:createHostedRetrievalAdmission(),hostedAssetResolver:resolveHostedAsset,hostedPageRenderer:createHostedPageRenderer(options),hostedAdmissionRoutes});
}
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
  history=createDemoHistory(historyDb,{sourceSlug:slug,legacySourceSlug:slug});profiles=createDemoProfiles(historyDb);
 }
 const handler=createHandler({token:env.DEMO_ACCESS_TOKEN,knowledge,chat,auth,invitations,adminApi,history,profiles,sourcePolicy,scanner,providerSettings,guestObservability,notifications,retrievalFallback:env.CHAT_AI_RETRIEVAL_FALLBACK==="true",originalLoginPreview:env.DEMO_ORIGINAL_LOGIN_PREVIEW==="true"});
 const server=http.createServer(handler);server.requestTimeout=15000;server.headersTimeout=10000;
 server.listen(c.port,"127.0.0.1",()=>console.log("Project Brain retrieval demo listening on VM loopback port 8080"));
}
if(require.main===module)main().catch(()=>{console.error("Demo startup/index failed; verify configuration and approved source. No legacy runtime started.");process.exitCode=1;});
module.exports={createHandler,config,runIndex};
