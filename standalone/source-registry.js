"use strict";
const fs=require("node:fs"),path=require("node:path"),{randomUUID,createHash}=require("node:crypto"),{execFileSync}=require("node:child_process"),{DatabaseSync}=require("node:sqlite");
const {inside}=require("../shared/project-layout"),{readLocalOwnerBinding}=require("../shared/local-owner-auth"),{validateLocalSource,loadPinnedLocalSource,sourceKind,workspaceSourceIdentity,workspaceBindingIdentity}=require("./local-source");
const {validateLocalVector,createLocalVector}=require("./vector-runtime"),{createKnowledge}=require("../runtime/knowledge");
const {loadApprovedFolderSource}=require("../shared/approved-folder-source"),{sourceManifest,storageDigest,changes}=require("../shared/local-index-manifest"),{canonicalSourcePath}=require("../shared/source-access-policy"),{containsCredential}=require("../runtime/history");
const {modeLabel,readMode,storeMode,verifySnapshot:verifyVectorSnapshot,verifyNoExternalVectorModes}=require("./source-vector-proof");
const {publicGitHubOrigin,publicGitHubSyncAvailable}=require("./approved-github-sync");
const ROOT=fs.realpathSync(path.resolve(__dirname,"..")),LOCK=".workspace.lock",MAX_SOURCES=50,MAX_ACTIVE=8;
const SLUG=/^[a-z0-9][a-z0-9-]{0,63}$/,SHA=/^[a-f0-9]{64}$/,REF=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/,ID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const fail=message=>Object.assign(Error(message),{code:"LOCAL_SOURCE_REGISTRY_REFUSED"});
const keys=(v,k)=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).sort().join(",")===k.split(",").sort().join(",");
const hash=v=>createHash("sha256").update(v).digest("hex");
const overlap=(a,b)=>inside(a,b)||inside(b,a);
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const canonical=(v)=>typeof v==="string"&&path.isAbsolute(v)&&path.resolve(v)===v&&!/[\x00-\x1f\x7f]/.test(v)&&v.length<=4096;
function exists(file){try{fs.lstatSync(file);return true;}catch(e){if(e.code==="ENOENT")return false;throw e;}}
function directory(value,{privateDir=false}={}){if(!canonical(value)||fs.realpathSync(value)!==value)throw fail("Canonical absolute directory required");const st=fs.lstatSync(value);if(!st.isDirectory()||st.isSymbolicLink()||privateDir&&(st.uid!==process.getuid()||(st.mode&0o077)!==0))throw fail("Canonical owner-only runtime or approved source directory required");return value;}
function privateFile(dir,name,max){const file=path.join(dir,name),fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);try{const st=fs.fstatSync(fd);if(!st.isFile()||st.uid!==process.getuid()||st.nlink!==1||(st.mode&0o077)!==0||st.size<1||st.size>max)throw fail("Private runtime file required");const bytes=fs.readFileSync(fd),end=fs.fstatSync(fd);if(bytes.length!==st.size||end.size!==st.size||end.ino!==st.ino||end.mtimeMs!==st.mtimeMs||end.ctimeMs!==st.ctimeMs)throw fail("Private runtime file changed");return bytes;}finally{fs.closeSync(fd);}}
function syncDir(dir){const fd=fs.openSync(dir,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function lock(dir,record=null,name=LOCK){const file=path.join(dir,name),value=Buffer.from(record?JSON.stringify(record)+"\n":"source-registry "+randomUUID()+"\n");let fd;try{fd=fs.openSync(file,fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW,0o600);}catch(e){if(e.code==="EEXIST")throw fail("Stop the workspace first; existing lock retained");throw e;}try{fs.writeFileSync(fd,value);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}syncDir(dir);return ()=>{if(!privateFile(dir,name,1024).equals(value))throw fail("Workspace lock changed; retained");fs.unlinkSync(file);syncDir(dir);};}
function quiet(dir,{recover=false}={}){for(const name of ["folder-repin.json",".folder-repin-recovery.lock",".local-owner.lock","workspace.sqlite-journal","workspace.sqlite-wal","workspace.sqlite-shm"])if(exists(path.join(dir,name))){if(recover&&name==="workspace.sqlite-journal"){const st=fs.lstatSync(path.join(dir,name));if(st.isFile()&&!st.isSymbolicLink()&&st.uid===process.getuid()&&st.nlink===1&&(st.mode&0o077)===0)continue;}throw fail("Stop and resolve pending workspace/owner/index recovery first; no lock or journal is removed");}}
function validOrigin(value){if(value===null)return true;if(typeof value!=="string"||value.length>2048||!value.startsWith("https://")||/[\x00-\x20\x7f]/.test(value))return false;try{const u=new URL(value);return u.protocol==="https:"&&!!u.hostname&&!u.username&&!u.password&&!u.search&&!u.hash&&!value.includes("@")&&!value.includes("?")&&!value.includes("#")&&!containsCredential(value);}catch{return false;}}
function label(value){if(typeof value!=="string"||value!==value.trim()||value!==value.normalize("NFC")||value.length<1||value.length>80||/[\p{Cc}\p{Cf}]/u.test(value)||containsCredential(value))throw fail("Choose a non-sensitive display label of 1–80 characters");return value;}
function branchValid(value){return typeof value==="string"&&value.length<=128&&!containsCredential(value)&&/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(value)&&!value.includes("..")&&!value.includes("//")&&!value.endsWith("/")&&!value.split("/").some(x=>x.startsWith(".")||x.endsWith(".")||x.endsWith(".lock"));}
function pathOf(source){return sourceKind(source)==="git"?source.checkoutDir:source.folderDir;}
function folderBindingValid(value){return keys(value,"folderDevice,folderInode,rootDevice,rootInode")&&Object.values(value).every(v=>typeof v==="string"&&/^\d{1,30}$/.test(v));}
function shape(source){
 if(!source||source.approvedSource!==true||!SLUG.test(source.slug??"")||!REF.test(source.ref??"")||!canonical(source.sourceRoot)||!canonical(pathOf(source))||!inside(source.sourceRoot,pathOf(source)))throw fail("Invalid approved source registry record");
 if(sourceKind(source)==="git"){if(!keys(source,"approvedSource,checkoutDir,expectedOrigin,ref,slug,sourceRoot")||!validOrigin(source.expectedOrigin))throw fail("Invalid approved Git source registry record");}
 else if(!keys(source,"approvedSource,expectedBinding,folderDir,kind,ref,slug,sourceRoot")||!SHA.test(source.ref)||!folderBindingValid(source.expectedBinding))throw fail("Invalid approved folder registry record");
 return source;
}
function physical(source){const root=fs.lstatSync(directory(source.sourceRoot),{bigint:true}),dir=fs.lstatSync(directory(pathOf(source)),{bigint:true});const result={rootDevice:String(root.dev),rootInode:String(root.ino),folderDevice:String(dir.dev),folderInode:String(dir.ino)};if(sourceKind(source)==="local-folder"&&!Object.keys(result).every(k=>result[k]===source.expectedBinding[k]))throw fail("Approved folder identity changed");return result;}
function configState(dir){
 const bytes=privateFile(dir,"config.json",8192),config=JSON.parse(bytes.toString("utf8"));
 const port=/^http:\/\/127\.0\.0\.1:([1-9][0-9]{3,4})$/.exec(config.origin??"");
 if(!keys(config,"origin,runtimeDir,source,vector")||config.runtimeDir!==dir||!port||Number(port[1])<1024||Number(port[1])>65535)throw fail("Exact installer-owned config required");validateLocalVector(config.vector,config.origin);
 shape(config.source);validateLocalSource(config.source,dir);
 const owner=readLocalOwnerBinding({directory:dir}),workspace=JSON.parse(privateFile(dir,"workspace.json",1024).toString("utf8"));
 if(!owner.passwordConfigured||!keys(workspace,"version,identity,namespace")||workspace.version!==1||workspace.identity!==workspaceBindingIdentity(config,owner.subject)||!/^pb-local-[a-f0-9]{16}$/.test(workspace.namespace??""))throw fail("Verified durable owner and legacy workspace binding required");
 return {bytes,config,owner,workspace,binding:physical(config.source)};
}
function published(db,source,{pendingRef=null,pendingLease=null}={}){
 const cp=db.prepare("SELECT ref,state FROM local_knowledge_checkpoint WHERE slug=?").get(source.slug),m=db.prepare("SELECT ref,source_digest,storage_digest,file_count,wiki_format FROM local_index_manifest WHERE slug=?").get(source.slug),build=db.prepare("SELECT state,ref,lease FROM local_knowledge_builds WHERE slug=?").get(source.slug);
 if(cp?.state!=="ready"||cp.ref!==source.ref||m?.ref!==source.ref||m.wiki_format!==2||build?.state==="pending"&&(build.ref!==pendingRef||build.lease!==pendingLease||pendingRef===source.ref||!ID.test(pendingLease??""))||!SHA.test(m.source_digest??"")||!SHA.test(m.storage_digest??"")||!Number.isSafeInteger(m.file_count)||m.file_count<1||m.file_count>1000)throw fail("A verified ready source revision is required");
 const entries=db.prepare("SELECT path,blob_hash AS blobHash,content_hash AS contentHash FROM local_index_files WHERE slug=? ORDER BY path").all(source.slug).sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
 if(entries.length!==m.file_count||entries.some(e=>canonicalSourcePath(e.path)!==source.slug||!SHA.test(e.blobHash)||!SHA.test(e.contentHash))||hash(JSON.stringify(entries))!==m.source_digest||storageDigest(db,source.slug)!==m.storage_digest)throw fail("Published source manifest verification failed");
 return {digest:m.source_digest,count:m.file_count};
}
function tx(db,fn){db.exec("BEGIN IMMEDIATE");try{const result=fn();db.exec("COMMIT");return result;}catch(e){db.exec("ROLLBACK");throw e;}}
function parseRow(row){
 if(!row||!ID.test(row.id??"")||!SLUG.test(row.slug??"")||!["primary","registered","disabled"].includes(row.state)||!["unknown","branch","detached","not-applicable"].includes(row.branch_kind)||!SHA.test(row.source_digest??"")||!Number.isSafeInteger(row.file_count)||row.file_count<1||row.file_count>1000||!Number.isSafeInteger(row.created_at)||!Number.isSafeInteger(row.updated_at))throw fail("Invalid private source registry row");
 if(typeof row.descriptor_json!=="string"||row.descriptor_json.length>16384||typeof row.binding_json!=="string"||row.binding_json.length>1024)throw fail("Invalid registry descriptor size");
 const source=shape(JSON.parse(row.descriptor_json)),binding=JSON.parse(row.binding_json);label(row.display_label);
 if(source.slug!==row.slug||!folderBindingValid(binding)||sourceKind(source)==="local-folder"&&(row.branch_kind!=="not-applicable"||!Object.keys(binding).every(k=>binding[k]===source.expectedBinding[k]))||sourceKind(source)==="git"&&row.branch_kind==="not-applicable"||row.branch_kind==="branch"&&!branchValid(row.branch_name)||row.branch_kind!=="branch"&&row.branch_name!==null||row.state!=="primary"&&row.branch_kind==="unknown")throw fail("Invalid private source registry binding");
 return {...row,source,binding};
}
function allRows(db){const rows=db.prepare("SELECT * FROM local_source_registry ORDER BY created_at,id LIMIT ?").all(MAX_SOURCES+1);if(rows.length<1||rows.length>MAX_SOURCES)throw fail("Invalid private source registry size");return rows.map(parseRow);}
function insert(db,{source,binding,displayLabel,branchKind,branchName,digest,count,state}){const id=randomUUID(),now=Date.now();db.prepare("INSERT INTO local_source_registry(id,slug,display_label,state,descriptor_json,binding_json,branch_kind,branch_name,source_digest,file_count,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)").run(id,source.slug,displayLabel,state,JSON.stringify(source),JSON.stringify(binding),branchKind,branchName,digest,count,now,now);return id;}
function ensureRegistry(db,authority,index){
 const {config,workspace,owner,binding}=authority;
 tx(db,()=>{
  db.exec("CREATE TABLE IF NOT EXISTS local_source_registry_meta (singleton INTEGER PRIMARY KEY CHECK(singleton=1), format INTEGER NOT NULL CHECK(format=1), workspace_identity TEXT NOT NULL, owner_subject TEXT NOT NULL); CREATE TABLE IF NOT EXISTS local_source_registry (id TEXT PRIMARY KEY,slug TEXT NOT NULL UNIQUE,display_label TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('primary','registered','disabled')),descriptor_json TEXT NOT NULL,binding_json TEXT NOT NULL,branch_kind TEXT NOT NULL CHECK(branch_kind IN ('unknown','branch','detached','not-applicable')),branch_name TEXT,source_digest TEXT NOT NULL,file_count INTEGER NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL); CREATE UNIQUE INDEX IF NOT EXISTS local_source_registry_one_primary ON local_source_registry(state) WHERE state='primary'");
  const meta=db.prepare("SELECT format,workspace_identity,owner_subject FROM local_source_registry_meta WHERE singleton=1").get();
  if(!meta){
   if(db.prepare("SELECT count(*) n FROM local_source_registry").get().n!==0)throw fail("Unbound registry metadata cannot be inferred");
   db.prepare("INSERT INTO local_source_registry_meta VALUES(1,1,?,?)").run(workspace.identity,owner.subject);
   insert(db,{source:config.source,binding,displayLabel:config.source.slug,branchKind:sourceKind(config.source)==="git"?"unknown":"not-applicable",branchName:null,digest:index.digest,count:index.count,state:"primary"});
  }else if(meta.format!==1||meta.workspace_identity!==workspace.identity||meta.owner_subject!==owner.subject)throw fail("Source registry belongs to a different workspace or owner");
  const rows=allRows(db),primary=rows.find(r=>r.state==="primary");
  if(!primary||primary.slug!==config.source.slug||!equal(workspaceSourceIdentity(primary.source),workspaceSourceIdentity(config.source))||!equal(primary.binding,binding))throw fail("Legacy primary source identity changed; registry cannot infer a replacement");
  // Existing installer config and independently verified ready checkpoint are
  // the sole current-ref authority. Sync only this same legacy source's view.
  if(primary.source.ref===config.source.ref&&(primary.source_digest!==index.digest||primary.file_count!==index.count))throw fail("Published primary manifest changed under the same revision");
  for(let i=0;i<rows.length;i++)for(let j=i+1;j<rows.length;j++){const a=rows[i],b=rows[j];if(overlap(pathOf(a.source),pathOf(b.source))||a.binding.folderDevice===b.binding.folderDevice&&a.binding.folderInode===b.binding.folderInode)throw fail("Registry contains conflicting source bindings");}
  if(primary.source.ref!==config.source.ref&&(sourceKind(primary.source)==="git"&&primary.branch_kind==="branch"||primaryVectorMarker(db)||primaryVectorModeRecord(db,primary)))throw fail("Bound primary source revision changed; explicit journaled repin required");
  if(primary.source.ref!==config.source.ref)db.prepare("UPDATE local_source_registry SET descriptor_json=?,source_digest=?,file_count=?,updated_at=? WHERE id=?").run(JSON.stringify(config.source),index.digest,index.count,Date.now(),primary.id);
 });
}
// The live workspace already holds its exclusive lock; this internal
// helper only establishes/synchronizes the same approved primary identity.
// It never registers, activates, reads or indexes a candidate source.
function prepareRuntimePrimaryRegistry({db,config,workspaceIdentity,lockFd}={}){
 if(!Number.isSafeInteger(lockFd)||lockFd<0||!config||!SHA.test(workspaceIdentity||""))throw fail("Verified runtime lock required");
 const dir=directory(config.runtimeDir,{privateDir:true}),held=fs.fstatSync(lockFd),current=fs.lstatSync(path.join(dir,LOCK));
 if(!held.isFile()||!current.isFile()||current.isSymbolicLink()||held.dev!==current.dev||held.ino!==current.ino||held.uid!==process.getuid()||held.nlink!==1||(held.mode&0o077)!==0)throw fail("Verified runtime lock required");
 const owner=readLocalOwnerBinding({directory:dir}),workspace=JSON.parse(privateFile(dir,"workspace.json",1024).toString("utf8"));
 if(!owner.passwordConfigured||!keys(workspace,"version,identity,namespace")||workspace.version!==1||workspace.identity!==workspaceIdentity||workspace.identity!==workspaceBindingIdentity(config,owner.subject)||!/^pb-local-[a-f0-9]{16}$/.test(workspace.namespace??""))throw fail("Verified durable owner and runtime binding required");
 shape(config.source);validateLocalSource(config.source,dir);
 const binding=physical(config.source),index=published(db,config.source);
 ensureRegistry(db,{config,workspace,owner,binding},index);
 const row=allRows(db).find(r=>r.state==="primary");
 if(!row||row.source.ref!==config.source.ref||row.slug!==config.source.slug)throw fail("Verified primary source required");
 return Object.freeze({sourceId:row.id,slug:row.slug,ref:row.source.ref,label:row.display_label,kind:sourceKind(row.source),branch:row.branch_name,branchState:row.branch_kind});
}
// Index readiness is derived from the independently published checkpoint and
// exact approved manifest, never a second mutable registry state. The
// registered/disabled lifecycle still confers no serving authority.
const EVIDENCE_TABLES=["local_index_files","demo_graph_nodes","demo_graph_edges","demo_graph_search","demo_graph_search_edges","demo_graph_search_state","local_graph_parse_cache","local_graph_parse_stats","local_graph_symbol_relations","local_graph_symbol_relation_stats","local_graph_ts_relation_stats","local_graph_js_ast_stats"];
const PATH_TABLES=["wiki_search","wiki_page_hashes"];
function hasTable(db,name){return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));}
function hasEvidence(db,slug){return EVIDENCE_TABLES.some(t=>hasTable(db,t)&&db.prepare("SELECT 1 FROM "+t+" WHERE slug=? LIMIT 1").get(slug))||PATH_TABLES.some(t=>hasTable(db,t)&&db.prepare("SELECT 1 FROM "+t+" WHERE path LIKE ? LIMIT 1").get(slug+"/%"));}
function indexEvidence(db,row){
 const source=row.source,cp=db.prepare("SELECT ref,state FROM local_knowledge_checkpoint WHERE slug=?").get(row.slug),m=db.prepare("SELECT ref FROM local_index_manifest WHERE slug=?").get(row.slug),build=db.prepare("SELECT ref,state,lease FROM local_knowledge_builds WHERE slug=?").get(row.slug);
 if(build?.state==="pending"){const q=queueRecord(db,row.id);if(q?.policy==="tracked-branch"&&q.state==="update_due"&&ID.test(q.lease??"")&&q.ref===row.source.ref&&q.source_proof===sourceProof(row)&&q.update_ref===build.ref&&q.build_lease===build.lease&&cp?.state==="ready"&&cp.ref===row.source.ref){try{const p=published(db,source,{pendingRef:build.ref,pendingLease:build.lease});return p.digest===row.source_digest&&p.count===row.file_count?"ready":"unavailable";}catch{return "unavailable";}}return "pending";}
 if(build&&build.ref!==source.ref)return "unavailable";
 if(cp||m){try{const p=published(db,source);return p.digest===row.source_digest&&p.count===row.file_count?"ready":"unavailable";}catch{return "unavailable";}}
 if(build?.state==="ready"||hasEvidence(db,row.slug))return "unavailable";
 return build?.state==="failed"?"failed":"not-indexed";
}
const ACTIVATION="local_source_activation";
function ownerProof(owner){return hash("project-brain/source-activation/v1\0"+owner.subject+"\0"+owner.generation);}
function sourceProof(row){return hash(JSON.stringify([row.id,row.slug,row.source.ref,row.source_digest,row.descriptor_json,row.binding_json,row.branch_kind,row.branch_name]));}
function ensureActivationTable(db){db.exec("CREATE TABLE IF NOT EXISTS local_source_activation (source_id TEXT PRIMARY KEY,source_slug TEXT NOT NULL,source_ref TEXT NOT NULL,source_proof TEXT NOT NULL,owner_subject TEXT NOT NULL,owner_proof TEXT NOT NULL,version INTEGER NOT NULL,enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),updated_at INTEGER NOT NULL,FOREIGN KEY(source_id) REFERENCES local_source_registry(id))");}
function validActivation(acl){return acl&&ID.test(acl.source_id??"")&&SLUG.test(acl.source_slug??"")&&REF.test(acl.source_ref??"")&&SHA.test(acl.source_proof??"")&&ID.test(acl.owner_subject??"")&&SHA.test(acl.owner_proof??"")&&Number.isSafeInteger(acl.version)&&acl.version>=1&&[0,1].includes(acl.enabled)&&Number.isSafeInteger(acl.updated_at);}
function activationRows(db){if(!hasTable(db,ACTIVATION))return [];const rows=db.prepare("SELECT * FROM local_source_activation LIMIT ?").all(MAX_SOURCES+1);if(rows.length>MAX_SOURCES||rows.some(r=>!validActivation(r)))throw fail("Invalid source activation records");return rows;}
function exactActivation(acl,row,owner,mode){return Boolean(validActivation(acl)&&row.state==="registered"&&acl.enabled===1&&acl.source_id===row.id&&acl.source_slug===row.slug&&acl.source_ref===row.source.ref&&mode&&acl.source_proof===mode.scope&&owner?.passwordConfigured===true&&acl.owner_subject===owner.subject&&acl.owner_proof===ownerProof(owner));}
function activationStatus(db,row,authority){if(row.state==="primary")return "primary-only";if(row.state==="disabled")return "disabled";const acl=activationRows(db).find(x=>x.source_id===row.id);return !acl?"not-activated":acl.enabled===0?"deactivated":exactActivation(acl,row,authority.owner,sourceMode(db,row,authority))?"activated":"invalidated";}
function revokeActivation(db,id){if(hasTable(db,ACTIVATION))db.prepare("UPDATE local_source_activation SET enabled=0,version=version+1,updated_at=? WHERE source_id=? AND enabled=1").run(Date.now(),id);}
const INDEX_QUEUE="local_source_index_queue";
function ensureIndexQueue(db){db.exec("CREATE TABLE IF NOT EXISTS local_source_index_queue(source_id TEXT PRIMARY KEY,slug TEXT NOT NULL,ref TEXT NOT NULL,source_proof TEXT NOT NULL,owner_proof TEXT NOT NULL,workspace_identity TEXT NOT NULL,mode TEXT NOT NULL CHECK(mode IN ('disabled','lexical-chroma','semantic-bge')),policy TEXT NOT NULL CHECK(policy IN ('fixed-pin','tracked-branch')),state TEXT NOT NULL CHECK(state IN ('initial_required','initial_running','ready','failed','update_due','cancelled')),queued_at INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,lease TEXT,reason TEXT,next_due INTEGER,last_success INTEGER,FOREIGN KEY(source_id) REFERENCES local_source_registry(id))");
 const cols=db.prepare("PRAGMA table_info(local_source_index_queue)").all().map(x=>x.name);
 for(const [name,type] of [["interval_ms","INTEGER"],["failures","INTEGER NOT NULL DEFAULT 0"],["update_ref","TEXT"],["prior_build_json","TEXT"],["build_lease","TEXT"],["blob_reads","INTEGER"],["blob_reused","INTEGER"],["sync_mode","TEXT NOT NULL DEFAULT 'local'"],["approved_ref","TEXT"],["network_proof","TEXT"],["last_remote_check","INTEGER"]])if(!cols.includes(name))db.exec("ALTER TABLE local_source_index_queue ADD COLUMN "+name+" "+type);
 db.exec("CREATE TABLE IF NOT EXISTS local_source_index_dispatch(singleton INTEGER PRIMARY KEY CHECK(singleton=1),initial_burst INTEGER NOT NULL CHECK(initial_burst BETWEEN 0 AND 3)); INSERT OR IGNORE INTO local_source_index_dispatch VALUES(1,0)");
}
function queueRecord(db,id){return hasTable(db,INDEX_QUEUE)?db.prepare("SELECT * FROM local_source_index_queue WHERE source_id=?").get(id):null;}
function networkApproval(row,owner,workspace,interval,approvedRef){return hash(JSON.stringify(["project-brain/public-github-origin/v1",row.id,row.source.expectedOrigin,row.branch_name,owner,workspace,interval,approvedRef]));}
function queueInitial(db,row,authority,{policy="fixed-pin",intervalMs=null,syncMode="local"}={}){
 if(!db.isTransaction||row.state!=="registered"||!["local","github-public"].includes(syncMode)||syncMode==="github-public"&&(policy!=="tracked-branch"||!publicGitHubOrigin(row.source.expectedOrigin)||!/^[a-f0-9]{40}$/.test(row.source.ref))||!["fixed-pin","tracked-branch"].includes(policy)||policy==="tracked-branch"&&(row.branch_kind!=="branch"||sourceKind(row.source)!=="git"||!Number.isSafeInteger(intervalMs)||intervalMs<3600000||intervalMs>604800000)||policy==="fixed-pin"&&intervalMs!==null)throw fail("Explicit registration transaction required");ensureIndexQueue(db);
 db.prepare("INSERT INTO local_source_index_queue(source_id,slug,ref,source_proof,owner_proof,workspace_identity,mode,policy,state,queued_at,interval_ms,sync_mode,approved_ref,network_proof) VALUES(?,?,?,?,?,?,?,?,'initial_required',?,?,?,?,?)").run(row.id,row.slug,row.source.ref,sourceProof(row),ownerProof(authority.owner),authority.workspace.identity,authority.config.vector.mode,policy,Date.now(),intervalMs,syncMode,syncMode==="github-public"?row.source.ref:null,syncMode==="github-public"?networkApproval(row,ownerProof(authority.owner),authority.workspace.identity,intervalMs,row.source.ref):null);
}
function queueSupersede(db,row,state="cancelled"){if(hasTable(db,INDEX_QUEUE))db.prepare("UPDATE local_source_index_queue SET state=?,reason='EXPLICIT_OPERATOR_OPERATION',lease=NULL,next_due=NULL WHERE source_id=? AND state IN ('initial_required','ready','failed','update_due')").run(state,row.id);}
function verifyIndexQueue(db,rows,ownerSubject,workspaceIdentity){
 if(!hasTable(db,INDEX_QUEUE))return;
 const entries=db.prepare("SELECT * FROM local_source_index_queue LIMIT ?").all(MAX_SOURCES+1);if(entries.length>MAX_SOURCES)throw fail("Invalid index queue records");
 for(const q of entries){const row=rows.find(r=>r.id===q.source_id),tracked=q.policy==="tracked-branch",interval=q.interval_ms??null,syncMode=q.sync_mode??"local";
  if(!row||row.state==="primary"||row.slug!==q.slug||q.last_remote_check!=null&&!Number.isSafeInteger(q.last_remote_check)||syncMode==="local"&&q.last_remote_check!=null||!["local","github-public"].includes(syncMode)||syncMode==="github-public"&&(!tracked||!publicGitHubOrigin(row.source.expectedOrigin)||!/^[a-f0-9]{40}$/.test(q.approved_ref??"")||q.network_proof!==networkApproval(row,q.owner_proof,workspaceIdentity,interval,q.approved_ref))||syncMode==="local"&&(q.approved_ref!=null||q.network_proof!=null)||!REF.test(q.ref??"")||!SHA.test(q.source_proof??"")||!SHA.test(q.owner_proof??"")||q.workspace_identity!==workspaceIdentity||!ID.test(ownerSubject??"")||!["disabled","lexical-chroma","semantic-bge"].includes(q.mode)||!["fixed-pin","tracked-branch"].includes(q.policy)||tracked&&(row.branch_kind!=="branch"||sourceKind(row.source)!=="git"||!Number.isSafeInteger(interval)||interval<3600000||interval>604800000)||!tracked&&interval!==null||!["initial_required","initial_running","ready","failed","update_due","cancelled"].includes(q.state)||!Number.isSafeInteger(q.queued_at)||!Number.isSafeInteger(q.attempts)||q.attempts<0||q.attempts>3||q.failures!==undefined&&(!Number.isSafeInteger(q.failures)||q.failures<0||q.failures>3)||[q.blob_reads,q.blob_reused].some(n=>n!=null&&(!Number.isSafeInteger(n)||n<0||n>1000))||(q.blob_reads??0)+(q.blob_reused??0)>1000||q.next_due!==null&&!Number.isSafeInteger(q.next_due)||q.last_success!==null&&!Number.isSafeInteger(q.last_success)||q.state==="initial_running"||q.lease!==null||q.update_ref!=null||q.prior_build_json!=null||q.build_lease!=null)throw fail("Invalid or interrupted index queue record");
  if(["initial_required","ready","update_due"].includes(q.state)&&(row.state!=="registered"||q.ref!==row.source.ref||q.source_proof!==sourceProof(row)))throw fail("Index queue source authority mismatch");
 }
}
function safeQueue(db,row){const q=queueRecord(db,row.id);return q&&q.slug===row.slug&&REF.test(q.ref)&&["initial_required","initial_running","ready","failed","update_due","cancelled"].includes(q.state)&&["fixed-pin","tracked-branch"].includes(q.policy)&&["disabled","lexical-chroma","semantic-bge"].includes(q.mode)&&Number.isSafeInteger(q.attempts)?{state:q.state==="update_due"&&q.lease?"update_running":q.state,policy:q.sync_mode==="github-public"?"tracked-github":q.policy,mode:modeLabel(q.mode),revision:q.ref,attempts:q.attempts,reason:["EXPLICIT_OPERATOR_OPERATION","SOURCE_OR_OPERATOR_CHANGED","INTERRUPTED_REVIEW_REQUIRED","STOPPED","INITIAL_INDEX_FAILED","INITIAL_INDEX_RETRY","RETRIEVAL_VERIFICATION_UNAVAILABLE","RESTORED_APPROVAL_REQUIRED","UNCHANGED","TRACKING_AUTHORITY_CHANGED","TRACKED_UPDATE_FAILED","TRACKED_ROLLBACK_REVIEW_REQUIRED","REMOTE_FETCH_FAILED","REMOTE_ANCESTRY_UNVERIFIED","REMOTE_REF_CHANGED","REMOTE_POLICY_CHANGED","REMOTE_STORE_LIMIT"].includes(q.reason)?q.reason:null,lastSuccess:Number.isSafeInteger(q.last_success)?q.last_success:null,nextDue:Number.isSafeInteger(q.next_due)?q.next_due:null,intervalMinutes:Number.isSafeInteger(q.interval_ms)?q.interval_ms/60000:null,blobReads:Number.isSafeInteger(q.blob_reads)?q.blob_reads:null,blobReused:Number.isSafeInteger(q.blob_reused)?q.blob_reused:null,lastRemoteCheck:Number.isSafeInteger(q.last_remote_check)?q.last_remote_check:null}:null;}
function sourceMode(db,row,authority){return readMode(db,row,authority.config.vector,authority.workspace.namespace,sourceProof(row));}
function publicRow(db,row,authority){return {id:row.id,slug:row.slug,label:row.display_label,kind:sourceKind(row.source),state:row.state,serving:row.state==="primary",indexStatus:row.state==="primary"?"ready":row.state==="disabled"?"disabled":indexEvidence(db,row),indexMode:row.state==="primary"?modeLabel(authority.config.vector.mode):modeLabel(sourceMode(db,row,authority)?.mode??"unverified"),selectedAccess:activationStatus(db,row,authority),ref:row.source.ref,branch:row.branch_name,branchState:row.branch_kind,fileCount:row.file_count};}
function inspect(db,authority){return allRows(db).map(row=>publicRow(db,row,authority));}
// Trusted stopped-workspace backup verification, without touching candidate
// source paths. The primary config remains the only authority for its ref.
// Every other published namespace must match a registered candidate pin.
function verifyRegistryIndexes(db,{primarySource,ownerSubject,workspaceIdentity,primaryVector=null}={}){
 assertNoCandidateRepin(db);
 if(!primaryVector){if(primaryVectorMarker(db))throw fail("Primary vector proof backup is not supported");verifyNoExternalVectorModes(db);} // Vector-aware portable backups are not implemented.
 const registry=hasTable(db,"local_source_registry"),metaTable=hasTable(db,"local_source_registry_meta");
 if(registry!==metaTable||!registry&&hasTable(db,ACTIVATION))throw fail("Incomplete private source registry metadata");
 if(primaryVector&&!registry)throw fail("Verified primary vector registry required");
 const approved=new Map([[primarySource.slug,primarySource]]),roots=[primarySource.sourceRoot],ready=new Set([primarySource.slug]);
 if(registry){
  const meta=db.prepare("SELECT format,workspace_identity,owner_subject FROM local_source_registry_meta WHERE singleton=1").get();
  if(meta?.format!==1||meta.workspace_identity!==workspaceIdentity||meta.owner_subject!==ownerSubject)throw fail("Registry backup owner/workspace binding mismatch");
  const rows=allRows(db),primary=rows.find(r=>r.state==="primary");
  if(!primary||primary.slug!==primarySource.slug||!equal(workspaceSourceIdentity(primary.source),workspaceSourceIdentity(primarySource)))throw fail("Registry primary binding differs from the backup primary");
  const primaryIndex=published(db,primarySource);
  const vectorAuthority=primaryVector?{owner:{subject:ownerSubject},workspace:{identity:workspaceIdentity,namespace:primaryVector.namespace},config:{source:primarySource,vector:primaryVector.vector}}:null;
  if(vectorAuthority){const mode=primaryVectorMetadata(db,primary,vectorAuthority);if(!mode||primary.source.ref!==primarySource.ref)throw fail("Verified primary vector proof required");const modeRows=db.prepare("SELECT source_id,mode FROM local_source_index_modes LIMIT 51").all();if(modeRows.length>50||modeRows.some(r=>r.source_id!==primary.id&&((!primaryVector.allSources&&r.mode!=="disabled")||!rows.some(x=>x.id===r.source_id&&x.state!=="primary"))))throw fail("Additional vector candidates are not supported by primary-only backup");}
  if(primary.source.ref===primarySource.ref&&(primary.source_digest!==primaryIndex.digest||primary.file_count!==primaryIndex.count))throw fail("Registry primary manifest mismatch");
  for(const acl of activationRows(db)){const row=rows.find(r=>r.id===acl.source_id);if(!row||row.state==="primary"||row.slug!==acl.source_slug||row.source.ref!==acl.source_ref||(vectorAuthority?sourceMode(db,row,vectorAuthority)?.scope:sourceProof(row))!==acl.source_proof||acl.owner_subject!==ownerSubject||row.state==="disabled"&&acl.enabled===1)throw fail("Invalid candidate activation in backup");}
  for(const row of rows){
   if(row.state==="primary")continue;
   if(approved.has(row.slug)||[...approved.values()].some(s=>overlap(pathOf(s),pathOf(row.source))))throw fail("Conflicting registry backup source scope");
   approved.set(row.slug,row.source);roots.push(row.source.sourceRoot);
   const state=indexEvidence(db,row);
   if(state==="ready"){if(vectorAuthority){const mode=sourceMode(db,row,vectorAuthority);if(!mode||!primaryVector.allSources&&mode.mode!=="disabled")throw fail("Additional unverified/vector candidate is not supported");}ready.add(row.slug);}
   else if(!["not-indexed","failed"].includes(state)||vectorAuthority&&primaryVectorModeRecord(db,row))throw fail("Candidate index is incomplete or failed verification; backup refused");
  }
 }
 for(const table of ["local_knowledge_checkpoint","local_knowledge_builds","local_index_manifest",...EVIDENCE_TABLES]){
  if(!hasTable(db,table))continue;
  const slugs=db.prepare("SELECT DISTINCT slug FROM "+table+" LIMIT ?").all(MAX_SOURCES+1);
  if(slugs.length>MAX_SOURCES||slugs.some(x=>!approved.has(x.slug)||table!=="local_knowledge_builds"&&!ready.has(x.slug)))throw fail("Unapproved or incomplete indexed namespace; backup refused");
 }
 for(const table of PATH_TABLES){
  const slugs=db.prepare("SELECT DISTINCT substr(path,1,instr(path,'/')-1) AS slug FROM "+table+" LIMIT ?").all(MAX_SOURCES+1);
  if(slugs.length>MAX_SOURCES||slugs.some(x=>!ready.has(x.slug)))throw fail("Unapproved indexed evidence namespace; backup refused");
 }
 verifyIndexQueue(db,registry?allRows(db):[],ownerSubject,workspaceIdentity);
 return roots;
}
function collisions(rows,candidate,binding){if(rows.length>=MAX_SOURCES)throw fail("Registry capacity reached; disabled identities are retained");const dir=pathOf(candidate);for(const row of rows){if(row.slug===candidate.slug)throw fail("Source slug is already reserved, including disabled entries");if(overlap(pathOf(row.source),dir)||row.binding.folderDevice===binding.folderDevice&&row.binding.folderInode===binding.folderInode)throw fail("Approved source directories overlap or share the same physical binding; use a separate checkout or folder");}}
function git(dir,args){const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^GIT_/i.test(key)));Object.assign(env,{GIT_OPTIONAL_LOCKS:"0",GIT_NO_LAZY_FETCH:"1",GIT_ALLOW_PROTOCOL:"",GIT_NO_REPLACE_OBJECTS:"1",GIT_TERMINAL_PROMPT:"0",GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:"/dev/null",LC_ALL:"C"});return execFileSync("git",["--no-optional-locks","-c","core.fsmonitor=false","-c","core.untrackedCache=false","-c","submodule.recurse=false",...args],{cwd:dir,env,encoding:"utf8",stdio:["ignore","pipe","ignore"],timeout:15000,maxBuffer:8192}).trim();}
function gitPin(dir){let ref,branch;try{ref=git(dir,["rev-parse","--verify","HEAD^{commit}"]);try{const symbolic=git(dir,["symbolic-ref","--quiet","HEAD"]);if(!symbolic.startsWith("refs/heads/"))throw fail("HEAD must name a branch or be detached");branch=symbolic.slice("refs/heads/".length);}catch(e){if(e.status!==1)throw e;branch=null;}}catch{throw fail("Approved committed Git checkout required");}if(!REF.test(ref)||branch!==null&&!branchValid(branch))throw fail("Unsupported checked-out Git branch or commit; prepare a clean supported checkout");return {ref,branchKind:branch===null?"detached":"branch",branchName:branch};}
function safeDb(dir){const file=path.join(dir,"workspace.sqlite"),st=fs.lstatSync(file);if(!st.isFile()||st.uid!==process.getuid()||st.nlink!==1||(st.mode&0o077)!==0||fs.realpathSync(file)!==file)throw fail("Private workspace database required");const db=new DatabaseSync(file);try{db.exec("PRAGMA synchronous=FULL");return db;}catch(e){db.close();throw e;}}
async function withRegistry(configFile,fn,{recover=false,repinId=null}={}){
 let release,db;try{
  if(process.platform!=="linux"||Number(process.versions.node.split(".")[0])!==24||!canonical(configFile)||path.basename(configFile)!=="config.json")throw fail("Use the exact private installer config.json on Linux with Node.js 24");
  const dir=directory(path.dirname(configFile),{privateDir:true});if(overlap(ROOT,dir))throw fail("Private runtime outside Project Brain required");release=lock(dir,repinId?candidateLockRecord(repinId):null);quiet(dir,{recover});
  const authority=configState(dir);db=safeDb(dir);const index=published(db,authority.config.source);if(!recover)assertNoCandidateRepin(db);if(hasTable(db,INDEX_QUEUE)&&db.prepare("SELECT 1 FROM local_source_index_queue WHERE lease IS NOT NULL LIMIT 1").get())throw fail("Interrupted index queue lease retained; start exact runtime or recover explicitly");ensureRegistry(db,authority,index);
  const current=()=>{quiet(dir,{recover});const next=configState(dir);if(!next.bytes.equals(authority.bytes)||next.owner.subject!==authority.owner.subject||next.owner.generation!==authority.owner.generation||!equal(next.workspace,authority.workspace)||!equal(next.binding,authority.binding)||!equal(index,published(db,next.config.source)))throw fail("Workspace authority or current source changed; no registration committed");};
  return await fn({db,dir,authority,current});
 }catch(e){throw e?.code==="LOCAL_SOURCE_REGISTRY_REFUSED"?e:fail("Source registry operation refused; existing serving source is unchanged");}finally{try{db?.close();}finally{if(release)release();}}
}
function requireIo(ask,write){if(typeof ask!=="function"||typeof write!=="function")throw fail("Explicit private terminal operator input required");}
async function listSources({configFile}={}){return withRegistry(configFile,({db,authority})=>inspect(db,authority));}
/** Explicit binding of legacy Git primary to a named branch, only while
 * the clean approved checkout still matches the existing verified pin. */
