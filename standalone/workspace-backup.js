"use strict";
const fs=require("node:fs"),path=require("node:path"),{createHash,randomUUID}=require("node:crypto"),{DatabaseSync}=require("node:sqlite");
const {inside}=require("../shared/project-layout"),{readLocalOwnerBinding,configureLocalOwnerEmail}=require("../shared/local-owner-auth");
const {validateLocalSource,loadPinnedLocalSource,workspaceBindingIdentity}=require("./local-source"),{sourceManifest,storageDigest}=require("../shared/local-index-manifest");
const {canonicalSourcePath}=require("../shared/source-access-policy"),{verifyRegistryIndexes}=require("./source-registry");
const ROOT=fs.realpathSync(path.resolve(__dirname,"..")),LOCK=".workspace.lock",MANIFEST="backup-manifest.json";
const MAX_DB=1024*1024*1024,FILES=Object.freeze({"config.json":8192,"local-owner.json":1024,"workspace.json":1024,"workspace.sqlite":MAX_DB});
const SHA=/^[a-f0-9]{64}$/,REF=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const fail=message=>Object.assign(Error(message),{code:"LOCAL_BACKUP_REFUSED"});
const keys=(v,k)=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).sort().join(",")===k.split(",").sort().join(",");
const hash=bytes=>createHash("sha256").update(bytes).digest("hex");
const overlap=(a,b)=>inside(a,b)||inside(b,a);
function exists(file){try{fs.lstatSync(file);return true;}catch(e){if(e.code==="ENOENT")return false;throw e;}}
function absolute(value){if(process.platform!=="linux"||Number(process.versions.node.split(".")[0])!==24||typeof value!=="string"||!path.isAbsolute(value)||path.resolve(value)!==value||overlap(ROOT,value))throw fail("Use a canonical absolute private path outside Project Brain on Linux with Node.js 24");return value;}
function privateDirectory(value){const dir=absolute(value),st=fs.lstatSync(dir);if(!st.isDirectory()||st.uid!==process.getuid()||(st.mode&0o077)!==0||fs.realpathSync(dir)!==dir)throw fail("Private owner-only directory required");return dir;}
function newDirectory(value,excluded){
 const dir=absolute(value),parent=path.dirname(dir);if(excluded.some(p=>overlap(p,dir))||exists(dir))throw fail("Choose a new canonical directory outside the original runtime, backup, and source; no overwrite");
 privateDirectory(parent);
 for(let cursor=parent;;cursor=path.dirname(cursor)){
  const metadata=path.join(cursor,".git");
  // A real worktree has .git/HEAD or a .git gitfile. An unrelated empty
  // directory called .git (e.g. in a shared temp ancestor) is not a checkout.
  if(exists(metadata)){const st=fs.lstatSync(metadata);if(!st.isDirectory()||exists(path.join(metadata,"HEAD"))||exists(path.join(metadata,"commondir")))throw fail("Never place a private backup or restored runtime inside a Git checkout");}
  if(path.dirname(cursor)===cursor)break;
 }
 return dir;
}
function syncDir(dir){const fd=fs.openSync(dir,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function signature(st){return [st.dev,st.ino,st.size,st.mtimeNs,st.ctimeNs].join(":");}
function validateFile(st,max){if(!st.isFile()||st.uid!==BigInt(process.getuid())||st.nlink!==1n||(st.mode&0o077n)!==0n||st.size<1n||st.size>BigInt(max))throw fail("Unsafe, missing or oversized private backup file");}
function input(file,max){const before=fs.lstatSync(file,{bigint:true});validateFile(before,max);const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);try{const st=fs.fstatSync(fd,{bigint:true});validateFile(st,max);if(signature(st)!==signature(before))throw fail("Private backup input changed");return {fd,st};}catch(e){fs.closeSync(fd);throw e;}}
function ensureUnchanged(file,fd,st){if(signature(fs.fstatSync(fd,{bigint:true}))!==signature(st)||signature(fs.lstatSync(file,{bigint:true}))!==signature(st))throw fail("Private backup input changed");}
function writeNew(dir,name,bytes){const fd=fs.openSync(path.join(dir,name),fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW,0o600);try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function readSmall(dir,name,max){const file=path.join(dir,name),{fd,st}=input(file,max);try{const bytes=fs.readFileSync(fd);if(BigInt(bytes.length)!==st.size)throw fail("Private backup input changed");ensureUnchanged(file,fd,st);return bytes;}finally{fs.closeSync(fd);}}
function copyChecked(from,to,name,max,expected=null){
 const file=path.join(from,name),{fd,st}=input(file,max);let out;
 try{
  if(to)out=fs.openSync(path.join(to,name),fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW,0o600);
  const digest=createHash("sha256"),buffer=Buffer.allocUnsafe(1024*1024);let remaining=Number(st.size);
  while(remaining>0){const n=fs.readSync(fd,buffer,0,Math.min(remaining,buffer.length),null);if(!n)throw fail("Private backup input truncated");digest.update(buffer.subarray(0,n));if(out!==undefined){let at=0;while(at<n){const written=fs.writeSync(out,buffer,at,n-at,null);if(!written)throw fail("Private backup output incomplete");at+=written;}}remaining-=n;}
  if(fs.readSync(fd,buffer,0,1,null)!==0)throw fail("Private backup input expanded");ensureUnchanged(file,fd,st);
  const result={name,size:Number(st.size),sha256:digest.digest("hex")};
  if(expected&&JSON.stringify(result)!==JSON.stringify(expected))throw fail("Backup file checksum or size mismatch");
  if(out!==undefined)fs.fsyncSync(out);return result;
 }finally{if(out!==undefined)fs.closeSync(out);fs.closeSync(fd);}
}
function safeConfig(bytes,{runtimeDir=null}={}){
 const config=JSON.parse(bytes.toString("utf8"));
 if(!keys(config,"origin,runtimeDir,source,vector")||!keys(config.vector,"mode")||config.vector.mode!=="disabled"||!REF.test(config.source?.ref??""))throw fail("Only vector-disabled, pinned local workspaces are supported");
 const dir=absolute(config.runtimeDir),port=/^http:\/\/127\.0\.0\.1:([1-9][0-9]{3,4})$/.exec(config.origin??"");
 if(runtimeDir!==null&&dir!==runtimeDir||!port||Number(port[1])<1024||Number(port[1])>65535)throw fail("Exact private workspace configuration and loopback origin required");
 validateLocalSource(config.source,dir);return config;
}
function stateConfig(dir,config){
 const owner=readLocalOwnerBinding({directory:dir}),workspace=JSON.parse(readSmall(dir,"workspace.json",FILES["workspace.json"]).toString("utf8"));
 if(!owner.passwordConfigured||!keys(workspace,"version,identity,namespace")||workspace.version!==1||workspace.identity!==workspaceBindingIdentity(config,owner.subject)||!/^pb-local-[a-f0-9]{16}$/.test(workspace.namespace??""))throw fail("Durable password owner and exact workspace binding required");
 return {owner,workspace};
}
function quiet(dir){
 for(const name of ["folder-repin.json",".folder-repin-recovery.lock",".local-owner.lock","workspace.sqlite-journal","workspace.sqlite-wal","workspace.sqlite-shm"])if(exists(path.join(dir,name)))throw fail("Workspace has a pending journal, owner operation or SQLite sidecar. Stop and recover/checkpoint it first; no files changed");
}
function ensureDatabase(dir,config,{mutate=false,destination=null}={}){
 quiet(dir);const file=path.join(dir,"workspace.sqlite"),{fd}=input(file,MAX_DB);fs.closeSync(fd);
 const db=new DatabaseSync(file,{readOnly:!mutate});
 try{
  function integrity(){const result=db.prepare("PRAGMA integrity_check").all();if(result.length!==1||result[0].integrity_check!=="ok"||db.prepare("PRAGMA foreign_key_check").get())throw fail("SQLite integrity or foreign-key check failed");}
  integrity();
  const {slug,ref}=config.source,cp=db.prepare("SELECT ref,state FROM local_knowledge_checkpoint WHERE slug=?").get(slug),row=db.prepare("SELECT ref,source_digest,storage_digest,file_count,wiki_format FROM local_index_manifest WHERE slug=?").get(slug),build=db.prepare("SELECT state FROM local_knowledge_builds WHERE slug=?").get(slug);
  if(cp?.state!=="ready"||cp.ref!==ref||row?.ref!==ref||row.wiki_format!==2||build?.state==="pending"||!SHA.test(row.source_digest??"")||!SHA.test(row.storage_digest??"")||!Number.isSafeInteger(row.file_count)||row.file_count<1||row.file_count>1000)throw fail("Verified ready current format-2 local index required");
  const entries=db.prepare("SELECT path,blob_hash AS blobHash,content_hash AS contentHash FROM local_index_files WHERE slug=? ORDER BY path").all(slug).sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
  if(entries.length!==row.file_count||entries.some(e=>canonicalSourcePath(e.path)!==slug||!SHA.test(e.blobHash)||!SHA.test(e.contentHash))||hash(JSON.stringify(entries))!==row.source_digest||storageDigest(db,slug)!==row.storage_digest)throw fail("Published local index integrity check failed");
  // The database checksum covers all source rows, and each published
  // candidate is independently verified against its approved registry pin.
  // Do not access candidate directories merely to validate a backup.
  const {owner,workspace}=stateConfig(dir,config);let roots;
  try{roots=verifyRegistryIndexes(db,{primarySource:config.source,ownerSubject:owner.subject,workspaceIdentity:workspace.identity});}catch{throw fail("Private source registry or candidate index failed verification; backup/restore refused");}
  try{require("./local-source-history").verifyLocalHistoryBindings(db,{ownerSubject:owner.subject,workspaceIdentity:workspace.identity,primarySlug:config.source.slug});}catch{throw fail("Private source-scoped history failed verification; backup/restore refused");}
  try{require("./team-metadata").verifyTeamMetadata(db,{ownerSubject:owner.subject,workspaceIdentity:workspace.identity});}catch{throw fail("Private team metadata failed verification");}
  if(destination!==null&&roots.some(root=>overlap(root,destination)))throw fail("Choose backup/restore destination outside every registered source");
  if(mutate){
   // Preserve index, chat, profile, ledgers and completed research. No copied
   // authority is allowed to dispatch side effects after restore.
   db.exec("PRAGMA synchronous=FULL; BEGIN IMMEDIATE");
   const table=name=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name),now=Date.now();
   try{
    if(table("local_source_activation"))db.prepare("UPDATE local_source_activation SET enabled=0,version=version+1,updated_at=? WHERE enabled=1").run(now);
    if(table("local_api_grants"))db.prepare("UPDATE local_api_grants SET revoked_at=COALESCE(revoked_at,?)").run(now);
    if(table("local_workload_settings"))db.exec("UPDATE local_workload_settings SET settings_json='{\"enabled\":false}',version=version+1");
    if(table("local_smtp_settings"))db.exec("DELETE FROM local_smtp_settings");
    if(table("local_research_schedules"))db.exec("UPDATE local_research_schedules SET state='paused',reason='WORKER_INTERRUPTED',version=version+1 WHERE state='active'");
    if(table("local_research_schedule_runs"))db.prepare("UPDATE local_research_schedule_runs SET state='interrupted',reason='WORKER_INTERRUPTED',lease=NULL,finished_at=? WHERE state='running'").run(now);
    if(table("local_research_jobs"))db.prepare("UPDATE local_research_jobs SET state='interrupted',stage='interrupted',reason='WORKER_INTERRUPTED',lease=NULL,updated_at=? WHERE state IN ('queued','running')").run(now);
    db.exec("COMMIT");
   }catch(e){db.exec("ROLLBACK");throw e;}integrity();
   if(storageDigest(db,slug)!==row.storage_digest)throw fail("Restored primary index changed during recovery");
   try{verifyRegistryIndexes(db,{primarySource:config.source,ownerSubject:owner.subject,workspaceIdentity:workspace.identity});}catch{throw fail("Restored candidate indexes changed during recovery");}
   try{require("./local-source-history").verifyLocalHistoryBindings(db,{ownerSubject:owner.subject,workspaceIdentity:workspace.identity,primarySlug:config.source.slug});}catch{throw fail("Restored source-scoped history failed verification");}
  }
  return {sourceDigest:row.source_digest,storageDigest:row.storage_digest,fileCount:row.file_count};
 }finally{db.close();}
}
function acquireExisting(dir){
 const id=randomUUID(),file=path.join(dir,LOCK),bytes=Buffer.from("backup "+id+"\n");
 try{writeNew(dir,LOCK,bytes);syncDir(dir);}catch(e){if(e.code==="EEXIST")throw fail("Stop the workspace first; existing lock retained");throw e;}
 return ()=>{if(!readSmall(dir,LOCK,1024).equals(bytes))throw fail("Workspace lock changed; retained");fs.unlinkSync(file);syncDir(dir);};
}
function manifestBytes(dir){return readSmall(dir,MANIFEST,8192);}
function verifyManifest(dir){
 const bytes=manifestBytes(dir),m=JSON.parse(bytes.toString("utf8"));
 if(!keys(m,"format,createdAt,source,ref,index,files")||m.format!=="project-brain-local-backup-v1"||!Number.isSafeInteger(m.createdAt)||!REF.test(m.ref??"")||typeof m.source!=="string"||!keys(m.index,"sourceDigest,storageDigest,fileCount")||!SHA.test(m.index.sourceDigest??"")||!SHA.test(m.index.storageDigest??"")||!Number.isSafeInteger(m.index.fileCount)||m.index.fileCount<1||m.index.fileCount>1000||!Array.isArray(m.files)||m.files.length!==Object.keys(FILES).length)throw fail("Invalid or incomplete private backup manifest");
 if(fs.readdirSync(dir).sort().join(",")!==[...Object.keys(FILES),MANIFEST].sort().join(","))throw fail("Backup has missing or unexpected entries");
 for(const [i,name] of Object.keys(FILES).entries()){const entry=m.files[i];if(!keys(entry,"name,size,sha256")||entry.name!==name||!Number.isSafeInteger(entry.size)||entry.size<1||entry.size>FILES[name]||!SHA.test(entry.sha256??""))throw fail("Invalid backup manifest entry");}
 return {m,bytes};
}
function sameIndex(a,b){return a.sourceDigest===b.sourceDigest&&a.storageDigest===b.storageDigest&&a.fileCount===b.fileCount;}
function sanitize(e){return e?.code==="LOCAL_BACKUP_REFUSED"?e:fail("Backup/restore refused; original workspace was not replaced. Check private paths, stopped state, and verified snapshot");}
async function backupWorkspace({configFile,destination,ask,write}={}){
 if(typeof ask!=="function"||typeof write!=="function")throw fail("Explicit private terminal approval required");
 let release;
 try{
  if(path.basename(configFile)!=="config.json")throw fail("Use the exact private runtime config.json");
  const dir=privateDirectory(path.dirname(absolute(configFile)));release=acquireExisting(dir);quiet(dir);
  const original=readSmall(dir,"config.json",FILES["config.json"]),config=safeConfig(original,{runtimeDir:dir});stateConfig(dir,config);
  const target=newDirectory(destination,[dir,config.source.sourceRoot]),index=ensureDatabase(dir,config,{destination:target});
  write("Sensitive backup includes owner password hash, private configuration, indexed evidence, history and database records. External source, provider/SMTP credential files, environment, and extension ZIP are excluded. No encryption; keep the destination on trusted encrypted storage.");
  if(await ask("Copy this stopped workspace to the specified NEW private directory? Type BACKUP: ")!=="BACKUP")throw fail("Backup cancelled; no destination created");
  quiet(dir);stateConfig(dir,config);if(!readSmall(dir,"config.json",FILES["config.json"]).equals(original)||!sameIndex(index,ensureDatabase(dir,config,{destination:target})))throw fail("Workspace changed during approval");
  newDirectory(target,[dir,config.source.sourceRoot]);fs.mkdirSync(target,{mode:0o700});syncDir(path.dirname(target));
  const files=Object.entries(FILES).map(([name,max])=>copyChecked(dir,target,name,max));
  const copied=safeConfig(readSmall(target,"config.json",FILES["config.json"]),{runtimeDir:dir});stateConfig(target,copied);
  if(!sameIndex(index,ensureDatabase(target,copied)))throw fail("Copied SQLite snapshot did not verify");
  for(const entry of files){copyChecked(target,null,entry.name,FILES[entry.name],entry);copyChecked(dir,null,entry.name,FILES[entry.name],entry);}
  quiet(dir);
  writeNew(target,MANIFEST,JSON.stringify({format:"project-brain-local-backup-v1",createdAt:Date.now(),source:config.source.slug,ref:config.source.ref,index,files},null,2)+"\n");syncDir(target);
  write("Verified private backup complete. Keep every file together; checksum detects corruption, not a malicious replacement.");return {status:"backed-up",ref:config.source.ref,fileCount:index.fileCount};
 }catch(e){throw sanitize(e);}finally{if(release)release();}
}
async function restoreWorkspace({backup,destination,port,ask,write}={}){
 if(typeof ask!=="function"||typeof write!=="function")throw fail("Explicit private terminal approval required");
 try{
  const dir=privateDirectory(backup),{m,bytes}=verifyManifest(dir);
  for(const entry of m.files)copyChecked(dir,null,entry.name,FILES[entry.name],entry);
  const config=safeConfig(readSmall(dir,"config.json",FILES["config.json"]));stateConfig(dir,config);
  if(m.source!==config.source.slug||m.ref!==config.source.ref||!sameIndex(m.index,ensureDatabase(dir,config,{destination})))throw fail("Backup configuration and published index do not agree");
  if(!Number.isInteger(port)||port<1024||port>65535||config.origin==="http://127.0.0.1:"+port)throw fail("Choose a distinct loopback port 1024–65535 for the restored copy");
  const target=newDirectory(destination,[dir,config.runtimeDir,config.source.sourceRoot]);
  write("Restore creates a NEW private runtime. Source must remain available at its identical approved path, binding and revision. Owner password and identity are preserved; copied API grants revoked, SMTP/AI provider settings disabled, active schedules paused. No original files or external services changed.");
  if(await ask("Verify the pinned source and restore to the specified NEW runtime? Type RESTORE: ")!=="RESTORE")throw fail("Restore cancelled; no destination created");
  const pinned=await loadPinnedLocalSource(config.source);if(pinned.ref!==config.source.ref||sourceManifest(pinned.slug,pinned.files).digest!==m.index.sourceDigest)throw fail("Approved source no longer matches the backed-up revision");
  if(!manifestBytes(dir).equals(bytes))throw fail("Backup manifest changed during approval");verifyManifest(dir);
  newDirectory(target,[dir,config.runtimeDir,config.source.sourceRoot]);fs.mkdirSync(target,{mode:0o700});syncDir(path.dirname(target));
  // Keep incomplete restore locked even after crash/failure. Never auto-start
  // or remove uncertain partial destinations.
  writeNew(target,LOCK,"incomplete-restore "+randomUUID()+"\n");syncDir(target);
  for(const entry of m.files)copyChecked(dir,target,entry.name,FILES[entry.name],entry);
  const next={...config,runtimeDir:target,origin:"http://127.0.0.1:"+port};
  if(!sameIndex(m.index,ensureDatabase(target,config)))throw fail("Copied SQLite snapshot did not verify");
  const before=stateConfig(target,config);configureLocalOwnerEmail({directory:target,email:before.owner.email});
  const after=stateConfig(target,next);if(after.owner.subject!==before.owner.subject||after.owner.generation===before.owner.generation)throw fail("Restored owner authority could not be rotated");
  // Replace only our new private copy; the source backup remains byte-identical.
  const tmp=".restore-config-"+randomUUID();writeNew(target,tmp,JSON.stringify(next,null,2)+"\n");fs.renameSync(path.join(target,tmp),path.join(target,"config.json"));
  if(!sameIndex(m.index,ensureDatabase(target,next,{mutate:true})))throw fail("Restored index integrity check failed");
  syncDir(target);fs.unlinkSync(path.join(target,LOCK));syncDir(target);
  write("Verified restored runtime complete. Start it explicitly using its new config.json; configure fresh credentials and integration grants only when needed.");return {status:"restored",ref:config.source.ref,fileCount:m.index.fileCount,configFile:path.join(target,"config.json")};
 }catch(e){throw sanitize(e);}
}
async function main(){
 process.umask(0o077);const [op,input,destination,port,...extra]=process.argv.slice(2);
 if(!process.stdin.isTTY||!process.stdout.isTTY||extra.length||!input||!destination||!(op==="backup"&&port===undefined||op==="restore"&&/^\d{4,5}$/.test(port??"")))throw fail("Use a private interactive terminal: backup <config.json> <new-backup> OR restore <backup> <new-runtime> <new-port>");
 const rl=require("node:readline/promises").createInterface({input:process.stdin,output:process.stdout}),io={ask:q=>rl.question(q),write:message=>process.stdout.write(message+"\n")};
 try{if(op==="backup")await backupWorkspace({configFile:input,destination,...io});else await restoreWorkspace({backup:input,destination,port:Number(port),...io});}finally{rl.close();}
}
if(require.main===module)main().catch(e=>{console.error(sanitize(e).message);process.exitCode=1;});
module.exports={backupWorkspace,restoreWorkspace};
