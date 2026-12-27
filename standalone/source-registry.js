"use strict";
const fs=require("node:fs"),path=require("node:path"),{randomUUID,createHash}=require("node:crypto"),{execFileSync}=require("node:child_process"),{DatabaseSync}=require("node:sqlite");
const {inside}=require("../shared/project-layout"),{readLocalOwnerBinding}=require("../shared/local-owner-auth"),{validateLocalSource,loadPinnedLocalSource,sourceKind,workspaceSourceIdentity,workspaceBindingIdentity}=require("./local-source");
const {validateLocalVector}=require("./vector-runtime");
const {loadApprovedFolderSource}=require("../shared/approved-folder-source"),{sourceManifest,storageDigest}=require("../shared/local-index-manifest"),{canonicalSourcePath}=require("../shared/source-access-policy"),{containsCredential}=require("../runtime/history");
const ROOT=fs.realpathSync(path.resolve(__dirname,"..")),LOCK=".workspace.lock",MAX_SOURCES=50;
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
function lock(dir){const file=path.join(dir,LOCK),value=Buffer.from("source-registry "+randomUUID()+"\n");let fd;try{fd=fs.openSync(file,fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW,0o600);}catch(e){if(e.code==="EEXIST")throw fail("Stop the workspace first; existing lock retained");throw e;}try{fs.writeFileSync(fd,value);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}syncDir(dir);return ()=>{if(!privateFile(dir,LOCK,1024).equals(value))throw fail("Workspace lock changed; retained");fs.unlinkSync(file);syncDir(dir);};}
function quiet(dir){for(const name of ["folder-repin.json",".folder-repin-recovery.lock",".local-owner.lock","workspace.sqlite-journal","workspace.sqlite-wal","workspace.sqlite-shm"])if(exists(path.join(dir,name)))throw fail("Stop and resolve pending workspace/owner/index recovery first; no lock or journal is removed");}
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
function published(db,source){
 const cp=db.prepare("SELECT ref,state FROM local_knowledge_checkpoint WHERE slug=?").get(source.slug),m=db.prepare("SELECT ref,source_digest,storage_digest,file_count,wiki_format FROM local_index_manifest WHERE slug=?").get(source.slug),build=db.prepare("SELECT state FROM local_knowledge_builds WHERE slug=?").get(source.slug);
 if(cp?.state!=="ready"||cp.ref!==source.ref||m?.ref!==source.ref||m.wiki_format!==2||build?.state==="pending"||!SHA.test(m.source_digest??"")||!SHA.test(m.storage_digest??"")||!Number.isSafeInteger(m.file_count)||m.file_count<1||m.file_count>1000)throw fail("A verified ready legacy source revision is required before registry migration or management");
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
  if(primary.source.ref!==config.source.ref)db.prepare("UPDATE local_source_registry SET descriptor_json=?,source_digest=?,file_count=?,updated_at=? WHERE id=?").run(JSON.stringify(config.source),index.digest,index.count,Date.now(),primary.id);
 });
}
function publicRow(row){return {id:row.id,slug:row.slug,label:row.display_label,kind:sourceKind(row.source),state:row.state,serving:row.state==="primary",ref:row.source.ref,branch:row.branch_name,branchState:row.branch_kind,fileCount:row.file_count};}
function inspect(db){return allRows(db).map(publicRow);}
function collisions(rows,candidate,binding){if(rows.length>=MAX_SOURCES)throw fail("Registry capacity reached; disabled identities are retained");const dir=pathOf(candidate);for(const row of rows){if(row.slug===candidate.slug)throw fail("Source slug is already reserved, including disabled entries");if(overlap(pathOf(row.source),dir)||row.binding.folderDevice===binding.folderDevice&&row.binding.folderInode===binding.folderInode)throw fail("Approved source directories overlap or share the same physical binding; use a separate checkout or folder");}}
function git(dir,args){const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^GIT_/i.test(key)));Object.assign(env,{GIT_OPTIONAL_LOCKS:"0",GIT_NO_LAZY_FETCH:"1",GIT_ALLOW_PROTOCOL:"",GIT_NO_REPLACE_OBJECTS:"1",GIT_TERMINAL_PROMPT:"0",GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:"/dev/null",LC_ALL:"C"});return execFileSync("git",["--no-optional-locks","-c","core.fsmonitor=false","-c","core.untrackedCache=false","-c","submodule.recurse=false",...args],{cwd:dir,env,encoding:"utf8",stdio:["ignore","pipe","ignore"],timeout:15000,maxBuffer:8192}).trim();}
function gitPin(dir){let ref,branch;try{ref=git(dir,["rev-parse","--verify","HEAD^{commit}"]);try{const symbolic=git(dir,["symbolic-ref","--quiet","HEAD"]);if(!symbolic.startsWith("refs/heads/"))throw fail("HEAD must name a branch or be detached");branch=symbolic.slice("refs/heads/".length);}catch(e){if(e.status!==1)throw e;branch=null;}}catch{throw fail("Approved committed Git checkout required");}if(!REF.test(ref)||branch!==null&&!branchValid(branch))throw fail("Unsupported checked-out Git branch or commit; prepare a clean supported checkout");return {ref,branchKind:branch===null?"detached":"branch",branchName:branch};}
function safeDb(dir){const file=path.join(dir,"workspace.sqlite"),st=fs.lstatSync(file);if(!st.isFile()||st.uid!==process.getuid()||st.nlink!==1||(st.mode&0o077)!==0||fs.realpathSync(file)!==file)throw fail("Private workspace database required");const db=new DatabaseSync(file);try{db.exec("PRAGMA synchronous=FULL");return db;}catch(e){db.close();throw e;}}
async function withRegistry(configFile,fn){
 let release,db;try{
  if(process.platform!=="linux"||Number(process.versions.node.split(".")[0])!==24||!canonical(configFile)||path.basename(configFile)!=="config.json")throw fail("Use the exact private installer config.json on Linux with Node.js 24");
  const dir=directory(path.dirname(configFile),{privateDir:true});if(overlap(ROOT,dir))throw fail("Private runtime outside Project Brain required");release=lock(dir);quiet(dir);
  const authority=configState(dir);db=safeDb(dir);const index=published(db,authority.config.source);ensureRegistry(db,authority,index);
  const current=()=>{quiet(dir);const next=configState(dir);if(!next.bytes.equals(authority.bytes)||next.owner.subject!==authority.owner.subject||next.owner.generation!==authority.owner.generation||!equal(next.workspace,authority.workspace)||!equal(next.binding,authority.binding)||!equal(index,published(db,next.config.source)))throw fail("Workspace authority or current source changed; no registration committed");};
  return await fn({db,dir,authority,current});
 }catch(e){throw e?.code==="LOCAL_SOURCE_REGISTRY_REFUSED"?e:fail("Source registry operation refused; existing serving source is unchanged");}finally{try{db?.close();}finally{if(release)release();}}
}
function requireIo(ask,write){if(typeof ask!=="function"||typeof write!=="function")throw fail("Explicit private terminal operator input required");}
async function listSources({configFile}={}){return withRegistry(configFile,({db})=>inspect(db));}
async function addSource({configFile,ask,write}={}){
 requireIo(ask,write);
 return withRegistry(configFile,async({db,dir,current})=>{
  const kind=(await ask("Source kind (git or local-folder): ")).trim();if(!["git","local-folder"].includes(kind))throw fail("Choose git or local-folder");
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
  write("This only registers a non-serving candidate. The current primary remains the sole live source. No checkout, network access, provider, indexing or source execution will occur.");
  if(await ask("Approve reading this exact source to preview its pinned content? Type SCAN "+slug+": ")!=="SCAN "+slug)throw fail("Source scan cancelled; no candidate registered");
  let source,snapshot,pin;
  if(kind==="git"){pin=gitPin(location);source={...provisional,ref:pin.ref};validateLocalSource(source,dir);snapshot=await loadPinnedLocalSource(source);if(!equal(pin,gitPin(location)))throw fail("Checked-out Git branch/commit changed during preview");}
  else{snapshot=await loadApprovedFolderSource(provisional);source={...provisional,ref:snapshot.ref,expectedBinding:snapshot.binding};validateLocalSource(source,dir);pin={branchKind:"not-applicable",branchName:null};}
  const binding=physical(source);if(!equal(binding,observed))throw fail("Approved source directory binding changed during preview");const manifest=sourceManifest(slug,snapshot.files);
  write("Candidate "+slug+" ("+kind+"), "+(pin.branchKind==="branch"?"branch "+pin.branchName:pin.branchKind)+", exact revision "+source.ref+", "+snapshot.files.length+" included files, "+snapshot.skipped+" excluded. It will NOT be available to chat, API or Researcher yet.");
  if(await ask("Approve this exact staged source and revision? Type REGISTER "+slug+" "+source.ref+": ")!=="REGISTER "+slug+" "+source.ref)throw fail("Registration cancelled; no candidate registered");
  const verified=await loadPinnedLocalSource(source);if(sourceManifest(slug,verified.files).digest!==manifest.digest||!equal(physical(source),binding)||kind==="git"&&!equal(pin,gitPin(location)))throw fail("Candidate changed after approval; no registration committed");
  current();let id;tx(db,()=>{collisions(allRows(db),source,binding);id=insert(db,{source,binding,displayLabel,branchKind:pin.branchKind,branchName:pin.branchName,digest:manifest.digest,count:verified.files.length,state:"registered"});});
  write("Registered non-serving source. Its slug and identity are reserved; live source routing is not enabled for it.");return publicRow(allRows(db).find(r=>r.id===id));
 });
}
async function disableSource({configFile,slug,ask,write}={}){
 requireIo(ask,write);if(!SLUG.test(slug??""))throw fail("Exact registered source slug required");
 return withRegistry(configFile,async({db,current})=>{const row=allRows(db).find(r=>r.slug===slug);if(!row)throw fail("Source unavailable");if(row.state==="primary")throw fail("Current serving primary cannot be disabled until multi-source runtime gates are implemented");if(row.state==="disabled")return publicRow(row);if(await ask("Permanently reserve and disable this non-serving source? Type DISABLE "+slug+": ")!=="DISABLE "+slug)throw fail("Disable cancelled; source unchanged");current();tx(db,()=>{if(db.prepare("UPDATE local_source_registry SET state='disabled',updated_at=? WHERE id=? AND state='registered'").run(Date.now(),row.id).changes!==1)throw fail("Registry changed");});write("Staged source disabled. Its UUID, slug and binding remain reserved; no source files were read or deleted.");return publicRow(allRows(db).find(r=>r.id===row.id));});
}
async function main(){
 process.umask(0o077);const [op,configFile,slug,...extra]=process.argv.slice(2);if(!process.stdin.isTTY||!process.stdout.isTTY||!configFile||extra.length||!["list","add","disable"].includes(op)||op==="disable"&&!slug||op!=="disable"&&slug!==undefined)throw fail("Use private interactive terminal: sources:list/add -- <config.json> or sources:disable -- <config.json> <slug>");
 const rl=require("node:readline/promises").createInterface({input:process.stdin,output:process.stdout}),io={ask:q=>rl.question(q),write:m=>process.stdout.write(m+"\n")};
 try{const result=op==="list"?await listSources({configFile}):op==="add"?await addSource({configFile,...io}):await disableSource({configFile,slug,...io});io.write(JSON.stringify(result,null,2));}finally{rl.close();}
}
if(require.main===module)main().catch(e=>{console.error(e?.code==="LOCAL_SOURCE_REGISTRY_REFUSED"?e.message:"Source registry operation refused");process.exitCode=1;});
module.exports={listSources,addSource,disableSource};
