"use strict";
const fs=require("node:fs"),path=require("node:path"),{execFile}=require("node:child_process"),{createHash}=require("node:crypto");
const {promisify}=require("node:util");
const runFile=promisify(execFile);
const {inside,resolveInside}=require("./project-layout");
const {indexableSourcePath,decodeApprovedSourceText}=require("./source-file-policy");
const SLUG=/^[a-z0-9][a-z0-9-]{0,63}$/;
const SHA=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const text=raw=>new TextDecoder("utf-8",{fatal:true}).decode(raw);
// Do not inherit repository, worktree, alternate-object or Git config overrides.
// No checkout, fetch, hook, source execution, shell, or provider call is performed.
async function git(dir,args,maxBuffer=4*1024*1024){
 const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^GIT_/i.test(key)));
 Object.assign(env,{GIT_OPTIONAL_LOCKS:"0",GIT_NO_LAZY_FETCH:"1",GIT_ALLOW_PROTOCOL:"",GIT_NO_REPLACE_OBJECTS:"1",GIT_TERMINAL_PROMPT:"0",GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:process.platform==="win32"?"NUL":"/dev/null",LC_ALL:"C"});
 try{return (await runFile("git",["--no-optional-locks","-c","core.fsmonitor=false","-c","core.untrackedCache=false","-c","submodule.recurse=false",...args],{cwd:dir,env,timeout:15000,maxBuffer,encoding:"buffer"})).stdout;}catch{throw Error("Approved Git source operation failed");}
}
const line=async(dir,args)=>text(await git(dir,args)).replace(/\r?\n$/,"");
async function verifyCheckout({dir,ref,expectedOrigin,sourceRoot}){
 if(fs.realpathSync(dir)!==dir||!inside(sourceRoot,dir))throw Error("Approved source directory changed");
 let root;
 try{root=fs.realpathSync(await line(dir,["rev-parse","--show-toplevel"]));}catch{throw Error("Approved Git checkout required");}
 if(root!==dir||await line(dir,["rev-parse","--verify","HEAD^{commit}"])!==ref)throw Error("Approved checkout/ref mismatch");
 if(expectedOrigin!==null&&await line(dir,["remote","get-url","origin"])!==expectedOrigin)throw Error("Approved origin mismatch");
 // Git status can invoke configured worktree filters. Refuse executable filters
 // before checking cleanliness, and disable configured filesystem monitoring.
 const configKeys=text(await git(dir,["config","--null","--name-only","--list"])).split("\0");
 if(configKeys.some(key=>/^filter\..*\.(?:clean|process|smudge)$/i.test(key)))throw Error("Approved checkout must not configure external Git filters");
 if((await git(dir,["status","--porcelain","--untracked-files=all","--ignore-submodules=none"])).length)throw Error("Approved checkout must be clean");
}
// Called only with deployment/operator-approved, server-side descriptors. A null
// expectedOrigin is explicit local-repository approval, not a fallback for hosted sources.
// Registry owns unique stable slugs; this loader never creates or infers one from a basename.
async function loadApprovedGitSource({approvedSource,slug,sourceRoot,checkoutDir,ref,expectedOrigin}={},{
 maxFiles=1000,maxBytes=128*1024,maxTotalBytes=8*1024*1024,allowed=()=>true,reviewedRuntime=false,reviewedTracking=null,reuseVerified=null,objectStore=null
}={}){
 if(approvedSource!==true||typeof slug!=="string"||!SLUG.test(slug)||typeof ref!=="string"||!SHA.test(ref)||
    typeof sourceRoot!=="string"||!path.isAbsolute(sourceRoot)||typeof checkoutDir!=="string"||!path.isAbsolute(checkoutDir)||
    !(expectedOrigin===null||typeof expectedOrigin==="string"&&expectedOrigin.length>0&&expectedOrigin.length<=2048&&!/[\x00-\x1f]/.test(expectedOrigin)))
  throw Error("Explicit approved Git source, root, checkout, slug, origin policy and full ref required");
 if(!Number.isSafeInteger(maxFiles)||maxFiles<1||maxFiles>5000||!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>1024*1024||
    !Number.isSafeInteger(maxTotalBytes)||maxTotalBytes<1||maxTotalBytes>64*1024*1024||typeof allowed!=="function"||typeof reviewedRuntime!=="boolean"||reuseVerified!==null&&(typeof reuseVerified!=="function"||reviewedRuntime)||objectStore!==null&&(reviewedRuntime||!objectStore||Object.keys(objectStore).sort().join(",")!=="directory,refName"||objectStore.refName!=="refs/project-brain/observed"||typeof objectStore.directory!=="string"||!path.isAbsolute(objectStore.directory)||!/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\.git$/.test(expectedOrigin??"")))throw Error("Invalid source scan limits");
 const successor=reviewedTracking===null?null:require("./reviewed-runtime-successor");
 if(successor&&(!objectStore||reviewedRuntime||!successor.isBrainReviewContext(reviewedTracking,slug,expectedOrigin,ref)))throw Error("Explicit reviewed Brain tracking context required");
 const permitted=()=>allowed()&&(!successor||successor.isBrainReviewContext(reviewedTracking,slug,expectedOrigin,ref));
 if(!permitted())throw Error("Source disabled");
 let review=reviewedRuntime?require("./reviewed-public-runtime").loadReviewedRuntimePolicy({slug,expectedOrigin,ref}):null;const reviewedSeen=new Set();
 const root=fs.realpathSync(sourceRoot),checkout=resolveInside(root,checkoutDir,"Approved source directory");
 if(!fs.statSync(checkout).isDirectory()||fs.realpathSync(checkout)!==checkout)throw Error("Approved source directory required");
 const dir=objectStore?.directory??checkout,approval={dir,ref,expectedOrigin,sourceRoot:root};
 async function verify(){if(!objectStore)return verifyCheckout(approval);const stat=fs.lstatSync(dir);if(!stat.isDirectory()||stat.isSymbolicLink()||fs.realpathSync(dir)!==dir||typeof process.getuid!=="function"||stat.uid!==process.getuid()||(stat.mode&0o077)!==0||await line(dir,["rev-parse","--is-bare-repository"])!=="true"||await line(dir,["rev-parse","--verify",objectStore.refName+"^{commit}"])!==ref)throw Error("Approved immutable Git object store unavailable");}
 await verify();
 // Exact commit objects only: never ingest ignored/untracked file contents.
 // The clean-check above may enumerate untracked filenames, not their data.
 const entries=text(await git(dir,["ls-tree","-r","-l","-z","--full-tree",ref])).split("\0").filter(Boolean);
 if(successor)review=successor.planBrainRuntimeReview(reviewedTracking,entries);
 const files=[];let skipped=0,total=0,reused=0,read=0,scannedBytes=0;
 for(const entry of entries){
  if(!permitted())throw Error("Source disabled");
  const tab=entry.indexOf("\t");
  if(tab<0)throw Error("Invalid Git tree entry");
  const [mode,type,oid,size]=entry.slice(0,tab).trim().split(/\s+/),relativePath=entry.slice(tab+1);
  const reviewed=review?.files.get(relativePath);if(reviewed&&(mode!=="100644"||type!=="blob"||oid!==reviewed.oid||Number(size)!==reviewed.bytes))throw Error("Reviewed public runtime manifest mismatch");
  if(!["100644","100755"].includes(mode)||type!=="blob"||!indexableSourcePath(relativePath)&&!reviewed){skipped++;continue;}
  if(!SHA.test(oid)||!/^\d+$/.test(size)||!Number.isSafeInteger(Number(size)))throw Error("Invalid Git blob metadata");
  const bytes=Number(size);
  if(bytes>maxBytes){if(reviewed)throw Error("Reviewed runtime exceeds source scan budget");skipped++;continue;}
  if(reuseVerified&&(read+reused>=maxFiles||scannedBytes+bytes>maxTotalBytes*2))throw Error("Tracked Git blob inspection budget exceeded; prior snapshot retained");
  scannedBytes+=bytes;
  let raw=null;
  if(reuseVerified){const cached=reuseVerified({oid,size:bytes});if(cached&&typeof cached.content==="string"&&/^[a-f0-9]{64}$/.test(cached.hash||"")){
   const plain=Buffer.from(cached.content,"utf8"),variants=[plain,Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),plain])];
   raw=variants.find(value=>value.length===bytes&&createHash("sha256").update(value).digest("hex")===cached.hash&&createHash(oid.length===40?"sha1":"sha256").update("blob "+bytes+"\0").update(value).digest("hex")===oid&&decodeApprovedSourceText(value)===cached.content)||null;
  }}
  if(raw)reused++;else{raw=await git(dir,["cat-file","blob",oid],maxBytes+1);read++;}
  if(raw.length!==bytes)throw Error("Git blob length changed");
  const content=reviewed?require("./reviewed-public-runtime").verifyReviewedRuntimeBlob(reviewed,{mode,type,oid,relativePath,raw}):decodeApprovedSourceText(raw);if(content===null){skipped++;continue;}if(reviewed){if(reviewedSeen.has(relativePath))throw Error("Reviewed public runtime manifest mismatch");reviewedSeen.add(relativePath);}
  if(files.length>=maxFiles||total+Buffer.byteLength(content)>maxTotalBytes)throw Error("Source scan budget exceeded; partial snapshot cannot be published");
  total+=Buffer.byteLength(content);
  files.push({relativePath,content,hash:createHash("sha256").update(raw).digest("hex")});
 }
 if(!files.length)throw Error("No indexable files");
 let reviewRecord=null;if(review){if(reviewedSeen.size!==review.files.size)throw Error("Reviewed public runtime coverage mismatch");if(successor)reviewRecord=review.complete(files);else{const manifest=require("./local-index-manifest").sourceManifest(slug,files);if(files.length!==review.manifest.files||total!==review.manifest.bytes||manifest.digest!==review.manifest.combinedManifest)throw Error("Reviewed public runtime combined manifest mismatch");}}
 await verify();
 if(!permitted())throw Error("Source disabled");
 return {slug,ref,files,skipped,...(reuseVerified?{blobReads:{read,reused}}:{}),...(reviewRecord?{reviewRecord}:{})};
}
module.exports={loadApprovedGitSource};
