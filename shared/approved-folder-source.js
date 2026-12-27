"use strict";
const fs=require("node:fs"),path=require("node:path"),{createHash}=require("node:crypto");
const {inside}=require("./project-layout");
const {indexableSourcePath,decodeApprovedSourceText,EXCLUDED_DIRS}=require("./source-file-policy");
const {canonicalSourcePath}=require("./source-access-policy");
const SLUG=/^[a-z0-9][a-z0-9-]{0,63}$/;
const PRIVATE_DIRS=new Set([...EXCLUDED_DIRS,"private","secrets","secret","credentials","credential","certificates","backups","backup","logs","data","db","database",".ssh",".aws",".config"]);
const PRIVATE_NAME=/(?:^|[-_.])(?:credentials?|secrets?|passwords?|private[-_.]?keys?|api[-_.]?keys?|access[-_.]?tokens?|auth[-_.]?tokens?|refresh[-_.]?tokens?)(?:[-_.]|$)|^id_(?:rsa|ed25519|ecdsa|dsa)(?:\.|$)/i;
const LIKELY_SECRET=/(?:\b(?:password|passwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret)\b["']?\s*[:=]\s*["'][^"'\r\n]{8,}["']|\b(?:password|passwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret)\b\s*=\s*[A-Za-z0-9._~+/-]{16,}|\bBearer\s+[A-Za-z0-9._~+/-]{16,}|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|https?:\/\/[^\s:/@]+:[^\s/@]+@)/i;
const FLAGS=fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK;
const DIR_FLAGS=FLAGS|fs.constants.O_DIRECTORY;
const decoder=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true});
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
const proc=fd=>`/proc/self/fd/${fd}`;
const child=(fd,name)=>path.join(proc(fd),name);
const signature=stat=>[stat.dev,stat.ino,stat.mode,stat.nlink,stat.uid,stat.gid,stat.size,stat.mtimeNs,stat.ctimeNs].map(String).join(":");
const same=(a,b)=>signature(a)===signature(b);
const sameDirectoryIdentity=(a,b)=>a.isDirectory()&&b.isDirectory()&&!a.isSymbolicLink()&&!b.isSymbolicLink()&&a.dev===b.dev&&a.ino===b.ino;
const changed=()=>Error("Approved folder changed during scan; no snapshot returned");
function bounded(value,min,max){return Number.isSafeInteger(value)&&value>=min&&value<=max;}
function canonicalAbsolute(value){return typeof value==="string"&&value.length<=4096&&!/[\x00-\x1f\x7f]/.test(value)&&path.isAbsolute(value)&&path.resolve(value)===value&&path.parse(value).root!==value;}
function pathName(name){return typeof name==="string"&&Buffer.byteLength(name)<=255&&name.normalize("NFC")===name&&!/[\\:\x00-\x1f\x7f]/.test(name)&&!/[. ]$/.test(name)&&!name.startsWith(".")&&!/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name);}
function privateSegment(name){return PRIVATE_DIRS.has(name.toLowerCase())||PRIVATE_NAME.test(name);}
function approvedPath(value){
 if(!canonicalAbsolute(value))return false;
 const parts=value.split(path.sep).filter(Boolean);
 // Never select a virtual/system tree or a known hidden/credential ancestor,
 // even if the last directory name looks harmless. The approved source root
 // may otherwise sit on a dedicated data volume.
 return !["proc","sys","dev","run","etc"].includes(parts[0]?.toLowerCase())&&parts.every(name=>pathName(name)&&!PRIVATE_NAME.test(name)&&!["private","secrets","credentials","certificates","backups"].includes(name.toLowerCase()));
}
function validBinding(binding){return binding&&typeof binding==="object"&&!Array.isArray(binding)&&Object.keys(binding).sort().join(",")==="folderDevice,folderInode,rootDevice,rootInode"&&Object.values(binding).every(v=>typeof v==="string"&&/^\d{1,30}$/.test(v));}
function bindingFor(root,folder){return Object.freeze({rootDevice:String(root.dev),rootInode:String(root.ino),folderDevice:String(folder.dev),folderInode:String(folder.ino)});}
function mountId(fd){const match=/^mnt_id:\s*(\d+)$/m.exec(fs.readFileSync(`/proc/self/fdinfo/${fd}`,"utf8"));if(!match)throw Error("Safe local directory traversal unavailable");return match[1];}
function openDirectory(parent,name,expected){
 const before=fs.lstatSync(child(parent,name),{bigint:true});if(!before.isDirectory()||before.isSymbolicLink()||expected&&!same(before,expected))throw changed();
 const fd=fs.openSync(child(parent,name),DIR_FLAGS);try{const after=fs.fstatSync(fd,{bigint:true});
  // Canonical ancestors may contain unrelated changing siblings (e.g. /tmp).
  // Identity/type + O_NOFOLLOW are sufficient there; their mutable timestamps
  // or directory size are not source evidence. Actual scanned descendants
  // supply an expected entry stat and still require the full signature.
  if(!sameDirectoryIdentity(before,after)||(expected&&!same(before,after)))throw changed();return fd;}catch(error){fs.closeSync(fd);throw error;}
}
// Walk canonical absolute paths from an opened filesystem root, then use only
// descriptor-relative operations. Every ancestor is O_NOFOLLOW. Linux procfs
// fd anchors avoid a symlink/rename race between lexical checks and open().
function openCanonical(value){
 let fd=fs.openSync("/",DIR_FLAGS);try{for(const name of value.slice(1).split("/")){const next=openDirectory(fd,name);fs.closeSync(fd);fd=next;}return fd;}catch(error){fs.closeSync(fd);throw error;}
}
function openApprovedPair(sourceRoot,folderDir){
 let rootFd,folderFd;try{
  if(fs.realpathSync(sourceRoot)!==sourceRoot||fs.realpathSync(folderDir)!==folderDir)throw Error("Canonical approved folder required");
  rootFd=openCanonical(sourceRoot);folderFd=rootFd;
  for(const name of path.relative(sourceRoot,folderDir).split(path.sep).filter(Boolean)){const next=openDirectory(folderFd,name);if(folderFd!==rootFd)fs.closeSync(folderFd);folderFd=next;}
  return {rootFd,folderFd,rootStat:fs.fstatSync(rootFd,{bigint:true}),folderStat:fs.fstatSync(folderFd,{bigint:true})};
 }catch(error){if(folderFd!==undefined&&folderFd!==rootFd)fs.closeSync(folderFd);if(rootFd!==undefined)fs.closeSync(rootFd);throw error;}
}
function closePair(pair){if(pair.folderFd!==pair.rootFd)fs.closeSync(pair.folderFd);fs.closeSync(pair.rootFd);}
function readBounded(fd,before,maxBytes){
 const size=Number(before.size);if(!bounded(size,0,maxBytes))throw changed();const raw=Buffer.alloc(size);let offset=0;
 while(offset<size){const count=fs.readSync(fd,raw,offset,size-offset,null);if(!count)throw changed();offset+=count;}
 if(fs.readSync(fd,Buffer.alloc(1),0,1,null)!==0||!same(before,fs.fstatSync(fd,{bigint:true})))throw changed();return raw;
}
function listNames(fd,check,stats,maxEntries){
 const dir=fs.opendirSync(proc(fd),{encoding:"buffer",bufferSize:32}),names=[];
 try{let entry;while((entry=dir.readSync())!==null){check();if(++stats.entries>maxEntries)throw Error("Source scan entry budget exceeded; no partial snapshot returned");names.push(Buffer.from(entry.name));}}finally{dir.closeSync();}
 return names.sort(Buffer.compare);
}
/** Trusted operator/registry-only loader; never call with a path supplied by chat,
 * MCP, a web request or another unverified client. Returns a complete candidate
 * only; caller owns durable descriptor, ACL, staging and atomic publication.
 */
