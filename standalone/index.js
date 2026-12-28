"use strict";
const fs=require("node:fs"),path=require("node:path"),http=require("node:http"),{randomBytes}=require("node:crypto"),{spawnSync}=require("node:child_process"),{DatabaseSync}=require("node:sqlite");
const {inside}=require("../shared/project-layout");
const {validateLocalSource,loadPinnedLocalSource,workspaceBindingIdentity,sourceKind}=require("./local-source");
const {initializeLocalOwner,createLocalOwnerAuth}=require("../shared/local-owner-auth");
const {createKnowledge}=require("../runtime/knowledge"),{createDemoProfiles}=require("../runtime/profiles"),{createHandler}=require("../runtime/http-handler");
const {loginHtml,loginScript,setupHtml,setupScript,renderChat}=require("./ui");
const {installLocalWorkspace,recoverLocalOwner,bindLocalOwnerMailbox,SetupError}=require("./install");
const {createProjectSettings}=require("./project-settings");
const {createLocalDashboard}=require("./dashboard-http");
const {createSourceManagement}=require("./source-management-http");
const {createLocalSmtpSettings}=require("../shared/local-smtp-settings"),{createSmtpSettingsHttp}=require("./smtp-settings-http");
const {createLocalWorkloadSettings}=require("../shared/local-workload-settings");
const {createLocalChat}=require("./local-chat");
const {createScheduledResearcherRuntime}=require("./scheduled-researcher-runtime"),{createResearcherHttp}=require("./researcher-http");
const {createResearcherWorker}=require("./researcher-worker");
const {createSelectedSourceAuthority}=require("./source-registry"),{createSelectedSourceHttp}=require("./selected-source-http");
const {createPrimaryHistoryFacade}=require("./primary-history"),{createSelectedHistoryHttp}=require("./selected-history-http");
const {createSelectedChatHttp,createLocalChatGate}=require("./selected-chat-http");
const {validateLocalVector,createLocalVector}=require("./vector-runtime");
const project=fs.realpathSync(path.resolve(__dirname,".."));
function canonicalDirectory(dir){
 if(typeof dir!=="string"||!path.isAbsolute(dir)||path.resolve(dir)!==dir||fs.realpathSync(dir)!==dir||!fs.lstatSync(dir).isDirectory())throw Error("Canonical absolute directory required");
 return dir;
}
function privateDirectory(raw){
 if(process.platform==="win32"||typeof process.getuid!=="function")throw Error("Standalone initial runtime requires POSIX owner-only storage");
 const dir=canonicalDirectory(raw),stat=fs.lstatSync(dir);
 if(stat.uid!==process.getuid()||(stat.mode&0o077)!==0||inside(project,dir)||inside(dir,project))throw Error("Private runtime outside project required");
 return dir;
}
function fixedFile(dir,name,{create=false}={}){
 const file=path.join(dir,name);
 if(create&&!fs.existsSync(file)){const fd=fs.openSync(file,fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW,0o600);fs.closeSync(fd);}
 const stat=fs.lstatSync(file);
 if(!stat.isFile()||stat.uid!==process.getuid()||stat.nlink!==1||(stat.mode&0o077)!==0||fs.realpathSync(file)!==file)throw Error("Private owner-only runtime file required");
 return file;
}
function writeNew(dir,name,record){
 const fd=fs.openSync(path.join(dir,name),fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW,0o600);
 try{fs.writeFileSync(fd,JSON.stringify(record)+"\n");fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
}
function validateConfig(raw){
 if(!raw||typeof raw!=="object"||Array.isArray(raw)||Object.keys(raw).sort().join(",")!=="origin,runtimeDir,source,vector")throw Error("Explicit standalone config requires runtimeDir, origin, source and vector");
 const runtimeDir=privateDirectory(raw.runtimeDir),source=validateLocalSource(raw.source,runtimeDir);
 const vector=validateLocalVector(raw.vector,raw.origin);
 return {runtimeDir,origin:raw.origin,source:{...source},vector:{...vector}};
}
function verifyVendor(){
 const outcome=spawnSync(process.execPath,[path.join(project,"tools/vendor/vendor-install.mjs"),"--root",project,"--verify-only"],{encoding:"utf8",timeout:15000,maxBuffer:128*1024});
 if(outcome.status!==0)throw Error("Pinned browser assets missing or invalid; run npm run vendor:install and npm run vendor:verify");
}
function bindWorkspace(config,ownerSubject){
 const {runtimeDir}=config,identity=workspaceBindingIdentity(config,ownerSubject);
 const filename=path.join(runtimeDir,"workspace.json");
 if(!fs.existsSync(filename))writeNew(runtimeDir,"workspace.json",{version:1,identity,namespace:"pb-local-"+randomBytes(8).toString("hex")});
 const file=fixedFile(runtimeDir,"workspace.json");if(fs.statSync(file).size>1024)throw Error("Invalid workspace binding");
 const record=JSON.parse(fs.readFileSync(file,"utf8"));
 if(record?.version!==1||record.identity!==identity||typeof record.namespace!=="string"||!/^pb-local-[a-f0-9]{16}$/.test(record.namespace))throw Error("Runtime already belongs to another source, owner or vector configuration");
 return record;
}
async function startLocalWorkspace(raw,{vectorRequest=fetch,embeddingRequest=fetch,workloadEnv=process.env,workloadRequest=fetch,smtpEnv=process.env,smtpCreateTransport,requireInstallerConfig=false,schedulerEnabled=process.env.PROJECT_BRAIN_RESEARCH_SCHEDULER_ENABLED==="true",schedulerClock=()=>new Date(),schedulerTimers={},originSyncExecute}={}){
 const config=validateConfig(raw),{runtimeDir,source,vector}=config;
 const {assertNoRepinJournal,assertCurrentFolderConfig}=require("./folder-repin");assertNoRepinJournal(runtimeDir);
 let auth=createLocalOwnerAuth({directory:runtimeDir,origin:config.origin});
 verifyVendor();
 const lock=path.join(runtimeDir,".workspace.lock"),fd=fs.openSync(lock,fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW,0o600);
 let db,server,worker,closed=false;
 async function close(){
  if(closed)return;closed=true;
  try{await Promise.all([worker?.stop(),server?.listening?new Promise(resolve=>server.close(resolve)):null]);}finally{try{db?.close();}finally{fs.closeSync(fd);fs.unlinkSync(lock);}}
 }
 try{
  assertNoRepinJournal(runtimeDir);assertCurrentFolderConfig(config,{required:requireInstallerConfig});const primaryVector=require("./source-registry");primaryVector.assertBoundPrimaryGit(config);const primaryVectorGuard=primaryVector.readPrimaryVectorGuard(config);
  const snapshot=await loadPinnedLocalSource(source);
  const binding=bindWorkspace(config,auth.getAdminSubject());
  const {adapter:vectorAdapter,health:vectorHealth}=await createLocalVector({vector,namespace:binding.namespace,request:vectorRequest,embeddingRequest});
  const filename=fixedFile(runtimeDir,"workspace.sqlite",{create:true});
  for(const suffix of ["-journal","-wal","-shm"])if(fs.existsSync(filename+suffix))fixedFile(runtimeDir,"workspace.sqlite"+suffix);
  db=new DatabaseSync(filename);
  let smtp=null;
  try{
   smtp=createLocalSmtpSettings(db,{ownerDirectory:runtimeDir,origin:config.origin,accessAuth:()=>auth,env:smtpEnv,credentialDirectory:path.join(runtimeDir,"credentials"),...(smtpCreateTransport?{createTransport:smtpCreateTransport}:{})});
   const mailTransport=smtp.activeTransport();
   if(mailTransport)auth=createLocalOwnerAuth({directory:runtimeDir,origin:config.origin,mailTransport});
  }catch{smtp=null;} // Optional email config must never prevent password startup.
  const smtpHttp=createSmtpSettingsHttp({auth,settings:smtp});
  const baseKnowledge=createKnowledge(db,vectorAdapter?{vectorAdapter,atomicLocal:true}:{vectorDisabled:true,atomicLocal:true});
  if(primaryVectorGuard)await primaryVector.verifyPrimaryVectorGuard(db,config,primaryVectorGuard,snapshot,vectorAdapter);
  const knowledge=primaryVectorGuard?primaryVector.guardPrimaryVectorKnowledge(baseKnowledge,db,config,primaryVectorGuard):baseKnowledge;
  const profiles=createDemoProfiles(db);
  const indexed=primaryVectorGuard?knowledge.checkpoint.get(snapshot.slug):await knowledge.index(snapshot.slug,snapshot.files,snapshot.ref);
  if(indexed.state!=="ready"||indexed.ref!==source.ref)throw Error("Approved snapshot unavailable");
  const selectedAuthority=await createSelectedSourceAuthority({db,auth,config,workspaceIdentity:binding.identity,workspaceNamespace:binding.namespace,vectorAdapter});
  const history=createPrimaryHistoryFacade({db,auth,config,workspaceIdentity:binding.identity,lockFd:fd,selectedAuthority});
  const selectedHistory=createSelectedHistoryHttp({auth,history});
  const selectedFts=vectorAdapter?createKnowledge(db,{vectorDisabled:true,atomicLocal:true}):knowledge;
  const selectedSources=createSelectedSourceHttp({auth,knowledge,ftsKnowledge:selectedFts,authority:selectedAuthority});
  const workloads=createLocalWorkloadSettings(db,{getAdminSubject:auth.getAdminSubject,env:workloadEnv,credentialDirectory:path.join(runtimeDir,"credentials"),request:workloadRequest});
  const chat=createLocalChat({db,auth,knowledge,source,workloads});
  const chatGate=createLocalChatGate(),selectedChat=createSelectedChatHttp({db,auth,history,knowledge,ftsKnowledge:selectedFts,workloads,profiles,gate:chatGate});
  const {researcher,schedules}=createScheduledResearcherRuntime({db,auth,ownerDirectory:runtimeDir,knowledge,source,workloads,sourceAllowed:(_owner,approved)=>approved.slug===source.slug&&approved.ref===source.ref,exclusiveRuntime:true,workerEnabled:schedulerEnabled,clock:schedulerClock});
  const indexQueue=require("./source-registry").createRuntimeIndexQueue({db,config,workspaceIdentity:binding.identity,workspaceNamespace:binding.namespace,lockFd:fd,selectedAuthority,researcher,auth,vectorAdapter,originSync:require("./approved-github-sync").createApprovedGitHubSync({runtimeDir:config.runtimeDir,...(originSyncExecute?{execute:originSyncExecute}:{})}),clock:schedulerClock});
  researcher.bindIndexPriority(indexQueue.initialDue);
  worker=createResearcherWorker({enabled:schedulerEnabled,schedules,indexQueue,clock:schedulerClock,pollMs:schedulerTimers.pollMs,setTimer:schedulerTimers.setTimer,clearTimer:schedulerTimers.clearTimer});
  const researcherHttp=createResearcherHttp({auth,researcher,schedules,worker,knowledge,source,snapshotFiles:snapshot.files,exclusiveRuntime:true});
  const researchSourceStatus=require("./research-source-status").createResearchSourceStatus({db,auth,source,authority:selectedAuthority,researcher});
  const projectGroups=require("./project-groups-http").createProjectGroupsHttp({db,auth,config,workspaceIdentity:binding.identity,workspaceNamespace:binding.namespace,lockFd:fd,knowledge});
  const settings=createProjectSettings({db,auth,knowledge,source,vectorMode:vector.mode,vectorHealth:()=>vectorHealth(source.slug,source.ref),runtimeDir,env:workloadEnv,workloads,chat,researcher,researcherWorker:worker});
  const primaryTeamAuthority=primaryVector.createPrimaryTeamAuthority({db,auth,config,workspaceIdentity:binding.identity,workspaceNamespace:binding.namespace,lockFd:fd,primaryVectorGuard});
  const groupRetrieval=require("./group-retrieval-http").createGroupRetrievalHttp({db,auth,workspaceIdentity:binding.identity,primaryAuthority:primaryTeamAuthority,candidateAuthority:selectedAuthority,knowledge,ftsKnowledge:selectedFts,vectorAdapter});
  const groupChat=require("./group-chat-http").createGroupChatHttp({db,auth,workspaceIdentity:binding.identity,groupRuntime:groupRetrieval,chatGate,workloads});
  const membersHttp=require("./members-http").createMembersHttp({db,auth,ownerSubject:auth.getAdminSubject(),workspaceIdentity:binding.identity,origin:config.origin,authority:selectedAuthority,primaryAuthority:primaryTeamAuthority,ftsKnowledge:selectedFts,knowledge,vectorAdapter});
  const teamsHttp=require("./teams-http").createTeamsHttp({db,auth,workspaceIdentity:binding.identity,ownerSubject:auth.getAdminSubject()});
  const sourceManagement=createSourceManagement({db,auth,knowledge,config,workspaceIdentity:binding.identity,workspaceNamespace:binding.namespace,registration:indexQueue.registration,wake:worker.wake});
  const dashboard=createLocalDashboard({db,auth,knowledge,source,vectorMode:vector.mode,vectorHealth:()=>vectorHealth(source.slug,source.ref),workloads,worker});
  const handle=createHandler({profile:"local",sourceSlug:source.slug,retrievalAdmission:null,auth,knowledge,chat,history,profiles,localWorkspace:{sourceSlug:source.slug,chatGate,allowLocalOtp:!!auth.otp,loginHtml,setupHtml,renderChat:html=>renderChat(html,source.slug,vector.mode,sourceKind(source))}});
  const apiRoutes=require("./api-grants").createLocalApiRoutes({db,auth,knowledge,source,origin:config.origin,candidateAuthority:selectedAuthority,ftsKnowledge:selectedFts,vectorAdapter});
  const groupApi=require("./group-api-grants").createGroupApiRoutes({db,auth,workspaceIdentity:binding.identity,origin:config.origin,groupRuntime:groupRetrieval});
  const integrations=require("./integrations").createIntegrations({auth,runtimeDir,origin:config.origin});
  server=http.createServer(async(req,res)=>{
   if(await groupApi.handle(req,res)||await apiRoutes.machine(req,res))return;
   try{auth.checkRequest(req);}catch{res.writeHead(403,{"Content-Type":"text/plain","Cache-Control":"no-store"});res.end("Local access required");return;}
   if(await apiRoutes.manage(req,res))return;
   if(req.method==="GET"&&["/local-assets/login.js","/local-assets/password-setup.js"].includes(req.url)){
    res.writeHead(200,{"Content-Type":"application/javascript; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'none'"});res.end(req.url==="/local-assets/login.js"?loginScript:setupScript);return;
   }
   try{if(await selectedChat.handle(req,res)||await selectedHistory.handle(req,res)||await selectedSources.handle(req,res)||await dashboard.handle(req,res)||await sourceManagement.handle(req,res)||await teamsHttp.handle(req,res)||await membersHttp.handle(req,res)||await researchSourceStatus.handle(req,res)||await researcherHttp.handle(req,res)||await integrations.handle(req,res)||await smtpHttp.handle(req,res)||await groupChat.handle(req,res)||await groupRetrieval.handle(req,res)||await projectGroups.handle(req,res)||await settings.handle(req,res))return;await handle(req,res);}catch{if(!res.headersSent)res.writeHead(503,{"Content-Type":"text/plain","Cache-Control":"no-store"});res.end("Workspace unavailable");}
  });
  server.requestTimeout=30000;server.headersTimeout=10000;server.maxHeadersCount=60;
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(Number(new URL(config.origin).port),"127.0.0.1",()=>{server.removeListener("error",reject);resolve();});});
  worker.start();
  return {close,origin:config.origin,sourceSlug:source.slug,sourceRef:source.ref,vectorMode:vector.mode};
 }catch(e){await close();throw e;}
}
function initializeRuntime(dir){
 if(process.platform==="win32"||typeof process.getuid!=="function")throw Error("Standalone initial runtime requires POSIX owner-only storage");
 if(typeof dir!=="string"||!path.isAbsolute(dir)||path.resolve(dir)!==dir||inside(project,dir)||inside(dir,project)||fs.realpathSync(path.dirname(dir))!==path.dirname(dir))throw Error("Canonical new runtime path outside the source required");
 fs.mkdirSync(dir,{mode:0o700});
 return initializeLocalOwner({directory:dir});
}
function readConfig(file){
 if(typeof file!=="string"||!path.isAbsolute(file)||fs.realpathSync(file)!==file)throw Error("Explicit canonical config path required");
 const stat=fs.statSync(file);if(!stat.isFile()||stat.size>8192||stat.uid!==process.getuid()||(stat.mode&0o022)!==0)throw Error("Explicit owner-controlled config required");
 return JSON.parse(fs.readFileSync(file,"utf8"));
}
function privateTerminal(){
 if(!process.stdout.isTTY||!process.stdin.isTTY)throw Error("Use an interactive private terminal; never redirect the owner key");
 return require("node:readline/promises").createInterface({input:process.stdin,output:process.stdout});
}
function showBootstrapKey(accessKey){
 process.stdout.write("Temporary owner access key (shown once, copy privately): "+accessKey+"\n");
}
async function main(){
 process.umask(0o077);
 const [command,arg,...rest]=process.argv.slice(2);
 if(rest.length||!["init","serve","setup","setup-folder","repin-folder","recover-folder","repin-git","recover-git","recover","bind-mailbox"].includes(command)||["setup","setup-folder"].includes(command)&&arg!==undefined||!["setup","setup-folder"].includes(command)&&!arg)throw Error("Usage: npm run setup:local OR npm run setup:folder OR npm run repin:folder|recover:folder|repin:git|recover:git -- <private-config> OR node standalone/index.js init|serve|recover|bind-mailbox <path>");
 let config;
 if(["setup","setup-folder"].includes(command)){
  const readline=privateTerminal();let result;
  try{result=await installLocalWorkspace({sourceKind:command==="setup-folder"?"local-folder":"git",ask:q=>readline.question(q),write:message=>process.stdout.write(message+"\n")});}finally{readline.close();}
  showBootstrapKey(result.accessKey);
  process.stdout.write("Restart config: "+result.configFile+"\n");
  config=result.config;
 }else if(["repin-folder","recover-folder","repin-git","recover-git"].includes(command)){
  const readline=privateTerminal(),{repinLocalFolder,repinPrimaryGit,recoverFolderRepin}=require("./folder-repin");
  try{await (command==="repin-folder"?repinLocalFolder:command==="repin-git"?repinPrimaryGit:recoverFolderRepin)({configFile:arg,ask:q=>readline.question(q),write:message=>process.stdout.write(message+"\n")});}finally{readline.close();}return;
 }else if(command==="recover"){
  const readline=privateTerminal();
  try{
   if((await readline.question("Stop the workspace first. Reset owner credentials and revoke sessions? Type RESET: "))!=="RESET")throw Error("Recovery cancelled; credentials unchanged");
   showBootstrapKey(recoverLocalOwner(arg).accessKey);
  }finally{readline.close();}
  return;
 }else if(command==="bind-mailbox"){
  const readline=privateTerminal();
  try{
   const address=(await readline.question("Stopped workspace owner mailbox (or REMOVE): ")).trim();
   if((await readline.question("Replace owner mailbox and disable existing SMTP settings; password remains valid. Type BIND: "))!=="BIND")throw Error("Mailbox binding cancelled");
   bindLocalOwnerMailbox(arg,address==="REMOVE"?null:address);
   process.stdout.write("Owner mailbox updated. Start workspace, sign in with password, and verify candidate SMTP in Settings.\n");
  }finally{readline.close();}
  return;
 }else if(command==="init"){
  const readline=privateTerminal();readline.close();
  showBootstrapKey(initializeRuntime(arg).accessKey);return;
 }else config=readConfig(arg);
 const workspace=await startLocalWorkspace(config,{requireInstallerConfig:true});
 console.log("Project Brain local retrieval workspace: "+workspace.origin+" (vector: "+workspace.vectorMode+")");
 for(const signal of ["SIGINT","SIGTERM"])process.once(signal,()=>void workspace.close().then(()=>process.exit(0)));
}
if(require.main===module)main().catch(error=>{if(error instanceof SetupError||error?.code?.startsWith("LOCAL_FOLDER_REPIN"))console.error(error.message);if(error?.code==="LOCAL_FOLDER_REPIN_PENDING")console.error("Stop the workspace and run npm run recover:folder -- <private-config.json> in a private terminal.");if(error?.code==="LOCAL_FOLDER_REVISION_CHANGED")console.error("Approved documentation-folder content changed. No index was changed; explicit repinning is required.");if(error?.code==="LOCAL_SEMANTIC_INCOMPLETE")console.error("Incomplete local vector collection retained; explicit operator recovery is required.");if(error?.code==="LOCAL_SEMANTIC_INCOMPATIBLE")console.error("Incompatible local vector collection retained; no existing collection was changed.");console.error("Standalone setup/startup refused. Verify local owner, private runtime, approved pinned source, browser assets and loopback prerequisites. See standalone/README.md.");process.exitCode=1;});
module.exports={startLocalWorkspace,initializeRuntime};
