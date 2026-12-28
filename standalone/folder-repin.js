"use strict";
const fs=require("node:fs"),path=require("node:path"),{randomUUID,createHash}=require("node:crypto"),{DatabaseSync}=require("node:sqlite");
const {inside}=require("../shared/project-layout"),{readLocalOwnerBinding}=require("../shared/local-owner-auth"),{loadApprovedFolderSource}=require("../shared/approved-folder-source"),{canonicalSourcePath}=require("../shared/source-access-policy");
const {validateLocalSource,workspaceBindingIdentity}=require("./local-source"),{sourceManifest,changes,storageDigest}=require("../shared/local-index-manifest");
const ROOT=fs.realpathSync(path.resolve(__dirname,"..")),JOURNAL="folder-repin.json",LOCK=".workspace.lock",RECOVERY_LOCK=".folder-repin-recovery.lock";
const REVISION=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/,REF=/^[a-f0-9]{64}$/,ID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/,SLUG=/^[a-z0-9][a-z0-9-]{0,63}$/;
const hash=bytes=>createHash("sha256").update(bytes).digest("hex");
const objectKeys=(value,keys)=>value&&typeof value==="object"&&!Array.isArray(value)&&Object.keys(value).sort().join(",")===keys.split(",").sort().join(",");
const failure=(message,code="LOCAL_FOLDER_REPIN_REFUSED")=>Object.assign(Error(message),{code});
const pending=()=>failure("A folder repin journal requires explicit stopped-workspace recovery. No workspace started.","LOCAL_FOLDER_REPIN_PENDING");
function exists(file){try{fs.lstatSync(file);return true;}catch(error){if(error.code==="ENOENT")return false;throw error;}}
function assertNoRepinJournal(runtimeDir){if(exists(path.join(runtimeDir,JOURNAL)))throw pending();}
function syncDirectory(dir){const fd=fs.openSync(dir,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function privateRuntime(configFile){
 if(process.platform!=="linux"||typeof process.getuid!=="function"||typeof configFile!=="string"||!path.isAbsolute(configFile)||path.resolve(configFile)!==configFile||path.basename(configFile)!=="config.json")throw failure("Use the exact private runtime config.json on Linux");
 const dir=path.dirname(configFile),stat=fs.lstatSync(dir);if(fs.realpathSync(dir)!==dir||!stat.isDirectory()||stat.isSymbolicLink()||stat.uid!==process.getuid()||(stat.mode&0o077)!==0||inside(ROOT,dir)||inside(dir,ROOT))throw failure("Canonical owner-only runtime required");return dir;
}
function privateStat(file){const stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.uid!==process.getuid()||stat.nlink!==1||(stat.mode&0o077)!==0||fs.realpathSync(file)!==file)throw failure("Private owner-only regular runtime file required");return stat;}
function readPrivate(dir,name,max=8192){
 const file=path.join(dir,name);privateStat(file);const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 try{const st=fs.fstatSync(fd);if(!st.isFile()||st.uid!==process.getuid()||st.nlink!==1||(st.mode&0o077)!==0||st.size<1||st.size>max)throw failure("Invalid private runtime file");const bytes=Buffer.alloc(st.size);let n=0;while(n<bytes.length){const count=fs.readSync(fd,bytes,n,bytes.length-n,null);if(!count)throw failure("Private runtime file changed");n+=count;}const fresh=fs.fstatSync(fd);if(fresh.size!==st.size||fresh.mtimeMs!==st.mtimeMs||fresh.ctimeMs!==st.ctimeMs||fs.readSync(fd,Buffer.alloc(1),0,1,null)!==0)throw failure("Private runtime file changed");return bytes;}finally{fs.closeSync(fd);}
}
function canonicalJson(value){if(Array.isArray(value))return "["+value.map(canonicalJson).join(",")+"]";if(value&&typeof value==="object")return "{"+Object.keys(value).sort().map(k=>JSON.stringify(k)+":"+canonicalJson(value[k])).join(",")+"}";return JSON.stringify(value);}
function assertCurrentFolderConfig(config,{required=false}={}){
 if(config.source?.kind!=="local-folder")return;
 if(!exists(path.join(config.runtimeDir,"config.json"))&&!required)return; // trusted programmatic synthetic setup only
 // The installer-owned fixed config is the revision authority. A process
 // that read its old pin before another process completed repinning must
 // not accidentally republish the old source after acquiring the lock.
 try{const stored=JSON.parse(readPrivate(config.runtimeDir,"config.json").toString("utf8"));if(canonicalJson(stored)!==canonicalJson(config))throw Error();}
 catch{throw failure("Private folder config changed or is unavailable; reload the installer-owned config before starting","LOCAL_FOLDER_REPIN_CONFIG_CHANGED");}
}
function writeExclusive(dir,name,bytes){const fd=fs.openSync(path.join(dir,name),fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW,0o600);try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}syncDirectory(dir);}
function replaceConfig(dir,before,after){
 if(!readPrivate(dir,"config.json").equals(before))throw failure("Private configuration changed; refusing overwrite");if(before.equals(after))return;
 const temp=`.folder-repin-config-${randomUUID()}.tmp`;let created=false;try{writeExclusive(dir,temp,after);created=true;if(!readPrivate(dir,"config.json").equals(before))throw failure("Private configuration changed; refusing overwrite");fs.renameSync(path.join(dir,temp),path.join(dir,"config.json"));created=false;syncDirectory(dir);}finally{if(created){fs.unlinkSync(path.join(dir,temp));syncDirectory(dir);}}
}
function replaceJournal(dir,before,after){if(!readPrivate(dir,JOURNAL,32768).equals(before))throw pending();const temp=".primary-repin-journal-"+randomUUID()+".tmp";let created=false;try{writeExclusive(dir,temp,after);created=true;if(!readPrivate(dir,JOURNAL,32768).equals(before))throw pending();fs.renameSync(path.join(dir,temp),path.join(dir,JOURNAL));created=false;syncDirectory(dir);}finally{if(created){fs.unlinkSync(path.join(dir,temp));syncDirectory(dir);}}}
function removeJournal(dir,bytes){if(!readPrivate(dir,JOURNAL,32768).equals(bytes))throw pending();fs.unlinkSync(path.join(dir,JOURNAL));syncDirectory(dir);}
function boot(){const id=fs.readFileSync("/proc/sys/kernel/random/boot_id","utf8").trim();if(!ID.test(id))throw failure("Process identity unavailable");return id;}
function processStart(pid){try{const raw=fs.readFileSync(`/proc/${pid}/stat`,"utf8"),value=raw.slice(raw.lastIndexOf(")")+2).split(" ")[19];if(!/^\d+$/.test(value??""))throw failure("Process identity unavailable");return value;}catch(error){if(error.code==="ENOENT"||error.code==="ESRCH")return null;throw error;}}
function lockRecord(operation,id){return {version:1,operation,id,pid:process.pid,startTime:processStart(process.pid),bootId:boot()};}
function acquireLock(dir,name,operation,id){
 const bytes=Buffer.from(JSON.stringify(lockRecord(operation,id))+"\n");try{writeExclusive(dir,name,bytes);}catch(error){if(error.code==="EEXIST")throw failure("Stop the workspace first. Existing lock retained; never delete an uncertain lock");throw error;}
 return ()=>{if(!readPrivate(dir,name,1024).equals(bytes))throw failure("Lock changed; refusing removal");fs.unlinkSync(path.join(dir,name));syncDirectory(dir);};
}
function clearKnownStoppedRepinLock(dir,id){
 if(!exists(path.join(dir,LOCK)))return;
 const bytes=readPrivate(dir,LOCK,1024),record=JSON.parse(bytes.toString("utf8"));
 if(!objectKeys(record,"version,operation,id,pid,startTime,bootId")||record.version!==1||!["folder-repin","folder-repin-recovery"].includes(record.operation)||record.id!==id||!Number.isSafeInteger(record.pid)||record.pid<1||!/^\d+$/.test(record.startTime??"")||record.bootId!==boot()||processStart(record.pid)!==null)throw failure("Existing workspace lock is live or ambiguous; retained for manual review");
 // Recovery is explicitly approved and serialized by its own exclusive lock.
 // A normal startup attempting to acquire after unlink is blocked by the
 // durable journal; if it wins the lock, this recovery refuses without writes.
 if(!readPrivate(dir,LOCK,1024).equals(bytes)||processStart(record.pid)!==null)throw failure("Workspace lock changed; retained");fs.unlinkSync(path.join(dir,LOCK));syncDirectory(dir);
}
function parseConfig(bytes,dir,kind="local-folder",allowVector=false){
 let config;try{config=JSON.parse(bytes.toString("utf8"));}catch{throw failure("Invalid private configuration");}
 if(!objectKeys(config,"origin,runtimeDir,source,vector")||config.runtimeDir!==dir||!config.vector||!allowVector&&(!objectKeys(config.vector,"mode")||config.vector.mode!=="disabled"))throw failure("Explicit private standalone workspace configuration required");
 if(allowVector)require("./vector-runtime").validateLocalVector(config.vector,config.origin);
 const port=/^http:\/\/127\.0\.0\.1:([1-9][0-9]{3,4})$/.exec(config.origin??"");if(!port||Number(port[1])<1024||Number(port[1])>65535||(kind==="git"?config.source?.kind==="local-folder":config.source?.kind!=="local-folder"))throw failure("Only the same approved source kind is supported");
 const source=validateLocalSource(config.source,dir);if(kind==="git")return config;const root=fs.lstatSync(source.sourceRoot,{bigint:true}),folder=fs.lstatSync(source.folderDir,{bigint:true}),b=source.expectedBinding;
 if(String(root.dev)!==b.rootDevice||String(root.ino)!==b.rootInode||String(folder.dev)!==b.folderDevice||String(folder.ino)!==b.folderInode)throw failure("Approved folder binding changed; explicit reapproval required");return config;
}
function ownerAndWorkspace(dir,config){
 const owner=readLocalOwnerBinding({directory:dir});if(!owner.passwordConfigured)throw failure("Complete durable owner password setup before repinning");
 const identity=workspaceBindingIdentity(config,owner.subject),workspace=JSON.parse(readPrivate(dir,"workspace.json",1024).toString("utf8"));
 if(!objectKeys(workspace,"version,identity,namespace")||workspace.version!==1||workspace.identity!==identity||!/^pb-local-[a-f0-9]{16}$/.test(workspace.namespace??""))throw failure("Runtime source or owner binding mismatch");
 return {identity,ownerProof:hash(Buffer.from(`project-brain-folder-repin-owner-v1\0${owner.subject}\0${owner.generation}`))};
}
function openDatabase(dir,readOnly=true){
 const filename=path.join(dir,"workspace.sqlite");privateStat(filename);for(const suffix of ["-journal","-wal","-shm"])if(exists(filename+suffix))privateStat(filename+suffix);const db=new DatabaseSync(filename,{readOnly});try{if(!readOnly)db.exec("PRAGMA synchronous=FULL");return db;}catch(error){db.close();throw error;}
}
function verifiedPublished(db,slug){
 if(!SLUG.test(slug))throw failure("Invalid source identity");
 const cp=db.prepare("SELECT slug,ref,state FROM local_knowledge_checkpoint WHERE slug=?").get(slug),row=db.prepare("SELECT ref,source_digest,storage_digest,file_count,wiki_format FROM local_index_manifest WHERE slug=?").get(slug);
 if(cp?.state!=="ready"||!REVISION.test(cp.ref??"")||row?.ref!==cp.ref||row.wiki_format!==2||!Number.isSafeInteger(row.file_count)||row.file_count<1||row.file_count>1000||!REF.test(row.source_digest??"")||!REF.test(row.storage_digest??""))throw failure("Verified current published manifest required; no revision inferred");
 const entries=db.prepare("SELECT path,blob_hash AS blobHash,content_hash AS contentHash FROM local_index_files WHERE slug=? ORDER BY path").all(slug).sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
 if(entries.length!==row.file_count||entries.some(e=>canonicalSourcePath(e.path)!==slug||!REF.test(e.blobHash)||!REF.test(e.contentHash))||hash(Buffer.from(JSON.stringify(entries)))!==row.source_digest||storageDigest(db,slug)!==row.storage_digest)throw failure("Published local index integrity check failed");
 const build=db.prepare("SELECT slug,ref,state,lease FROM local_knowledge_builds WHERE slug=?").get(slug)||null;
 return {ref:cp.ref,digest:row.source_digest,entries,build};
}
function baseline(dir,slug,{recover=false}={}){const db=openDatabase(dir,!recover);try{return verifiedPublished(db,slug);}finally{db.close();}}
function requireBaseline(base,ref,digest){if(base.ref!==ref||digest!==undefined&&base.digest!==digest||base.build?.state==="pending")throw failure("Current approved index is unavailable or has a pending build; no revision inferred");}
function currentConfig(dir,oldBytes,newBytes){const bytes=readPrivate(dir,"config.json");if(!bytes.equals(oldBytes)&&!bytes.equals(newBytes))throw failure("Private configuration differs from both approved journal revisions; retained");return bytes;}
function makeJournal(id,config,oldBytes,newBytes,oldDigest,newDigest,authority,newRef){return {version:1,id,slug:config.source.slug,oldRef:config.source.ref,newRef,oldDigest,newDigest,workspaceIdentity:authority.identity,ownerProof:authority.ownerProof,oldConfigHash:hash(oldBytes),newConfigHash:hash(newBytes),oldConfig:oldBytes.toString("base64"),newConfig:newBytes.toString("base64")};}
function registryProofValid(p,kind){return objectKeys(p,"sourceId,branch,proof,count,digest")&&ID.test(p.sourceId??"")&&(kind==="git"?typeof p.branch==="string"&&p.branch.length>0&&p.branch.length<=128:p.branch===null)&&REF.test(p.proof??"")&&REF.test(p.digest??"")&&Number.isSafeInteger(p.count)&&p.count>=1&&p.count<=1000;}
function journalState(dir,bytes){
 const j=JSON.parse(bytes.toString("utf8")),vector=j.version===3&&["git","local-folder"].includes(j.kind),git=(j.version===2||vector)&&j.kind==="git",registryBound=git||vector,kind=git?"git":"local-folder",baseKeys="version,id,slug,oldRef,newRef,oldDigest,newDigest,workspaceIdentity,ownerProof,oldConfigHash,newConfigHash,oldConfig,newConfig";
 if(!objectKeys(j,registryBound?baseKeys+",kind,oldRegistry,newRegistry,lease,binding"+(vector?",oldMode,newVectorProof":""):baseKeys)||(!registryBound&&j.version!==1)||!ID.test(j.id??"")||!SLUG.test(j.slug??"")||![j.oldRef,j.newRef].every(x=>typeof x==="string"&&(git?REVISION:REF).test(x))||![j.oldDigest,j.newDigest,j.workspaceIdentity,j.ownerProof,j.oldConfigHash,j.newConfigHash].every(x=>typeof x==="string"&&REF.test(x))||j.oldRef===j.newRef||typeof j.oldConfig!=="string"||typeof j.newConfig!=="string")throw failure("Invalid private repin journal; retained");
 if(registryBound&&(!objectKeys(j.binding,"folderDevice,folderInode,rootDevice,rootInode")||!Object.values(j.binding).every(x=>typeof x==="string"&&/^\d{1,30}$/.test(x))||j.lease!==null&&!ID.test(j.lease??"")||!registryProofValid(j.oldRegistry,kind)||!registryProofValid(j.newRegistry,kind)||j.oldRegistry.sourceId!==j.newRegistry.sourceId||j.oldRegistry.branch!==j.newRegistry.branch||j.oldRegistry.digest!==j.oldDigest||j.newRegistry.digest!==j.newDigest))throw failure("Invalid primary journal registry proof; retained");
 const oldBytes=Buffer.from(j.oldConfig,"base64"),newBytes=Buffer.from(j.newConfig,"base64");if(oldBytes.length>8192||newBytes.length>8192||oldBytes.toString("base64")!==j.oldConfig||newBytes.toString("base64")!==j.newConfig||hash(oldBytes)!==j.oldConfigHash||hash(newBytes)!==j.newConfigHash)throw failure("Invalid repin journal configuration hashes");
 const old=parseConfig(oldBytes,dir,kind,vector),next=parseConfig(newBytes,dir,kind,vector),authority=ownerAndWorkspace(dir,old),newAuthority=ownerAndWorkspace(dir,next);if(old.source.slug!==j.slug||old.source.ref!==j.oldRef||next.source.ref!==j.newRef||JSON.stringify({...next,source:{...next.source,ref:j.oldRef}})!==JSON.stringify(old)||authority.identity!==j.workspaceIdentity||newAuthority.identity!==j.workspaceIdentity||authority.ownerProof!==j.ownerProof||newAuthority.ownerProof!==j.ownerProof)throw failure("Repin journal authority or source binding changed; retained");
 if(registryBound){const root=fs.lstatSync(old.source.sourceRoot,{bigint:true}),checkout=fs.lstatSync(git?old.source.checkoutDir:old.source.folderDir,{bigint:true});if(String(root.dev)!==j.binding.rootDevice||String(root.ino)!==j.binding.rootInode||String(checkout.dev)!==j.binding.folderDevice||String(checkout.ino)!==j.binding.folderInode)throw failure("Approved primary source binding changed; retained for review");}
 if(vector){const namespace=JSON.parse(readPrivate(dir,"workspace.json",1024).toString("utf8")).namespace,{proofValid}=require("./source-vector-proof"),mode=old.vector.mode;
 if(!["semantic-bge","lexical-chroma"].includes(mode)||!objectKeys(j.oldMode,"mode,vectorProof,scope,explicit")||j.oldMode.mode!==mode||j.oldMode.explicit!==true||!REF.test(j.oldMode.scope??"")||!proofValid(j.oldMode.vectorProof,{slug:j.slug,ref:j.oldRef,mode,namespace})||j.newVectorProof!==null&&(!j.lease||!proofValid(j.newVectorProof,{slug:j.slug,ref:j.newRef,mode,namespace})))throw failure("Invalid primary vector journal proof; retained");}
 return {j,oldBytes,newBytes,old,next,git,vector,registryBound};
}
function assertJournalRegistry(dir,state,ref){
 if(!state.registryBound)return;
 const db=openDatabase(dir);try{const registry=require("./source-registry"),isOld=ref===state.j.oldRef;if(!isOld&&ref!==state.j.newRef)throw failure("Unknown journal registry revision");const config=isOld?state.old:state.next,proof=isOld?state.j.oldRegistry:state.j.newRegistry;
 if(state.vector){if(!isOld&&!state.j.newVectorProof)throw failure("Completed primary vector proof missing");registry.assertPrimaryVectorRepinProof(db,config,proof,state.j.oldMode,isOld?null:state.j.newVectorProof);}else registry.assertPrimaryGitRepinProof(db,config,proof);
 }finally{db.close();}
}
function describe(diff){const out=[];for(const key of ["added","modified","removed","renamed","unchanged"]){const entries=diff[key];out.push(`${key}: ${entries.length}`);if(key!=="unchanged"){for(const value of entries.slice(0,50))out.push(`  ${typeof value==="string"?value:`${value.from} -> ${value.to}`}`);if(entries.length>50)out.push(`  ... ${entries.length-50} more`);}}return out;}
function sanitize(error){return error?.code?.startsWith("LOCAL_FOLDER_REPIN")?error:error?.code==="LOCAL_SOURCE_REGISTRY_REFUSED"?failure(error.message):failure("Source repin unavailable; no unverified revision will be served");}
/** Trusted stopped-workspace operator only. onPhase is an internal test hook,
 * never a CLI/API input. Vector mode uses only the existing bound loopback proof. */