async function bindPrimaryGit({configFile,ask,write}={}){
 requireIo(ask,write);
 return withRegistry(configFile,async({db,dir,authority,current})=>{
  const row=allRows(db).find(r=>r.state==="primary");
  if(!row||sourceKind(row.source)!=="git")throw fail("Existing primary Git source required");
  const pin=gitPin(pathOf(row.source));
  if(pin.branchKind!=="branch"||pin.ref!==row.source.ref)throw fail("Prepare the existing exact approved commit on the intended named Git branch first");
  if(row.branch_kind==="branch"){
   if(row.branch_name!==pin.branchName)throw fail("Primary already bound to a different branch");
   return publicRow(db,row,authority);
  }
  if(row.branch_kind!=="unknown")throw fail("Primary Git branch authority unavailable");
  write("Bind the existing exact Git primary "+row.slug+" to branch "+pin.branchName+" at "+pin.ref+". This does not fetch, switch, reindex or change revision.");
  if(await ask("Read this exact checkout to verify the existing approved revision? Type SCAN "+row.slug+": ")!=="SCAN "+row.slug)throw fail("Primary Git branch binding scan cancelled");
  const verify=async()=>{const snapshot=await loadPinnedLocalSource(row.source);const manifest=sourceManifest(row.slug,snapshot.files);if(!equal(pin,gitPin(pathOf(row.source)))||!equal(physical(row.source),row.binding)||manifest.digest!==row.source_digest||snapshot.files.length!==row.file_count)throw fail("Primary checkout changed or differs from the existing verified index");};
  await verify();const approval="BIND "+row.slug+" "+pin.branchName+" "+pin.ref;
  if(await ask("Approve this exact existing primary branch and revision? Type "+approval+": ")!==approval)throw fail("Primary Git branch binding cancelled");
  await verify();current();
  tx(db,()=>{if(!equal(row,allRows(db).find(x=>x.id===row.id))||db.prepare("UPDATE local_source_registry SET branch_kind='branch',branch_name=?,updated_at=? WHERE id=? AND state='primary' AND branch_kind='unknown' AND descriptor_json=?").run(pin.branchName,Date.now(),row.id,row.descriptor_json).changes!==1)throw fail("Primary Git registry changed");});
  write("Primary branch identity bound. Existing UUID, slug, ref, index and history unchanged. Future revision changes require a separate approved repin.");
  return publicRow(db,allRows(db).find(x=>x.id===row.id),authority);
 });
}
/** Called under the live workspace's exclusive lock before source reads or
 * index/vector operations. Legacy unknown branch is not inferred or bound. */
