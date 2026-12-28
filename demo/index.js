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
const {createDemoProfiles}=require("../runtime/profiles");const {createSourcePolicy}=require("./source-policy");const {createPinnedScanner}=require("./scanner");const {createFixedVerifiers,createHostedFixedWorker,tryPinnedScanLock}=require("./fixed-index-worker");const {createProviderSettings}=require("./provider-settings");const {createDemoObservability}=require("./guest-observability");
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
const {createHostedCatalog,selection,selectedRoute,BRAIN}=require("./source-catalog");
const {loadSecondaryRuntime}=require("./secondary-runtime");

// Hosted entrypoint owns the approved source and its admission policy. Neither
// can be overridden through generic handler options.
function createHandler(options){
 if(options?.localWorkspace!=null)throw Error("Hosted handler cannot use a local-only workspace");
 const admission=createHostedAdmissionRoutes({...options,sourceSlug:slug}),admin=createHostedAdminRoutes(options);
 const catalog=options.secondary?createHostedCatalog(options):null;
 const retrievalAdmission=options.retrievalAdmission??createHostedRetrievalAdmission();
 const groups=options.hostedGroupEnabled===true&&catalog&&options.hostedGroupHistoryDb?require("./group-chat").createHostedGroupRoutes({catalog,knowledge:options.knowledge,historyDb:options.hostedGroupHistoryDb,retrievalAdmission,admitted:options.sourcePolicy.admitted,fabricIndexMode:options.hostedGroupFabricIndexMode}):null;
 const availableRoute={async handle({req,send,json,authenticateRequest}){
  const identity=await authenticateRequest(req),body=await json(req);if(!body||Object.keys(body).length)return send(400,{error:"Invalid request"});
  const fresh=await authenticateRequest(req);if(fresh.subject!==identity.subject||fresh.role!==identity.role)return send(403,{error:"Source access unavailable"});
  const sources=await catalog.available(fresh),last=await authenticateRequest(req);if(last.subject!==fresh.subject||last.role!==fresh.role)return send(403,{error:"Source access unavailable"});return send(200,{sources:sources.filter(s=>catalog.permitted(last,s.slug,s.ref)).map(s=>({...s,...(options.fixedIndexWorker?{scheduler:options.fixedIndexWorker.status(s.slug,s.ref)}:{})}))});
 },recover:()=>false};
 const researchSourceRoute={async handle({req,send,json,authenticateRequest}){
  const identity=await authenticateRequest(req),body=await json(req);
  if(!body||typeof body!=="object"||Array.isArray(body)||Object.keys(body).sort().join(",")!=="ref,slug,weekStart"||typeof body.slug!=="string"||typeof body.ref!=="string"||typeof body.weekStart!=="string")return send(400,{error:"Invalid Researcher source request"});
  try{require("../shared/research-week").researchWeek(body.weekStart);}catch{return send(400,{error:"Choose a Monday UTC date"});}
  const fresh=await authenticateRequest(req),same=(a,b)=>a.subject===b.subject&&a.role===b.role;
  if(!same(identity,fresh))return send(403,{error:"Researcher source unavailable"});
  const prior=catalog.proofVersion(fresh,body.slug,body.ref);if(prior===null||typeof options.researchSourceStatus!=="function")return send(403,{error:"Researcher source unavailable"});
  try{const data=await options.researchSourceStatus(body.slug,body.ref,body.weekStart),last=await authenticateRequest(req);if(!same(fresh,last)||catalog.proofVersion(last,body.slug,body.ref)!==prior||data.source.slug!==body.slug||data.source.ref!==body.ref)throw Error();return send(200,{...data,researcher:{...data.researcher,manualVerificationEnabled:last.role==="admin"&&data.researcher?.manualVerificationEnabled===true}});}catch{return send(403,{error:"Researcher source unavailable"});}
 },recover:()=>false};
 const fabricArchiveRoute=options.fabricArchive?{async handle({req,send,json,authenticateRequest}){
  if(req.headers["x-project-brain-source"]!==undefined||req.headers["x-project-brain-ref"]!==undefined)return send(400,{error:"Invalid archive request"});
  const identity=await authenticateRequest(req),epoch=options.sourcePolicy?.proof(identity,slug);if(epoch==null)return send(403,{error:"Fabric history unavailable"});
  const body=await json(req,8192),action=req.url.slice("/auth/demo/fabric-history/archive/".length),keys=action==="list"?"offset":action==="read"?"id,offset":"id,path,ref";
  if(!body||typeof body!=="object"||Array.isArray(body)||Object.keys(body).sort().join(",")!==keys)return send(400,{error:"Invalid archive request"});
  const authorized=async()=>{const next=await authenticateRequest(req);if(next.subject!==identity.subject||next.role!==identity.role||options.sourcePolicy.proof(next,slug)!==epoch)throw Error("Fabric history unavailable");return next;};
  let release=null;
  try{const fresh=await authorized(),archive=options.fabricArchive;
   if(action==="page"){if(!catalog||catalog.proofVersion(fresh,slug,body.ref)!==epoch)return send(403,{error:"Fabric citation unavailable"});release=catalog.gate.tryAcquire();if(!release)return send(429,{error:"Retrieval busy"});}
   const data=action==="list"?archive.list(fresh,body.offset):action==="read"?archive.read(fresh,body.id,body.offset):archive.page(fresh,body.id,body.path,body.ref);
   const last=await authorized();if(action==="page"&&(catalog.proofVersion(last,slug,body.ref)!==epoch||options.knowledge.checkpoint.get(slug)?.ref!==body.ref))throw Error("Fabric citation unavailable");return send(200,data);
  }catch{return send(403,{error:"Fabric history unavailable"});}finally{release?.();}
 },recover:()=>false}:null;
 const routeFor=url=>fabricArchiveRoute&&["/auth/demo/fabric-history/archive/list","/auth/demo/fabric-history/archive/read","/auth/demo/fabric-history/archive/page"].includes(url)?fabricArchiveRoute:groups?.matches(url)?groups:catalog&&url==="/auth/demo/researcher/source-status"?researchSourceRoute:catalog&&url==="/auth/demo/sources/available"?availableRoute:admission.matches(url)?admission:admin.matches(url)?admin:null;
 const hostedAdmissionRoutes=Object.freeze({matches:url=>Boolean(routeFor(url)),handle:context=>routeFor(context.req.url).handle(context),recover:context=>routeFor(context.req.url)?.recover(context)||false});
 if(catalog&&!options.auth)throw Error("Second source requires hosted authenticated identity");
 const base={...options,profile:"hosted",sourceSlug:slug,retrievalAdmission,hostedAssetResolver:resolveHostedAsset,hostedPageRenderer:createHostedPageRenderer({...options,catalog}),hostedAdmissionRoutes};
 const primary=createRuntimeHandler({...base,...(catalog?{hostedGate:catalog.gate,hostedSourceGuard:(req,identity)=>!selectedRoute(req.url)||catalog.guarded(req,identity,slug)}:{})});
 if(!catalog)return (req,res)=>{
  if(!selectedRoute(req.url)||selection(req)===null)return primary(req,res);
  res.writeHead(403,{"Content-Type":"application/json","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});return res.end(JSON.stringify({error:"Source access unavailable"}));
 };
 const secondChat=options.chat?options.chat.bindPublicProjectBrain(catalog.secondaryRef,catalog.scopedKnowledge):null;
 const second=createRuntimeHandler({...base,sourceSlug:BRAIN,knowledge:catalog.scopedKnowledge,history:catalog.brainHistory,sourcePolicy:catalog.brainPolicy,chat:secondChat,hostedGate:catalog.gate,hostedSourceGuard:(req,identity)=>catalog.guarded(req,identity,BRAIN)});
 return (req,res)=>{
  if(!selectedRoute(req.url))return primary(req,res);
  const pick=selection(req);
  if(pick===null||pick&&pick.source===slug)return primary(req,res);
  if(pick&&pick.source===BRAIN&&pick.ref===catalog.secondaryRef)return second(req,res);
  res.writeHead(403,{"Content-Type":"application/json","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});return res.end(JSON.stringify({error:"Source access unavailable"}));
 };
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
 if(!allowed())throw Error("Source disabled");const release=tryPinnedScanLock(c.actual);if(!release)throw Error("Scanner already running or interrupted review required");try{
 const source=env.SOURCE_CHECKOUT_DIR,ref=env.SOURCE_PINNED_REF;
 if(!source||!path.isAbsolute(source))throw Error("Explicit approved source directory required");
 const dir=fs.realpathSync(source);
 const scan=await loadApprovedGitSource({approvedSource:true,slug,sourceRoot:path.dirname(dir),checkoutDir:dir,ref,expectedOrigin:demoSourceOrigin},{maxFiles:1000,maxBytes:128*1024,allowed});
 if(!allowed())throw Error("Source disabled");const result=await knowledge.index(scan.slug,scan.files,scan.ref);
 return {status:result.state,source:scan.slug,ref:scan.ref,indexedFiles:scan.files.length,skipped:scan.skipped};
 }finally{release();}
}
async function main(){
 const command=process.argv[2],env=normalizeConfigEnv(process.env);
 if(!["index","serve","research","enrich"].includes(command))throw Error("Use index, serve, research or explicit enrichment on the authorized VM");

 const immutableMode=env.DEMO_FABRIC_PUBLICATION_ENABLED==="true",trackingMode=env.DEMO_FABRIC_TRACKING_ENABLED==="true";if(trackingMode&&!immutableMode)throw Error("Tracking requires immutable primary");if(immutableMode&&command!=="serve")throw Error("Immutable primary is serve-only; use reviewed staged publication workflow");
 const c=config(env),filename=path.join(c.actual,"demo-knowledge.sqlite");
 if(command!=="index"&&!fs.existsSync(filename))throw Error("Demo index not created");
 const db=new DatabaseSync(filename);db.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;");
 const persistedTracking=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='demo_fabric_tracking'").get()?db.prepare("SELECT active_ref FROM demo_fabric_tracking WHERE singleton=1").get():null;
 const registryMode=trackingMode||Boolean(persistedTracking&&persistedTracking.active_ref!==env.SOURCE_PINNED_REF);
 if(registryMode&&!immutableMode)throw Error("A tracked generation requires explicit immutable registry recovery; no legacy fallback");
 let knowledge=createKnowledge(db,{vectorAdapter:c.vector}),knowledgeDb=db,servingVector=c.vector,fabricPublication=null;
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
 let secondary=null;
 if(env.DEMO_SECONDARY_SOURCE_ENABLED==="true"){
  if(env.CHAT_AI_ENABLED==="true"&&env.DEMO_AI_POLICY_ACK!=="public-fabric-and-project-brain-only")console.error("Second public source unavailable; explicit hosted Chat policy required.");
  else secondary=await loadSecondaryRuntime({env,root:c.actual});
  if(!secondary)console.error("Second public source unavailable; existing Fabric service remains available.");
 }
 let invitations=null,notifications=null;const providerSettings=createProviderSettings(db,{env,getAdminSubject:()=>invitations?.getAdminSubject()});
 if(env.AUTH_CENTER_ENABLED==="true"){
  notifications=createNotificationOutbox(db,{env,getAdminSubject:()=>invitations?.getAdminSubject()});
  invitations=createDemoInvitations(db,{onGrant:notifications.enqueueInvitation,defaultDailyLimit:Number(env.DEMO_GUEST_DEFAULT_DAILY_REQUESTS||30),maxDailyLimit:Number(env.DEMO_GUEST_MAX_DAILY_REQUESTS||100)});
 }
 const auth=createAuthAdapter({env,lookupInvitation:invitations?.lookupInvitation,bindIdentity:invitations?.bindIdentity,getAdminSubject:invitations?.getAdminSubject,diagnostic:event=>console.log(JSON.stringify(event))});
 const sourcePolicy=auth?createSourcePolicy(db,{getAdminSubject:invitations.getAdminSubject,servingCheckpoint:()=>knowledge.checkpoint.get(slug)}):null;
 let trackingApproval=null,trackingRegistry=null,trackingQueue=null;
 if(immutableMode){
  // Retained legacy checkpoint anchors the operator-approved base. Tracked
  // successors are read only from the durable private generation registry.
  if(!sourcePolicy||!secondary||knowledge.checkpoint.get(slug)?.state!=="ready"||knowledge.checkpoint.get(slug)?.ref!==env.SOURCE_PINNED_REF)throw Error("Immutable adoption requires existing approved base sources");
  const loader=require("./fabric-publication");
  if(registryMode){const tracking=require("./fabric-tracking");trackingApproval=tracking.readTrackingPolicy({env:{...env,DEMO_FABRIC_TRACKING_ENABLED:"true"},root:c.actual});trackingRegistry=tracking.createTrackingRegistry({db,root:c.actual,approval:trackingApproval,sourcePolicy});fabricPublication=await loader.loadFabricDescriptor({env,root:c.actual,sourcePolicy,descriptor:trackingRegistry.active(),policyVersion:trackingApproval.policy.policyVersion});}
  else fabricPublication=await loader.loadFabricPublication({env,root:c.actual,sourcePolicy});
  if(!fabricPublication)throw Error("Immutable publication required");
  knowledge=fabricPublication.knowledge;knowledgeDb=fabricPublication.db;servingVector=fabricPublication.vector;
 }
 const currentRef=()=>fabricPublication?.ref??env.SOURCE_PINNED_REF;
 const verifiers=publication=>createFixedVerifiers({db,knowledgeDb:publication?.db??knowledgeDb,knowledge:publication?.knowledge??knowledge,vector:publication?.vector??servingVector,sourcePolicy,fabricRef:publication?.ref??currentRef(),secondary,fabricPublication:publication});
 let fixedWorker=null;if(env.DEMO_RESEARCH_INDEX_WORKER_ENABLED==="true"&&sourcePolicy&&secondary){try{const minutes=env.DEMO_RESEARCH_INDEX_VERIFY_INTERVAL_MINUTES??"60";if(!/^\d{2,5}$/.test(minutes))throw Error();fixedWorker=createHostedFixedWorker({db,root:c.actual,intervalMinutes:Number(minutes),sources:verifiers(fabricPublication)});}catch{console.error("Fixed-pin scheduler unavailable; no work started.");}}
 if(trackingMode&&!fixedWorker)throw Error("Tracking requires the existing shared Researcher worker");
 let scanner=auth?createPinnedScanner(db,{sourcePolicy,getAdminSubject:invitations.getAdminSubject,configured:env.SCANNER_UI_ENABLED==="true"&&Boolean(env.SOURCE_CHECKOUT_DIR)&&(!immutableMode||Boolean(fixedWorker)),ref:currentRef(),currentRef,fixedWorker,run:immutableMode?async()=>{throw Error("Immutable primary cannot be indexed in place");}:({allowed})=>runIndex(env,c,knowledge,allowed)}):null;
 let historyBase=null,profiles=null,historyDb=null;
 if(auth){
  const historyFile=path.join(c.actual,"demo-chat.sqlite");
  if(!fs.existsSync(historyFile)){const fd=fs.openSync(historyFile,"wx",0o600);fs.closeSync(fd);}
  const info=fs.lstatSync(historyFile);if(!info.isFile()||info.isSymbolicLink())throw Error("Dedicated private chat database required");
  if(process.platform!=="win32"&&(info.mode&0o077)!==0)throw Error("Chat database permissions must be owner-only");
  historyDb=new DatabaseSync(historyFile);historyDb.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;");
  historyBase=createDemoHistory(historyDb,{sourceSlug:slug,legacySourceSlug:slug});profiles=createDemoProfiles(historyDb);
 }
 const sharedRetrievalAdmission=createHostedRetrievalAdmission();
 function buildHandler(publication){
  const k=publication?.knowledge??knowledge,kdb=publication?.db??knowledgeDb,vec=publication?.vector??servingVector,other=secondary,worker=fixedWorker,scan=scanner;
  const chat=createDemoChat({db,knowledge:k,env,providerSettings,enableSecondSource:Boolean(other)});
  const adminApi=auth?createAdminObservability({db,knowledgeDb:kdb,knowledge:k,vector:vec,getAdminSubject:invitations.getAdminSubject,sourcePolicy,scanner:scan,providerSettings,env,readDbBytes:()=>fs.statSync(filename).size,...(publication?{readKnowledgeDbBytes:()=>fs.statSync(path.join(publication.descriptor.directory,"knowledge.sqlite")).size}:{})}):null;
  const guestObservability=auth?createDemoObservability({db,knowledgeDb:kdb,knowledge:k,sourcePolicy,vector:vec,fixedWorker:worker}):null;
  let history=historyBase,fabricArchive=null;if(publication){const scoped=require("./fabric-history").createFabricHistory({db:historyDb,base:historyBase,ref:publication.ref,indexedPaths:publication.indexedPaths(),readPage:k.readIndexedFile});history=scoped.history;fabricArchive=scoped.archive;}
  async function sourceCounts(selected,ref){if(selected===BRAIN)return other?.currentProof()?.ref===ref?other.counts:null;const cp=k.checkpoint.get(slug);if(selected!==slug||cp?.state!=="ready"||cp.ref!==ref)return null;
   if(publication)return publication.currentProof()?.ref===ref?publication.currentCounts():null;
   const detail=await vec.describe(slug,ref).catch(()=>null);return {indexedFiles:kdb.prepare("SELECT count(*) n FROM wiki_search WHERE path LIKE ?").get(slug+"/%").n,graphNodes:kdb.prepare("SELECT count(*) n FROM demo_graph_nodes WHERE slug=?").get(slug).n,graphEdges:kdb.prepare("SELECT count(*) n FROM demo_graph_edges WHERE slug=?").get(slug).n,vectorCount:detail?.status==="ready"&&detail.ref===ref?detail.count:null};
  }
  return createHandler({...(env.DEMO_PROJECT_GROUP_ENABLED==="true"&&other&&historyDb?{hostedGroupEnabled:true,hostedGroupHistoryDb:historyDb,hostedGroupFabricIndexMode:env.VECTOR_MODE==="bge"?"semantic-bge":"lexical-chroma"}:{}),token:env.DEMO_ACCESS_TOKEN,retrievalAdmission:sharedRetrievalAdmission,fixedIndexWorker:worker,fabricArchive,knowledge:k,chat,auth,invitations,adminApi,history,profiles,sourcePolicy,scanner:scan,providerSettings,guestObservability,notifications,retrievalFallback:env.CHAT_AI_RETRIEVAL_FALLBACK==="true",originalLoginPreview:env.DEMO_ORIGINAL_LOGIN_PREVIEW==="true",...(other?{secondary:other,sourceCounts,researchSourceStatus:require("./research-source-status").createHostedResearchSourceReader({db,knowledgeDb:kdb,knowledge:k,secondary:other,sourceCounts,fixedWorker:worker,manualVerificationEnabled:env.SCANNER_UI_ENABLED==="true"&&Boolean(env.SOURCE_CHECKOUT_DIR)&&(!immutableMode||Boolean(worker))})}:{})});
 }
 let handler;
 try{handler=buildHandler(fabricPublication);}
 catch(e){if(immutableMode||!secondary)throw e;await fixedWorker?.stop();fixedWorker=null;secondary.close();secondary=null;console.error("Second public source catalog unavailable; existing Fabric service remains available.");scanner=auth?createPinnedScanner(db,{sourcePolicy,getAdminSubject:invitations.getAdminSubject,configured:env.SCANNER_UI_ENABLED==="true"&&Boolean(env.SOURCE_CHECKOUT_DIR),ref:env.SOURCE_PINNED_REF,run:({allowed})=>runIndex(env,c,knowledge,allowed)}):null;handler=buildHandler(null);}
 let traffic=null;
 if(trackingMode){
  const {createHostedTrackingQueue}=require("./fabric-tracking"),{loadFabricDescriptor}=require("./fabric-publication"),{createApprovedGitHubSync,publicGitHubSyncAvailable}=require("../standalone/approved-github-sync");
  if(!publicGitHubSyncAvailable()||typeof env.SOURCE_CHECKOUT_DIR!=="string"||!path.isAbsolute(env.SOURCE_CHECKOUT_DIR)||fs.realpathSync(env.SOURCE_CHECKOUT_DIR)!==env.SOURCE_CHECKOUT_DIR)throw Error("Tracking requires approved local source anchor");
  const vector={mode:"semantic-bge",url:env.CHROMA_INTERNAL_HTTP_URL.replace(/\/?$/,"/"),embeddingUrl:env.EMBEDDING_INTERNAL_HTTP_URL.replace(/\/?$/,"/")};
  traffic=require("./publication-traffic").createPublicationTraffic(handler);
  trackingQueue=createHostedTrackingQueue({registry:trackingRegistry,root:c.actual,sourcePolicy,checkoutDir:env.SOURCE_CHECKOUT_DIR,vector,originSync:createApprovedGitHubSync({runtimeDir:c.actual}),getActive:()=>fabricPublication,loadCandidate:(descriptor,{signal,authorize})=>loadFabricDescriptor({env,root:c.actual,sourcePolicy,descriptor,policyVersion:trackingApproval.policy.policyVersion,signal,authorizeExternal:authorize}),
   async promote({candidate,previous,signal,authorize,commit}){
    const gate=await traffic.pause({signal});if(!gate)return {deferred:true};let committed=false;
    try{if(!authorize()||fabricPublication!==previous)throw Error("Tracking approval changed");const nextHandler=buildHandler(candidate),fixedSwap=fixedWorker.prepareFabricSwap(verifiers(candidate)[0],previous.ref);
     if(!authorize())throw Error("Tracking approval changed");await candidate.verifyCurrent({signal:AbortSignal.any([signal,AbortSignal.timeout(3000)])});if(!authorize())throw Error("Tracking approval changed");commit(fixedSwap.persist);committed=true;fixedSwap.apply();fabricPublication=candidate;knowledge=candidate.knowledge;knowledgeDb=candidate.db;servingVector=candidate.vector;gate.swap(nextHandler);previous.close();gate.release();
    }catch(e){if(!committed)gate.release();else{console.error("Publication committed; stop and restart from durable verified generation.");process.exitCode=1;server.close(()=>process.exit(1));}throw e;}
   }});
  fixedWorker.attachTracking(trackingQueue);handler=traffic.handler;
 }
 const server=http.createServer(handler);server.requestTimeout=15000;server.headersTimeout=10000;
 server.listen(c.port,"127.0.0.1",()=>{fixedWorker?.start();console.log("Project Brain retrieval demo listening on VM loopback port 8080");});
 if(fixedWorker){let stopping=false;const stop=async()=>{if(stopping)return;stopping=true;await fixedWorker.stop();server.close(()=>process.exit(0));};process.once("SIGTERM",stop);process.once("SIGINT",stop);}
}
if(require.main===module)main().catch(()=>{console.error("Demo startup/index failed; verify configuration and approved source. No legacy runtime started.");process.exitCode=1;});
module.exports={createHandler,config,runIndex};
