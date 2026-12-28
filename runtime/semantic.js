"use strict";
// Explicit BGE mode; no lexical fallback. Requires separately verified private
// embedding worker. Batch and total chars are bounded to protect a 2-core VM.
const BGE_MODEL="Xenova/bge-small-en-v1.5",BGE_DIMENSIONS=384,CHUNK_SIZE=1200,CHUNK_STRIDE=1000;
// Local model fingerprint is identity, not proof of publisher provenance.
function bgeArtifactIdentity(root,runtimeVersion){
 const fs=require("node:fs"),path=require("node:path"),{createHash}=require("node:crypto");
 if(runtimeVersion!=="3.8.1"||!path.isAbsolute(root))throw Error("Approved Transformers runtime and local artifacts required");
 const entries=[];let total=0,visited=0;
 function walk(relative=""){
  const full=path.join(root,relative);if(!fs.lstatSync(full).isDirectory())throw Error("Invalid artifact directory");
  for(const name of fs.readdirSync(full).sort()){
   if(++visited>256)throw Error("Artifact count exceeds bound");
   const child=path.join(relative,name),filename=path.join(root,child),stat=fs.lstatSync(filename);
   if(stat.isDirectory()){walk(child);continue;}
   if(!stat.isFile()||entries.length>=128||stat.size<0||(total+=stat.size)>512*1024*1024)throw Error("Invalid artifact set");
   const hash=createHash("sha256"),fd=fs.openSync(filename,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)),buffer=Buffer.alloc(256*1024);
   try{
    const opened=fs.fstatSync(fd);if(opened.dev!==stat.dev||opened.ino!==stat.ino||opened.size!==stat.size)throw Error("Artifact changed during read");
    let n,size=0;while((n=fs.readSync(fd,buffer,0,buffer.length,null))>0){size+=n;if(size>stat.size)throw Error("Artifact changed during read");hash.update(buffer.subarray(0,n));}
    const after=fs.fstatSync(fd);if(size!==stat.size||after.size!==stat.size||after.mtimeMs!==opened.mtimeMs||after.ctimeMs!==opened.ctimeMs)throw Error("Artifact changed during read");
   }finally{fs.closeSync(fd);}
   entries.push([child.split(path.sep).join("/"),stat.size,hash.digest("hex")]);
  }
 }
 walk();if(!entries.length)throw Error("Empty artifact set");
 return createHash("sha256").update(JSON.stringify(["bge-q8-cls-normalized-v1",runtimeVersion,entries])).digest("hex");
}
function createBgeEmbedding(base,{request=fetch,strictArtifact=false}={}){
 const url=new URL(base);
 if(url.protocol!=="http:"||!["127.0.0.1","localhost","[::1]"].includes(url.hostname)||url.username||url.password||url.pathname!=="/"||url.search||url.hash)throw Error("Embedding service must be VM loopback");
 const model=BGE_MODEL;let artifactDigest=null;
 async function embed(texts,{query=false,signal=null}={}){
  if(signal?.aborted)throw Error("Embedding cancelled");
  if(!Array.isArray(texts)||texts.length<1||texts.length>4||texts.some(t=>typeof t!=="string"||!t.trim()||t.length>1400))throw Error("Invalid embedding batch");
  const actual=query?texts.map(t=>"Represent this sentence for searching relevant passages: "+t):texts;
  const response=await request(url.origin+"/embed",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({texts:actual}),redirect:"error",signal:signal?AbortSignal.any([signal,AbortSignal.timeout(60000)]):AbortSignal.timeout(60000)});
  if(!response.ok)throw Error("Embedding worker unavailable");
  const result=await response.json();if(signal?.aborted)throw Error("Embedding cancelled");
  if(result.model!==model||result.dims!==384||strictArtifact&&(!artifactDigest||result.artifactDigest!==artifactDigest)||!Array.isArray(result.vectors)||result.vectors.length!==texts.length||result.vectors.some(v=>!Array.isArray(v)||v.length!==384||v.some(x=>typeof x!=="number"||!Number.isFinite(x))||Math.abs(Math.hypot(...v)-1)>0.05))throw Error("Invalid BGE vectors/model");
  return result.vectors;
 }
 async function health({signal=null}={}){
  if(signal?.aborted)throw Error("Embedding cancelled");
  const response=await request(url.origin+"/health",{method:"GET",redirect:"error",signal:signal?AbortSignal.any([signal,AbortSignal.timeout(3000)]):AbortSignal.timeout(3000)});
  if(!response.ok)throw Error("Embedding worker unavailable");
  const result=await response.json();if(signal?.aborted)throw Error("Embedding cancelled");
  if(result?.ready!==true||result.model!==model||result.dims!==BGE_DIMENSIONS)throw Error("Invalid BGE worker model or dimensions");
  if(strictArtifact){if(typeof result.artifactDigest!=="string"||! /^[a-f0-9]{64}$/.test(result.artifactDigest)||artifactDigest&&result.artifactDigest!==artifactDigest)throw Error("Invalid or changed BGE artifact identity; update local embedding worker");artifactDigest=result.artifactDigest;}
  return {status:"ready",model,dimensions:BGE_DIMENSIONS};
 }
 return {embed,health,model,dimensions:BGE_DIMENSIONS,get artifactDigest(){return artifactDigest;},mode:"semantic-bge-small-en-v1.5"};
}
function splitEmbeddingChunks(text){
 if(typeof text!=="string"||!text.trim())return [];
 const chunks=[]; for(let n=0;n<text.length;n+=CHUNK_STRIDE){const value=text.slice(n,n+CHUNK_SIZE).trim();if(value)chunks.push(value);}
 return chunks;
}
// The default/ordinary source bound is unchanged. Only explicitly configured
// hosted reviewed Brain semantic adapters may pass a larger capped budget.
const DEFAULT_VECTOR_CHUNKS=2600,MAX_BRAIN_VECTOR_CHUNKS=3500;
function semanticChunkLimit(slug,brainMaxChunks=DEFAULT_VECTOR_CHUNKS){if(!Number.isSafeInteger(brainMaxChunks)||brainMaxChunks<DEFAULT_VECTOR_CHUNKS||brainMaxChunks>MAX_BRAIN_VECTOR_CHUNKS)throw Error("Invalid Brain semantic chunk budget");return slug==="project-brain"?brainMaxChunks:DEFAULT_VECTOR_CHUNKS;}
module.exports={DEFAULT_VECTOR_CHUNKS,MAX_BRAIN_VECTOR_CHUNKS,semanticChunkLimit,bgeArtifactIdentity,createBgeEmbedding,splitEmbeddingChunks,BGE_MODEL,BGE_DIMENSIONS,CHUNK_SIZE,CHUNK_STRIDE};