function assertBoundPrimaryGit(config){
 if(sourceKind(config.source)!=="git")return;
 const dir=config.runtimeDir,file=path.join(dir,"workspace.sqlite");if(!exists(file))return;
 const st=fs.lstatSync(file);if(!st.isFile()||st.uid!==process.getuid()||st.nlink!==1||(st.mode&0o077)!==0||fs.realpathSync(file)!==file)throw fail("Private workspace database required");
 const db=new DatabaseSync(file,{readOnly:true});try{
  if(!hasTable(db,"local_source_registry"))return;
  const raw=db.prepare("SELECT * FROM local_source_registry WHERE state='primary'").get();if(!raw)throw fail("Primary registry identity missing");
  if(raw.branch_kind==="unknown")return;const row=parseRow(raw);if(sourceKind(row.source)!=="git")throw fail("Bound primary Git registry mismatch");
  if(row.branch_kind!=="branch")throw fail("Invalid bound primary Git branch");
  const owner=readLocalOwnerBinding({directory:dir}),workspace=JSON.parse(privateFile(dir,"workspace.json",1024).toString("utf8")),stored=JSON.parse(privateFile(dir,"config.json",8192).toString("utf8")),meta=db.prepare("SELECT format,workspace_identity,owner_subject FROM local_source_registry_meta WHERE singleton=1").get();
  if(meta?.format!==1||meta.owner_subject!==owner.subject||meta.workspace_identity!==workspace.identity||workspace.identity!==workspaceBindingIdentity(config,owner.subject)||stored.runtimeDir!==dir||stored.origin!==config.origin||!equal(workspaceSourceIdentity(stored.source),workspaceSourceIdentity(config.source))||stored.source.ref!==config.source.ref||!equal(stored.vector,config.vector)||!equal(workspaceSourceIdentity(row.source),workspaceSourceIdentity(config.source))||row.source.ref!==config.source.ref||!equal(physical(row.source),row.binding))throw fail("Bound primary Git identity/revision changed; explicit journaled repin required");
  const pin=gitPin(pathOf(row.source)),proof=published(db,row.source);if(pin.ref!==row.source.ref||pin.branchKind!=="branch"||pin.branchName!==row.branch_name||proof.digest!==row.source_digest||proof.count!==row.file_count)throw fail("Bound primary Git branch/revision changed; explicit journaled repin required");
 }finally{db.close();}
}
/** Private primary Git repin contract. Called only while the exact stopped
 * workspace lock is held by the journal workflow. No source content read. */
function primaryRepinRow(db,config){
 assertNoCandidateRepin(db);
 const owner=readLocalOwnerBinding({directory:config.runtimeDir}),workspace=JSON.parse(privateFile(config.runtimeDir,"workspace.json",1024).toString("utf8")),meta=db.prepare("SELECT format,workspace_identity,owner_subject FROM local_source_registry_meta WHERE singleton=1").get(),row=allRows(db).find(x=>x.state==="primary");
 if(!owner.passwordConfigured||meta?.format!==1||meta.owner_subject!==owner.subject||meta.workspace_identity!==workspace.identity||workspace.identity!==workspaceBindingIdentity(config,owner.subject)||!row||sourceKind(row.source)!==sourceKind(config.source)||sourceKind(row.source)==="git"&&row.branch_kind!=="branch"||row.source.ref!==config.source.ref||!equal(workspaceSourceIdentity(row.source),workspaceSourceIdentity(config.source))||!equal(physical(row.source),row.binding))throw fail("Explicit same-bound primary source proof required");
 return row;
}
function primaryGitRepinRow(db,config){if(sourceKind(config.source)!=="git")throw fail("Explicit same-bound primary Git branch proof required");return primaryRepinRow(db,config);}
function primaryGitRepinProof(row){return {sourceId:row.id,branch:row.branch_name,proof:sourceProof(row),count:row.file_count,digest:row.source_digest};}
function nextPrimaryGitRepinRow(row,source,manifest,count){return {...row,source,descriptor_json:JSON.stringify(source),source_digest:manifest.digest,file_count:count};}
function assertPrimaryGitRepinProof(db,config,expected){const row=primaryGitRepinRow(db,config);if(!equal(primaryGitRepinProof(row),expected))throw fail("Primary Git registry proof changed");return row;}
function publishPrimaryGitRepin(db,oldConfig,newConfig,manifest,oldProof,newProof){
 if(!db.isTransaction)throw fail("Atomic primary Git publication required");const row=assertPrimaryGitRepinProof(db,oldConfig,oldProof),next=nextPrimaryGitRepinRow(row,newConfig.source,manifest,newProof.count);
 const pin=gitPin(pathOf(row.source));if(pin.branchKind!=="branch"||pin.branchName!==row.branch_name||pin.ref!==newConfig.source.ref)throw fail("Approved Git branch or commit changed before publication");
 if(!equal(primaryGitRepinProof(next),newProof)||!equal(workspaceSourceIdentity(row.source),workspaceSourceIdentity(next.source)))throw fail("Primary Git publication proof mismatch");
 if(db.prepare("UPDATE local_source_registry SET descriptor_json=?,source_digest=?,file_count=?,updated_at=? WHERE id=? AND state='primary' AND descriptor_json=?").run(next.descriptor_json,next.source_digest,next.file_count,Date.now(),row.id,row.descriptor_json).changes!==1)throw fail("Primary Git registry changed");
 assertPrimaryGitRepinProof(db,newConfig,newProof);
}
const PRIMARY_VECTOR_TABLE="local_primary_vector_binding";
function primaryVectorMarker(db){return hasTable(db,PRIMARY_VECTOR_TABLE)?db.prepare("SELECT * FROM local_primary_vector_binding WHERE singleton=1").get()??null:null;}
function primaryVectorModeRecord(db,row){return row&&hasTable(db,"local_source_index_modes")?db.prepare("SELECT 1 FROM local_source_index_modes WHERE source_id=?").get(row.id)??null:null;}
function primaryVectorMetadata(db,row,authority){
 const marker=primaryVectorMarker(db),stored=primaryVectorModeRecord(db,row);
 if(!marker&&!stored)return null;
 if(!marker||!stored||!row||marker.format!==1||marker.source_id!==row.id||marker.owner_subject!==authority.owner.subject||marker.workspace_identity!==authority.workspace.identity||marker.source_ref!==row.source.ref||row.source.ref!==authority.config.source.ref||row.state!=="primary"||sourceKind(row.source)==="git"&&row.branch_kind!=="branch")throw fail("Primary vector proof binding is missing or changed");
 const mode=sourceMode(db,row,authority);if(!mode?.explicit||mode.mode==="disabled"||mode.mode!==authority.config.vector.mode||!mode.vectorProof||marker.mode_scope!==mode.scope)throw fail("Primary vector proof binding is missing or changed");
 return mode;
}
function primaryVectorRepinState(db,config){
 const row=primaryRepinRow(db,config),owner=readLocalOwnerBinding({directory:config.runtimeDir}),workspace=JSON.parse(privateFile(config.runtimeDir,"workspace.json",1024).toString("utf8")),mode=primaryVectorMetadata(db,row,{owner,config,workspace});
 if(!mode||mode.mode!==config.vector.mode)throw fail("Explicitly verify and bind the existing primary vector proof before repinning");
 return {row,owner,workspace,mode};
}
function assertPrimaryVectorRepinProof(db,config,registryProof,oldMode,newVectorProof=null){
 const state=primaryVectorRepinState(db,config);
 if(!equal(primaryGitRepinProof(state.row),registryProof)||(!newVectorProof?!equal(state.mode,oldMode):state.mode.mode!==oldMode.mode||!equal(state.mode.vectorProof,newVectorProof)))throw fail("Primary vector registry or mode proof changed");
 return state;
}
function publishPrimaryVectorRepin(db,oldConfig,newConfig,manifest,oldProof,newProof,oldMode,newVectorProof){
 if(!db.isTransaction||!newVectorProof)throw fail("Atomic primary vector publication required");
 const state=assertPrimaryVectorRepinProof(db,oldConfig,oldProof,oldMode),row=state.row,next=nextPrimaryGitRepinRow(row,newConfig.source,manifest,newProof.count);
 if(sourceKind(row.source)==="git"){const pin=gitPin(pathOf(row.source));if(pin.branchKind!=="branch"||pin.branchName!==row.branch_name||pin.ref!==newConfig.source.ref)throw fail("Approved Git branch or commit changed before publication");}
 if(!equal(primaryGitRepinProof(next),newProof)||!equal(workspaceSourceIdentity(row.source),workspaceSourceIdentity(next.source))||!equal(oldConfig.vector,newConfig.vector))throw fail("Primary vector publication proof mismatch");
 if(db.prepare("UPDATE local_source_registry SET descriptor_json=?,source_digest=?,file_count=?,updated_at=? WHERE id=? AND state='primary' AND descriptor_json=?").run(next.descriptor_json,next.source_digest,next.file_count,Date.now(),row.id,row.descriptor_json).changes!==1)throw fail("Primary registry changed");
 const bound=storeMode(db,next,newConfig.vector,state.workspace.namespace,sourceProof(next),oldMode.mode,newVectorProof);
 if(db.prepare("UPDATE local_primary_vector_binding SET source_ref=?,mode_scope=? WHERE singleton=1 AND source_id=? AND source_ref=? AND mode_scope=?").run(next.source.ref,bound.scope,row.id,row.source.ref,oldMode.scope).changes!==1)throw fail("Primary vector binding changed");
 assertPrimaryVectorRepinProof(db,newConfig,newProof,oldMode,newVectorProof);
}
function primaryVectorBackupProof(db,config,ownerSubject,workspace){
 const row=allRows(db).find(x=>x.state==="primary"),mode=primaryVectorMetadata(db,row,{owner:{subject:ownerSubject},config,workspace});
 if(!mode||!row||row.source.ref!==config.source.ref||!equal(workspaceSourceIdentity(row.source),workspaceSourceIdentity(config.source)))throw fail("Exact primary vector backup proof unavailable");
 return {sourceId:row.id,slug:row.slug,ref:row.source.ref,mode:mode.mode,proof:mode.vectorProof};
}
function allVectorBackupProofs(db,config,ownerSubject,workspace){
 const primary=primaryVectorBackupProof(db,config,ownerSubject,workspace),authority={owner:{subject:ownerSubject},config,workspace},result=[primary];
 for(const row of allRows(db).filter(r=>r.state!=="primary").sort((a,b)=>a.slug.localeCompare(b.slug))){const status=indexEvidence(db,row),mode=sourceMode(db,row,authority);if(status==="ready"&&!mode)throw fail("Unverified candidate mode");if(mode&&mode.mode!=="disabled"){if(status!=="ready"||!mode.vectorProof)throw fail("Unverified candidate vector proof");result.push({sourceId:row.id,slug:row.slug,ref:row.source.ref,mode:mode.mode,proof:mode.vectorProof});}}
 return result;
}
function verifyPrimaryVectorRestoreSource(db,config,ownerSubject,workspace){
 const row=allRows(db).find(x=>x.state==="primary");primaryVectorBackupProof(db,config,ownerSubject,workspace);
 if(!row||!equal(physical(row.source),row.binding))throw fail("Primary restore source binding changed");
 if(sourceKind(row.source)==="git"){const pin=gitPin(pathOf(row.source));if(pin.ref!==row.source.ref||pin.branchKind!=="branch"||pin.branchName!==row.branch_name)throw fail("Primary restore Git branch or revision changed");}
}
function rebindPrimaryVectorRestore(db,config,ownerSubject,oldWorkspace,newWorkspace,newProof,candidateProofs=new Map()){
 if(!db.isTransaction||oldWorkspace.identity!==newWorkspace.identity||oldWorkspace.namespace===newWorkspace.namespace)throw fail("Fresh vector restore transaction required");
 const rows=allRows(db),primary=rows.find(x=>x.state==="primary"),oldAuthority={owner:{subject:ownerSubject},config,workspace:oldWorkspace},newAuthority={...oldAuthority,workspace:newWorkspace},oldMode=primaryVectorMetadata(db,primary,oldAuthority);
 if(!oldMode||!equal({...oldMode.vectorProof,namespace:newWorkspace.namespace,collectionIdentityHash:newProof.collectionIdentityHash},newProof)||oldMode.vectorProof.collectionIdentityHash===newProof.collectionIdentityHash)throw fail("Restored primary vector proof mismatch");
 const bound=storeMode(db,primary,config.vector,newWorkspace.namespace,sourceProof(primary),oldMode.mode,newProof);
 if(db.prepare("UPDATE local_primary_vector_binding SET mode_scope=? WHERE singleton=1 AND source_id=? AND mode_scope=?").run(bound.scope,primary.id,oldMode.scope).changes!==1)throw fail("Primary restore binding changed");
 for(const row of rows){if(row.state==="primary")continue;const prior=sourceMode(db,row,oldAuthority);if(!prior)continue;const imported=candidateProofs.get(row.id)??null;if(prior.mode==="disabled"?imported!==null:!imported||!equal({...prior.vectorProof,namespace:newWorkspace.namespace,collectionIdentityHash:imported.collectionIdentityHash},imported)||prior.vectorProof.collectionIdentityHash===imported.collectionIdentityHash)throw fail("Copied candidate vector proof mismatch");candidateProofs.delete(row.id);const mode=storeMode(db,row,config.vector,newWorkspace.namespace,sourceProof(row),prior.mode,imported);const acl=activationRows(db).find(a=>a.source_id===row.id);if(acl){if(acl.source_proof!==prior.scope)throw fail("Copied candidate ACL proof mismatch");if(db.prepare("UPDATE local_source_activation SET source_proof=?,enabled=0,version=version+1,updated_at=? WHERE source_id=? AND version=?").run(mode.scope,Date.now(),row.id,acl.version).changes!==1)throw fail("Copied candidate ACL changed");}}
 if(candidateProofs.size)throw fail("Unexpected restored vector source proof");primaryVectorMetadata(db,primary,newAuthority);
}
function primaryVectorProofStatus(db,row,authority){
 if(authority.config.vector.mode==="disabled"&&!primaryVectorMarker(db)&&!primaryVectorModeRecord(db,row))return "not-applicable";
 try{return primaryVectorMetadata(db,row,authority)?"verified":"unverified";}catch{return "invalidated";}
}
function primaryVectorAuthority(db,config){
 const raw=hasTable(db,"local_source_registry")?db.prepare("SELECT * FROM local_source_registry WHERE state='primary'").get():null;
 if(!primaryVectorMarker(db)&&!primaryVectorModeRecord(db,raw))return null;
 if(!raw)throw fail("Primary vector source identity unavailable");const row=parseRow(raw),dir=config.runtimeDir,owner=readLocalOwnerBinding({directory:dir}),workspace=JSON.parse(privateFile(dir,"workspace.json",1024).toString("utf8")),stored=JSON.parse(privateFile(dir,"config.json",8192).toString("utf8")),meta=db.prepare("SELECT format,workspace_identity,owner_subject FROM local_source_registry_meta WHERE singleton=1").get();
 if(meta?.format!==1||meta.owner_subject!==owner.subject||meta.workspace_identity!==workspace.identity||workspace.identity!==workspaceBindingIdentity(config,owner.subject)||stored.runtimeDir!==dir||stored.origin!==config.origin||!equal(workspaceSourceIdentity(stored.source),workspaceSourceIdentity(config.source))||stored.source.ref!==config.source.ref||!equal(stored.vector,config.vector)||!equal(workspaceSourceIdentity(row.source),workspaceSourceIdentity(config.source))||row.source.ref!==config.source.ref||!equal(physical(row.source),row.binding))throw fail("Bound primary vector source identity or revision changed; explicit repin required");
 const mode=primaryVectorMetadata(db,row,{owner,config,workspace}),indexed=published(db,row.source);
 if(!mode||indexed.digest!==row.source_digest||indexed.count!==row.file_count)throw fail("Bound primary vector index proof unavailable");
 return {row,mode,workspace,owner,guard:Object.freeze({sourceId:row.id,slug:row.slug,ref:row.source.ref,mode:mode.mode,scope:mode.scope,vectorProof:mode.vectorProof,namespace:workspace.namespace})};
}
/** Explicit proof adoption, not indexing or repair. The currently approved
 * source and existing complete immutable collection must independently match. */
