"use strict";
const fs=require("node:fs"),path=require("node:path"),net=require("node:net"),{execFileSync,spawnSync}=require("node:child_process");
const {inside}=require("../shared/project-layout"),{loadApprovedGitSource}=require("../shared/approved-git-source"),{loadApprovedFolderSource}=require("../shared/approved-folder-source");
const {initializeLocalOwner,createLocalOwnerAuth,rotateLocalOwnerKey,resetLocalOwnerPassword,readLocalOwnerBinding,configureLocalOwnerEmail}=require("../shared/local-owner-auth");
const project=fs.realpathSync(path.resolve(__dirname,".."));
class SetupError extends Error {}
function checkPlatform(){
 if(process.platform==="win32"||typeof process.getuid!=="function")throw new SetupError("Local setup requires POSIX owner-only storage");
 if(Number(process.versions.node.split(".")[0])!==24)throw new SetupError("Node.js 24 is required");
}
function newRuntimePath(raw,sourceDir){
 if(typeof raw!=="string"||!path.isAbsolute(raw)||path.resolve(raw)!==raw||fs.realpathSync(path.dirname(raw))!==path.dirname(raw)||inside(project,raw)||inside(raw,project)||inside(sourceDir,raw)||inside(raw,sourceDir))throw new SetupError("Choose a canonical new runtime directory outside Project Brain and the approved source");
 try{fs.lstatSync(raw);throw new SetupError("Runtime already exists. Use the documented restart or recovery command; no files changed.");}catch(e){if(e.code!=="ENOENT")throw e;}
 return raw;
}
function sourceDirectory(raw,kind="git"){
 if(typeof raw!=="string"||!path.isAbsolute(raw)||path.resolve(raw)!==raw||fs.realpathSync(raw)!==raw||!fs.lstatSync(raw).isDirectory())throw new SetupError(kind==="local-folder"?"Choose a canonical absolute approved documentation folder":"Choose a canonical absolute Git checkout directory");
 return raw;
}
function gitRef(dir){
 const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^GIT_/i.test(key)));
 Object.assign(env,{GIT_OPTIONAL_LOCKS:"0",GIT_NO_LAZY_FETCH:"1",GIT_ALLOW_PROTOCOL:"",GIT_NO_REPLACE_OBJECTS:"1",GIT_TERMINAL_PROMPT:"0",GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:"/dev/null",LC_ALL:"C"});
 try{return execFileSync("git",["--no-optional-locks","-c","core.fsmonitor=false","rev-parse","--verify","HEAD^{commit}"],{cwd:dir,env,encoding:"utf8",stdio:["ignore","pipe","ignore"],timeout:15000,maxBuffer:8192}).trim();}catch{throw new SetupError("Approved Git checkout with a committed HEAD required");}
}
async function verifyPort(port){
 const server=net.createServer();
 await new Promise((resolve,reject)=>{server.once("error",()=>reject(new SetupError("The selected loopback port is already unavailable")));server.listen(port,"127.0.0.1",resolve);});
 await new Promise(resolve=>server.close(resolve));
}
function vendorCommand(verifyOnly){
 const args=[path.join(project,"tools/vendor/vendor-install.mjs"),"--root",project,...(verifyOnly?["--verify-only"]:[])];
 const outcome=spawnSync(process.execPath,args,{encoding:"utf8",timeout:verifyOnly?15000:240000,maxBuffer:128*1024});
 return outcome.status===0;
}
function writeConfig(runtimeDir,config){
 const filename=path.join(runtimeDir,"config.json"),fd=fs.openSync(filename,fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW,0o600);
 try{fs.writeFileSync(fd,JSON.stringify(config,null,2)+"\n");fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 return filename;
}
// Interactive caller supplies ask/write; setup itself never prints or persists the generated key.
async function installLocalWorkspace({sourceKind="git",ask,write,verifyAssets=()=>vendorCommand(true),downloadAssets=()=>vendorCommand(false)}={}){
 checkPlatform();
 if(typeof ask!=="function"||typeof write!=="function"||!["git","local-folder"].includes(sourceKind))throw new SetupError("Interactive setup requires explicit operator input");
 const isFolder=sourceKind==="local-folder";if(isFolder&&process.platform!=="linux")throw new SetupError("Approved documentation-folder setup requires Linux safe filesystem support");
 const checkoutDir=sourceDirectory((await ask(isFolder?"Absolute path of your approved non-confidential documentation folder: ":"Absolute path of your approved local Git checkout: ")).trim(),sourceKind);
 const ref=isFolder?null:gitRef(checkoutDir),suggested=path.basename(checkoutDir).toLowerCase().replace(/[^a-z0-9-]/g,"-").replace(/^-+/,"").slice(0,64)||"my-project";
 const slug=(await ask("Stable project slug ["+suggested+"]: ")).trim()||suggested;
 if(!/^[a-z0-9][a-z0-9-]{0,63}$/.test(slug))throw new SetupError("Slug must contain 1–64 lowercase letters, digits or hyphens and start with a letter or digit");
 const runtimeDir=newRuntimePath((await ask("Absolute path of a NEW private runtime directory: ")).trim(),checkoutDir);
 const portText=(await ask("Loopback HTTP port [8080]: ")).trim()||"8080";
 if(!/^[1-9][0-9]{3,4}$/.test(portText)||Number(portText)<1024||Number(portText)>65535)throw new SetupError("Choose a port from 1024 to 65535");
 const origin="http://127.0.0.1:"+portText;let source;
 if(isFolder){
  const approved={approvedSource:true,kind:"local-folder",slug,sourceRoot:checkoutDir,folderDir:checkoutDir};
  write("Only the selected documentation folder will be scanned, without executing files. Hidden/private/credential-like and unsupported files are excluded, but the filter cannot identify every secret. Use only approved non-confidential material.");
  if((await ask("Approve reading this exact local folder to prepare a candidate snapshot? [y/N]: ")).trim().toLowerCase()!=="y")throw new SetupError("Source approval declined; no runtime created");
  let snapshot;try{snapshot=await loadApprovedFolderSource(approved);}catch{throw new SetupError("Approved local documentation folder unavailable or unsafe; no runtime created");}
  write("Pinned content SHA-256: "+snapshot.ref+". "+snapshot.files.length+" included files; "+snapshot.skipped+" excluded entries. Initial retrieval uses SQLite FTS and CodeGraph; vector search and AI generation are disabled.");
  if((await ask("Approve indexing this exact content revision into the private runtime? [y/N]: ")).trim().toLowerCase()!=="y")throw new SetupError("Content revision approval declined; no runtime created");
  source={...approved,ref:snapshot.ref,expectedBinding:snapshot.binding};
 }else{
  source={approvedSource:true,slug,sourceRoot:checkoutDir,checkoutDir,ref,expectedOrigin:null};
  write("Pinned commit: "+ref+". The source is read-only; ignored/untracked files are not indexed. Initial retrieval uses SQLite FTS and CodeGraph; vector search and AI generation are disabled.");
  if((await ask("Approve indexing this committed local source into the private runtime? [y/N]: ")).trim().toLowerCase()!=="y")throw new SetupError("Source approval declined; no runtime created");
  try{await loadApprovedGitSource(source);}catch{throw new SetupError("Approved source must be a clean Git checkout at the pinned commit; no runtime created");}
 }
 await verifyPort(Number(portText));
 if(!await verifyAssets()){
  if((await ask("Pinned browser assets need installation. Download the documented pinned assets now? [y/N]: ")).trim().toLowerCase()!=="y")throw new SetupError("Browser assets unavailable; no runtime created");
  if(!await downloadAssets()||!await verifyAssets())throw new SetupError("Pinned browser asset installation or verification failed; no runtime created");
 }
 // Re-check after interactive prompts and downloads, before writing any data.
 newRuntimePath(runtimeDir,checkoutDir);try{const snapshot=isFolder?await loadApprovedFolderSource(source):await loadApprovedGitSource(source);if(snapshot.ref!==source.ref)throw Error("Source changed");}catch{throw new SetupError("Approved source changed during setup; no runtime created");}await verifyPort(Number(portText));
 const config={runtimeDir,origin,source,vector:{mode:"disabled"}};
 fs.mkdirSync(runtimeDir,{mode:0o700});
 const configFile=writeConfig(runtimeDir,config);
 const {accessKey}=initializeLocalOwner({directory:runtimeDir});
 return {config,configFile,accessKey};
}
function recoverLocalOwner(runtimeDir){
 checkPlatform();
 if(typeof runtimeDir!=="string"||!path.isAbsolute(runtimeDir)||path.resolve(runtimeDir)!==runtimeDir||fs.realpathSync(runtimeDir)!==runtimeDir||inside(project,runtimeDir)||inside(runtimeDir,project))throw new SetupError("Canonical private runtime directory required");
 const auth=createLocalOwnerAuth({directory:runtimeDir,origin:"http://127.0.0.1:8080"});
 const lock=path.join(runtimeDir,".workspace.lock");let fd;
 try{fd=fs.openSync(lock,fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW,0o600);}catch{throw new SetupError("Stop the workspace first. A lock remains; do not delete it automatically.");}
 try{require("./folder-repin").assertNoRepinJournal(runtimeDir);return auth.status().passwordSetupRequired?rotateLocalOwnerKey({directory:runtimeDir}):resetLocalOwnerPassword({directory:runtimeDir});}finally{fs.closeSync(fd);fs.unlinkSync(lock);}
}
// Explicit stopped-workspace mailbox change. Clear previous SMTP candidate
// and activation before binding the new address; never replace the password.
function bindLocalOwnerMailbox(runtimeDir,email){
 checkPlatform();
 if(typeof runtimeDir!=="string"||!path.isAbsolute(runtimeDir)||path.resolve(runtimeDir)!==runtimeDir||fs.realpathSync(runtimeDir)!==runtimeDir||inside(project,runtimeDir)||inside(runtimeDir,project))throw new SetupError("Canonical private runtime directory required");
 const binding=readLocalOwnerBinding({directory:runtimeDir});
 if(!binding.passwordConfigured)throw new SetupError("Set the durable owner password first");
 const {normalizeOwnerEmail}=require("../shared/local-owner-otp");
 if(email!==null&&(typeof email!=="string"||!normalizeOwnerEmail(email)||! /^[A-Za-z0-9][A-Za-z0-9._+%-]{0,63}@[A-Za-z0-9.-]+$/.test(email)))throw new SetupError("Enter a single supported owner mailbox");
 const lock=path.join(runtimeDir,".workspace.lock");let fd;
 try{fd=fs.openSync(lock,fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW,0o600);}catch{throw new SetupError("Stop the workspace first. A lock remains; do not delete it automatically.");}
 try{
  require("./folder-repin").assertNoRepinJournal(runtimeDir);
  const filename=path.join(runtimeDir,"workspace.sqlite");
  if(fs.existsSync(filename)){
   for(const file of [filename,...["-journal","-wal","-shm"].map(s=>filename+s).filter(f=>fs.existsSync(f))]){
    const st=fs.lstatSync(file);if(!st.isFile()||st.uid!==process.getuid()||st.nlink!==1||(st.mode&0o077)!==0||fs.realpathSync(file)!==file)throw new SetupError("Private workspace database required");
   }
   const db=new (require("node:sqlite").DatabaseSync)(filename);
   try{if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='local_smtp_settings'").get())db.exec("DELETE FROM local_smtp_settings");}finally{db.close();}
  }
  return configureLocalOwnerEmail({directory:runtimeDir,email});
 }finally{fs.closeSync(fd);fs.unlinkSync(lock);}
}
module.exports={installLocalWorkspace,recoverLocalOwner,bindLocalOwnerMailbox,SetupError};
