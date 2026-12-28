"use strict";
const {createPrivateChroma}=require("../runtime/vector");
const {createBgeEmbedding,BGE_MODEL,BGE_DIMENSIONS,CHUNK_SIZE,CHUNK_STRIDE,DEFAULT_VECTOR_CHUNKS,semanticChunkLimit}=require("../runtime/semantic");
function loopback(raw,minimum=1024){
 if(typeof raw!=="string"||!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{3,4}\/$/.test(raw))return false;
 try{const parsed=new URL(raw),port=Number(parsed.port);return parsed.href===raw&&port>=minimum&&port<=65535;}catch{return false;}
}
function validateLocalVector(vector,origin){
 const keys=vector&&typeof vector==="object"&&!Array.isArray(vector)?Object.keys(vector).sort().join(","):"";
 if(keys==="mode"&&vector.mode==="disabled")return {...vector};
 if(keys==="mode,url"&&vector.mode==="lexical-chroma"&&loopback(vector.url,1000)&&vector.url!==origin+"/")return {...vector};
 if(keys==="embeddingUrl,mode,url"&&vector.mode==="semantic-bge"&&loopback(vector.url)&&loopback(vector.embeddingUrl)&&vector.url!==vector.embeddingUrl&&vector.url!==origin+"/"&&vector.embeddingUrl!==origin+"/")return {...vector};
 throw Error("Explicit disabled vector, isolated loopback lexical Chroma, or separate loopback semantic BGE and Chroma services required");
}
async function createLocalVector({vector,namespace,request=fetch,embeddingRequest=fetch,signal=null,brainMaxChunks=DEFAULT_VECTOR_CHUNKS}={}){
 semanticChunkLimit("project-brain",brainMaxChunks);if(brainMaxChunks!==DEFAULT_VECTOR_CHUNKS&&vector.mode!=="semantic-bge")throw Error("Brain chunk budget requires strict semantic mode");
 if(vector.mode==="disabled")return {adapter:null,health:async()=>({status:"disabled",mode:"disabled"})};
 const embedding=vector.mode==="semantic-bge"?createBgeEmbedding(vector.embeddingUrl,{request:embeddingRequest,strictArtifact:true}):null;
 if(embedding)await embedding.health({signal});
 const adapter=createPrivateChroma(vector.url,{request,embedding,namespace,brainMaxChunks});
 async function health(slug,ref){
  const mode=vector.mode,meta=embedding?{model:BGE_MODEL,dimensions:BGE_DIMENSIONS,chunkSize:CHUNK_SIZE,chunkStride:CHUNK_STRIDE}:{};
  try{
   if(embedding)await embedding.health();
   const index=await adapter.describe(slug,ref,{signal:AbortSignal.timeout(3000)});
   if(index.status!=="ready")return {status:"unavailable",mode,...meta};
   return {status:"ready",mode,...meta,count:index.count,...(index.indexChanges?{indexChanges:index.indexChanges}:{})};
  }catch{return {status:"unavailable",mode,...meta};}
 }
 return {adapter,health};
}
module.exports={validateLocalVector,createLocalVector};