async function verifyPrimaryVector({configFile,ask,write,vectorRequest=fetch,embeddingRequest=fetch}={}){
 requireIo(ask,write);return withRegistry(configFile,async({db,dir,authority,current})=>{
  const row=allRows(db).find(r=>r.state==="primary");if(authority.config.vector.mode==="disabled"||!row)throw fail("Configured primary vector mode required");
  if(sourceKind(row.source)==="git"&&row.branch_kind!=="branch")throw fail("Bind the exact existing named primary Git branch before verifying vectors");
  const existing=primaryVectorMetadata(db,row,authority),mode=authority.config.vector.mode,namespace=authority.workspace.namespace;
  write("Verify the existing "+mode+" immutable collection for "+row.slug+" at "+row.source.ref+". No collection creation, indexing, repair, or mode change.");
  if(await ask("Read the exact existing approved primary source? Type SCAN "+row.slug+": ")!=="SCAN "+row.slug)throw fail("Primary vector verification cancelled");
  const snapshot=await loadRegisteredCandidate(row,dir),{adapter}=await createLocalVector({vector:authority.config.vector,namespace,request:vectorRequest,embeddingRequest});
  if(!adapter)throw fail("Configured primary vector service unavailable");
  const proof=await verifyVectorSnapshot(adapter,row,snapshot,mode,namespace,{expected:existing?.vectorProof??null});
  write("Existing complete "+mode+" snapshot verified; "+proof.count+" vector chunks, exact revision "+row.source.ref+". Binding prevents silent collection replacement or manual revision advancement.");
  const approval="VERIFY "+row.slug+" "+row.source.ref;if(await ask("Approve this exact verified primary vector proof? Type "+approval+": ")!==approval)throw fail("Primary vector verification cancelled");
  const fresh=await loadRegisteredCandidate(row,dir);await verifyVectorSnapshot(adapter,row,fresh,mode,namespace,{expected:proof});current();
  if(!equal(row,allRows(db).find(x=>x.id===row.id))||!equal(existing,primaryVectorMetadata(db,row,authority)))throw fail("Primary vector authority changed after approval");
  if(!existing)tx(db,()=>{const bound=storeMode(db,row,authority.config.vector,namespace,sourceProof(row),mode,proof);db.exec("CREATE TABLE IF NOT EXISTS local_primary_vector_binding(singleton INTEGER PRIMARY KEY CHECK(singleton=1),format INTEGER NOT NULL CHECK(format=1),source_id TEXT NOT NULL,owner_subject TEXT NOT NULL,workspace_identity TEXT NOT NULL,source_ref TEXT NOT NULL,mode_scope TEXT NOT NULL,FOREIGN KEY(source_id) REFERENCES local_source_registry(id))");db.prepare("INSERT INTO local_primary_vector_binding VALUES(1,1,?,?,?,?,?)").run(row.id,authority.owner.subject,authority.workspace.identity,row.source.ref,bound.scope);primaryVectorMetadata(db,row,authority);});
  write("Primary vector proof bound and independently verified. Restart the exact workspace; no index, source revision or chat history changed.");
  return {...publicRow(db,row,authority),vectorProofStatus:"verified"};
 });
}
function readPrimaryVectorGuard(config){
 const file=path.join(config.runtimeDir,"workspace.sqlite");if(!exists(file))return null;
 const st=fs.lstatSync(file);if(!st.isFile()||st.uid!==process.getuid()||st.nlink!==1||(st.mode&0o077)!==0||fs.realpathSync(file)!==file)throw fail("Private workspace database required");
 const db=new DatabaseSync(file,{readOnly:true});try{return primaryVectorAuthority(db,config)?.guard??null;}finally{db.close();}
}
async function verifyPrimaryVectorGuard(db,config,guard,snapshot,adapter){
 const current=primaryVectorAuthority(db,config);if(!current||!equal(current.guard,guard)||!adapter||snapshot.ref!==guard.ref)throw fail("Bound primary vector proof unavailable");
 await verifyVectorSnapshot(adapter,current.row,snapshot,guard.mode,guard.namespace,{expected:guard.vectorProof});
 if(!equal(primaryVectorAuthority(db,config)?.guard,guard))throw fail("Bound primary vector proof changed during verification");
}
function guardPrimaryVectorKnowledge(knowledge,db,config,guard){
 const unavailable=()=>({status:"unavailable",citations:[],graph:[],answer:null});
 const current=()=>{try{return equal(primaryVectorAuthority(db,config)?.guard,guard);}catch{return false;}};
 return {...knowledge,index:async(slug,...args)=>{if(slug===guard.slug)throw fail("Bound primary vector index requires explicit repin");return knowledge.index(slug,...args);},async search(slug,question,options={}){
  if(slug!==guard.slug)return knowledge.search(slug,question,options);
  if(!current()||options.vectorProof!=null&&!equal(options.vectorProof,guard.vectorProof))return unavailable();
  const result=await knowledge.search(slug,question,{...options,vectorProof:guard.vectorProof});
  return current()&&result?.retrievalStatus?.vector==="ready"?result:unavailable();
 }};
}
async function addSource({configFile,ask,write,trackingPolicy="fixed-pin"}={}){
 requireIo(ask,write);if(!["fixed-pin","tracked-branch"].includes(trackingPolicy))throw fail("Explicit fixed pin or tracked branch policy required");
 return withRegistry(configFile,async({db,dir,authority,current})=>{
  const kind=(await ask("Source kind (git or local-folder): ")).trim();if(!["git","local-folder"].includes(kind)||trackingPolicy==="tracked-branch"&&kind!=="git")throw fail("Tracked source requires a Git checkout; fixed supports Git or local-folder");
  const location=directory((await ask("Canonical absolute approved checkout/folder directory: ")).trim());
  if(overlap(dir,location))throw fail("Use a separate approved source outside the workspace");
  const suggested=path.basename(location).toLowerCase().replace(/[^a-z0-9-]/g,"-").replace(/^-+/,"").slice(0,64)||"my-source",slug=(await ask("Unique permanent source slug ["+suggested+"]: ")).trim()||suggested;if(!SLUG.test(slug)||containsCredential(slug))throw fail("Invalid or sensitive permanent source slug");
  const displayLabel=label(((await ask("Private display label ["+slug+"]: ")).trim()||slug).normalize("NFC"));
  let expectedOrigin=null;if(kind==="git"){const policy=(await ask("Exact credential-free HTTPS origin, or LOCAL for an explicitly local checkout: ")).trim();if(policy!=="LOCAL"){if(!validOrigin(policy))throw fail("Exact credential-free HTTPS origin or LOCAL required");expectedOrigin=policy;}}
  // Check path/slug before reading candidate source data. Physical metadata is
  // not a content scan. Retain disabled tombstones in all collision checks.
  const provisional={approvedSource:true,slug,sourceRoot:location,...(kind==="git"?{checkoutDir:location,expectedOrigin}:{kind:"local-folder",folderDir:location})};
  const stat=fs.lstatSync(location,{bigint:true}),observed={rootDevice:String(stat.dev),rootInode:String(stat.ino),folderDevice:String(stat.dev),folderInode:String(stat.ino)};
  collisions(allRows(db),provisional,observed);
  write("Registration itself is non-serving and performs no indexing, network, provider or source execution. Approval also queues one full deterministic index in the configured local mode, then exact verified password-owner retrieval activation only after publication. The existing single worker runs it after the next normal workspace startup; "+(trackingPolicy==="fixed-pin"?"this fixed pin never advances automatically.":"only the explicitly approved local branch may fast-forward."));
  if(await ask("Approve reading this exact source to preview its pinned content? Type SCAN "+slug+": ")!=="SCAN "+slug)throw fail("Source scan cancelled; no candidate registered");
  let source,snapshot,pin;
  if(kind==="git"){pin=gitPin(location);source={...provisional,ref:pin.ref};validateLocalSource(source,dir);snapshot=await loadPinnedLocalSource(source);if(!equal(pin,gitPin(location)))throw fail("Checked-out Git branch/commit changed during preview");}
  else{snapshot=await loadApprovedFolderSource(provisional);source={...provisional,ref:snapshot.ref,expectedBinding:snapshot.binding};validateLocalSource(source,dir);pin={branchKind:"not-applicable",branchName:null};}
  let intervalMs=null;if(trackingPolicy==="tracked-branch"){if(pin.branchKind!=="branch")throw fail("An explicitly named branch is required for tracking");const minutes=(await ask("Tracking interval minutes (60–10080): ")).trim();if(!/^\d{2,5}$/.test(minutes)||Number(minutes)<60||Number(minutes)>10080)throw fail("Choose tracking interval 60–10080 minutes");intervalMs=Number(minutes)*60000;write("Tracking authorizes only local committed fast-forward updates of this named branch, same physical checkout and approved origin. No remote fetch, branch switch or source execution. Prior verified index is retained on failure.");}
  const binding=physical(source);if(!equal(binding,observed))throw fail("Approved source directory binding changed during preview");const manifest=sourceManifest(slug,snapshot.files);
  write("Candidate "+slug+" ("+kind+"), "+(pin.branchKind==="branch"?"branch "+pin.branchName:pin.branchKind)+", exact revision "+source.ref+", "+snapshot.files.length+" included files, "+snapshot.skipped+" excluded. It will NOT be available to chat, API or Researcher until the verified first index is published.");
  if(await ask("Approve this exact staged source and revision? Type REGISTER "+slug+" "+source.ref+": ")!=="REGISTER "+slug+" "+source.ref)throw fail("Registration cancelled; no candidate registered");
  const verified=await loadPinnedLocalSource(source);if(sourceManifest(slug,verified.files).digest!==manifest.digest||!equal(physical(source),binding)||kind==="git"&&!equal(pin,gitPin(location)))throw fail("Candidate changed after approval; no registration committed");
  current();let id;tx(db,()=>{collisions(allRows(db),source,binding);id=insert(db,{source,binding,displayLabel,branchKind:pin.branchKind,branchName:pin.branchName,digest:manifest.digest,count:verified.files.length,state:"registered"});queueInitial(db,allRows(db).find(r=>r.id===id),authority,{policy:trackingPolicy,intervalMs});});
  write("Registered source and queued its initial index. No immediate index or access activation was performed. Start the workspace normally; no separate process is required.");return publicRow(db,allRows(db).find(r=>r.id===id),authority);
 });
}
async function loadRegisteredCandidate(row,dir){
 const source=row.source;validateLocalSource(source,dir);
 if(!equal(physical(source),row.binding))throw fail("Approved candidate physical binding changed");
 const exactBranch=()=>sourceKind(source)!=="git"||equal(gitPin(pathOf(source)),{ref:source.ref,branchKind:row.branch_kind,branchName:row.branch_name});
 if(!exactBranch())throw fail("Approved Git branch or commit changed");
 let snapshot;try{snapshot=await loadPinnedLocalSource(source);}catch{throw fail("Approved candidate changed or is unavailable; exact registered revision required");}const manifest=sourceManifest(row.slug,snapshot.files);
 if(snapshot.ref!==source.ref||manifest.digest!==row.source_digest||snapshot.files.length!==row.file_count||!equal(physical(source),row.binding)||!exactBranch())throw fail("Candidate differs from registered revision; no index published");
 return snapshot;
}
/** Offline explicit operator only; onPhase is a private test boundary, never
 * a CLI or HTTP input. No source selection/routes or external calls here. */
