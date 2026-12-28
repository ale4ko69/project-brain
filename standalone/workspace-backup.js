"use strict";
const fs=require("node:fs"),path=require("node:path"),{createHash,randomUUID}=require("node:crypto"),{DatabaseSync}=require("node:sqlite");
const {inside}=require("../shared/project-layout"),{readLocalOwnerBinding,configureLocalOwnerEmail}=require("../shared/local-owner-auth");
const {validateLocalSource,loadPinnedLocalSource,workspaceBindingIdentity}=require("./local-source"),{sourceManifest,storageDigest}=require("../shared/local-index-manifest");
const {canonicalSourcePath}=require("../shared/source-access-policy"),{verifyRegistryIndexes}=require("./source-registry");
const ROOT=fs.realpathSync(path.resolve(__dirname,"..")),LOCK=".workspace.lock",MANIFEST="backup-manifest.json";
const MAX_DB=1024*1024*1024,FILES=Object.freeze({"config.json":8192,"local-owner.json":1024,"workspace.json":1024,"workspace.sqlite":MAX_DB});
const VECTOR_FILE="primary-vectors.json",ALL_VECTOR_FILE="vectors.json",MAX_VECTOR_BYTES=32*1024*1024,MAX_ALL_VECTOR_BYTES=64*1024*1024;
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
function safeConfig(bytes,{runtimeDir=null,vectorExport=false}={}){
 const config=JSON.parse(bytes.toString("utf8"));
 if(!keys(config,"origin,runtimeDir,source,vector")||(!vectorExport&&(!keys(config.vector,"mode")||config.vector.mode!=="disabled"))||!REF.test(config.source?.ref??""))throw fail("Only vector-disabled, pinned local workspaces are supported");
 const dir=absolute(config.runtimeDir),port=/^http:\/\/127\.0\.0\.1:([1-9][0-9]{3,4})$/.exec(config.origin??"");
 if(runtimeDir!==null&&dir!==runtimeDir||!port||Number(port[1])<1024||Number(port[1])>65535)throw fail("Exact private workspace configuration and loopback origin required");
 validateLocalSource(config.source,dir);if(vectorExport){require("./vector-runtime").validateLocalVector(config.vector,config.origin);if(config.vector.mode==="disabled")throw fail("Primary vector backup requires an existing verified vector mode");}return config;
}
function stateConfig(dir,config){
 const owner=readLocalOwnerBinding({directory:dir}),workspace=JSON.parse(readSmall(dir,"workspace.json",FILES["workspace.json"]).toString("utf8"));
 if(!owner.passwordConfigured||!keys(workspace,"version,identity,namespace")||workspace.version!==1||workspace.identity!==workspaceBindingIdentity(config,owner.subject)||!/^pb-local-[a-f0-9]{16}$/.test(workspace.namespace??""))throw fail("Durable password owner and exact workspace binding required");
 return {owner,workspace};
}
function quiet(dir){
 for(const name of ["folder-repin.json",".folder-repin-recovery.lock",".local-owner.lock","workspace.sqlite-journal","workspace.sqlite-wal","workspace.sqlite-shm"])if(exists(path.join(dir,name)))throw fail("Workspace has a pending journal, owner operation or SQLite sidecar. Stop and recover/checkpoint it first; no files changed");
}
function ensureDatabase(dir,config,{mutate=false,destination=null,vectorExport=false}={}){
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
  try{roots=verifyRegistryIndexes(db,{primarySource:config.source,ownerSubject:owner.subject,workspaceIdentity:workspace.identity,...(vectorExport?{primaryVector:{namespace:workspace.namespace,vector:config.vector,allSources:vectorExport==="all"}}:{})});}catch(e){if(vectorExport&&e?.code==="LOCAL_SOURCE_REGISTRY_REFUSED")throw fail(e.message);throw fail("Private source registry or candidate index failed verification; backup/restore refused");}
  try{require("./local-source-history").verifyLocalHistoryBindings(db,{ownerSubject:owner.subject,workspaceIdentity:workspace.identity,primarySlug:config.source.slug});}catch{throw fail("Private source-scoped history failed verification; backup/restore refused");}
  try{require("./local-researcher").verifyResearchJobBindings(db,{ownerSubject:owner.subject,ownerGeneration:owner.generation,primarySlug:config.source.slug});}catch{throw fail("Private Researcher job binding failed verification");}
  try{require("./team-metadata").verifyTeamMetadata(db,{ownerSubject:owner.subject,workspaceIdentity:workspace.identity});}catch{throw fail("Private team metadata failed verification");}
  try{require("./local-members").verifyMemberBindings(db,{ownerSubject:owner.subject,workspaceIdentity:workspace.identity});}catch{throw fail("Private member metadata failed verification");}
  try{require("./team-memberships").verifyMemberships(db,{ownerSubject:owner.subject,workspaceIdentity:workspace.identity});}catch{throw fail("Private team membership failed verification");}
  try{require("./team-source-permissions").verifyPermissions(db,{ownerSubject:owner.subject,workspaceIdentity:workspace.identity});}catch{throw fail("Private team source permission failed verification");}
  try{require("./project-groups").verifyProjectGroups(db,{ownerSubject:owner.subject,workspaceIdentity:workspace.identity});}catch{throw fail("Private project group metadata failed verification");}
  try{require("./group-dependencies").verifyDependencyEvidence(db,{ownerSubject:owner.subject,workspaceIdentity:workspace.identity});}catch{throw fail("Private group dependency evidence failed verification");}
  try{require("./group-history").verifyGroupHistory(db,{ownerSubject:owner.subject,workspaceIdentity:workspace.identity});}catch{throw fail("Private group history failed verification");}
  try{require("./group-api-grants").verifyGroupGrants(db,{ownerSubject:owner.subject,workspaceIdentity:workspace.identity});}catch{throw fail("Private group API grants failed verification");}
  if(destination!==null&&roots.some(root=>overlap(root,destination)))throw fail("Choose backup/restore destination outside every registered source");
  if(mutate){
   // Preserve index, chat, profile, ledgers and completed research. No copied
   // authority is allowed to dispatch side effects after restore.
   db.exec("PRAGMA synchronous=FULL; BEGIN IMMEDIATE");
   const table=name=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name),now=Date.now();
   try{
    if(table("local_source_activation"))db.prepare("UPDATE local_source_activation SET enabled=0,version=version+1,updated_at=? WHERE enabled=1").run(now);
    require("./group-dependencies").clearRestoredDependencyEvidence(db);
    require("./team-source-permissions").revokePermissions(db);
    require("./team-memberships").revokeMemberships(db,now);
    require("./local-members").revokeRestoredMembers(db,now);
    if(table("local_api_grants"))db.prepare("UPDATE local_api_grants SET revoked_at=COALESCE(revoked_at,?)").run(now);
    if(table("local_group_api_grants"))db.prepare("UPDATE local_group_api_grants SET revoked_at=COALESCE(revoked_at,?)").run(now);
    if(table("local_workload_settings"))db.exec("UPDATE local_workload_settings SET settings_json='{\"enabled\":false}',version=version+1");
    if(table("local_smtp_settings"))db.exec("DELETE FROM local_smtp_settings");
    if(table("local_research_schedules"))db.exec("UPDATE local_research_schedules SET state='paused',reason='WORKER_INTERRUPTED',version=version+1 WHERE state='active'");
    if(table("local_research_schedule_runs"))db.prepare("UPDATE local_research_schedule_runs SET state='interrupted',reason='WORKER_INTERRUPTED',lease=NULL,finished_at=? WHERE state='running'").run(now);
    if(table("local_source_index_queue"))db.exec("UPDATE local_source_index_queue SET state='cancelled',reason='RESTORED_APPROVAL_REQUIRED',lease=NULL,next_due=NULL WHERE state IN ('initial_required','initial_running','update_due') OR policy='tracked-branch' AND state='ready'");
    if(table("local_research_jobs"))db.prepare("UPDATE local_research_jobs SET state='interrupted',stage='interrupted',reason='WORKER_INTERRUPTED',lease=NULL,updated_at=? WHERE state IN ('queued','running')").run(now);
    db.exec("COMMIT");
   }catch(e){db.exec("ROLLBACK");throw e;}integrity();
   try{require("./local-members").verifyMemberBindings(db,{ownerSubject:owner.subject,workspaceIdentity:workspace.identity});}catch{throw fail("Restored member metadata failed verification");}
   try{require("./team-memberships").verifyMemberships(db,{ownerSubject:owner.subject,workspaceIdentity:workspace.identity});}catch{throw fail("Restored team membership failed verification");}
   try{require("./team-source-permissions").verifyPermissions(db,{ownerSubject:owner.subject,workspaceIdentity:workspace.identity});}catch{throw fail("Restored team source permission failed verification");}
   try{require("./project-groups").verifyProjectGroups(db,{ownerSubject:owner.subject,workspaceIdentity:workspace.identity});}catch{throw fail("Restored project group metadata failed verification");}
   try{require("./group-dependencies").verifyDependencyEvidence(db,{ownerSubject:owner.subject,workspaceIdentity:workspace.identity});}catch{throw fail("Restored group dependency evidence failed verification");}
   try{require("./group-history").verifyGroupHistory(db,{ownerSubject:owner.subject,workspaceIdentity:workspace.identity});}catch{throw fail("Restored group history failed verification");}
   try{require("./group-api-grants").verifyGroupGrants(db,{ownerSubject:owner.subject,workspaceIdentity:workspace.identity});}catch{throw fail("Restored group API grants failed verification");}
   if(storageDigest(db,slug)!==row.storage_digest)throw fail("Restored primary index changed during recovery");
   try{verifyRegistryIndexes(db,{primarySource:config.source,ownerSubject:owner.subject,workspaceIdentity:workspace.identity,...(vectorExport?{primaryVector:{namespace:workspace.namespace,vector:config.vector,allSources:vectorExport==="all"}}:{})});}catch{throw fail("Restored candidate indexes changed during recovery");}
   try{require("./local-source-history").verifyLocalHistoryBindings(db,{ownerSubject:owner.subject,workspaceIdentity:workspace.identity,primarySlug:config.source.slug});}catch{throw fail("Restored source-scoped history failed verification");}
   try{require("./local-researcher").verifyResearchJobBindings(db,{ownerSubject:owner.subject,ownerGeneration:owner.generation,primarySlug:config.source.slug});}catch{throw fail("Restored Researcher job binding failed verification");}
  }
  return {sourceDigest:row.source_digest,storageDigest:row.storage_digest,fileCount:row.file_count};
 }finally{db.close();}
}
function vectorProofs(dir,config){const {owner,workspace}=stateConfig(dir,config),db=new DatabaseSync(path.join(dir,"workspace.sqlite"),{readOnly:true});try{return require("./source-registry").allVectorBackupProofs(db,config,owner.subject,workspace);}finally{db.close();}}
function vectorSnapshot(dir,config,sourceId=null){
 const {owner,workspace}=stateConfig(dir,config),db=new DatabaseSync(path.join(dir,"workspace.sqlite"),{readOnly:true});
 try{
  const registry=require("./source-registry"),proof=sourceId===null?registry.primaryVectorBackupProof(db,config,owner.subject,workspace):registry.allVectorBackupProofs(db,config,owner.subject,workspace).find(x=>x.sourceId===sourceId);if(!proof)throw fail("Exact vector source proof unavailable");const entries=db.prepare("SELECT path,blob_hash AS blobHash,content_hash AS contentHash FROM local_index_files WHERE slug=? ORDER BY path").all(proof.slug);
  const materialize=require("../shared/local-index-manifest").materializer(proof.slug,proof.ref,entries,2),body=require("../runtime/graph-search").body,rows=db.prepare("SELECT path,title,content,teams,category FROM wiki_search WHERE path LIKE ? ORDER BY path LIMIT 1001").all(proof.slug+"/%");
  if(rows.length!==entries.length||rows.length>1000)throw fail("Exact approved primary vector source rows unavailable");
  const pages=rows.map(row=>{const page=materialize(row);if(!page)throw fail("Primary vector page integrity mismatch");const content=proof.mode==="semantic-bge"?body(page,proof.ref):page.content;if(typeof content!=="string")throw fail("Primary vector page integrity mismatch");return {path:page.path,content};});
  return {binding:proof,pages};
 }finally{db.close();}
}
function verifyVectorBundle(bundle,snapshot){
 const {binding,pages}=snapshot,{proof}=binding,semantic=binding.mode==="semantic-bge",{splitEmbeddingChunks}=require("../runtime/semantic"),{lexicalVector}=require("../runtime/knowledge"),{containsCredential}=require("../runtime/history");
 if(!keys(bundle,"format,binding,rows")||bundle.format!=="project-brain-primary-vector-v1"||JSON.stringify(bundle.binding)!==JSON.stringify(binding)||!Array.isArray(bundle.rows)||bundle.rows.length!==proof.count||bundle.rows.length>(semantic?2600:2000))throw fail("Primary vector bundle proof mismatch");
 const chunks=pages.flatMap(p=>semantic?splitEmbeddingChunks(p.content).map((content,chunk)=>({path:p.path,content,chunk})):[{...p,chunk:0}]),expected=new Map(chunks.map(p=>[hash(p.path+":"+p.chunk),p]));
 if(chunks.length!==proof.count||expected.size!==chunks.length||hash(JSON.stringify(chunks.map(p=>JSON.stringify([p.path,p.chunk,hash(p.content)])).sort()))!==proof.snapshotDigest)throw fail("Primary vector bundle snapshot mismatch");
 const digest=vector=>hash(JSON.stringify(vector.map(Math.fround)));
 for(const row of bundle.rows){const p=expected.get(row?.id),v=row?.vector;if(!keys(row,"id,path,chunk,chunkHash,vectorDigest,vector")||!p||row.path!==p.path||canonicalSourcePath(row.path)!==binding.slug||containsCredential(row.path)||row.chunk!==p.chunk||row.chunkHash!==hash(p.content)||!Array.isArray(v)||v.length!==proof.dimensions||v.some(x=>typeof x!=="number"||!Number.isFinite(x)||Math.fround(x)!==x)||row.vectorDigest!==digest(v)||semantic&&Math.abs(Math.hypot(...v)-1)>0.05||!semantic&&digest(v)!==digest(lexicalVector(p.content)))throw fail("Primary vector bundle row integrity mismatch");expected.delete(row.id);}
 if(expected.size)throw fail("Primary vector bundle missing rows");
 return true;
}
async function exportPrimaryVector(dir,config,{vectorRequest=fetch,embeddingRequest=fetch}={}){
 const snapshot=vectorSnapshot(dir,config),{binding,pages}=snapshot,{workspace}=stateConfig(dir,config),{adapter}=await require("./vector-runtime").createLocalVector({vector:config.vector,namespace:workspace.namespace,request:vectorRequest,embeddingRequest});
 if(!adapter)throw fail("Primary vector adapter unavailable");
 const rows=await adapter.exportSnapshot(binding.slug,binding.ref,pages,binding.proof),bundle={format:"project-brain-primary-vector-v1",binding,rows};verifyVectorBundle(bundle,snapshot);
 const bytes=Buffer.from(JSON.stringify(bundle)+"\n");if(bytes.length>MAX_VECTOR_BYTES)throw fail("Primary vector backup exceeds byte limit");return bytes;
}
function verifyVectorBundleSet(bundle,dir,config,all){
 if(!all){verifyVectorBundle(bundle,vectorSnapshot(dir,config));return {count:bundle.rows.length,sources:1};}
 const proofs=vectorProofs(dir,config);if(!keys(bundle,"format,sources")||bundle.format!=="project-brain-all-vectors-v1"||!Array.isArray(bundle.sources)||bundle.sources.length!==proofs.length||proofs.length>50)throw fail("Exact complete vector source list required");
 let count=0;for(let i=0;i<proofs.length;i++){const member=bundle.sources[i];if(JSON.stringify(member?.binding)!==JSON.stringify(proofs[i])||Buffer.byteLength(JSON.stringify(member))>MAX_VECTOR_BYTES)throw fail("Vector source bundle mismatch or byte cap exceeded");verifyVectorBundle(member,vectorSnapshot(dir,config,proofs[i].sourceId));count+=member.rows.length;}
 return {count,sources:proofs.length};
}
async function exportAllVectors(dir,config,{vectorRequest=fetch,embeddingRequest=fetch}={}){
 const proofs=vectorProofs(dir,config),{workspace}=stateConfig(dir,config),{adapter}=await require("./vector-runtime").createLocalVector({vector:config.vector,namespace:workspace.namespace,request:vectorRequest,embeddingRequest});if(!adapter||proofs.length>50)throw fail("Verified vector sources unavailable");
 const sources=[];let bytes=0;for(const binding of proofs){const snapshot=vectorSnapshot(dir,config,binding.sourceId),rows=await adapter.exportSnapshot(binding.slug,binding.ref,snapshot.pages,binding.proof),member={format:"project-brain-primary-vector-v1",binding,rows};verifyVectorBundle(member,snapshot);const size=Buffer.byteLength(JSON.stringify(member));if(size>MAX_VECTOR_BYTES||(bytes+=size)>MAX_ALL_VECTOR_BYTES)throw fail("Vector backup byte cap exceeded");sources.push(member);}
 const output=Buffer.from(JSON.stringify({format:"project-brain-all-vectors-v1",sources})+"\n");if(output.length>MAX_ALL_VECTOR_BYTES)throw fail("Vector backup aggregate byte cap exceeded");return output;
}
function acquireExisting(dir){
 const id=randomUUID(),file=path.join(dir,LOCK),bytes=Buffer.from("backup "+id+"\n");
 try{writeNew(dir,LOCK,bytes);syncDir(dir);}catch(e){if(e.code==="EEXIST")throw fail("Stop the workspace first; existing lock retained");throw e;}
 return ()=>{if(!readSmall(dir,LOCK,1024).equals(bytes))throw fail("Workspace lock changed; retained");fs.unlinkSync(file);syncDir(dir);};
}
function manifestBytes(dir){return readSmall(dir,MANIFEST,8192);}
function verifyManifest(dir){
 const bytes=manifestBytes(dir),m=JSON.parse(bytes.toString("utf8"));
 if(m.format==="project-brain-local-backup-v3-all-vectors")throw fail("All-vector backup requires the explicit restore:vectors command");
 if(m.format==="project-brain-local-backup-v2-primary-vector")throw fail("Primary vector backup requires the explicit restore:primary-vector command");
 if(!keys(m,"format,createdAt,source,ref,index,files")||m.format!=="project-brain-local-backup-v1"||!Number.isSafeInteger(m.createdAt)||!REF.test(m.ref??"")||typeof m.source!=="string"||!keys(m.index,"sourceDigest,storageDigest,fileCount")||!SHA.test(m.index.sourceDigest??"")||!SHA.test(m.index.storageDigest??"")||!Number.isSafeInteger(m.index.fileCount)||m.index.fileCount<1||m.index.fileCount>1000||!Array.isArray(m.files)||m.files.length!==Object.keys(FILES).length)throw fail("Invalid or incomplete private backup manifest");
 if(fs.readdirSync(dir).sort().join(",")!==[...Object.keys(FILES),MANIFEST].sort().join(","))throw fail("Backup has missing or unexpected entries");
 for(const [i,name] of Object.keys(FILES).entries()){const entry=m.files[i];if(!keys(entry,"name,size,sha256")||entry.name!==name||!Number.isSafeInteger(entry.size)||entry.size<1||entry.size>FILES[name]||!SHA.test(entry.sha256??""))throw fail("Invalid backup manifest entry");}
 return {m,bytes};
}
function sameIndex(a,b){return a.sourceDigest===b.sourceDigest&&a.storageDigest===b.storageDigest&&a.fileCount===b.fileCount;}
function sanitize(e){return e?.code==="LOCAL_BACKUP_REFUSED"?e:fail("Backup/restore refused; original workspace was not replaced. Check private paths, stopped state, and verified snapshot");}
async function backupWorkspace({configFile,destination,ask,write,vectorExport=false,vectorRequest=fetch,embeddingRequest=fetch}={}){
 if(typeof ask!=="function"||typeof write!=="function")throw fail("Explicit private terminal approval required");
 let release;
 try{
  if(path.basename(configFile)!=="config.json")throw fail("Use the exact private runtime config.json");
  const dir=privateDirectory(path.dirname(absolute(configFile)));release=acquireExisting(dir);quiet(dir);
  const original=readSmall(dir,"config.json",FILES["config.json"]),config=safeConfig(original,{runtimeDir:dir,vectorExport});stateConfig(dir,config);
  const target=newDirectory(destination,[dir,config.source.sourceRoot]),index=ensureDatabase(dir,config,{destination:target,vectorExport});
  write("Sensitive backup includes owner password hash, private configuration, indexed evidence, history and database records. External source, provider/SMTP credential files, environment, and extension ZIP are excluded. No encryption; keep the destination on trusted encrypted storage."+(vectorExport?" Vector export adds sensitive numeric evidence; use the matching explicit vector restore command.":""));
  const approval=vectorExport?"BACKUP VECTOR":"BACKUP";if(await ask("Copy this stopped workspace to the specified NEW private directory? Type "+approval+": ")!==approval)throw fail("Backup cancelled; no destination created");
  quiet(dir);stateConfig(dir,config);if(!readSmall(dir,"config.json",FILES["config.json"]).equals(original)||!sameIndex(index,ensureDatabase(dir,config,{destination:target,vectorExport})))throw fail("Workspace changed during approval");
  const all=vectorExport==="all",vectorFile=all?ALL_VECTOR_FILE:VECTOR_FILE,vectorMax=all?MAX_ALL_VECTOR_BYTES:MAX_VECTOR_BYTES;
  const vectorBytes=vectorExport?await (all?exportAllVectors:exportPrimaryVector)(dir,config,{vectorRequest,embeddingRequest}):null;
  newDirectory(target,[dir,config.source.sourceRoot]);fs.mkdirSync(target,{mode:0o700});syncDir(path.dirname(target));
  const files=Object.entries(FILES).map(([name,max])=>copyChecked(dir,target,name,max));
  const copied=safeConfig(readSmall(target,"config.json",FILES["config.json"]),{runtimeDir:dir,vectorExport});stateConfig(target,copied);
  if(!sameIndex(index,ensureDatabase(target,copied,{vectorExport})))throw fail("Copied SQLite snapshot did not verify");
  for(const entry of files){copyChecked(target,null,entry.name,FILES[entry.name],entry);copyChecked(dir,null,entry.name,FILES[entry.name],entry);}
  if(vectorBytes){verifyVectorBundleSet(JSON.parse(vectorBytes.toString("utf8")),target,copied,all);writeNew(target,vectorFile,vectorBytes);files.push(copyChecked(target,null,vectorFile,vectorMax));}
  quiet(dir);
  writeNew(target,MANIFEST,JSON.stringify({format:all?"project-brain-local-backup-v3-all-vectors":vectorExport?"project-brain-local-backup-v2-primary-vector":"project-brain-local-backup-v1",createdAt:Date.now(),source:config.source.slug,ref:config.source.ref,index,files},null,2)+"\n");syncDir(target);
  write("Verified private backup complete. Keep every file together; checksum detects corruption, not a malicious replacement.");return {status:"backed-up",ref:config.source.ref,fileCount:index.fileCount,...(vectorExport?{vectorExport:true}: {})};
 }catch(e){throw sanitize(e);}finally{if(release)release();}
}
function verifyVectorBackup(backup,all=false){
 try{
  const dir=privateDirectory(backup),manifest=manifestBytes(dir),m=JSON.parse(manifest.toString("utf8")),vectorFile=all?ALL_VECTOR_FILE:VECTOR_FILE,vectorMax=all?MAX_ALL_VECTOR_BYTES:MAX_VECTOR_BYTES,limits={...FILES,[vectorFile]:vectorMax};
  if(!keys(m,"format,createdAt,source,ref,index,files")||m.format!==(all?"project-brain-local-backup-v3-all-vectors":"project-brain-local-backup-v2-primary-vector")||!Number.isSafeInteger(m.createdAt)||!Array.isArray(m.files)||m.files.length!==Object.keys(limits).length||fs.readdirSync(dir).sort().join(",")!==[...Object.keys(limits),MANIFEST].sort().join(","))throw fail("Invalid primary vector backup manifest");
  for(const [i,name] of Object.keys(limits).entries()){const entry=m.files[i];if(!keys(entry,"name,size,sha256")||entry.name!==name||!Number.isSafeInteger(entry.size)||entry.size<1||entry.size>limits[name]||!SHA.test(entry.sha256??""))throw fail("Invalid primary vector backup member");copyChecked(dir,null,name,limits[name],entry);}
  const config=safeConfig(readSmall(dir,"config.json",FILES["config.json"]),{vectorExport:all?"all":true});if(m.source!==config.source.slug||m.ref!==config.source.ref||!sameIndex(m.index,ensureDatabase(dir,config,{vectorExport:all?"all":true})))throw fail("Primary vector backup SQLite proof mismatch");
  const vectorBytes=readSmall(dir,vectorFile,vectorMax),entry=m.files.find(x=>x.name===vectorFile);if(hash(vectorBytes)!==entry.sha256||vectorBytes.length!==entry.size)throw fail("Primary vector backup checksum changed");const bundle=JSON.parse(vectorBytes.toString("utf8"));const verified=verifyVectorBundleSet(bundle,dir,config,all);
  for(const member of m.files)copyChecked(dir,null,member.name,limits[member.name],member);if(!manifestBytes(dir).equals(manifest))throw fail("Primary vector backup manifest changed");
  return {status:"verified",ref:m.ref,vectorCount:verified.count,...(all?{vectorSources:verified.sources}:{}),restoreSupported:true};
 }catch(e){throw sanitize(e);}
}
const verifyPrimaryVectorBackup=backup=>verifyVectorBackup(backup,false),verifyAllVectorBackup=backup=>verifyVectorBackup(backup,true);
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
async function restorePrimaryVectorWorkspace({backup,destination,port,ask,write,vectorRequest=fetch,embeddingRequest=fetch,allVectors=false}={}){
 if(typeof ask!=="function"||typeof write!=="function")throw fail("Explicit private terminal approval required");
 try{
  const vectorExport=allVectors?"all":true,vectorFile=allVectors?ALL_VECTOR_FILE:VECTOR_FILE,vectorMax=allVectors?MAX_ALL_VECTOR_BYTES:MAX_VECTOR_BYTES;
  const dir=privateDirectory(backup),manifest=manifestBytes(dir),m=JSON.parse(manifest.toString("utf8"));verifyVectorBackup(dir,allVectors);
  const config=safeConfig(readSmall(dir,"config.json",FILES["config.json"]),{vectorExport});
  if(!Number.isInteger(port)||port<1024||port>65535||config.origin==="http://127.0.0.1:"+port)throw fail("Choose a distinct loopback port 1024–65535 for the restored copy");
  const target=newDirectory(destination,[dir,config.runtimeDir,config.source.sourceRoot]),next={...config,runtimeDir:target,origin:"http://127.0.0.1:"+port};
  require("./vector-runtime").validateLocalVector(next.vector,next.origin);
  if(!sameIndex(m.index,ensureDatabase(dir,config,{destination:target,vectorExport})))throw fail("Vector backup index mismatch");
  write("Restore into a NEW private runtime and freshly generated isolated collection namespace using the same configured loopback service/model. No embeddings or original collection writes/deletes. Copied access grants, team admission, provider/SMTP and schedules will be disabled by the existing restore policy; partial failure is retained locked.");
  if(await ask("Verify exact pinned source and restore to new isolated namespace? Type RESTORE VECTOR: ")!=="RESTORE VECTOR")throw fail("Vector restore cancelled; no destination created");
  const pinned=await loadPinnedLocalSource(config.source);if(pinned.ref!==config.source.ref||sourceManifest(pinned.slug,pinned.files).digest!==m.index.sourceDigest)throw fail("Approved source no longer matches the backed-up revision");
  if(!manifestBytes(dir).equals(manifest))throw fail("Backup manifest changed during approval");verifyVectorBackup(dir,allVectors);
  const vectorBytes=readSmall(dir,vectorFile,vectorMax),vectorMember=m.files.find(x=>x.name===vectorFile);if(hash(vectorBytes)!==vectorMember.sha256||vectorBytes.length!==vectorMember.size)throw fail("Vector backup checksum changed");
  const bundle=JSON.parse(vectorBytes.toString("utf8"));newDirectory(target,[dir,config.runtimeDir,config.source.sourceRoot]);fs.mkdirSync(target,{mode:0o700});syncDir(path.dirname(target));writeNew(target,LOCK,"incomplete-vector-restore "+randomUUID()+"\n");syncDir(target);
  for(const name of Object.keys(FILES)){const entry=m.files.find(x=>x.name===name);copyChecked(dir,target,name,FILES[name],entry);}
  if(!sameIndex(m.index,ensureDatabase(target,config,{vectorExport})))throw fail("Copied vector backup SQLite proof mismatch");
  const before=stateConfig(target,config),verified=verifyVectorBundleSet(bundle,target,config,allVectors),members=allVectors?bundle.sources:[bundle];
  const sourceCheck=new DatabaseSync(path.join(target,"workspace.sqlite"),{readOnly:true});try{require("./source-registry").verifyPrimaryVectorRestoreSource(sourceCheck,config,before.owner.subject,before.workspace);}finally{sourceCheck.close();}
  const newWorkspace={...before.workspace,namespace:"pb-local-"+randomUUID().replace(/-/g,"").slice(0,16)}, {adapter}=await require("./vector-runtime").createLocalVector({vector:next.vector,namespace:newWorkspace.namespace,request:vectorRequest,embeddingRequest});
  if(!adapter||newWorkspace.namespace===before.workspace.namespace)throw fail("Fresh isolated vector namespace required");
  const imported=new Map();for(const member of members){const snapshot=vectorSnapshot(target,config,member.binding.sourceId),proof=await adapter.importSnapshot(snapshot.binding.slug,snapshot.binding.ref,snapshot.pages,snapshot.binding.proof,member.rows);imported.set(member.binding.sourceId,proof);}
  const primaryId=members[0].binding.sourceId,newProof=imported.get(primaryId),candidateProofs=new Map(imported);candidateProofs.delete(primaryId);
  // Copy-only authority updates; the incomplete lock persists through every
  // failure/crash and the original backup/service namespace is never mutated.
  configureLocalOwnerEmail({directory:target,email:before.owner.email});
  const after=stateConfig(target,next);if(after.owner.subject!==before.owner.subject||after.owner.generation===before.owner.generation)throw fail("Restored owner authority could not be rotated");
  const db=new DatabaseSync(path.join(target,"workspace.sqlite"));try{db.exec("PRAGMA synchronous=FULL; BEGIN IMMEDIATE");try{require("./source-registry").rebindPrimaryVectorRestore(db,next,after.owner.subject,before.workspace,newWorkspace,newProof,candidateProofs);db.exec("COMMIT");}catch(e){db.exec("ROLLBACK");throw e;}}finally{db.close();}
  for(const [name,value] of [["workspace.json",newWorkspace],["config.json",next]]){const temp=".vector-restore-"+randomUUID();writeNew(target,temp,JSON.stringify(value,null,2)+"\n");fs.renameSync(path.join(target,temp),path.join(target,name));syncDir(target);}
  if(!sameIndex(m.index,ensureDatabase(target,next,{mutate:true,vectorExport})))throw fail("Restored vector index integrity failed");
  for(const [sourceId,proof] of imported){const restored=vectorSnapshot(target,next,sourceId);if(JSON.stringify(restored.binding.proof)!==JSON.stringify(proof))throw fail("Restored vector proof binding changed");await adapter.verifySnapshot(restored.binding.slug,restored.binding.ref,restored.pages);await adapter.verifyProof(restored.binding.slug,restored.binding.ref,proof);}
  const finalPinned=await loadPinnedLocalSource(next.source);if(finalPinned.ref!==next.source.ref||sourceManifest(finalPinned.slug,finalPinned.files).digest!==m.index.sourceDigest)throw fail("Approved source changed during vector restore");
  const finalSource=new DatabaseSync(path.join(target,"workspace.sqlite"),{readOnly:true});try{require("./source-registry").verifyPrimaryVectorRestoreSource(finalSource,next,after.owner.subject,newWorkspace);}finally{finalSource.close();}
  syncDir(target);fs.unlinkSync(path.join(target,LOCK));syncDir(target);write("Verified isolated vector restore complete. Restart the new private runtime explicitly; configure fresh credentials and grants only as needed.");
  return {status:"restored",ref:config.source.ref,fileCount:m.index.fileCount,configFile:path.join(target,"config.json"),vectorCount:verified.count,...(allVectors?{vectorSources:verified.sources}:{})};
 }catch(e){throw sanitize(e);}
}
async function main(){
 process.umask(0o077);const [op,input,destination,port,...extra]=process.argv.slice(2);
 if(!process.stdin.isTTY||!process.stdout.isTTY||extra.length||!input||!((op==="verify-primary-vector"||op==="verify-vectors")&&destination===undefined&&(port===undefined)||(op==="backup"||op==="backup-primary-vector"||op==="backup-vectors")&&destination&&port===undefined||(op==="restore"||op==="restore-primary-vector"||op==="restore-vectors")&&destination&&/^\d{4,5}$/.test(port??"")))throw fail("Use a private interactive terminal: backup/backup-primary-vector/backup-vectors <config.json> <new-backup> OR verify-primary-vector/verify-vectors <backup> OR restore/restore-primary-vector/restore-vectors <backup> <new-runtime> <new-port>");
 const rl=require("node:readline/promises").createInterface({input:process.stdin,output:process.stdout}),io={ask:q=>rl.question(q),write:message=>process.stdout.write(message+"\n")};
 try{if(op==="verify-primary-vector"||op==="verify-vectors")io.write(JSON.stringify(verifyVectorBackup(input,op==="verify-vectors")));else if(op==="backup"||op==="backup-primary-vector"||op==="backup-vectors")await backupWorkspace({configFile:input,destination,...io,vectorExport:op==="backup-vectors"?"all":op==="backup-primary-vector"});else await (op==="restore-primary-vector"||op==="restore-vectors"?restorePrimaryVectorWorkspace:restoreWorkspace)({backup:input,destination,port:Number(port),...io,allVectors:op==="restore-vectors"});}finally{rl.close();}
}
if(require.main===module)main().catch(e=>{console.error(sanitize(e).message);process.exitCode=1;});
module.exports={backupWorkspace,restoreWorkspace,verifyPrimaryVectorBackup,verifyAllVectorBackup,restorePrimaryVectorWorkspace};