async function loadApprovedFolderSource({approvedSource,slug,sourceRoot,folderDir,expectedBinding=null}={},options={}){
 const {maxFiles=1000,maxBytes=128*1024,maxTotalBytes=8*1024*1024,maxScanBytes=16*1024*1024,maxEntries=10000,maxDepth=24,allowed=()=>true}=options;
 if(approvedSource!==true||typeof slug!=="string"||!SLUG.test(slug)||!approvedPath(sourceRoot)||!approvedPath(folderDir)||!inside(sourceRoot,folderDir)||privateSegment(path.basename(folderDir))||path.relative(sourceRoot,folderDir).split(path.sep).filter(Boolean).some(privateSegment)||expectedBinding!==null&&!validBinding(expectedBinding))throw Error("Explicit approved local folder, canonical root, stable slug and optional binding required");
 if(!bounded(maxFiles,1,5000)||!bounded(maxBytes,1,1024*1024)||!bounded(maxTotalBytes,1,64*1024*1024)||!bounded(maxScanBytes,1,128*1024*1024)||!bounded(maxEntries,1,50000)||!bounded(maxDepth,1,64)||typeof allowed!=="function")throw Error("Invalid source scan limits");
 if(process.platform!=="linux"||!fs.constants.O_NOFOLLOW||!fs.constants.O_DIRECTORY||!fs.existsSync("/proc/self/fd"))throw Error("Safe local-folder loading requires Linux descriptor-relative filesystem support");
 function check(){let permitted=false;try{permitted=allowed()===true;}catch{}if(!permitted)throw Error("Source disabled");}
 function filesystemFailure(error){if(error?.code) return Error("Approved folder unavailable or changed; no snapshot returned");return error;}
 check();let pair;try{pair=openApprovedPair(sourceRoot,folderDir);}catch(error){throw filesystemFailure(error);}
 try{
  const binding=bindingFor(pair.rootStat,pair.folderStat);if(expectedBinding!==null&&Object.keys(binding).some(k=>binding[k]!==expectedBinding[k]))throw Error("Approved folder binding changed; explicit reapproval required");
  const sourceMount=mountId(pair.folderFd),observed=new Map(),files=[],manifest=[];let skipped=0,total=0,scanned=0;
  function record(key,value,verify){if(verify){if(observed.get(key)!==value)throw changed();}else observed.set(key,value);}
  function walk(fd,relative,depth,stats,verify){
   check();if(depth>maxDepth)throw Error("Source scan depth budget exceeded; no partial snapshot returned");
   const start=fs.fstatSync(fd,{bigint:true}),names=listNames(fd,check,stats,maxEntries);
   record(`directory:${relative}`,signature(start)+":"+names.map(n=>n.toString("hex")).join(","),verify);
   const folded=new Set();
   for(const bytes of names){
    check();let name;try{name=decoder.decode(bytes);}catch{if(!verify)skipped++;continue;}
    if(!pathName(name)||privateSegment(name)){if(!verify)skipped++;continue;}
    const rel=relative?`${relative}/${name}`:name;if(`${slug}/${rel}`.length>512||canonicalSourcePath(`${slug}/${rel}`)!==slug){if(!verify)skipped++;continue;}
    const key=name.toLowerCase();if(folded.has(key))throw Error("Ambiguous case-colliding approved folder paths");folded.add(key);
    const entry=fs.lstatSync(child(fd,name),{bigint:true});record(`entry:${rel}`,signature(entry),verify);
    if(entry.isSymbolicLink()){if(!verify)skipped++;continue;}
    if(entry.isDirectory()){
     const sub=openDirectory(fd,name,entry);try{const mounted=mountId(sub);record(`mount:${rel}`,mounted,verify);if(mounted!==sourceMount){if(!verify)skipped++;continue;}walk(sub,rel,depth+1,stats,verify);}finally{fs.closeSync(sub);}continue;
    }
    if(!entry.isFile()||entry.nlink!==1n||!indexableSourcePath(rel.toLowerCase())||entry.size>BigInt(maxBytes)){if(!verify)skipped++;continue;}
    // Verify every candidate's inode/metadata and mount both passes. Never
    // open hidden/private/unsupported, symlink, hardlink or unbounded files.
    const fileFd=fs.openSync(child(fd,name),FLAGS);
    try{
     const before=fs.fstatSync(fileFd,{bigint:true});if(!same(entry,before)||!before.isFile()||before.nlink!==1n)throw changed();
     const mounted=mountId(fileFd);record(`mount:${rel}`,mounted,verify);if(mounted!==sourceMount){if(!verify)skipped++;continue;}
     if(verify)continue;
     const size=Number(before.size);if(scanned+size>maxScanBytes)throw Error("Source scan byte budget exceeded; no partial snapshot returned");scanned+=size;
     const raw=readBounded(fileFd,before,maxBytes),content=decodeApprovedSourceText(raw);
     if(content===null||LIKELY_SECRET.test(content)){skipped++;continue;}
     const contentSize=Buffer.byteLength(content);if(files.length>=maxFiles||total+contentSize>maxTotalBytes)throw Error("Source scan budget exceeded; no partial snapshot returned");
     total+=contentSize;const hash=sha(raw);files.push(Object.freeze({relativePath:rel,content,hash}));manifest.push(Object.freeze({relativePath:rel,hash,bytes:raw.length}));
    }finally{fs.closeSync(fileFd);}
   }
   if(!same(start,fs.fstatSync(fd,{bigint:true})))throw changed();
  }
  walk(pair.folderFd,"",0,{entries:0},false);check();
  if(!files.length)throw Error("No indexable files");
  // Detect changes between collection and publication without rereading excluded
  // content. The candidate contains captured immutable bytes; this is not a
  // filesystem transaction or a promise against edits after the scan returns.
  walk(pair.folderFd,"",0,{entries:0},true);check();
  const current=openApprovedPair(sourceRoot,folderDir);try{const fresh=bindingFor(current.rootStat,current.folderStat);if(Object.keys(binding).some(k=>binding[k]!==fresh[k])||!same(current.folderStat,fs.fstatSync(pair.folderFd,{bigint:true})))throw changed();}finally{closePair(current);}
  check();files.sort((a,b)=>a.relativePath<b.relativePath?-1:a.relativePath>b.relativePath?1:0);manifest.sort((a,b)=>a.relativePath<b.relativePath?-1:a.relativePath>b.relativePath?1:0);
  const ref=sha(Buffer.from("project-brain-approved-folder-v1\0"+JSON.stringify(manifest),"utf8"));
  return Object.freeze({slug,ref,files:Object.freeze(files),manifest:Object.freeze(manifest),skipped,binding});
 }catch(error){throw filesystemFailure(error);}finally{closePair(pair);}
}
module.exports={loadApprovedFolderSource};