async function indexSource({configFile,slug,ask,write,onPhase=()=>{},vectorRequest=fetch,embeddingRequest=fetch}={}){
 requireIo(ask,write);if(!SLUG.test(slug??""))throw fail("Exact registered source slug required");
 return withRegistry(configFile,async({db,dir,authority,current})=>{
  const row=allRows(db).find(r=>r.slug===slug);if(!row||row.state!=="registered")throw fail("Only a registered non-serving candidate may be indexed or verified");
  const initial=indexEvidence(db,row);if(!["not-indexed","failed","ready"].includes(initial))throw fail("Candidate index is pending or unverified; explicit recovery required, no lease cleared");
  const {vector}=authority.config,namespace=authority.workspace.namespace,previous=sourceMode(db,row,authority);
  let mode="disabled";
  if(vector.mode!=="disabled"){
   const selected=(await ask("Candidate index mode (fts-only or "+vector.mode+"): ")).trim();if(selected==="fts-only")mode="disabled";else if(selected===vector.mode)mode=selected;else throw fail("Choose FTS-only or the already configured local vector mode");
  }
  const active=activationRows(db).find(a=>a.source_id===row.id&&a.enabled===1);
  if(active&&(!previous||previous.mode!==mode))throw fail("Deactivate the candidate before changing its index mode");
  write("Creates or verifies this isolated candidate index in "+modeLabel(mode)+" mode. Existing primary and history unchanged; indexing does not activate access.");
  if(await ask("Approve re-reading this exact registered source? Type SCAN "+slug+": ")!=="SCAN "+slug)throw fail("Candidate index scan cancelled");
  const preview=await loadRegisteredCandidate(row,dir);write("Candidate "+slug+", exact revision "+row.source.ref+", "+preview.files.length+" included files, "+preview.skipped+" excluded, mode "+modeLabel(mode)+". "+(mode==="disabled"?"No vector calls.":"Only the already configured local vector services will be used.")+" No paid provider or route activation.");
  if(await ask("Approve indexing this exact registered source revision? Type INDEX "+slug+" "+row.source.ref+": ")!=="INDEX "+slug+" "+row.source.ref)throw fail("Candidate index cancelled");
  const snapshot=await loadRegisteredCandidate(row,dir);current();
  const fresh=allRows(db).find(r=>r.id===row.id);if(!fresh||!equal(fresh,row)||indexEvidence(db,fresh)!==initial||!equal(sourceMode(db,fresh,authority),previous))throw fail("Candidate registry or index changed after approval");
  let adapter=null,proof=null;
  if(mode!=="disabled"){({adapter}=await createLocalVector({vector,namespace,request:vectorRequest,embeddingRequest}));if(!adapter)throw fail("Configured local vector adapter unavailable");}
  if(initial==="ready"&&previous?.mode===mode){
   if(adapter)await verifyVectorSnapshot(adapter,row,snapshot,mode,namespace,{expected:previous.vectorProof});
   tx(db,()=>queueSupersede(db,row));write("Existing exact candidate index/mode proof is independently verified; no index writes needed. Explicit operator path supersedes queued auto activation.");return publicRow(db,row,authority);
  }
  if(active)throw fail("Deactivate selected-source access before publishing a different index mode");
  onPhase("before-index",{slug,ref:row.source.ref});
  if(initial!=="ready"||adapter){
   const knowledge=createKnowledge(db,adapter?{vectorAdapter:adapter,atomicLocal:true}:{vectorDisabled:true,atomicLocal:true}),result=await knowledge.index(slug,snapshot.files,row.source.ref);
   if(result?.state!=="ready"||result.ref!==row.source.ref||indexEvidence(db,row)!=="ready")throw fail("Candidate publication could not be verified");
  }
  if(adapter)proof=await verifyVectorSnapshot(adapter,row,snapshot,mode,namespace);
  onPhase("index-published",{slug,ref:row.source.ref});current();
  // An interrupted vector publication has no new mode authority. Only after
  // the completed collection and SQLite manifest agree, bind this exact mode.
  tx(db,()=>{if(!equal(sourceMode(db,row,authority),previous))throw fail("Candidate mode authority changed");storeMode(db,row,vector,namespace,sourceProof(row),mode,proof);revokeActivation(db,row.id);queueSupersede(db,row);});
  write("Verified isolated candidate index ready in "+modeLabel(mode)+" mode. Activate separately if desired.");return publicRow(db,row,authority);
 });
}
const REPIN_TABLE="local_candidate_repin_journal",REPIN_GUARD=".candidate-repin-recovery.lock";
function candidateBoot(){const id=fs.readFileSync("/proc/sys/kernel/random/boot_id","utf8").trim();if(!ID.test(id))throw fail("Process boot identity unavailable");return id;}
function candidateProcessStart(pid){try{const raw=fs.readFileSync("/proc/"+pid+"/stat","utf8"),value=raw.slice(raw.lastIndexOf(")")+2).split(" ")[19];if(!/^\d+$/.test(value??""))throw fail("Process identity unavailable");return value;}catch(e){if(e.code==="ENOENT"||e.code==="ESRCH")return null;throw e;}}
function candidateLockRecord(id){return {operation:"candidate-repin",id,pid:process.pid,start:candidateProcessStart(process.pid),boot:candidateBoot()};}
function clearKnownCandidateLock(dir,j){
 if(!exists(path.join(dir,LOCK)))return;
 const bytes=privateFile(dir,LOCK,1024),record=JSON.parse(bytes.toString("utf8"));
 if(!keys(record,"operation,id,pid,start,boot")||record.operation!=="candidate-repin"||record.id!==j.id||!Number.isSafeInteger(record.pid)||record.pid<1||!/^\d+$/.test(record.start??"")||record.boot!==candidateBoot()||candidateProcessStart(record.pid)!==null)throw fail("Workspace lock live or ambiguous; retained");
 if(!privateFile(dir,LOCK,1024).equals(bytes)||candidateProcessStart(record.pid)!==null)throw fail("Workspace lock changed; retained");
 fs.unlinkSync(path.join(dir,LOCK));syncDir(dir);
}
function candidateJournal(db){return hasTable(db,REPIN_TABLE)?db.prepare("SELECT * FROM local_candidate_repin_journal WHERE singleton=1").get()??null:null;}
function assertNoCandidateRepin(db){if(candidateJournal(db))throw fail("Candidate repin recovery required; no further registry operation or backup allowed");}
function candidateBuild(db,slug){return db.prepare("SELECT slug,ref,state,lease FROM local_knowledge_builds WHERE slug=?").get(slug)??null;}
function candidateEntries(db,slug){return db.prepare("SELECT path,blob_hash AS blobHash,content_hash AS contentHash FROM local_index_files WHERE slug=? ORDER BY path").all(slug);}
function restoreCandidateBuild(db,j,row,authority){
 const old=JSON.parse(j.old_build_json),build=candidateBuild(db,row.slug);
 if(j.owner_proof!==ownerProof(authority.owner)||j.workspace_identity!==authority.workspace.identity||j.old_proof!==sourceProof(row)||row.source.ref!==j.old_ref||row.state!=="registered"||activationRows(db).some(a=>a.source_id===row.id&&a.enabled===1)||!equal(sourceMode(db,row,authority),j.old_mode_json?JSON.parse(j.old_mode_json):(authority.config.vector.mode==="disabled"?{mode:"disabled",vectorProof:null,scope:sourceProof(row),explicit:false}:null)))throw fail("Candidate repin journal authority changed; retained");
 if(!old||old.slug!==row.slug||old.ref!==j.old_ref||old.state!=="ready"||!ID.test(old.lease??""))throw fail("Invalid old build proof; journal retained");
 if(j.lease===null){if(!equal(old,build))throw fail("Unknown candidate build; journal retained");}
 else if(!ID.test(j.lease)||build?.ref!==j.new_ref||build.lease!==j.lease||!["failed","pending"].includes(build.state))throw fail("Unknown candidate build lease; journal retained");
 // published() rejects pending leases; verify exact old index independently within
 // the rollback TX by restoring the previous build row first.
 db.prepare("UPDATE local_knowledge_builds SET ref=?,state=?,lease=? WHERE slug=?").run(old.ref,old.state,old.lease,row.slug);
 const proof=published(db,row.source);if(proof.digest!==j.old_digest||proof.digest!==row.source_digest||proof.count!==row.file_count)throw fail("Old candidate index could not be verified; journal retained");
 if(db.prepare("DELETE FROM local_candidate_repin_journal WHERE singleton=1 AND id=?").run(j.id).changes!==1)throw fail("Candidate repin journal changed");
}
async function previewCandidate(row,dir){
 const source=row.source;validateLocalSource(source,dir);if(!equal(physical(source),row.binding))throw fail("Approved candidate physical binding changed");
 let snapshot,ref;
 if(sourceKind(source)==="git"){
  const pin=gitPin(pathOf(source));if(pin.branchKind!==row.branch_kind||pin.branchName!==row.branch_name)throw fail("Approved Git branch changed; same branch required");
  ref=pin.ref;snapshot=await loadPinnedLocalSource({...source,ref});if(!equal(pin,gitPin(pathOf(source))))throw fail("Approved Git pin changed during preview");
 }else{snapshot=await loadApprovedFolderSource(source);ref=snapshot.ref;}
 if(!equal(physical(source),row.binding))throw fail("Approved candidate physical binding changed");
 return {source:{...source,ref},snapshot,manifest:sourceManifest(row.slug,snapshot.files)};
}
// Explicitly approved local branch only. No fetch, checkout, or execution.
function trackedBinding(row){
 if(row.branch_kind!=="branch"||sourceKind(row.source)!=="git"||!equal(physical(row.source),row.binding))throw fail("Tracked branch binding changed");
 const pin=gitPin(pathOf(row.source));if(pin.branchKind!=="branch"||pin.branchName!==row.branch_name||row.source.expectedOrigin!==null&&git(pathOf(row.source),["remote","get-url","origin"])!==row.source.expectedOrigin)throw fail("Tracked branch or origin changed");
 return pin;
}
function trackedHead(row){const pin=trackedBinding(row);if(pin.ref!==row.source.ref)git(pathOf(row.source),["merge-base","--is-ancestor",row.source.ref,pin.ref]);return pin.ref;}
function storedCandidateSnapshot(db,row){
 const entries=candidateEntries(db,row.slug),files=[];if(entries.length!==row.file_count)throw fail("Stored tracked snapshot unavailable");
 for(const entry of entries){const raw=db.prepare("SELECT content FROM wiki_search WHERE path=?").get(entry.path);if(typeof raw?.content!=="string"||hash(raw.content)!==entry.contentHash)throw fail("Stored tracked content proof unavailable");files.push({relativePath:entry.path.slice(row.slug.length+1),content:raw.content,hash:entry.blobHash});}
 if(sourceManifest(row.slug,files).digest!==row.source_digest)throw fail("Stored tracked manifest changed");return {slug:row.slug,ref:row.source.ref,files,skipped:0};
}
function reusableGitBlobs(snapshot,ref){
 const map=new Map();for(const file of snapshot.files){const plain=Buffer.from(file.content,"utf8"),raw=[plain,Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),plain])].find(value=>hash(value)===file.hash);if(!raw)continue;const oid=createHash(ref.length===40?"sha1":"sha256").update("blob "+raw.length+"\0").update(raw).digest("hex");map.set(oid+":"+raw.length,{content:file.content,hash:file.hash});}return ({oid,size})=>map.get(oid+":"+size)??null;
}
async function repinCandidate({configFile,slug,ask,write,onPhase=()=>{},vectorRequest=fetch,embeddingRequest=fetch}={}){
 requireIo(ask,write);if(!SLUG.test(slug??""))throw fail("Exact registered candidate slug required");
 const id=randomUUID();return withRegistry(configFile,async({db,dir,authority,current})=>{
  const row=allRows(db).find(r=>r.slug===slug),active=activationRows(db).find(a=>a.source_id===row?.id);
  if(!row||row.state!=="registered"||indexEvidence(db,row)!=="ready")throw fail("Verified ready registered candidate required");
  const oldMode=sourceMode(db,row,authority);if(!oldMode)throw fail("Verified existing candidate index-mode proof required");const vectorMode=oldMode.mode;
  if(active?.enabled===1)throw fail("Explicitly deactivate candidate before repinning");
  const old=published(db,row.source),oldBuild=candidateBuild(db,slug);if(oldBuild?.state!=="ready"||oldBuild.ref!==row.source.ref||!ID.test(oldBuild.lease??""))throw fail("Verified previous ready build required");
  if(await ask("Preview this same approved candidate? Type SCAN "+slug+": ")!=="SCAN "+slug)throw fail("Candidate repin scan cancelled");
  const preview=await previewCandidate(row,dir),ref=preview.source.ref;
  if(ref===row.source.ref){if(preview.manifest.digest!==old.digest)throw fail("Same revision content changed");return {status:"unchanged",ref};}
  const diff=changes(candidateEntries(db,slug),preview.manifest.entries,true),counts=Object.fromEntries(Object.entries(diff).filter(([,v])=>Array.isArray(v)).map(([k,v])=>[k,v.length]));
  write("Candidate "+slug+" old "+row.source.ref+" new "+ref+"; "+JSON.stringify(counts)+"; "+JSON.stringify(Object.fromEntries(Object.entries(diff).filter(([k,v])=>k!=="unchanged"&&Array.isArray(v)).map(([k,v])=>[k,v.slice(0,50)])))+". Existing mode "+modeLabel(vectorMode)+". No access activated.");
  if(await ask("Approve exact old and new revision? Type REPIN "+slug+" "+row.source.ref+" "+ref+": ")!=="REPIN "+slug+" "+row.source.ref+" "+ref)throw fail("Candidate repin cancelled");
  const fresh=await previewCandidate(row,dir);current();if(!equal(fresh.source,preview.source)||fresh.manifest.digest!==preview.manifest.digest||!equal(row,allRows(db).find(r=>r.id===row.id))||!equal(active??null,activationRows(db).find(a=>a.source_id===row.id)??null)||!equal(oldBuild,candidateBuild(db,slug))||!equal(old,published(db,row.source))||!equal(oldMode,sourceMode(db,row,authority)))throw fail("Candidate changed after approval");
  let adapter=null,newVectorProof=null;if(vectorMode!=="disabled"){({adapter}=await createLocalVector({vector:authority.config.vector,namespace:authority.workspace.namespace,request:vectorRequest,embeddingRequest}));if(!adapter)throw fail("Configured local vector adapter unavailable");}
  const next={...row,source:fresh.source,descriptor_json:JSON.stringify(fresh.source),source_digest:fresh.manifest.digest,file_count:fresh.snapshot.files.length};
  tx(db,()=>{db.exec("CREATE TABLE IF NOT EXISTS local_candidate_repin_journal(singleton INTEGER PRIMARY KEY CHECK(singleton=1),id TEXT NOT NULL,source_id TEXT NOT NULL,old_ref TEXT NOT NULL,new_ref TEXT NOT NULL,old_digest TEXT NOT NULL,new_digest TEXT NOT NULL,old_proof TEXT NOT NULL,owner_proof TEXT NOT NULL,workspace_identity TEXT NOT NULL,old_build_json TEXT NOT NULL,lease TEXT)");const cols=db.prepare("PRAGMA table_info(local_candidate_repin_journal)").all().map(x=>x.name);if(!cols.includes("old_mode_json"))db.exec("ALTER TABLE local_candidate_repin_journal ADD COLUMN old_mode_json TEXT");if(!cols.includes("new_vector_proof_json"))db.exec("ALTER TABLE local_candidate_repin_journal ADD COLUMN new_vector_proof_json TEXT");db.prepare("INSERT INTO local_candidate_repin_journal(singleton,id,source_id,old_ref,new_ref,old_digest,new_digest,old_proof,owner_proof,workspace_identity,old_build_json,lease,old_mode_json,new_vector_proof_json) VALUES(1,?,?,?,?,?,?,?,?,?,?,NULL,?,NULL)").run(id,row.id,row.source.ref,ref,old.digest,fresh.manifest.digest,sourceProof(row),ownerProof(authority.owner),authority.workspace.identity,JSON.stringify(oldBuild),JSON.stringify(oldMode));});
  try{
   onPhase("journal-written");
   const knowledge=createKnowledge(db,{atomicLocal:true,...(adapter?{vectorAdapter:adapter}:{vectorDisabled:true}),repinTransaction:{
    ...(adapter?{verifyPrior:async({slug:s,ref:r,pages})=>{if(s!==slug||r!==row.source.ref)throw fail("Prior vector scope mismatch");const proof=await adapter.verifySnapshot(s,r,pages);if(!equal(proof,oldMode.vectorProof))throw fail("Previous immutable vector proof changed");return proof;},verifyStaged:async({slug:s,ref:r,pages})=>{if(s!==slug||r!==ref)throw fail("New vector scope mismatch");newVectorProof=await adapter.verifySnapshot(s,r,pages);await adapter.verifyProof(s,r,newVectorProof);if(db.prepare("UPDATE local_candidate_repin_journal SET new_vector_proof_json=? WHERE singleton=1 AND id=? AND lease IS NOT NULL").run(JSON.stringify(newVectorProof),id).changes!==1)throw fail("Candidate vector proof journal mismatch");onPhase("vector-verified");await adapter.verifyProof(slug,row.source.ref,oldMode.vectorProof);await adapter.verifyProof(s,r,newVectorProof);}}:{}),
    bindLease:({slug:s,ref:r,lease})=>{if(s!==slug||r!==ref||db.prepare("UPDATE local_candidate_repin_journal SET lease=? WHERE singleton=1 AND id=? AND lease IS NULL").run(lease,id).changes!==1)throw fail("Candidate repin lease mismatch");onPhase("lease-bound");},
    publish:({slug:s,ref:r,manifest,previous})=>{
     const currentAuthority=configState(dir);if(!currentAuthority.bytes.equals(authority.bytes)||!equal(currentAuthority.workspace,authority.workspace)||!equal(currentAuthority.binding,authority.binding)||ownerProof(currentAuthority.owner)!==ownerProof(authority.owner)||!equal(active??null,activationRows(db).find(a=>a.source_id===row.id)??null)||!equal(oldMode,sourceMode(db,row,authority)))throw fail("Candidate repin authority changed");
     if(s!==slug||r!==ref||manifest.digest!==fresh.manifest.digest||previous?.ref!==row.source.ref||!equal(row,allRows(db).find(x=>x.id===row.id)))throw fail("Candidate repin publication mismatch");
     if(db.prepare("UPDATE local_source_registry SET descriptor_json=?,source_digest=?,file_count=?,updated_at=? WHERE id=? AND descriptor_json=? AND state='registered'").run(next.descriptor_json,next.source_digest,next.file_count,Date.now(),row.id,row.descriptor_json).changes!==1)throw fail("Candidate row changed");
     const j=candidateJournal(db);if(j?.id!==id||j.old_mode_json!==JSON.stringify(oldMode)||adapter&&(!newVectorProof||j.new_vector_proof_json!==JSON.stringify(newVectorProof)))throw fail("Candidate mode proof changed");
     const nextMode=storeMode(db,next,authority.config.vector,authority.workspace.namespace,sourceProof(next),vectorMode,newVectorProof);
     queueSupersede(db,row);
     if(active){if(db.prepare("UPDATE local_source_activation SET source_ref=?,source_proof=?,version=version+1,updated_at=? WHERE source_id=? AND enabled=0 AND version=?").run(ref,nextMode.scope,Date.now(),row.id,active.version).changes!==1)throw fail("Candidate ACL changed");}
     onPhase("registry-written");
     if(db.prepare("DELETE FROM local_candidate_repin_journal WHERE singleton=1 AND id=? AND lease IS NOT NULL").run(id).changes!==1)throw fail("Candidate repin journal changed");
    }
   }});
   const result=await knowledge.index(slug,fresh.snapshot.files,ref);
   const saved=allRows(db).find(x=>x.id===row.id);if(result.state!=="ready"||result.ref!==ref||indexEvidence(db,saved)!=="ready"||candidateJournal(db))throw fail("Candidate publication verification failed");
   write("Published exact candidate revision; selected-source access remains deactivated.");return {status:"published",ref,counts,source:publicRow(db,saved,authority)};
  }catch(error){const j=candidateJournal(db);if(j?.id===id){try{tx(db,()=>restoreCandidateBuild(db,j,row,authority));}catch{throw fail("Candidate repin recovery required; journal retained");}throw fail("Candidate repin failed; previous ready index and registry retained");}throw error;}
 },{repinId:id});
}
async function recoverCandidateRepin({configFile,ask,write}={}){
 requireIo(ask,write);if(process.platform!=="linux"||!canonical(configFile)||path.basename(configFile)!=="config.json")throw fail("Exact private installer config required");
 const dir=directory(path.dirname(configFile),{privateDir:true});if(overlap(ROOT,dir))throw fail("Private runtime outside Project Brain required");
 const guard=lock(dir,null,REPIN_GUARD);try{
  const file=path.join(dir,"workspace.sqlite"),stat=fs.lstatSync(file);if(!stat.isFile()||stat.uid!==process.getuid()||stat.nlink!==1||(stat.mode&0o077)!==0||fs.realpathSync(file)!==file)throw fail("Private workspace database required");const read=new DatabaseSync(file,{readOnly:true});let j;try{j=candidateJournal(read);}finally{read.close();}
  if(!j||!ID.test(j.id??"")||!ID.test(j.source_id??"")||!REF.test(j.old_ref??"")||!REF.test(j.new_ref??"")||j.old_ref===j.new_ref||![j.old_digest,j.new_digest,j.old_proof,j.owner_proof,j.workspace_identity].every(x=>SHA.test(x??"")))throw fail("No valid candidate repin journal");
  const authority=configState(dir);if(j.owner_proof!==ownerProof(authority.owner)||j.workspace_identity!==authority.workspace.identity||(!j.old_mode_json&&authority.config.vector.mode!=="disabled"))throw fail("Candidate repin journal authority changed; retained");
  if(await ask("Confirm all workspace processes stopped and restore the previous verified candidate index? Type RECOVER "+j.id+": ")!=="RECOVER "+j.id)throw fail("Candidate recovery cancelled");
  clearKnownCandidateLock(dir,j);
  return await withRegistry(configFile,async({db,authority,current})=>{
   if(!equal(j,candidateJournal(db)))throw fail("Candidate journal changed");
   const row=allRows(db).find(x=>x.id===j.source_id);if(!row)throw fail("Journal source unavailable");
   current();tx(db,()=>{if(!equal(j,candidateJournal(db)))throw fail("Journal changed");restoreCandidateBuild(db,j,row,authority);});
   write("Previous verified candidate index retained. No source content read.");return {status:"recovered",ref:row.source.ref};
  },{recover:true,repinId:j.id});
 }finally{guard();}
}
async function renameSource({configFile,slug,ask,write}={}){
 requireIo(ask,write);if(!SLUG.test(slug??""))throw fail("Exact registered source slug required");
 return withRegistry(configFile,async({db,authority,current})=>{
  const row=allRows(db).find(r=>r.slug===slug);if(!row||row.state==="disabled")throw fail("Only an existing non-disabled source may be renamed");
  const answer=await ask("New non-sensitive display label (1–80 characters): ");
  if(typeof answer!=="string")throw fail("Choose a non-sensitive display label of 1–80 characters");
  const next=label(answer.trim().normalize("NFC"));
  if(next===row.display_label){current();return publicRow(db,row,authority);}
  write("Change display label for "+slug+" from "+JSON.stringify(row.display_label)+" to "+JSON.stringify(next)+". Permanent source identity, exact revision, index, history and access are unchanged.");
  if(await ask("Approve this display label only? Type RENAME "+slug+": ")!=="RENAME "+slug)throw fail("Rename cancelled; source unchanged");
  current();tx(db,()=>{
   const fresh=allRows(db).find(r=>r.id===row.id);if(!equal(fresh,row))throw fail("Registry changed after approval");
   if(db.prepare("UPDATE local_source_registry SET display_label=?,updated_at=? WHERE id=? AND slug=? AND state=? AND display_label=? AND updated_at=?").run(next,Date.now(),row.id,slug,row.state,row.display_label,row.updated_at).changes!==1)throw fail("Registry changed after approval");
  });
  write("Display label updated; source identity and access unchanged.");
  return publicRow(db,allRows(db).find(r=>r.id===row.id),authority);
 });
}
async function disableSource({configFile,slug,ask,write}={}){
 requireIo(ask,write);if(!SLUG.test(slug??""))throw fail("Exact registered source slug required");
 return withRegistry(configFile,async({db,authority,current})=>{const row=allRows(db).find(r=>r.slug===slug);if(!row)throw fail("Source unavailable");if(row.state==="primary")throw fail("Current serving primary cannot be disabled until multi-source runtime gates are implemented");if(row.state==="disabled")return publicRow(db,row,authority);if(await ask("Permanently reserve and disable this non-serving source? Type DISABLE "+slug+": ")!=="DISABLE "+slug)throw fail("Disable cancelled; source unchanged");current();tx(db,()=>{if(db.prepare("UPDATE local_source_registry SET state='disabled',updated_at=? WHERE id=? AND state='registered'").run(Date.now(),row.id).changes!==1)throw fail("Registry changed");revokeActivation(db,row.id);queueSupersede(db,row);});write("Staged source disabled. Its UUID, slug and binding remain reserved; no source files were read or deleted.");return publicRow(db,allRows(db).find(r=>r.id===row.id),authority);});
}
async function activateSource({configFile,slug,ask,write,vectorRequest=fetch,embeddingRequest=fetch}={}){
 requireIo(ask,write);if(!SLUG.test(slug??""))throw fail("Exact registered source slug required");
 return withRegistry(configFile,async({db,dir,authority,current})=>{
  const row=allRows(db).find(r=>r.slug===slug);if(!row||row.state!=="registered"||indexEvidence(db,row)!=="ready")throw fail("Only an independently verified registered candidate index may be activated");
  const mode=sourceMode(db,row,authority);if(!mode)throw fail("Explicit candidate index-mode proof required before activation");
  const existing=activationRows(db).find(a=>a.source_id===row.id);
  write("Activate only this exact indexed source for the password-owner selected-source retrieval/page contract. It does not change primary Chat, history, AI, Researcher or API grants.");
  if(await ask("Approve re-reading the exact registered source? Type SCAN "+slug+": ")!=="SCAN "+slug)throw fail("Activation scan cancelled");
  await loadRegisteredCandidate(row,dir);
  write("Source "+row.slug+", UUID "+row.id+", exact revision "+row.source.ref+", mode "+modeLabel(mode.mode)+". No automatic source selection.");
  if(await ask("Approve selected retrieval for this exact source? Type ACTIVATE "+row.id+" "+row.source.ref+": ")!=="ACTIVATE "+row.id+" "+row.source.ref)throw fail("Activation cancelled");
  const snapshot=await loadRegisteredCandidate(row,dir);current();
  if(mode.mode!=="disabled"){const {adapter}=await createLocalVector({vector:authority.config.vector,namespace:authority.workspace.namespace,request:vectorRequest,embeddingRequest});await verifyVectorSnapshot(adapter,row,snapshot,mode.mode,authority.workspace.namespace,{expected:mode.vectorProof});}
  const fresh=allRows(db).find(r=>r.id===row.id);if(!fresh||!equal(fresh,row)||indexEvidence(db,fresh)!=="ready"||!equal(sourceMode(db,fresh,authority),mode)||!equal(activationRows(db).find(a=>a.source_id===row.id)??null,existing??null))throw fail("Candidate activation authority changed");
  tx(db,()=>{
   ensureActivationTable(db);const rows=allRows(db),active=activationRows(db).filter(a=>a.source_id!==row.id&&rows.some(r=>exactActivation(a,r,authority.owner,sourceMode(db,r,authority))));
   if(active.length>=MAX_ACTIVE)throw fail("At most eight exact candidate activations are permitted");
   const version=(existing?.version??0)+1;if(!Number.isSafeInteger(version))throw fail("Activation version exhausted");
   db.prepare("INSERT INTO local_source_activation(source_id,source_slug,source_ref,source_proof,owner_subject,owner_proof,version,enabled,updated_at) VALUES(?,?,?,?,?,?,?,1,?) ON CONFLICT(source_id) DO UPDATE SET source_slug=excluded.source_slug,source_ref=excluded.source_ref,source_proof=excluded.source_proof,owner_subject=excluded.owner_subject,owner_proof=excluded.owner_proof,version=excluded.version,enabled=1,updated_at=excluded.updated_at").run(row.id,row.slug,row.source.ref,mode.scope,authority.owner.subject,ownerProof(authority.owner),version,Date.now());
  });
  write("Explicit selected-source ACL activated. Restart the stopped local workspace; only the exact validated source UUID/ref will be available through the dedicated password-owner retrieval contract.");return publicRow(db,row,authority);
 });
}
async function deactivateSource({configFile,slug,ask,write}={}){
 requireIo(ask,write);if(!SLUG.test(slug??""))throw fail("Exact registered source slug required");
 return withRegistry(configFile,async({db,authority,current})=>{
  const row=allRows(db).find(r=>r.slug===slug);if(!row||row.state!=="registered")throw fail("Only a registered candidate can be deactivated");
  const existing=activationRows(db).find(a=>a.source_id===row.id);if(!existing||existing.enabled===0){const pending=queueRecord(db,row.id);if(pending?.state==="initial_required"){if(await ask("Cancel pending initial selected access? Type DEACTIVATE "+slug+": ")!=="DEACTIVATE "+slug)throw fail("Deactivation cancelled");current();tx(db,()=>queueSupersede(db,row));}return publicRow(db,row,authority);}
  if(await ask("Revoke selected-source access without deleting the index? Type DEACTIVATE "+slug+": ")!=="DEACTIVATE "+slug)throw fail("Deactivation cancelled");
  current();tx(db,()=>{if(!equal(activationRows(db).find(a=>a.source_id===row.id),existing))throw fail("Activation changed");revokeActivation(db,row.id);queueSupersede(db,row);});write("Selected-source access deactivated. Index and stable identity retained.");return publicRow(db,row,authority);
 });
}
/** One existing worker, private locked-runtime initial-index dispatcher. No
 * CLI lock bypass, network fetch, provider, or caller-controlled repository. */
