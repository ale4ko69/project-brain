"use strict";
const fs=require("node:fs"),path=require("node:path"),{createHash}=require("node:crypto"),{decodeApprovedSourceText}=require("./source-file-policy");
const REF="e6c3011ee4e6b769d3a705350a99e98cc509b88f",ORIGIN="https://github.com/ale4ko69/project-brain.git",SLUG="project-brain",REVIEW_SHA256="1242929f46decf9277decd361395d9fc352ccf83f32b4f6474a4d97dc0ec9927";
const sha=value=>createHash("sha256").update(value).digest("hex");
const sha256=/^[a-f0-9]{64}$/,oidPattern=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const keys=(value,list)=>value&&typeof value==="object"&&!Array.isArray(value)&&Object.keys(value).sort().join(",")===list.split(",").sort().join(",");
const fail=()=>Error("Reviewed public runtime manifest mismatch");
// This is an additional exact tracked-source exception, never a general
// runtime directory exemption. No hidden files, nested files, binary/state,
// env, package locks, vendor metadata or arbitrary manifest input.
function validReviewedFile(entry){
 return keys(entry,"path,oid,sha256,bytes")&&/^runtime\/(?:README\.md|[a-z][a-z0-9-]*\.(?:js|mjs|py))$/.test(entry.path??"")&&oidPattern.test(entry.oid??"")&&sha256.test(entry.sha256??"")&&Number.isSafeInteger(entry.bytes)&&entry.bytes>0&&entry.bytes<=128*1024;
}
function verifyReviewedRuntimeBlob(entry,{mode,type,oid,relativePath,raw}={}){
 if(!validReviewedFile(entry)||mode!=="100644"||type!=="blob"||relativePath!==entry.path||oid!==entry.oid||!Buffer.isBuffer(raw)||raw.length!==entry.bytes||sha(raw)!==entry.sha256)throw fail();
 const content=decodeApprovedSourceText(raw);
 // Existing stronger credential filter is an extra guard for reviewed
 // public paths. It is deliberately not a substitute for operator review.
 if(!content||require("../runtime/history").containsCredential(content))throw fail();
 return content;
}
function loadReviewedRuntimePolicy({slug,expectedOrigin,ref}={}){
 if(slug!==SLUG||expectedOrigin!==ORIGIN||ref!==REF)throw fail();
 const raw=fs.readFileSync(path.join(__dirname,"reviewed-project-brain-runtime-e6c3.json"));
 if(raw.length>32768||sha(raw)!==REVIEW_SHA256)throw fail();
 const manifest=JSON.parse(raw.toString("utf8"));
 if(!keys(manifest,"format,slug,origin,ref,allow,combinedManifest,files,bytes,bodyChunks,headerChunks")||manifest.format!=="project-brain-reviewed-public-runtime-v1"||manifest.slug!==SLUG||manifest.origin!==ORIGIN||manifest.ref!==REF||!Array.isArray(manifest.allow)||manifest.allow.length!==17||manifest.allow.some(x=>!validReviewedFile(x))||!sha256.test(manifest.combinedManifest??"")||!Number.isSafeInteger(manifest.files)||!Number.isSafeInteger(manifest.bytes)||manifest.files>1000||manifest.bytes>8*1024*1024||manifest.bodyChunks>2600||manifest.headerChunks>2600)throw fail();
 const files=new Map(manifest.allow.map(entry=>[entry.path,Object.freeze(entry)]));if(files.size!==manifest.allow.length)throw fail();
 return {files,manifest:Object.freeze(manifest)};
}
module.exports={loadReviewedRuntimePolicy,verifyReviewedRuntimeBlob};
