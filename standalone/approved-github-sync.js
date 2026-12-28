"use strict";
// Explicit public GitHub sync only. Private bare store, no user checkout
// mutation, ambient credentials, hooks, redirects, lazy objects or shell.
const fs=require("node:fs"),path=require("node:path"),{spawn,execFileSync}=require("node:child_process");
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/,SHA=/^[a-f0-9]{40}$/,REF="refs/project-brain/observed",MAX_BYTES=128*1024*1024,MAX_ENTRIES=20000;
const fail=code=>Object.assign(Error(code),{code});
function publicGitHubOrigin(value){return typeof value==="string"&&value.length<=256&&/^https:\/\/github\.com\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\.git$/.test(value)&&!value.includes("..");}
function branchOK(v){return typeof v==="string"&&v.length<=128&&/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(v)&&!v.includes("..")&&!v.includes("//")&&!v.endsWith("/")&&!v.split("/").some(x=>x.startsWith(".")||x.endsWith(".")||x.endsWith(".lock"));}
const controls=["--no-optional-locks","-c","core.hooksPath=/dev/null","-c","credential.helper=","-c","http.followRedirects=false","-c","http.sslVerify=true","-c","protocol.allow=never","-c","protocol.https.allow=always","-c","transfer.fsckObjects=true","-c","fetch.fsckObjects=true","-c","gc.auto=0","-c","maintenance.auto=false","-c","core.fsmonitor=false","-c","pack.threads=1","-c","fetch.parallel=1"];
function environment(directory){return {PATH:"/usr/bin:/bin",HOME:"/dev/null",XDG_CONFIG_HOME:"/dev/null",LC_ALL:"C",GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:"/dev/null",GIT_CONFIG_SYSTEM:"/dev/null",GIT_TERMINAL_PROMPT:"0",GIT_ASKPASS:"/bin/false",GIT_SSH_COMMAND:"/bin/false",GIT_ALLOW_PROTOCOL:"https",GIT_NO_LAZY_FETCH:"1",GIT_NO_REPLACE_OBJECTS:"1",GIT_OPTIONAL_LOCKS:"0",GIT_CEILING_DIRECTORIES:path.dirname(directory)};}
function privateDirectory(directory,{create=false}={}){
 if(create&&!fs.existsSync(directory))fs.mkdirSync(directory,{mode:0o700});
 const s=fs.lstatSync(directory);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o077)!==0||fs.realpathSync(directory)!==directory)throw fail("REMOTE_PRIVATE_STORE_UNAVAILABLE");return directory;
}
function inspectStore(directory,{transient=false}={}){
 let count=0,bytes=0;function walk(dir){for(const entry of fs.readdirSync(dir)){const f=path.join(dir,entry);let s;try{s=fs.lstatSync(f);}catch(e){if(transient&&e.code==="ENOENT")continue;throw e;}if(++count>MAX_ENTRIES||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o022)!==0||!s.isDirectory()&&!s.isFile()||s.isFile()&&s.nlink!==1)throw fail("REMOTE_STORE_LIMIT");if(s.isDirectory())walk(f);else if((bytes+=s.size)>MAX_BYTES)throw fail("REMOTE_STORE_LIMIT");}}
 walk(directory);for(const rel of ["objects/info/alternates","objects/info/http-alternates","info/grafts"])if(fs.existsSync(path.join(directory,rel)))throw fail("REMOTE_STORE_LIMIT");
 if(fs.existsSync(path.join(directory,"objects/pack"))&&fs.readdirSync(path.join(directory,"objects/pack")).some(x=>x.endsWith(".promisor")))throw fail("REMOTE_STORE_LIMIT");
 return bytes;
}
function syncGit(directory,args){
 try{return execFileSync("/usr/bin/git",[...controls,...args],{cwd:directory,env:environment(directory),encoding:"utf8",timeout:5000,maxBuffer:16384,stdio:["ignore","pipe","ignore"]}).trim();}catch{throw fail("REMOTE_STORE_UNAVAILABLE");}
}
function verifyBare(directory){
 privateDirectory(directory);inspectStore(directory);
 const keys=syncGit(directory,["config","--local","--name-only","--null","--list"]).split("\0").filter(Boolean).sort();
 if(JSON.stringify(keys)!==JSON.stringify(["core.bare","core.filemode","core.repositoryformatversion"])||syncGit(directory,["rev-parse","--is-bare-repository"])!=="true")throw fail("REMOTE_STORE_UNAVAILABLE");
}
function runBoundedGit({directory,args,signal,authorize=()=>true}){
 return new Promise((resolve,reject)=>{
  if(signal?.aborted||!authorize())return reject(fail("REMOTE_FETCH_FAILED"));let child,done=false,timer=null,monitor=null,killTimer=null,aborted=false,out=[],size=0;
  function stop(){if(done||aborted)return;aborted=true;try{process.kill(-child.pid,"SIGTERM");}catch{}killTimer=setTimeout(()=>{try{process.kill(-child.pid,"SIGKILL");}catch{}},1000);killTimer.unref?.();}
  function finish(error,value){if(done)return;done=true;
   // The Git parent can close while a transport helper that ignored SIGTERM
   // survives. Kill the exact detached process group before clearing escalation.
   if((aborted||error)&&Number.isSafeInteger(child?.pid)&&child.pid>0){try{process.kill(-child.pid,"SIGKILL");}catch{}}
   clearTimeout(timer);clearTimeout(killTimer);clearInterval(monitor);signal?.removeEventListener("abort",stop);error?reject(error):resolve(value);}
  try{const remaining=MAX_BYTES-inspectStore(directory);if(remaining<1024*1024||!fs.statSync("/usr/bin/prlimit").isFile())throw fail("REMOTE_STORE_LIMIT");child=spawn("/usr/bin/prlimit",["--fsize="+remaining+":"+remaining,"--","/usr/bin/git",...controls,...args],{cwd:directory,env:environment(directory),detached:true,stdio:["ignore","pipe","ignore"]});}catch{return finish(fail("REMOTE_FETCH_FAILED"));}
  child.stdout.on("data",chunk=>{size+=chunk.length;if(size>16384)stop();else out.push(chunk);});child.on("error",()=>finish(fail("REMOTE_FETCH_FAILED")));
  child.on("close",code=>{if(aborted||code!==0)return finish(fail("REMOTE_FETCH_FAILED"));try{inspectStore(directory);finish(null,Buffer.concat(out).toString("utf8").trim());}catch(e){finish(e);}});
  timer=setTimeout(stop,45000);timer.unref?.();monitor=setInterval(()=>{try{if(!authorize())throw fail("REMOTE_POLICY_CHANGED");inspectStore(directory,{transient:true});}catch{stop();}},250);monitor.unref?.();signal?.addEventListener("abort",stop,{once:true});
 });
}
function publicGitHubSyncAvailable(){try{return process.platform==="linux"&&["/usr/bin/git","/usr/bin/prlimit"].every(file=>{fs.accessSync(file,fs.constants.X_OK);return fs.statSync(file).isFile();});}catch{return false;}}
function createApprovedGitHubSync({runtimeDir,execute=runBoundedGit}={}){
 if(typeof execute!=="function")throw fail("REMOTE_SYNC_UNAVAILABLE");
 function mirror(id,{create=false}={}){if(!UUID.test(id??""))throw fail("REMOTE_POLICY_CHANGED");privateDirectory(runtimeDir);const parent=path.join(runtimeDir,"managed-git");if(create)privateDirectory(parent,{create:true});else privateDirectory(parent);const directory=path.join(parent,id+".git");return privateDirectory(directory,{create});}
 async function observe({sourceId,origin,branch,currentRef,signal,authorize=()=>true}={}){
  if(!publicGitHubSyncAvailable()||!UUID.test(sourceId??"")||!publicGitHubOrigin(origin)||!branchOK(branch)||!SHA.test(currentRef??""))throw fail("REMOTE_POLICY_CHANGED");
  const guard=()=>{if(signal?.aborted||!authorize())throw fail("REMOTE_POLICY_CHANGED");};guard();const dir=mirror(sourceId,{create:true});if(fs.readdirSync(dir).length===0)await execute({directory:dir,args:["init","--bare","--template="],signal,authorize});guard();verifyBare(dir);
  const branchRef="refs/heads/"+branch,output=await execute({directory:dir,args:["ls-remote","--exit-code","--refs",origin,branchRef],signal,authorize}),match=/^([a-f0-9]{40})\t(.+)$/.exec(output);
  guard();if(!match||match[2]!==branchRef)throw fail("REMOTE_REF_CHANGED");const ref=match[1];if(ref===currentRef)return {ref,directory:null};
  await execute({directory:dir,args:["fetch","--quiet","--no-tags","--no-recurse-submodules","--no-write-fetch-head","--no-auto-maintenance","--no-prune","--no-progress","--depth=128",origin,"+"+branchRef+":"+REF],signal,authorize});guard();
  verifyBare(dir);if(syncGit(dir,["rev-parse","--verify",REF+"^{commit}"])!==ref)throw fail("REMOTE_REF_CHANGED");
  try{syncGit(dir,["merge-base","--is-ancestor",currentRef,ref]);}catch{throw fail("REMOTE_ANCESTRY_UNVERIFIED");}
  return {ref,directory:dir};
 }
 function exact({sourceId,ref,directory}){try{if(!SHA.test(ref??"")||mirror(sourceId)!==directory)return false;verifyBare(directory);return syncGit(directory,["rev-parse","--verify",REF+"^{commit}"])===ref;}catch{return false;}}
 // A full verifyBare/ref proof is required before capturing this fence and
 // after the last staged operation. During the locked source stage only a
 // fixed set of private path identities and the exact loose ref are checked;
 // never recursively walk or fork Git for each vector batch.
 function fence({sourceId,ref,directory}){if(!SHA.test(ref??"")||mirror(sourceId)!==directory)throw fail("REMOTE_STORE_UNAVAILABLE");
  const rel=["","config","HEAD","refs","refs/project-brain",REF,"packed-refs","shallow","objects","objects/pack","objects/info","info"],stat=f=>{try{const s=fs.lstatSync(f);if(s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o022)!==0||!s.isDirectory()&&!s.isFile()||s.isFile()&&s.nlink!==1)throw fail("REMOTE_STORE_UNAVAILABLE");return [s.dev,s.ino,s.mode,s.uid,s.nlink,s.size,s.mtimeMs,s.ctimeMs];}catch(e){if(e.code==="ENOENT")return null;throw e;}};
  const files=rel.map(r=>path.join(directory,r)),captured=files.map(stat),readRef=()=>{const f=path.join(directory,REF),s=stat(f);return s&&s[5]<=128&&fs.readFileSync(f,"utf8").trim()===ref;};if(!readRef())throw fail("REMOTE_STORE_UNAVAILABLE");
  return ()=>{try{return mirror(sourceId)===directory&&files.every((f,i)=>JSON.stringify(stat(f))===JSON.stringify(captured[i]))&&readRef();}catch{return false;}};
 }
 function verifyObserved({sourceId,ref}){try{return exact({sourceId,ref,directory:mirror(sourceId)});}catch{return false;}}
 return Object.freeze({observe,exact,fence,verifyObserved,refName:REF});
}
module.exports={createApprovedGitHubSync,publicGitHubOrigin,publicGitHubSyncAvailable,runBoundedGit};