function createRuntimeIndexQueue({db,config,workspaceIdentity,workspaceNamespace,lockFd,selectedAuthority,researcher,auth=null,vectorAdapter=null,originSync=null,clock=()=>new Date()}={}){
 const dir=config.runtimeDir;let running=false;
 function locked(){
  const held=fs.fstatSync(lockFd),live=fs.lstatSync(path.join(dir,LOCK));if(!held.isFile()||!live.isFile()||live.isSymbolicLink()||held.dev!==live.dev||held.ino!==live.ino||held.uid!==process.getuid()||held.nlink!==1||(held.mode&0o077)!==0)throw fail("Verified runtime lock required");
  const a=configState(dir);if(a.config.origin!==config.origin||a.config.runtimeDir!==config.runtimeDir||!equal(a.config.source,config.source)||!equal(a.config.vector,config.vector)||a.workspace.identity!==workspaceIdentity||a.workspace.namespace!==workspaceNamespace)throw fail("Runtime source authority changed");return a;
 }
 if(hasTable(db,INDEX_QUEUE))ensureIndexQueue(db);
 function hasWork(){return hasTable(db,INDEX_QUEUE)&&Boolean(db.prepare("SELECT 1 FROM local_source_index_queue WHERE state IN ('initial_required','initial_running') OR policy='tracked-branch' AND state IN ('ready','update_due') AND (next_due IS NOT NULL OR lease IS NOT NULL) LIMIT 1").get());}
 const now=()=>clock().getTime();
 function mark(q,state,reason){db.prepare("UPDATE local_source_index_queue SET state=?,reason=?,lease=NULL,next_due=NULL WHERE source_id=? AND state='initial_running' AND lease=?").run(state,reason,q.source_id,q.lease);}
 function pick(){
  const time=now(),initial=db.prepare("SELECT * FROM local_source_index_queue WHERE state='initial_required' AND (next_due IS NULL OR next_due<=?) ORDER BY queued_at,rowid LIMIT 1").get(time),update=db.prepare("SELECT * FROM local_source_index_queue WHERE policy='tracked-branch' AND state IN ('ready','update_due') AND lease IS NULL AND next_due<=? ORDER BY next_due,queued_at,rowid LIMIT 1").get(time),burst=db.prepare("SELECT initial_burst FROM local_source_index_dispatch WHERE singleton=1").get()?.initial_burst??0;
  return initial&&(!update||burst<3)?{record:initial,initial:true}:update?{record:update,initial:false}:null;
 }
 function queueAuthority(record,row,a){return row?.state==="registered"&&record.slug===row.slug&&record.ref===row.source.ref&&record.source_proof===sourceProof(row)&&record.owner_proof===ownerProof(a.owner)&&record.workspace_identity===a.workspace.identity&&record.mode===a.config.vector.mode&&((record.sync_mode??"local")==="local"&&record.approved_ref==null&&record.network_proof==null||record.sync_mode==="github-public"&&record.policy==="tracked-branch"&&publicGitHubOrigin(row.source.expectedOrigin)&&/^[a-f0-9]{40}$/.test(record.approved_ref??"")&&record.network_proof===networkApproval(row,record.owner_proof,record.workspace_identity,record.interval_ms,record.approved_ref));}
 function restoreTrackedBuild(record,row,finish){
  if(!record||!row||record.ref!==row.source.ref||record.source_proof!==sourceProof(row)||record.state!=="update_due"||!ID.test(record.lease??""))throw fail("Tracked rollback authority changed");
  tx(db,()=>{const q=queueRecord(db,row.id);if(!equal(record,q))throw fail("Tracked rollback claim changed");if(typeof q.prior_build_json!=="string"||q.prior_build_json.length>4096)throw fail("Invalid tracked build journal");const old=JSON.parse(q.prior_build_json),build=candidateBuild(db,row.slug);
   if(old?.slug!==row.slug||old.ref!==row.source.ref||old.state!=="ready"||!ID.test(old.lease??""))throw fail("Old tracked build unavailable");
   if(q.build_lease===null){if(!equal(old,build))throw fail("Unknown tracked build");}
   else if(!ID.test(q.build_lease)||build?.lease!==q.build_lease||build.ref!==q.update_ref||!["failed","pending"].includes(build.state))throw fail("Unknown tracked build lease");
   db.prepare("UPDATE local_knowledge_builds SET ref=?,state=?,lease=? WHERE slug=?").run(old.ref,old.state,old.lease,row.slug);
   const oldProof=published(db,row.source);if(oldProof.digest!==row.source_digest||oldProof.count!==row.file_count)throw fail("Old tracked checkpoint changed");if(typeof finish!=="function"||finish()!==1)throw fail("Tracked rollback state changed");
  });
 }
 async function updateTracked(selected,a,row,{signal}={}){
  const oldMode=sourceMode(db,row,a),acl=activationRows(db).find(x=>x.source_id===row.id);
  if(!queueAuthority(selected,row,a)||!oldMode||oldMode.mode!==selected.mode||!exactActivation(acl,row,a.owner,oldMode)||indexEvidence(db,row)!=="ready"){
   db.prepare("UPDATE local_source_index_queue SET state='cancelled',reason='SOURCE_OR_OPERATOR_CHANGED',next_due=NULL WHERE source_id=? AND lease IS NULL").run(selected.source_id);return {status:"blocked"};}
  const time=now(),interval=selected.interval_ms,remote=selected.sync_mode==="github-public";if(!Number.isSafeInteger(interval)||interval<3600000||interval>604800000)throw fail("Tracked cadence unavailable");
  const authorized=()=>{try{const current=locked();return !signal?.aborted&&a.bytes.equals(current.bytes)&&queueAuthority(selected,row,current)&&equal(queueRecord(db,row.id),selected)&&equal(allRows(db).find(r=>r.id===row.id),row)&&equal(activationRows(db).find(x=>x.source_id===row.id),acl)&&equal(sourceMode(db,row,current),oldMode);}catch{return false;}};
  let nextRef,observed=null;try{if(remote){trackedBinding(row);if(!originSync)throw fail("REMOTE_POLICY_CHANGED");observed=await originSync.observe({sourceId:row.id,origin:row.source.expectedOrigin,branch:row.branch_name,currentRef:row.source.ref,signal,authorize:authorized});nextRef=observed.ref;}else nextRef=trackedHead(row);}catch(error){
   const code=error?.code,transient=remote&&["REMOTE_FETCH_FAILED","REMOTE_REF_CHANGED","REMOTE_STORE_LIMIT"].includes(code),failures=(selected.failures??0)+1,retry=transient&&failures<3&&!signal?.aborted,reason=remote&&typeof code==="string"&&["REMOTE_FETCH_FAILED","REMOTE_REF_CHANGED","REMOTE_ANCESTRY_UNVERIFIED","REMOTE_POLICY_CHANGED","REMOTE_STORE_LIMIT"].includes(code)?code:"TRACKING_AUTHORITY_CHANGED";
   tx(db,()=>{if(!equal(queueRecord(db,row.id),selected))throw fail("Tracked queue changed");db.prepare("UPDATE local_source_index_queue SET state=?,reason=?,next_due=?,failures=?,last_remote_check=? WHERE source_id=? AND lease IS NULL").run(retry?"update_due":"failed",reason,retry?now()+Math.min(interval,60000*2**(failures-1)):null,Math.min(failures,3),remote?now():null,row.id);db.prepare("UPDATE local_source_index_dispatch SET initial_burst=0 WHERE singleton=1").run();});return {status:"blocked"};
  }
  const observedCurrent=()=>{try{return remote?(trackedBinding(row),nextRef===row.source.ref||originSync.exact({sourceId:row.id,ref:nextRef,directory:observed.directory})):trackedHead(row)===nextRef;}catch{return false;}};if(!observedCurrent()||!authorized())throw fail("Tracked source authority changed");
  if(nextRef===row.source.ref){tx(db,()=>{if(!authorized())throw fail("Tracked queue changed");db.prepare("UPDATE local_source_index_queue SET state='ready',reason='UNCHANGED',next_due=?,failures=0,blob_reads=0,blob_reused=0,last_remote_check=? WHERE source_id=?").run(time+interval,remote?now():null,row.id);db.prepare("UPDATE local_source_index_dispatch SET initial_burst=0 WHERE singleton=1").run();});return {status:"complete"};}
  const prior=published(db,row.source),oldBuild=candidateBuild(db,row.slug);if(prior.digest!==row.source_digest||oldBuild?.state!=="ready"||oldBuild.ref!==row.source.ref||!ID.test(oldBuild.lease??""))throw fail("Prior tracked index unavailable");
  const lease=randomUUID();tx(db,()=>{if(!authorized())throw fail("Tracked queue changed");db.prepare("UPDATE local_source_index_queue SET state='update_due',lease=?,update_ref=?,prior_build_json=?,build_lease=NULL,reason=NULL,last_remote_check=? WHERE source_id=?").run(lease,nextRef,JSON.stringify(oldBuild),remote?now():null,row.id);db.prepare("UPDATE local_source_index_dispatch SET initial_burst=0 WHERE singleton=1").run();});
  const alive=()=>{try{const current=locked(),fresh=allRows(db).find(r=>r.id===row.id),q=queueRecord(db,row.id);return !signal?.aborted&&a.bytes.equals(current.bytes)&&q?.lease===lease&&q.state==="update_due"&&q.update_ref===nextRef&&queueAuthority(q,row,current)&&equal(fresh,row)&&equal(activationRows(db).find(x=>x.source_id===row.id),acl)&&equal(sourceMode(db,row,current),oldMode)&&observedCurrent();}catch{return false;}};
  const reading=()=>{try{const q=queueRecord(db,row.id),owner=readLocalOwnerBinding({directory:dir});return !signal?.aborted&&q?.lease===lease&&q.update_ref===nextRef&&q.owner_proof===ownerProof(owner);}catch{return false;}};
  try{
   const previous=storedCandidateSnapshot(db,row),source={...row.source,ref:nextRef},snapshot=await require("../shared/approved-git-source").loadApprovedGitSource(source,{allowed:reading,reuseVerified:reusableGitBlobs(previous,nextRef),...(remote?{objectStore:{directory:observed.directory,refName:originSync.refName}}:{})}),manifest=sourceManifest(row.slug,snapshot.files);
   if(!alive())throw fail("Tracked source changed during preview");
   const adapter=selected.mode==="disabled"?null:vectorAdapter;if(selected.mode!=="disabled"&&!adapter)throw fail("Tracked vector adapter unavailable");let newProof=null;
   const next={...row,source,descriptor_json:JSON.stringify(source),source_digest:manifest.digest,file_count:snapshot.files.length};
   const knowledge=createKnowledge(db,{atomicLocal:true,...(adapter?{vectorAdapter:adapter}:{vectorDisabled:true}),repinTransaction:{
    ...(adapter?{verifyPrior:async({slug,ref,pages})=>{if(!alive()||slug!==row.slug||ref!==row.source.ref)throw fail("Tracked prior proof changed");const proof=await adapter.verifySnapshot(slug,ref,pages,{signal});if(!equal(proof,oldMode.vectorProof))throw fail("Tracked prior vector proof changed");return proof;},verifyStaged:async({slug,ref,pages})=>{if(!alive()||slug!==row.slug||ref!==nextRef)throw fail("Tracked staged proof changed");newProof=await adapter.verifySnapshot(slug,ref,pages,{signal});await adapter.verifyProof(slug,ref,newProof,{signal});await adapter.verifyProof(slug,row.source.ref,oldMode.vectorProof,{signal});}}:{}),
    bindLease:({slug,ref,lease:buildLease})=>{if(!alive()||slug!==row.slug||ref!==nextRef||db.prepare("UPDATE local_source_index_queue SET build_lease=? WHERE source_id=? AND lease=? AND build_lease IS NULL").run(buildLease,row.id,lease).changes!==1)throw fail("Tracked build lease unavailable");},
    publish:({slug,ref,manifest:publishedManifest,previous})=>{if(!alive()||slug!==row.slug||ref!==nextRef||previous?.ref!==row.source.ref||publishedManifest.digest!==manifest.digest)throw fail("Tracked publication authority changed");
     if(db.prepare("UPDATE local_source_registry SET descriptor_json=?,source_digest=?,file_count=?,updated_at=? WHERE id=? AND descriptor_json=? AND state='registered'").run(next.descriptor_json,next.source_digest,next.file_count,now(),row.id,row.descriptor_json).changes!==1)throw fail("Tracked registry changed");
     const mode=storeMode(db,next,a.config.vector,a.workspace.namespace,sourceProof(next),selected.mode,newProof);
     if(!Number.isSafeInteger(acl.version+1)||db.prepare("UPDATE local_source_activation SET source_ref=?,source_proof=?,version=version+1,updated_at=? WHERE source_id=? AND enabled=1 AND version=?").run(nextRef,mode.scope,now(),row.id,acl.version).changes!==1)throw fail("Tracked activation changed");
     if(db.prepare("UPDATE local_source_index_queue SET ref=?,source_proof=?,state='ready',reason=NULL,last_success=?,next_due=?,failures=0,lease=NULL,update_ref=NULL,prior_build_json=NULL,build_lease=NULL,blob_reads=?,blob_reused=? WHERE source_id=? AND lease=?").run(nextRef,sourceProof(next),now(),now()+interval,snapshot.blobReads.read,snapshot.blobReads.reused,row.id,lease).changes!==1)throw fail("Tracked queue changed");
    }
   }});
   const result=await knowledge.index(row.slug,snapshot.files,nextRef);
   if(result.state!=="ready"||result.ref!==nextRef||!await selectedAuthority.refreshVerified(row.id)){db.prepare("UPDATE local_source_index_queue SET reason='RETRIEVAL_VERIFICATION_UNAVAILABLE' WHERE source_id=? AND state='ready'").run(row.id);return {status:"blocked"};}
   return {status:"complete"};
  }catch{
   const current=queueRecord(db,row.id);if(current?.lease!==lease)return {status:"blocked"};
   try{const failures=(current.failures??0)+1,stillAuthorized=queueAuthority(current,row,locked()),retry=stillAuthorized&&failures<3&&!signal?.aborted;restoreTrackedBuild(current,row,()=>db.prepare("UPDATE local_source_index_queue SET state=?,reason=?,next_due=?,failures=?,lease=NULL,update_ref=NULL,prior_build_json=NULL,build_lease=NULL WHERE source_id=? AND lease=?").run(retry?"update_due":"failed","TRACKED_UPDATE_FAILED",retry?now()+Math.min(interval,60000*2**(failures-1)):null,failures,row.id,lease).changes);}
   catch{db.prepare("UPDATE local_source_index_queue SET state='failed',reason='TRACKED_ROLLBACK_REVIEW_REQUIRED',next_due=NULL WHERE source_id=? AND lease=?").run(row.id,lease);}
   return {status:"failed"};
  }
 }
 async function tick({signal}={}){
  if(signal?.aborted||!hasWork())return {status:"idle"};
  if(running)return {status:"busy"};
  const release=researcher.tryIndexLease();if(!release)return {status:"busy"};
  let q=null,retryReady=false;running=true;
  try{
  const interrupted=db.prepare("SELECT * FROM local_source_index_queue WHERE state='update_due' AND lease IS NOT NULL LIMIT 1").get();if(interrupted){try{locked();const row=allRows(db).find(r=>r.id===interrupted.source_id);restoreTrackedBuild(interrupted,row,()=>db.prepare("UPDATE local_source_index_queue SET state='failed',reason='INTERRUPTED_REVIEW_REQUIRED',next_due=NULL,lease=NULL,update_ref=NULL,prior_build_json=NULL,build_lease=NULL WHERE source_id=? AND lease=?").run(interrupted.source_id,interrupted.lease).changes);}catch{db.prepare("UPDATE local_source_index_queue SET state='failed',reason='TRACKED_ROLLBACK_REVIEW_REQUIRED',next_due=NULL WHERE source_id=? AND lease=?").run(interrupted.source_id,interrupted.lease);return {status:"recovery-required"};}return {status:"recovery-required"};}
  if(db.prepare("SELECT 1 FROM local_source_index_queue WHERE state='initial_running' LIMIT 1").get()){locked();db.prepare("UPDATE local_source_index_queue SET state='failed',reason='INTERRUPTED_REVIEW_REQUIRED',lease=NULL WHERE state='initial_running'").run();return {status:"recovery-required"};}
   const choice=pick();if(!choice)return {status:"idle"};const selected=choice.record;
   const a=locked(),row=allRows(db).find(r=>r.id===selected.source_id);if(!choice.initial){if(!row){db.prepare("UPDATE local_source_index_queue SET state='cancelled',next_due=NULL WHERE source_id=?").run(selected.source_id);return {status:"blocked"};}return await updateTracked(selected,a,row,{signal});}
   const existing=activationRows(db).find(r=>r.source_id===selected.source_id);
   function valid(record){return queueAuthority(record,row,a)&&row?.state==="registered"&&record.slug===row.slug&&record.ref===row.source.ref&&record.source_proof===sourceProof(row)&&record.owner_proof===ownerProof(a.owner)&&record.workspace_identity===a.workspace.identity&&record.mode===a.config.vector.mode&&["fixed-pin","tracked-branch"].includes(record.policy)&&!existing;}
   // Manual operator action or changed authority never authorizes an automatic activation.
   if(!valid(selected)||!(indexEvidence(db,row)==="not-indexed"||selected.attempts>0&&selected.reason==="INITIAL_INDEX_RETRY"&&indexEvidence(db,row)==="failed")){db.prepare("UPDATE local_source_index_queue SET state='cancelled',reason='SOURCE_OR_OPERATOR_CHANGED' WHERE source_id=? AND state='initial_required'").run(selected.source_id);return {status:"blocked"};}
   const lease=randomUUID();tx(db,()=>{if(db.prepare("UPDATE local_source_index_queue SET state='initial_running',attempts=attempts+1,lease=?,reason=NULL WHERE source_id=? AND state='initial_required'").run(lease,selected.source_id).changes!==1)throw fail("Index queue claim changed");db.prepare("UPDATE local_source_index_dispatch SET initial_burst=MIN(3,initial_burst+1) WHERE singleton=1").run();});
   q=queueRecord(db,selected.source_id);
   function guard({slug,ref,manifest}){
    if(signal?.aborted||slug!==row.slug||ref!==row.source.ref||manifest.digest!==row.source_digest)return false;
    try{const current=locked(),fresh=allRows(db).find(r=>r.id===row.id),record=queueRecord(db,row.id);return a.bytes.equals(current.bytes)&&ownerProof(current.owner)===q.owner_proof&&equal(fresh,row)&&equal(record,q)&&equal(physical(row.source),row.binding)&&(sourceKind(row.source)!=="git"||equal(gitPin(pathOf(row.source)),{ref:row.source.ref,branchKind:row.branch_kind,branchName:row.branch_name}))&&!activationRows(db).some(r=>r.source_id===row.id);}catch{return false;}
   }
   const snapshot=await loadRegisteredCandidate(row,dir),manifest=sourceManifest(row.slug,snapshot.files);
   if(!guard({slug:row.slug,ref:row.source.ref,manifest}))throw fail("Initial source authority changed");
   const adapter=q.mode==="disabled"?null:vectorAdapter;if(q.mode!=="disabled"&&!adapter)throw fail("Configured local vector adapter unavailable");let vectorProof=null;
   const knowledge=createKnowledge(db,{atomicLocal:true,...(adapter?{vectorAdapter:adapter}:{vectorDisabled:true}),initialPublication:{
    guard,staged:async({slug,ref,pages})=>{if(!guard({slug,ref,manifest}))throw fail("Initial source authority changed");if(adapter){vectorProof=await adapter.verifySnapshot(slug,ref,pages,{signal});await adapter.verifyProof(slug,ref,vectorProof,{signal});}const fresh=await loadRegisteredCandidate(row,dir);if(sourceManifest(row.slug,fresh.files).digest!==manifest.digest)throw fail("Initial source changed during stage");retryReady=true;},
    publish:({slug,ref,manifest})=>{if(!guard({slug,ref,manifest}))throw fail("Initial source authority changed");const mode=storeMode(db,row,a.config.vector,a.workspace.namespace,sourceProof(row),q.mode,vectorProof);ensureActivationTable(db);
     const rows=allRows(db),active=activationRows(db).filter(acl=>rows.some(r=>exactActivation(acl,r,a.owner,sourceMode(db,r,a))));if(active.length>=MAX_ACTIVE)throw fail("Selected source activation capacity reached");
     db.prepare("INSERT INTO local_source_activation VALUES(?,?,?,?,?,?,1,1,?)").run(row.id,row.slug,row.source.ref,mode.scope,a.owner.subject,ownerProof(a.owner),now());
     if(db.prepare("UPDATE local_source_index_queue SET state='ready',last_success=?,next_due=?,lease=NULL,reason=NULL WHERE source_id=? AND state='initial_running' AND lease=?").run(now(),q.policy==="tracked-branch"?now()+q.interval_ms:null,row.id,q.lease).changes!==1)throw fail("Initial queue publication lease changed");
    }
   }});
   const result=await knowledge.index(row.slug,snapshot.files,row.source.ref);if(result.state!=="ready"||result.ref!==row.source.ref||indexEvidence(db,row)!=="ready")throw fail("Initial publication not verified");
   if(!await selectedAuthority.refreshVerified(row.id)){db.prepare("UPDATE local_source_index_queue SET reason='RETRIEVAL_VERIFICATION_UNAVAILABLE' WHERE source_id=? AND state='ready'").run(row.id);return {status:"blocked"};}
   return {status:"complete"};
  }catch{
   if(q){let retry=false;try{const current=locked(),row=allRows(db).find(r=>r.id===q.source_id),build=candidateBuild(db,q.slug);retry=retryReady&&!signal?.aborted&&q.attempts<3&&queueAuthority(q,row,current)&&build?.state==="failed"&&build.ref===q.ref&&indexEvidence(db,row)==="failed";}catch{}
    if(retry)db.prepare("UPDATE local_source_index_queue SET state='initial_required',reason='INITIAL_INDEX_RETRY',next_due=?,lease=NULL WHERE source_id=? AND state='initial_running' AND lease=?").run(now()+60000*2**(q.attempts-1),q.source_id,q.lease);else mark(q,"failed",signal?.aborted?"STOPPED":"INITIAL_INDEX_FAILED");}
   return {status:"failed"};
  }
  finally{running=false;release();}
 }
 // Password-owner, two-step live registration. The preview token stores only
 // the exact source descriptor/manifest, never source bodies or credentials.
 const previews=new Map();let previewing=false;
 const prune=()=>{const time=Date.now();for(const [id,p] of previews)if(p.expiresAt<=time)previews.delete(id);};
 function registrationOwner(input){const session=auth.verifyPasswordSession(input),a=locked();if(session.subject!==a.owner.subject||session.generation!==a.owner.generation)throw fail("Password owner required");return {session,a};}
 function existingRows(a){
  if(!hasTable(db,"local_source_registry")){if(hasTable(db,"local_source_registry_meta"))throw fail("Registry unavailable");published(db,a.config.source);return [{slug:a.config.source.slug,source:a.config.source,binding:a.binding}];}
  const meta=db.prepare("SELECT format,owner_subject,workspace_identity FROM local_source_registry_meta WHERE singleton=1").get(),rows=allRows(db),primary=rows.find(r=>r.state==="primary");
  if(meta?.format!==1||meta.owner_subject!==a.owner.subject||meta.workspace_identity!==a.workspace.identity||!primary||!equal(primary.source,a.config.source))throw fail("Registry unavailable");return rows;
 }
 function registrationSpec(a,body){
  if(!keys(body,"approved,intervalMinutes,kind,label,location,origin,policy,slug")||body.approved!==true||!["git","local-folder"].includes(body.kind)||!["fixed-pin","tracked-branch","tracked-github"].includes(body.policy)||!SLUG.test(body.slug??"")||containsCredential(body.slug)||body.kind==="local-folder"&&body.origin!==null||body.kind==="git"&&!validOrigin(body.origin)||body.policy!=="fixed-pin"&&(body.kind!=="git"||!Number.isSafeInteger(body.intervalMinutes)||body.intervalMinutes<60||body.intervalMinutes>10080)||body.policy==="fixed-pin"&&body.intervalMinutes!==null||body.policy==="tracked-github"&&(!publicGitHubOrigin(body.origin)||!publicGitHubSyncAvailable()))throw fail("Explicit source approval required");
  const location=directory(body.location),displayLabel=label(body.label);if(overlap(dir,location))throw fail("Separate source required");
  const provisional={approvedSource:true,slug:body.slug,sourceRoot:location,...(body.kind==="git"?{checkoutDir:location,expectedOrigin:body.origin}:{kind:"local-folder",folderDir:location})};
  const stat=fs.lstatSync(location,{bigint:true}),binding={rootDevice:String(stat.dev),rootInode:String(stat.ino),folderDevice:String(stat.dev),folderInode:String(stat.ino)};
  collisions(existingRows(a),provisional,binding);return {provisional,binding,displayLabel,policy:body.policy==="fixed-pin"?"fixed-pin":"tracked-branch",syncMode:body.policy==="tracked-github"?"github-public":"local",intervalMs:body.policy!=="fixed-pin"?body.intervalMinutes*60000:null};
 }
 async function readRegistration(spec,allowed){
  const p=spec.provisional,kind=sourceKind(p);let source,snapshot,pin;
  if(kind==="git"){pin=gitPin(pathOf(p));if(spec.policy==="tracked-branch"&&pin.branchKind!=="branch")throw fail("Tracked named branch required");source={...p,ref:pin.ref};validateLocalSource(source,dir);snapshot=await require("../shared/approved-git-source").loadApprovedGitSource(source,{allowed});if(!equal(pin,gitPin(pathOf(source))))throw fail("Git checkout changed");}
  else{snapshot=await loadApprovedFolderSource(p,{allowed});source={...p,ref:snapshot.ref,expectedBinding:snapshot.binding};validateLocalSource(source,dir);pin={branchKind:"not-applicable",branchName:null};}
  if(!allowed()||!equal(physical(source),spec.binding))throw fail("Source approval changed");
  return {source,binding:spec.binding,displayLabel:spec.displayLabel,branchKind:pin.branchKind,branchName:pin.branchName,digest:sourceManifest(source.slug,snapshot.files).digest,count:snapshot.files.length,excluded:snapshot.skipped,policy:spec.policy,syncMode:spec.syncMode,intervalMs:spec.intervalMs};
 }
 function readingRegistration(input,original,signal){try{const session=auth.verifyPasswordSession(input);return !signal?.aborted&&session.subject===original.session.subject&&session.generation===original.session.generation;}catch{return false;}}
 function freshRegistration(input,original,signal){try{const v=registrationOwner(input);return !signal?.aborted&&v.session.subject===original.session.subject&&v.session.generation===original.session.generation&&v.a.bytes.equals(original.a.bytes)&&v.a.workspace.identity===original.a.workspace.identity;}catch{return false;}}
 async function previewRegistration(input,body,{signal}={}){
  prune();if(previewing||previews.size>=8)throw fail("Complete or wait for current registration preview");const original=registrationOwner(input),spec=registrationSpec(original.a,body);previewing=true;
  try{const approved=await readRegistration(spec,()=>readingRegistration(input,original,signal));if(!freshRegistration(input,original,signal))throw fail("Registration approval changed");collisions(existingRows(original.a),approved.source,approved.binding);
   const token=randomUUID(),expiresAt=Date.now()+300000;previews.set(token,{spec,approved,original,expiresAt});
   return {token,slug:approved.source.slug,label:approved.displayLabel,kind:sourceKind(approved.source),ref:approved.source.ref,branch:approved.branchName,branchState:approved.branchKind,fileCount:approved.count,excluded:approved.excluded,policy:approved.syncMode==="github-public"?"tracked-github":approved.policy,intervalMinutes:approved.intervalMs===null?null:approved.intervalMs/60000,indexMode:modeLabel(original.a.config.vector.mode),expiresAt};
  }finally{previewing=false;}
 }
 async function confirmRegistration(input,body,{signal}={}){
  prune();if(previewing||!keys(body,"approved,ref,token")||body.approved!==true||!ID.test(body.token??"")||!REF.test(body.ref??""))throw fail("Exact registration approval required");
  const pending=previews.get(body.token);if(!pending||pending.approved.source.ref!==body.ref||!freshRegistration(input,pending.original,signal))throw fail("Registration preview expired or changed");previews.delete(body.token);previewing=true;
  try{const approved=await readRegistration(pending.spec,()=>readingRegistration(input,pending.original,signal));if(!equal(approved,pending.approved)||!freshRegistration(input,pending.original,signal)||Date.now()>pending.expiresAt)throw fail("Registration source or approval changed");const current=registrationOwner(input).a;
   // Only an approved confirmation initializes the legacy primary metadata.
   ensureRegistry(db,current,published(db,current.config.source));let id;
   tx(db,()=>{if(!freshRegistration(input,pending.original,signal))throw fail("Registration authority changed");collisions(existingRows(current),approved.source,approved.binding);id=insert(db,{...approved,state:"registered"});queueInitial(db,allRows(db).find(r=>r.id===id),current,{policy:approved.policy,intervalMs:approved.intervalMs,syncMode:approved.syncMode});});
   const row=allRows(db).find(r=>r.id===id);return {source:publicRow(db,row,current),queue:safeQueue(db,row)};
  }finally{previewing=false;}
 }
 function cancelRegistration(input,body){prune();if(!keys(body,"token")||!ID.test(body.token??""))throw fail("Registration preview unavailable");const pending=previews.get(body.token);if(pending&&!freshRegistration(input,pending.original))throw fail("Registration preview unavailable");previews.delete(body.token);return {cancelled:true};}
 const initialDue=()=>hasTable(db,INDEX_QUEUE)&&!!db.prepare("SELECT 1 FROM local_source_index_queue WHERE state='initial_required' AND (next_due IS NULL OR next_due<=?) LIMIT 1").get(now());
 return Object.freeze({hasWork,tick,initialDue,registration:auth?Object.freeze({preview:previewRegistration,confirm:confirmRegistration,cancel:cancelRegistration}):null});
}
/** Private local selected-source authority. Startup verifies only explicitly
 * activated candidates. Every operation rechecks password-owner generation,
 * exact ACL epoch, registry identity and complete index proof. No source path
 * or raw credential is returned to an HTTP consumer. */
