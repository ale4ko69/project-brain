"use strict";
// Explicit BGE mode; no lexical fallback. Requires separately verified private
// embedding worker. Batch and total chars are bounded to protect a 2-core VM.
const BGE_MODEL="Xenova/bge-small-en-v1.5",BGE_DIMENSIONS=384,CHUNK_SIZE=1200,CHUNK_STRIDE=1000;
function createBgeEmbedding(base,{request=fetch}={}){
 const url=new URL(base);
 if(url.protocol!=="http:"||!["127.0.0.1","localhost","[::1]"].includes(url.hostname)||url.username||url.password||url.pathname!=="/"||url.search||url.hash)throw Error("Embedding service must be VM loopback");
 const model=BGE_MODEL;
 async function embed(texts,{query=false,signal=null}={}){
  if(signal?.aborted)throw Error("Embedding cancelled");
  if(!Array.isArray(texts)||texts.length<1||texts.length>4||texts.some(t=>typeof t!=="string"||!t.trim()||t.length>1400))throw Error("Invalid embedding batch");
  const actual=query?texts.map(t=>"Represent this sentence for searching relevant passages: "+t):texts;
  const response=await request(url.origin+"/embed",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({texts:actual}),redirect:"error",signal:signal?AbortSignal.any([signal,AbortSignal.timeout(60000)]):AbortSignal.timeout(60000)});
  if(!response.ok)throw Error("Embedding worker unavailable");
  const result=await response.json();if(signal?.aborted)throw Error("Embedding cancelled");
  if(result.model!==model||result.dims!==384||!Array.isArray(result.vectors)||result.vectors.length!==texts.length||result.vectors.some(v=>!Array.isArray(v)||v.length!==384||v.some(x=>typeof x!=="number"||!Number.isFinite(x))||Math.abs(Math.hypot(...v)-1)>0.05))throw Error("Invalid BGE vectors/model");
  return result.vectors;
 }
 async function health(){
  const response=await request(url.origin+"/health",{method:"GET",redirect:"error",signal:AbortSignal.timeout(3000)});
  if(!response.ok)throw Error("Embedding worker unavailable");
  const result=await response.json();
  if(result?.ready!==true||result.model!==model||result.dims!==BGE_DIMENSIONS)throw Error("Invalid BGE worker model or dimensions");
  return {status:"ready",model,dimensions:BGE_DIMENSIONS};
 }
 return {embed,health,model,dimensions:BGE_DIMENSIONS,mode:"semantic-bge-small-en-v1.5"};
}
function splitEmbeddingChunks(text){
 if(typeof text!=="string"||!text.trim())return [];
 const chunks=[]; for(let n=0;n<text.length;n+=CHUNK_STRIDE){const value=text.slice(n,n+CHUNK_SIZE).trim();if(value)chunks.push(value);}
 return chunks;
}
module.exports={createBgeEmbedding,splitEmbeddingChunks,BGE_MODEL,BGE_DIMENSIONS,CHUNK_SIZE,CHUNK_STRIDE};