async function repinPrimary({configFile,ask,write,onPhase=()=>{},vectorRequest=fetch,embeddingRequest=fetch}={},kind="local-folder"){
 const isGit=kind==="git",registry=require("./source-registry");
 if(typeof ask!=="function"||typeof write!=="function")throw failure("Explicit private terminal operator approval required");
 const dir=privateRuntime(configFile),id=randomUUID();assertNoRepinJournal(dir);const release=acquireLock(dir,LOCK,"folder-repin",id);let journal=null;
 try{
  assertNoRepinJournal(dir);const oldBytes=readPrivate(dir,"config.json"),config=parseConfig(oldBytes,dir,kind,true),authority=ownerAndWorkspace(dir,config),old=baseline(dir,config.source.slug);requireBaseline(old,config.source.ref);
  const isVector=config.vector.mode!=="disabled",registryBound=isGit||isVector;let row=null,oldRegistry=null,oldMode=null,namespace=null;
  if(registryBound){const db=openDatabase(dir);try{if(isVector){const state=registry.primaryVectorRepinState(db,config);row=state.row;oldMode=state.mode;namespace=state.workspace.namespace;}else row=registry.primaryGitRepinRow(db,config);oldRegistry=registry.primaryGitRepinProof(row);if(oldRegistry.digest!==old.digest||oldRegistry.count!==old.entries.length)throw failure("Primary registry and current index disagree");}finally{db.close();}}
  const scan=async()=>isGit?(await registry.previewBoundPrimaryGit(row,dir)).snapshot:loadApprovedFolderSource(config.source);
  if(await ask("Read this same approved source to preview a revision change? Type SCAN: ")!=="SCAN")throw failure("Folder repin cancelled; previous configuration and index unchanged");
  const candidate=await scan(),manifest=sourceManifest(candidate.slug,candidate.files);
  if(candidate.ref===config.source.ref){if(manifest.digest!==old.digest)throw failure("Approved content changed under identical revision");write("No included source changes; no revision published.");return {status:"unchanged",ref:candidate.ref};}
  const diff=changes(old.entries,manifest.entries,true);write(`Source ${candidate.slug}${isGit?" branch "+row.branch_name:""}\nCurrent ${config.source.ref}\nCandidate ${candidate.ref}\n${describe(diff).join("\n")}`);
  const approval=registryBound?`REPIN ${config.source.slug} ${config.source.ref} ${candidate.ref}`:`REPIN ${candidate.ref}`;if(await ask(`Approve this exact candidate and replace the current index? Type ${approval}: `)!==approval)throw failure("Folder repin cancelled; previous configuration and index unchanged");
  if(!readPrivate(dir,"config.json").equals(oldBytes)||JSON.stringify(ownerAndWorkspace(dir,config))!==JSON.stringify(authority))throw failure("Operator configuration or owner changed; no candidate published");
  const fresh=await scan(),freshManifest=sourceManifest(fresh.slug,fresh.files);if(fresh.ref!==candidate.ref||freshManifest.digest!==manifest.digest)throw failure("Approved folder changed after preview; repeat approval");requireBaseline(baseline(dir,config.source.slug),old.ref,old.digest);if(!readPrivate(dir,"config.json").equals(oldBytes)||JSON.stringify(ownerAndWorkspace(dir,parseConfig(oldBytes,dir,kind,isVector)))!==JSON.stringify(authority))throw failure("Operator configuration or owner changed; no candidate published");
  const next={...config,source:{...config.source,ref:fresh.ref}},newBytes=Buffer.from(JSON.stringify(next,null,2)+"\n"),record=makeJournal(id,config,oldBytes,newBytes,old.digest,manifest.digest,authority,fresh.ref);if(registryBound){record.version=isVector?3:2;record.kind=kind;record.binding=row.binding;record.lease=null;record.oldRegistry=oldRegistry;record.newRegistry=registry.primaryGitRepinProof(registry.nextPrimaryGitRepinRow(row,next.source,manifest,fresh.files.length));const db=openDatabase(dir);try{if(isVector){registry.assertPrimaryVectorRepinProof(db,config,oldRegistry,oldMode);record.oldMode=oldMode;record.newVectorProof=null;}else registry.assertPrimaryGitRepinProof(db,config,oldRegistry);}finally{db.close();}}
  let adapter=null;if(isVector){({adapter}=await require("./vector-runtime").createLocalVector({vector:config.vector,namespace,request:vectorRequest,embeddingRequest}));if(!adapter)throw failure("Configured primary vector service unavailable");}journal=Buffer.from(JSON.stringify(record)+"\n");
  writeExclusive(dir,JOURNAL,journal);await onPhase("journal-written",{id,ref:fresh.ref});
  replaceConfig(dir,oldBytes,newBytes);await onPhase("config-written",{id,ref:fresh.ref});if(!readPrivate(dir,"config.json").equals(newBytes)||JSON.stringify(ownerAndWorkspace(dir,parseConfig(newBytes,dir,kind,isVector)))!==JSON.stringify(authority))throw pending();
  const updateJournal=()=>{const updated=Buffer.from(JSON.stringify(record)+"\n");replaceJournal(dir,journal,updated);journal=updated;};
  const db=openDatabase(dir,false);try{
   const {createKnowledge}=require("../runtime/knowledge");
   const repinTransaction={
    bindLease:({slug,ref,lease})=>{if(slug!==fresh.slug||ref!==fresh.ref||!ID.test(lease??"")||registryBound&&record.lease!==null)throw failure("Primary build scope mismatch");if(registryBound){record.lease=lease;updateJournal();}},
    ...(isVector?{
     verifyPrior:async({slug,ref,pages})=>{if(slug!==fresh.slug||ref!==config.source.ref)throw failure("Primary prior vector scope mismatch");const proof=await adapter.verifySnapshot(slug,ref,pages);if(JSON.stringify(proof)!==JSON.stringify(oldMode.vectorProof))throw failure("Previous immutable primary vector proof changed");return proof;},
     verifyStaged:async({slug,ref,pages})=>{if(slug!==fresh.slug||ref!==fresh.ref||!record.lease)throw failure("Primary new vector scope mismatch");const proof=await adapter.verifySnapshot(slug,ref,pages);await adapter.verifyProof(slug,ref,proof);record.newVectorProof=proof;updateJournal();await onPhase("vector-verified",{id,ref});await adapter.verifyProof(slug,config.source.ref,oldMode.vectorProof);await adapter.verifyProof(slug,ref,proof);}
    }:{}),
    publish:({slug,ref,manifest:publishedManifest,previous})=>{
     if(slug!==fresh.slug||ref!==fresh.ref||previous?.ref!==config.source.ref||publishedManifest.digest!==manifest.digest||!readPrivate(dir,"config.json").equals(newBytes)||!readPrivate(dir,JOURNAL,32768).equals(journal)||JSON.stringify(ownerAndWorkspace(dir,parseConfig(newBytes,dir,kind,isVector)))!==JSON.stringify(authority))throw failure("Primary publication authority changed");
     if(isVector)registry.publishPrimaryVectorRepin(db,config,next,publishedManifest,record.oldRegistry,record.newRegistry,oldMode,record.newVectorProof);else if(isGit)registry.publishPrimaryGitRepin(db,config,next,publishedManifest,record.oldRegistry,record.newRegistry);
     require("./team-source-permissions").revokePrimaryPermissions(db,slug);
     if(!registryBound)return;
     const phase=onPhase("registry-written",{id,ref:fresh.ref});if(phase?.then)throw failure("Primary publication test hook must be synchronous");
    }
   };
   const knowledge=createKnowledge(db,{atomicLocal:true,...(adapter?{vectorAdapter:adapter}:{vectorDisabled:true}),repinTransaction});
   const result=await knowledge.index(fresh.slug,fresh.files,fresh.ref);if(result.state!=="ready"||result.ref!==fresh.ref)throw failure("Approved candidate not published");
   const published=verifiedPublished(db,fresh.slug);if(published.ref!==fresh.ref||published.digest!==manifest.digest||published.build?.state!=="ready"||published.build.ref!==fresh.ref||registryBound&&published.build.lease!==record.lease)throw failure("Candidate publication integrity unavailable");
  }finally{db.close();}
  await onPhase("index-published",{id,ref:fresh.ref});if(!readPrivate(dir,"config.json").equals(newBytes)||JSON.stringify(ownerAndWorkspace(dir,parseConfig(newBytes,dir,kind,isVector)))!==JSON.stringify(authority))throw pending();assertJournalRegistry(dir,journalState(dir,journal),fresh.ref);removeJournal(dir,journal);journal=null;write(`Published approved revision ${fresh.ref}. Start the workspace using the same private config.`);return {status:"published",ref:fresh.ref,counts:Object.fromEntries(Object.entries(diff).filter(([,v])=>Array.isArray(v)).map(([k,v])=>[k,v.length]))};
 }catch(error){
  if(journal&&exists(path.join(dir,JOURNAL))){
   let restored=false;try{const state=journalState(dir,readPrivate(dir,JOURNAL,32768));if(state.j.id!==id)throw pending();const old=baseline(dir,state.j.slug);requireBaseline(old,state.j.oldRef,state.j.oldDigest);assertJournalRegistry(dir,state,state.j.oldRef);const config=currentConfig(dir,state.oldBytes,state.newBytes);replaceConfig(dir,config,state.oldBytes);removeJournal(dir,journal);restored=true;}catch{}
   if(restored)throw failure("Repin failed; previous ready index and exact private config retained","LOCAL_FOLDER_REPIN_FAILED");throw pending();
  }
  throw sanitize(error);
 }finally{release();}
}
async function recoverFolderRepin({configFile,ask,write}={}){
 if(typeof ask!=="function"||typeof write!=="function")throw failure("Explicit private terminal recovery approval required");
 const dir=privateRuntime(configFile),bytes=readPrivate(dir,JOURNAL,32768),initial=journalState(dir,bytes);currentConfig(dir,initial.oldBytes,initial.newBytes);
 if(await ask(`Confirm all workspace processes are stopped. Resolve this approved journal? Type RECOVER ${initial.j.id}: `)!==`RECOVER ${initial.j.id}`)throw failure("Recovery cancelled; journal and locks retained");
 const releaseRecovery=acquireLock(dir,RECOVERY_LOCK,"folder-repin-recovery-guard",initial.j.id);let releaseWorkspace;
 try{
  if(!readPrivate(dir,JOURNAL,32768).equals(bytes))throw pending();clearKnownStoppedRepinLock(dir,initial.j.id);releaseWorkspace=acquireLock(dir,LOCK,"folder-repin-recovery",initial.j.id);
  const freshJournal=readPrivate(dir,JOURNAL,32768);if(!freshJournal.equals(bytes))throw pending();const journalInfo=journalState(dir,freshJournal),{j,oldBytes,newBytes}=journalInfo,config=currentConfig(dir,oldBytes,newBytes),state=baseline(dir,j.slug,{recover:true});assertJournalRegistry(dir,journalInfo,state.ref);let target;
  if(state.ref===j.oldRef&&state.digest===j.oldDigest){
   if(state.build?.state==="pending"){
    if(state.build.ref!==j.newRef||!ID.test(state.build.lease??"")||journalInfo.registryBound&&state.build.lease!==j.lease)throw failure("Unknown pending build; retained for review");
    const db=openDatabase(dir,false);try{db.exec("BEGIN IMMEDIATE");try{const fresh=verifiedPublished(db,j.slug);if(fresh.ref!==j.oldRef||fresh.digest!==j.oldDigest||fresh.build?.ref!==j.newRef||fresh.build.state!=="pending"||fresh.build.lease!==state.build.lease)throw failure("Interrupted build changed; retained");const changed=db.prepare("UPDATE local_knowledge_builds SET state='failed' WHERE slug=? AND ref=? AND state='pending' AND lease=?").run(j.slug,j.newRef,state.build.lease).changes;if(changed!==1&&changed!==1n)throw failure("Interrupted build changed; retained");db.exec("COMMIT");}catch(error){if(db.isTransaction)db.exec("ROLLBACK");throw error;}}finally{db.close();}
   }else if(state.build?.state==="ready"&&state.build.ref!==j.oldRef)throw failure("Published and build revisions disagree; retained");
   target=oldBytes;
  }else if(state.ref===j.newRef&&state.digest===j.newDigest&&state.build?.state==="ready"&&state.build.ref===j.newRef&&(!journalInfo.registryBound||state.build.lease===j.lease)){target=newBytes;}
  else throw failure("Published revision does not match either approved journal state; retained for review");
  if(!readPrivate(dir,JOURNAL,32768).equals(bytes))throw pending();journalState(dir,bytes);replaceConfig(dir,config,target);removeJournal(dir,bytes);write(`Recovered verified ${state.ref===j.oldRef?"previous":"new"} approved revision ${state.ref}. No source was reread or reindexed.`);return {status:"recovered",ref:state.ref};
 }catch(error){throw sanitize(error);}finally{if(releaseWorkspace)releaseWorkspace();releaseRecovery();}
}
const repinLocalFolder=options=>repinPrimary(options,"local-folder"),repinPrimaryGit=options=>repinPrimary(options,"git");
module.exports={assertNoRepinJournal,assertCurrentFolderConfig,repinLocalFolder,repinPrimaryGit,recoverFolderRepin};