async function createSelectedSourceAuthority({db,auth,config,workspaceIdentity,workspaceNamespace=null,vectorAdapter=null}={}){
 const proofs=new Map(),dir=config.runtimeDir;
 function state(){
  if(!hasTable(db,ACTIVATION)||!hasTable(db,"local_source_registry_meta")||!hasTable(db,"local_source_registry"))return null;
  const owner=readLocalOwnerBinding({directory:dir}),meta=db.prepare("SELECT format,workspace_identity,owner_subject FROM local_source_registry_meta WHERE singleton=1").get(),rows=allRows(db),primary=rows.find(r=>r.state==="primary");
  if(!owner.passwordConfigured||meta?.format!==1||meta.owner_subject!==owner.subject||meta.workspace_identity!==workspaceIdentity||!primary||!equal(workspaceSourceIdentity(primary.source),workspaceSourceIdentity(config.source)))return null;
  const authority={owner,config,workspace:{namespace:workspaceNamespace}},modes=new Map();for(const row of rows)if(row.state==="registered"){try{const mode=sourceMode(db,row,authority);if(mode)modes.set(row.id,mode);}catch{}}
  const eligible=activationRows(db).filter(acl=>rows.some(row=>exactActivation(acl,row,owner,modes.get(row.id))));
  if(eligible.length>MAX_ACTIVE)return null;
  return {owner,rows,eligible,modes};
 }
 async function refreshVerified(sourceId){
  proofs.delete(sourceId);
  try{const initial=state(),acl=initial?.eligible.find(x=>x.source_id===sourceId),row=initial?.rows.find(r=>r.id===sourceId);if(!acl||!row||indexEvidence(db,row)!=="ready")return false;
   const queued=queueRecord(db,row.id),tracked=queued?.policy==="tracked-branch"&&["ready","update_due","failed"].includes(queued.state)&&queued.ref===row.source.ref&&queued.source_proof===sourceProof(row)&&queued.owner_proof===ownerProof(initial.owner);let snapshot;if(tracked){if(queued.sync_mode==="github-public"){if(queued.network_proof!==networkApproval(row,queued.owner_proof,queued.workspace_identity,queued.interval_ms,queued.approved_ref))throw fail("Origin tracking proof unavailable");trackedBinding(row);}else trackedHead(row);snapshot=storedCandidateSnapshot(db,row);}else snapshot=await loadRegisteredCandidate(row,dir);const mode=initial.modes.get(row.id);if(mode.mode!=="disabled")await verifyVectorSnapshot(vectorAdapter,row,snapshot,mode.mode,workspaceNamespace,{expected:mode.vectorProof});
   const current=state(),fresh=current?.rows.find(r=>r.id===row.id),active=current?.eligible.find(a=>a.source_id===row.id);
   if(!fresh||!active||!equal(row,fresh)||!equal(acl,active)||!equal(mode,current.modes.get(row.id))||indexEvidence(db,fresh)!=="ready")return false;
   proofs.set(row.id,Object.freeze({version:acl.version,sourceProof:acl.source_proof,ownerProof:acl.owner_proof,mode}));return true;
  }catch{return false;}
 }
 try{const initial=state();if(initial)for(const acl of initial.eligible)await refreshVerified(acl.source_id);}catch{/* Invalid state disables selected access only. */}
 function ownerSession(input,current){try{const s=auth.verifyPasswordSession(input);return s.subject===current.owner.subject&&s.generation===current.owner.generation;}catch{return false;}}
 // The exact startup proof is shared; the independent authorization path
 // must always be either a verified password session or a persisted machine grant.
 function exact(sourceId,ref,ownerAllowed){
  try{
   if(!ID.test(sourceId??"")||!REF.test(ref??""))return null;const current=state(),proof=proofs.get(sourceId);if(!current||!proof||!ownerAllowed(current))return null;
   const row=current.rows.find(r=>r.id===sourceId),acl=current.eligible.find(a=>a.source_id===sourceId);
   if(!row||!acl||row.source.ref!==ref||acl.version!==proof.version||acl.source_proof!==proof.sourceProof||acl.owner_proof!==proof.ownerProof||!equal(current.modes.get(row.id),proof.mode)||indexEvidence(db,row)!=="ready"||!ownerAllowed(current))return null;
   const access=Object.freeze({sourceId:row.id,slug:row.slug,ref:row.source.ref,label:row.display_label,kind:sourceKind(row.source),branch:row.branch_name,branchState:row.branch_kind,indexMode:modeLabel(proof.mode.mode),vectorProof:proof.mode.vectorProof,version:acl.version});
   return {access,sourceProof:acl.source_proof};
  }catch{return null;}
 }
 function authorize(input,sourceId,ref){return exact(sourceId,ref,current=>ownerSession(input,current))?.access??null;}
 function issueMachineBinding(input,sourceId,ref){
  const verified=exact(sourceId,ref,current=>ownerSession(input,current));
  if(!verified||verified.access.indexMode!=="fts-only"&&!verified.access.vectorProof)return null;
  return Object.freeze({sourceId,slug:verified.access.slug,ref,version:verified.access.version,sourceProof:verified.sourceProof});
 }
 // Internal only: caller passes a persisted, hash-authenticated grant row.
 // Never produces an owner password session or accepts caller HTTP identity.
 function authorizeMachineBinding(row,scope){
  try{
   const ownerAllowed=current=>{const identity=auth.currentApiGrantOwner();return identity.subject===current.owner.subject&&identity.subject===row.owner_subject&&identity.generationProof===row.owner_generation;};
   if(!scope||row.client_kind!=="sdk-cli"||row.extension_origin!==null||scope.grant_id!==row.id)return null;
   const verified=exact(scope.source_id,row.source_ref,ownerAllowed),access=verified?.access;
   if(!access||access.slug!==row.source_slug||access.indexMode!=="fts-only"&&!access.vectorProof||access.version!==scope.activation_version||verified.sourceProof!==scope.source_proof)return null;
   return access;
  }catch{return null;}
 }
 // Internal: a persisted team permission is independently authenticated by the
 // member route. This only checks its immutable source/activation/owner pin.
 function authorizeTeamBinding(scope){
  try{const ownerAllowed=current=>{const owner=auth.currentApiGrantOwner();return owner.subject===current.owner.subject&&owner.generationProof===scope.owner_generation;};
   const verified=exact(scope.source_id,scope.source_ref,ownerAllowed),access=verified?.access;
   return access&&(access.indexMode==="fts-only"||access.vectorProof)&&access.slug===scope.source_slug&&access.version===scope.activation_version&&verified.sourceProof===scope.source_proof?access:null;
  }catch{return null;}
 }
 function available(input){
  try{const current=state();if(!current){auth.verifyPasswordSession(input);return [];}if(!ownerSession(input,current))throw fail("Password owner required");const result=[];for(const id of proofs.keys()){const row=current.rows.find(r=>r.id===id);if(!row)continue;const access=authorize(input,id,row.source.ref);if(access)result.push({sourceId:access.sourceId,slug:access.slug,ref:access.ref,label:access.label,kind:access.kind,branch:access.branch,branchState:access.branchState,indexMode:access.indexMode});}if(!ownerSession(input,current))throw fail("Password owner required");return result;}catch{throw fail("Selected-source access denied");}
 }
 return Object.freeze({authorize,available,issueMachineBinding,authorizeMachineBinding,authorizeTeamBinding,refreshVerified});
}
/** Independent primary team binding. No primary activation is invented and
 * existing owner/OTP, selected-candidate and machine routes are unchanged. */
