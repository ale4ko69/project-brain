"use strict";
// Per-commit public Brain runtime review. The ordinary path filter excludes
// runtime/. Exactly reviewed direct source blobs are the only exceptions.
const fs=require("node:fs"),path=require("node:path"),{createHash}=require("node:crypto"),{loadReviewedRuntimePolicy}=require("./reviewed-public-runtime"),{sourceManifest}=require("./local-index-manifest"),{splitEmbeddingChunks,DEFAULT_VECTOR_CHUNKS,semanticChunkLimit}=require("../runtime/semantic");
const SLUG="project-brain",ORIGIN="https://github.com/ale4ko69/project-brain.git",BASE="e6c3011ee4e6b769d3a705350a99e98cc509b88f",DENIED="runtime/auth-http.js",DIRECT=/^runtime\/(?:README\.md|[a-z][a-z0-9-]*\.(?:js|mjs|py))$/,SHA=/^[a-f0-9]{64}$/,OID=/^[a-f0-9]{40}$/,FAIL=()=>Error("Reviewed public Brain runtime successor unavailable");
const digest=v=>createHash("sha256").update(v).digest("hex"),exact=(v,k)=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).sort().join(",")===k,bounded=(v,max)=>Number.isSafeInteger(v)&&v>=1&&v<=max,contexts=new WeakSet(),operatorApprovals=new WeakSet();
function normalizeLists(allow,excluded,removed=[]){
 if(!Array.isArray(allow)||allow.length<1||allow.length>256||!Array.isArray(excluded)||excluded.length>256||!Array.isArray(removed)||removed.length>256)throw FAIL();
 const validPath=p=>typeof p==="string"&&DIRECT.test(p);
 const files=allow.map(e=>{if(!exact(e,"bytes,oid,path,sha256")||!validPath(e.path)||e.path===DENIED||!OID.test(e.oid??"")||!SHA.test(e.sha256??"")||!bounded(e.bytes,128*1024))throw FAIL();return {path:e.path,oid:e.oid,sha256:e.sha256,bytes:e.bytes};}).sort((a,b)=>a.path.localeCompare(b.path));
 const exclude=[...excluded].sort(),ack=[...removed].sort();
 if(new Set(files.map(e=>e.path)).size!==files.length||exclude.some(p=>!validPath(p))||ack.some(p=>!validPath(p))||new Set(exclude).size!==exclude.length||new Set(ack).size!==ack.length||!exclude.includes(DENIED)||files.some(e=>exclude.includes(e.path)||ack.includes(e.path)))throw FAIL();
 return {allow:files,excluded:exclude,removed:ack};
}
function normalizeManifest(m,brainMaxChunks=DEFAULT_VECTOR_CHUNKS){const limit=semanticChunkLimit(SLUG,brainMaxChunks);
 if(!exact(m,"allow,bodyChunks,bytes,combinedManifest,excluded,files,format,headerChunks,origin,parentReviewDigest,ref,removed,slug")||m.format!=="project-brain-runtime-review-v2"||m.slug!==SLUG||m.origin!==ORIGIN||!OID.test(m.ref??"")||m.parentReviewDigest!==null&&!SHA.test(m.parentReviewDigest??"")||!SHA.test(m.combinedManifest??"")||!bounded(m.files,1000)||!bounded(m.bytes,8*1024*1024)||!bounded(m.bodyChunks,limit)||!bounded(m.headerChunks,limit))throw FAIL();
 return {format:m.format,slug:SLUG,origin:ORIGIN,ref:m.ref,parentReviewDigest:m.parentReviewDigest,...normalizeLists(m.allow,m.excluded,m.removed),combinedManifest:m.combinedManifest,files:m.files,bytes:m.bytes,bodyChunks:m.bodyChunks,headerChunks:m.headerChunks};
}
const record=(m,brainMaxChunks=DEFAULT_VECTOR_CHUNKS)=>{const manifest=normalizeManifest(m,brainMaxChunks);for(const e of manifest.allow)Object.freeze(e);for(const k of ["allow","excluded","removed"])Object.freeze(manifest[k]);Object.freeze(manifest);return Object.freeze({manifest,digest:digest(JSON.stringify(manifest))});};
function validateReviewRecord(value,brainMaxChunks=DEFAULT_VECTOR_CHUNKS){if(!exact(value,"digest,manifest")||!SHA.test(value.digest??""))throw FAIL();const r=record(value.manifest,brainMaxChunks);if(r.digest!==value.digest)throw FAIL();return r;}
function baseBrainReview(){const {manifest:m}=loadReviewedRuntimePolicy({slug:SLUG,expectedOrigin:ORIGIN,ref:BASE});return record({format:"project-brain-runtime-review-v2",slug:SLUG,origin:ORIGIN,ref:BASE,parentReviewDigest:null,allow:m.allow,excluded:[DENIED],removed:[],combinedManifest:m.combinedManifest,files:m.files,bytes:m.bytes,bodyChunks:m.bodyChunks,headerChunks:m.headerChunks});}
function readBrainRuntimeApproval({directory,ref,sha256}={}){
 if(!OID.test(ref??"")||!SHA.test(sha256??"")||typeof directory!=="string"||!path.isAbsolute(directory)||fs.realpathSync(directory)!==directory)throw FAIL();
 const root=fs.lstatSync(directory);if(!root.isDirectory()||root.isSymbolicLink()||root.uid!==process.getuid()||(root.mode&0o077)!==0)throw FAIL();
 const file=path.join(directory,"brain-review-"+ref+".json"),s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.uid!==process.getuid()||(s.mode&0o077)!==0||s.size<1||s.size>64*1024||fs.realpathSync(file)!==file)throw FAIL();
 const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));let raw;try{const before=fs.fstatSync(fd);if(before.dev!==s.dev||before.ino!==s.ino||before.size!==s.size)throw FAIL();raw=fs.readFileSync(fd);const after=fs.fstatSync(fd);if(raw.length!==s.size||after.ctimeMs!==s.ctimeMs||after.mtimeMs!==s.mtimeMs||digest(raw)!==sha256)throw FAIL();}finally{fs.closeSync(fd);}
 const m=JSON.parse(raw);if(!exact(m,"allow,excluded,format,origin,parentReviewDigest,ref,removed,slug")||m.format!=="project-brain-runtime-review-approval-v1"||m.slug!==SLUG||m.origin!==ORIGIN||m.ref!==ref||!SHA.test(m.parentReviewDigest??""))throw FAIL();
 const lists=normalizeLists(m.allow,m.excluded,m.removed);for(const e of lists.allow)Object.freeze(e);for(const k of ["allow","excluded","removed"])Object.freeze(lists[k]);const approved=Object.freeze({ref,parentReviewDigest:m.parentReviewDigest,...lists,approvalSha256:sha256,current(){try{const n=fs.lstatSync(file);return ["dev","ino","mode","uid","nlink","size","mtimeMs","ctimeMs"].every(k=>n[k]===s[k]);}catch{return false;}}});operatorApprovals.add(approved);return approved;
}
function createBrainReviewContext({previousReview,ref,approval=null,brainMaxChunks=DEFAULT_VECTOR_CHUNKS}={}){
 const previous=validateReviewRecord(previousReview,brainMaxChunks);if(!OID.test(ref??"")||ref===previous.manifest.ref||approval!==null&&(!operatorApprovals.has(approval)||approval.ref!==ref||approval.parentReviewDigest!==previous.digest||!approval.current()))throw FAIL();
 const context=Object.freeze({previousReview:previous,ref,approval,brainMaxChunks});contexts.add(context);return context;
}
function isBrainReviewContext(context,slug,origin,ref){return contexts.has(context)&&slug===SLUG&&origin===ORIGIN&&context.ref===ref&&(!context.approval||context.approval.current());}
function runtimeTree(entries){const out=new Map();for(const entry of entries){const tab=entry.indexOf("\t");if(tab<0)throw FAIL();const [mode,type,oid,size]=entry.slice(0,tab).trim().split(/\s+/),name=entry.slice(tab+1);if(!DIRECT.test(name))continue;if(out.has(name)||out.size>=512)throw FAIL();out.set(name,{mode,type,oid,bytes:Number(size)});}return out;}
function planBrainRuntimeReview(context,entries){
 if(!isBrainReviewContext(context,SLUG,ORIGIN,context?.ref)||!Array.isArray(entries))throw FAIL();const previous=context.previousReview.manifest,tree=runtimeTree(entries),old=new Map(previous.allow.map(e=>[e.path,e]));
 const matches=(e,t)=>t?.mode==="100644"&&t.type==="blob"&&t.oid===e.oid&&t.bytes===e.bytes;
 const changes=[];for(const e of previous.allow)if(!matches(e,tree.get(e.path)))changes.push({path:e.path,kind:tree.has(e.path)?"changed":"removed"});for(const name of tree.keys())if(!old.has(name)&&!previous.excluded.includes(name))changes.push({path:name,kind:"new"});
 let lists={allow:previous.allow,excluded:previous.excluded,removed:[]};
 if(changes.length&&!context.approval)throw Object.assign(Error("Reviewed Brain runtime changes require operator approval"),{code:"REVIEWED_RUNTIME_REQUIRED",review:{ref:context.ref,changes}});
 if(context.approval){lists=normalizeLists(context.approval.allow,context.approval.excluded,context.approval.removed);const allowed=new Map(lists.allow.map(e=>[e.path,e])),removed=previous.allow.filter(e=>!allowed.has(e.path)).map(e=>e.path).sort();if(JSON.stringify(removed)!==JSON.stringify(lists.removed)||lists.allow.some(e=>!matches(e,tree.get(e.path)))||[...tree.keys()].some(name=>!allowed.has(name)&&!lists.excluded.includes(name)))throw FAIL();}
 const files=new Map(lists.allow.map(e=>[e.path,Object.freeze({...e})]));
 return {files,complete(sourceFiles){
  if(!isBrainReviewContext(context,SLUG,ORIGIN,context.ref))throw FAIL();const seen=new Set(sourceFiles.map(f=>f.relativePath));if([...files.keys()].some(p=>!seen.has(p)||sourceFiles.find(f=>f.relativePath===p)?.hash!==files.get(p).sha256))throw FAIL();
  const manifest=sourceManifest(SLUG,sourceFiles),bodyChunks=sourceFiles.reduce((n,f)=>n+splitEmbeddingChunks(f.content).length,0),headerChunks=sourceFiles.reduce((n,f)=>n+splitEmbeddingChunks("Source ref: "+context.ref+"\nSHA256: "+f.hash+"\n\n"+f.content).length,0);
  const limit=semanticChunkLimit(SLUG,context.brainMaxChunks);if(bodyChunks>limit||headerChunks>limit)throw Object.assign(Error("Reviewed Brain candidate exceeds approved vector budget"),{code:"BRAIN_VECTOR_CAP_REQUIRED",capacity:{ref:context.ref,bodyChunks,headerChunks,requiredChunks:Math.max(bodyChunks,headerChunks),limit}});
  return record({format:"project-brain-runtime-review-v2",slug:SLUG,origin:ORIGIN,ref:context.ref,parentReviewDigest:context.previousReview.digest,...lists,combinedManifest:manifest.digest,files:sourceFiles.length,bytes:sourceFiles.reduce((n,f)=>n+Buffer.byteLength(f.content),0),bodyChunks,headerChunks},context.brainMaxChunks);
 }};
}
module.exports={baseBrainReview,validateReviewRecord,createBrainReviewContext,isBrainReviewContext,planBrainRuntimeReview,readBrainRuntimeApproval};
