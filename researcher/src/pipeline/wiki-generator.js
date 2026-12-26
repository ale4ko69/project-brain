"use strict";

// Generic, provider-injected local Wiki generation. Approved local files only.
// No implicit Git checkout/fetch and no default external model.
const fs=require("node:fs/promises"),path=require("node:path"),crypto=require("node:crypto");
const {execFileSync}=require("node:child_process");
const {resolveInside,inside}=require("../../../shared/project-layout");
const INCLUDED_EXTENSIONS=new Set([".md",".txt",".js",".mjs",".cjs",".ts",".tsx",".jsx",".py",".json",".yml",".yaml",".java",".go",".rs",".cs",".c",".cpp",".h",".sql",".html",".css"]);
const EXCLUDED_EXTENSIONS=new Set([".pem",".key",".pfx",".db",".sqlite",".zip",".gz",".tar",".log",".png",".jpg",".pdf"]);
const EXCLUDED_FILE_NAMES=new Set([".env",".env.dev",".env.local","package-lock.json","yarn.lock","pnpm-lock.yaml"]);
const EXCLUDED_DIRS=new Set([".git","node_modules","vendor","dist","build","coverage","__pycache__","runtime","cache"]);
const SENSITIVE_TEXT=/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|gh[pousr]_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9_-]{20,}|AIza[A-Za-z0-9_-]{30,}|AKIA[A-Z0-9]{16}/;
const safeSlug=v=>typeof v==="string"&&/^[a-z0-9][a-z0-9-]{0,63}$/.test(v);
const safeRef=v=>typeof v==="string"&&/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(v)&&!v.includes("..")&&!v.endsWith("/")&&!v.includes("//");
function getVersionsToScan(raw=process.env.WIKI_GEN_VERSIONS||""){return [...new Set(String(raw).split(",").map(s=>s.trim()).filter(safeRef))];}
function resolveWikiCheckoutRef(target,syncResult){
 const row=syncResult&&Array.isArray(syncResult.sources)?syncResult.sources.find(x=>x&&x.id===target.id&&x.status==="ok"):null;
 return row&&/^[a-fA-F0-9]{40,64}$/.test(row.commit||"")?row.commit:target.ref;
}
async function checkoutVersion(sourceDir,version,{checkoutRef,readRef}={}){
 const ref=checkoutRef||version;
 if(!safeRef(ref))return false;
 try{
  const resolve=readRef||((value)=>execFileSync("git",["--no-optional-locks","rev-parse","--verify","--end-of-options",value+"^{commit}"],{cwd:sourceDir,timeout:5000,encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim());
  const desired=resolve(ref),current=resolve("HEAD");
  return /^[a-fA-F0-9]{40,64}$/.test(desired)&&desired===current;
 }catch{return false;}
}
async function collectApprovedFiles(sourceDir,{approvedSource,sourceRoot,maxFiles=100,maxBytes=128*1024,signal}={}){
 if(approvedSource!==true||typeof sourceRoot!=="string")throw new Error("Approved local source and source root required");
 if(!Number.isSafeInteger(maxFiles)||maxFiles<1||maxFiles>5000||!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>1024*1024)throw new Error("Invalid scan limits");
 const approved=path.resolve(sourceRoot),directory=resolveInside(approved,sourceDir,"source directory");
 const result=[];let skipped=0;
 async function walk(dir){
  if(signal&&signal.aborted)throw new Error("Scan aborted");
  for(const item of (await fs.readdir(dir,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){
   const file=path.join(dir,item.name);
   if(item.isSymbolicLink()||item.name.startsWith(".")||EXCLUDED_DIRS.has(item.name)){skipped++;continue;}
   if(item.isDirectory()){await walk(file);continue;}
   const ext=path.extname(item.name).toLowerCase();
   if(!item.isFile()||EXCLUDED_FILE_NAMES.has(item.name)||!INCLUDED_EXTENSIONS.has(ext)||EXCLUDED_EXTENSIONS.has(ext)){skipped++;continue;}
   const inspected=resolveInside(approved,file,"source file"),stat=await fs.lstat(inspected);
   if(!stat.isFile()||stat.size>maxBytes){skipped++;continue;}
   const raw=await fs.readFile(inspected);
   let content;try{content=new TextDecoder("utf-8",{fatal:true}).decode(raw);}catch{skipped++;continue;}
   if(!content||content.includes("\0")||SENSITIVE_TEXT.test(content)){skipped++;continue;}
   if(result.length>=maxFiles)throw new Error("Source scan file limit exceeded; partial snapshot cannot be published");
   result.push({relativePath:path.relative(directory,inspected).split(path.sep).join("/"),content,hash:crypto.createHash("sha256").update(raw).digest("hex")});
  }
 }
 await walk(directory);
 return {files:result,skipped};
}
function teamSentinel(teamKeys=[]){
 if(!Array.isArray(teamKeys)||teamKeys.some(v=>typeof v!=="string"||!/^[a-z][a-z0-9_-]{0,63}$/.test(v)))throw new Error("Invalid team keys");
 const keys=[...new Set(teamKeys)].sort();return keys.length?","+keys.join(",")+",":"";
}
async function generateWikiPages(sourceDir,cycleArtifactPath,slug,version,opts={}){
 if(!safeSlug(slug)||!safeRef(version))throw new Error("Invalid source slug or ref");
 if(typeof opts.generatePage!=="function")throw new Error("Researcher generation provider unavailable");
 if(typeof opts.artifactRoot!=="string")throw new Error("Approved artifact root required");
 const outputRoot=path.resolve(opts.artifactRoot),outputCycle=resolveInside(outputRoot,cycleArtifactPath,"cycle artifacts");
 const scan=await collectApprovedFiles(sourceDir,opts);
 const output=[];
 for(const file of scan.files){
  if(opts.signal&&opts.signal.aborted)throw new Error("Scan aborted");
  const generated=await opts.generatePage({source:slug,ref:version,path:file.relativePath,hash:file.hash,content:file.content});
  if(typeof generated!=="string"||!generated.trim()||generated.length>128*1024||SENSITIVE_TEXT.test(generated))throw new Error("Invalid generated Wiki page");
  const relative=slug+"/"+file.relativePath+".md",target=resolveInside(outputRoot,path.join(outputCycle,...relative.split("/")),"Wiki output");
  const page="# "+file.relativePath+"\n\nSource ref: "+version+"\nSource SHA256: "+file.hash+"\n\n"+generated.trim()+"\n";
  await fs.mkdir(path.dirname(target),{recursive:true});
  try{await fs.writeFile(target,page,{flag:"wx",encoding:"utf8"});}
  catch(err){if(err.code!=="EEXIST"||await fs.readFile(target,"utf8")!==page)throw err;}
  output.push({path:relative,title:file.relativePath,category:slug,content:page,teams:teamSentinel(opts.teamKeys)});
 }
 return {status:"ok",pages_created:output.length,pages_skipped:scan.skipped,mode:"injected-generation",details:"Approved local source files processed",pages:output,complete:true};
}
module.exports={generateWikiPages,getVersionsToScan,resolveWikiCheckoutRef,checkoutVersion,collectApprovedFiles,teamSentinel,EXCLUDED_EXTENSIONS,EXCLUDED_FILE_NAMES,safeSlug,safeRef};