function createPrimaryTeamAuthority({db,auth,config,workspaceIdentity,workspaceNamespace,lockFd,primaryVectorGuard=null}={}){
 function exact(ownerAllowed){
  try{
   const owner=readLocalOwnerBinding({directory:config.runtimeDir}),workspace=JSON.parse(privateFile(config.runtimeDir,"workspace.json",1024).toString("utf8")),stored=JSON.parse(privateFile(config.runtimeDir,"config.json",8192).toString("utf8")),meta=db.prepare("SELECT format,workspace_identity,owner_subject FROM local_source_registry_meta WHERE singleton=1").get(),row=allRows(db).find(r=>r.state==="primary");
   if(!owner.passwordConfigured||!ownerAllowed(owner)||meta?.format!==1||meta.owner_subject!==owner.subject||meta.workspace_identity!==workspaceIdentity||workspace.identity!==workspaceIdentity||workspace.namespace!==workspaceNamespace||workspace.identity!==workspaceBindingIdentity(config,owner.subject)||stored.runtimeDir!==config.runtimeDir||stored.origin!==config.origin||!equal(workspaceSourceIdentity(stored.source),workspaceSourceIdentity(config.source))||stored.source.ref!==config.source.ref||!equal(stored.vector,config.vector)||!row||row.source.ref!==config.source.ref||!equal(workspaceSourceIdentity(row.source),workspaceSourceIdentity(config.source))||!equal(physical(row.source),row.binding)||indexEvidence(db,row)!=="ready")return null;
   let modeScope=null,vectorProof=null;const mode=config.vector.mode;
   if(mode==="disabled"){if(primaryVectorGuard||primaryVectorMarker(db)||primaryVectorModeRecord(db,row))return null;}
   else {const current=primaryVectorAuthority(db,config);if(!primaryVectorGuard||!current||!equal(current.guard,primaryVectorGuard))return null;modeScope=current.mode.scope;vectorProof=current.mode.vectorProof;}
   const storage=db.prepare("SELECT storage_digest FROM local_index_manifest WHERE slug=?").get(row.slug)?.storage_digest;
   if(!SHA.test(storage??"")||!ownerAllowed(owner))return null;
   const sourceProofValue=hash(JSON.stringify(["project-brain/primary-team/v1",workspace.identity,workspace.namespace,sourceProof(row),storage,mode,modeScope]));
   const access=Object.freeze({sourceId:row.id,slug:row.slug,ref:row.source.ref,label:row.display_label,kind:sourceKind(row.source),branch:row.branch_name,branchState:row.branch_kind,indexMode:modeLabel(mode),vectorProof,version:1,sourceRole:"primary"});
   return {access,sourceProof:sourceProofValue};
  }catch{return null;}
 }
 const ownerAllowed=input=>owner=>{try{const s=auth.verifyPasswordSession(input);return s.subject===owner.subject&&s.generation===owner.generation;}catch{return false;}};
 function ownerAccess(input,sourceId,ref){const result=exact(ownerAllowed(input));return result?.access.sourceId===sourceId&&result.access.ref===ref?result:null;}
 function available(input){auth.verifyPasswordSession(input);if(!hasTable(db,"local_source_registry")||db.prepare("SELECT descriptor_json FROM local_source_registry WHERE state='primary'").get()?.descriptor_json&&JSON.parse(db.prepare("SELECT descriptor_json FROM local_source_registry WHERE state='primary'").get().descriptor_json).ref!==config.source.ref)prepareRuntimePrimaryRegistry({db,config,workspaceIdentity,lockFd});const p=exact(ownerAllowed(input));if(!p)return [];const {vectorProof,version,...safe}=p.access;return [safe];}
 function issue(input,sourceId,ref){const p=ownerAccess(input,sourceId,ref);return p?Object.freeze({sourceId,slug:p.access.slug,ref,version:p.access.version,sourceProof:p.sourceProof}):null;}
 function authorizeBinding(scope){const p=exact(owner=>{try{const current=auth.currentApiGrantOwner();return current.subject===owner.subject&&current.generationProof===scope.owner_generation;}catch{return false;}});const a=p?.access;return a&&a.sourceId===scope.source_id&&a.slug===scope.source_slug&&a.ref===scope.source_ref&&a.version===scope.activation_version&&p.sourceProof===scope.source_proof?a:null;}
 return Object.freeze({available,issue,authorize:(input,id,ref)=>ownerAccess(input,id,ref)?.access??null,authorizeBinding});
}
/** Read-only local owner inventory. No migration, source path read, vector
 * request or index mutation. Activation status describes configured ACL only,
 * not runtime selected-source health. */
function readRuntimeSourceMetadata({db,config,workspaceIdentity,workspaceNamespace,session,knowledge}={}){
 const owner=readLocalOwnerBinding({directory:config.runtimeDir});
 if(!owner.passwordConfigured||session?.subject!==owner.subject||session.generation!==owner.generation||workspaceBindingIdentity(config,owner.subject)!==workspaceIdentity)throw fail("Verified runtime owner required");
 const workspace=JSON.parse(privateFile(config.runtimeDir,"workspace.json",1024).toString("utf8"));
 if(!keys(workspace,"version,identity,namespace")||workspace.version!==1||workspace.identity!==workspaceIdentity||workspace.namespace!==workspaceNamespace)throw fail("Runtime source binding unavailable");
 const authority={owner,config,workspace},registered=hasTable(db,"local_source_registry"),metaPresent=hasTable(db,"local_source_registry_meta");
 if(registered!==metaPresent)throw fail("Source registry metadata unavailable");
 const primaryIndex=(()=>{try{return published(db,config.source);}catch{return null;}})();
 const count=value=>Number.isSafeInteger(value)&&value>=0?value:null;
 function indexDetails(slug,ref,status){
  if(status!=="ready")return {indexedFileCount:null,indexChanges:null};
  const manifest=knowledge.indexManifest?.(slug);if(manifest?.ref!==ref)return {indexedFileCount:null,indexChanges:null};
  const counts=manifest.counts&&Object.fromEntries(["added","modified","removed","renamed","unchanged"].map(k=>[k,count(manifest.counts[k])]));
  return {indexedFileCount:count(manifest.fileCount),indexChanges:counts?{baselineAvailable:manifest.baselineAvailable===true,counts}:null};
 }
 const primary={id:null,slug:config.source.slug,label:config.source.slug,kind:sourceKind(config.source),state:"primary",serving:true,indexStatus:primaryIndex?"ready":"unavailable",indexMode:modeLabel(config.vector.mode),selectedAccess:"primary-only",ref:config.source.ref,branch:null,branchState:sourceKind(config.source)==="git"?"unknown":"not-applicable",fileCount:primaryIndex?.count??null};
 primary.vectorProofStatus=primaryVectorProofStatus(db,null,authority);let candidates=[];
 if(registered){
  const meta=db.prepare("SELECT format,workspace_identity,owner_subject FROM local_source_registry_meta WHERE singleton=1").get(),rows=allRows(db),bound=rows.find(r=>r.state==="primary");
  if(meta?.format!==1||meta.workspace_identity!==workspaceIdentity||meta.owner_subject!==owner.subject||!bound||!equal(workspaceSourceIdentity(bound.source),workspaceSourceIdentity(config.source)))throw fail("Source registry belongs to a different workspace or owner");
  if(bound.source.ref===config.source.ref&&primaryIndex&&(bound.source_digest!==primaryIndex.digest||bound.file_count!==primaryIndex.count))throw fail("Primary registry manifest mismatch");
  primary.vectorProofStatus=primaryVectorProofStatus(db,bound,authority);primary.id=bound.id;primary.label=bound.display_label;primary.branch=bound.branch_name;primary.branchState=bound.branch_kind;
  candidates=rows.filter(r=>r.state!=="primary").map(row=>{
   let view;
   try{view=publicRow(db,row,authority);}catch{view={id:row.id,slug:row.slug,label:row.display_label,kind:sourceKind(row.source),state:row.state,serving:false,indexStatus:row.state==="disabled"?"disabled":indexEvidence(db,row),indexMode:"unverified",selectedAccess:row.state==="disabled"?"disabled":"invalidated",ref:row.source.ref,branch:row.branch_name,branchState:row.branch_kind,fileCount:row.file_count};}
   return {...view,...indexDetails(view.slug,view.ref,view.indexStatus),indexQueue:safeQueue(db,row)};
  });
 }else if(hasTable(db,ACTIVATION))throw fail("Unbound source registry activation metadata");
 return {registryStatus:registered?"initialized":"not-initialized",workspaceVectorMode:modeLabel(config.vector.mode),mutationMode:"stopped-terminal-only",selectedAvailability:"not-checked",sources:[{...primary,...indexDetails(primary.slug,primary.ref,primary.indexStatus)},...candidates]};
}
async function main(){
 process.umask(0o077);const [op,configFile,slug,...extra]=process.argv.slice(2);if(!process.stdin.isTTY||!process.stdout.isTTY||!configFile||extra.length||!["list","add","add-tracked","disable","index","activate","deactivate","rename","repin","recover","bind-primary-git","verify-primary-vector"].includes(op)||["disable","index","activate","deactivate","rename","repin"].includes(op)&&!slug||!["disable","index","activate","deactivate","rename","repin"].includes(op)&&slug!==undefined)throw fail("Use private interactive terminal: sources:list/add -- <config.json> or sources:index/activate/deactivate/disable/rename/repin -- <config.json> <slug> or sources:recover/bind-primary-git/verify-primary-vector -- <config.json>");
 const rl=require("node:readline/promises").createInterface({input:process.stdin,output:process.stdout}),io={ask:q=>rl.question(q),write:m=>process.stdout.write(m+"\n")};
 try{const result=op==="list"?await listSources({configFile}):(op==="add"||op==="add-tracked")?await addSource({configFile,...io,trackingPolicy:op==="add-tracked"?"tracked-branch":"fixed-pin"}):op==="index"?await indexSource({configFile,slug,...io}):op==="activate"?await activateSource({configFile,slug,...io}):op==="deactivate"?await deactivateSource({configFile,slug,...io}):op==="rename"?await renameSource({configFile,slug,...io}):op==="repin"?await repinCandidate({configFile,slug,...io}):op==="recover"?await recoverCandidateRepin({configFile,...io}):op==="bind-primary-git"?await bindPrimaryGit({configFile,...io}):op==="verify-primary-vector"?await verifyPrimaryVector({configFile,...io}):await disableSource({configFile,slug,...io});io.write(JSON.stringify(result,null,2));}finally{rl.close();}
}
if(require.main===module)main().catch(e=>{console.error(e?.code==="LOCAL_SOURCE_REGISTRY_REFUSED"?e.message:"Source registry operation refused");process.exitCode=1;});
module.exports={createRuntimeIndexQueue,listSources,addSource,indexSource,activateSource,deactivateSource,disableSource,renameSource,repinCandidate,recoverCandidateRepin,bindPrimaryGit,assertBoundPrimaryGit,primaryGitRepinRow,primaryGitRepinProof,nextPrimaryGitRepinRow,assertPrimaryGitRepinProof,publishPrimaryGitRepin,previewBoundPrimaryGit:previewCandidate,verifyPrimaryVector,readPrimaryVectorGuard,verifyPrimaryVectorGuard,guardPrimaryVectorKnowledge,primaryVectorRepinState,assertPrimaryVectorRepinProof,publishPrimaryVectorRepin,primaryVectorBackupProof,allVectorBackupProofs,verifyPrimaryVectorRestoreSource,rebindPrimaryVectorRestore,verifyRegistryIndexes,createSelectedSourceAuthority,createPrimaryTeamAuthority,prepareRuntimePrimaryRegistry,readRuntimeSourceMetadata};
