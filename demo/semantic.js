"use strict";
// Explicit BGE mode; no lexical fallback. Requires separately verified private
// embedding worker. Batch and total chars are bounded to protect a 2-core VM.
function createBgeEmbedding(base,{request=fetch}={}){
 const url=new URL(base);
 if(url.protocol!=="http:"||!["127.0.0.1","localhost","[::1]"].includes(url.hostname)||url.username||url.password||url.pathname!=="/"||url.search||url.hash)throw Error("Embedding service must be VM loopback");
 const model="Xenova/bge-small-en-v1.5";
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
 return {embed,model,dimensions:384,mode:"semantic-bge-small-en-v1.5"};
}
function splitEmbeddingChunks(text){
 if(typeof text!=="string"||!text.trim())return [];
 const chunks=[]; for(let n=0;n<text.length;n+=1000){const value=text.slice(n,n+1200).trim();if(value)chunks.push(value);}
 return chunks;
}
module.exports={createBgeEmbedding,splitEmbeddingChunks};