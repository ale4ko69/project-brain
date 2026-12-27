"use strict";
const {lexicalVector}=require("./knowledge");
const {createHash}=require("node:crypto");
const {splitEmbeddingChunks}=require("./semantic");
function assertVectorBudget(count,semantic){if(!Number.isSafeInteger(count)||count<0||count>(semantic?2600:2000))throw Error("Demo vector chunk budget exceeded");}
function createPrivateChroma(base,{request=fetch,embedding=null,namespace=null}={}){
 if(namespace!==null&&(typeof namespace!=="string"||!/^pb-local-[a-f0-9]{16}$/.test(namespace)))throw Error("Invalid vector namespace");
 const url=new URL(base);
 if(url.protocol!=="http:"||!["127.0.0.1","localhost","[::1]"].includes(url.hostname)||url.username||url.password||url.pathname!=="/"||url.search||url.hash)throw Error("Chroma must be explicit VM loopback HTTP");
 const prefix="/api/v2/tenants/default_tenant/databases/default_database/collections";
 async function call(method,p,body,allow404=false,signal=null){
  if(signal?.aborted)throw Error("Knowledge retrieval cancelled");
  const res=await request(url.origin+p,{method,headers:{"Content-Type":"application/json"},body:body===undefined?undefined:JSON.stringify(body),redirect:"error",signal:signal?AbortSignal.any([signal,AbortSignal.timeout(20000)]):AbortSignal.timeout(20000)});
  if(allow404&&res.status===404)return null;
  if(!res.ok)throw Error("Private Chroma request failed: "+res.status);
  const text=await res.text();if(signal?.aborted)throw Error("Knowledge retrieval cancelled");return text?JSON.parse(text):null;
 }
 function name(slug){if(!/^[a-z0-9][a-z0-9-]{0,63}$/.test(slug))throw Error("Invalid slug");return (namespace?namespace+"-":embedding?"ai-brain-bge-":"ai-brain-demo-")+slug;}
 async function collection(slug,signal=null){return call("GET",prefix+"/"+encodeURIComponent(name(slug)),undefined,true,signal); }
 function location(col){if(!col||typeof col.id!=="string"||!col.id)throw Error("Invalid Chroma collection");return prefix+"/"+encodeURIComponent(col.id);}
 async function replace(slug,ref,pages){
  const chunks=embedding?pages.flatMap(p=>splitEmbeddingChunks(p.content).map((content,i)=>({path:p.path,content,chunk:i}))):pages.map(p=>({...p,chunk:0}));
  assertVectorBudget(chunks.length,Boolean(embedding));
  const old=await collection(slug);
  if(old)await call("DELETE",prefix+"/"+encodeURIComponent(name(slug)));
  const col=await call("POST",prefix,{name:name(slug),metadata:{ref,mode:embedding?embedding.mode:"lexical-hash-v1"},get_or_create:false});
  const batchSize=embedding?4:16;
  for(let i=0;i<chunks.length;i+=batchSize){
   const batch=chunks.slice(i,i+batchSize);
   await call("POST",location(col)+"/upsert",{ids:batch.map(p=>createHash("sha256").update(p.path+":"+p.chunk).digest("hex")),embeddings:embedding?await embedding.embed(batch.map(p=>p.content)):batch.map(p=>lexicalVector(p.content)),metadatas:batch.map(p=>({path:p.path,ref,chunk:p.chunk}))});
  }
  const count=await call("GET",location(col)+"/count");
  if(count!==chunks.length)throw Error("Chroma count mismatch");
 }
 async function search(slug,question,expectedRef,{signal=null}={}){
  const col=await collection(slug,signal);if(!col||expectedRef&&col.metadata?.ref!==expectedRef)throw Error("Chroma collection unavailable or ref mismatch");
  const count=await call("GET",location(col)+"/count",undefined,false,signal);if(!Number.isInteger(count)||count<0)throw Error("Chroma invalid count");
  if(!count)return [];
  const result=await call("POST",location(col)+"/query",{query_embeddings:embedding?await embedding.embed([question],{query:true,signal}):[lexicalVector(question)],n_results:Math.min(count,15),include:["metadatas"]},false,signal);
  if(!Array.isArray(result?.metadatas?.[0]))throw Error("Chroma response invalid");
  return [...new Set(result.metadatas[0].filter(x=>!expectedRef||x?.ref===expectedRef).map(x=>x?.path).filter(x=>typeof x==="string"))].slice(0,8);
 }
 async function describe(slug,expectedRef){
  const col=await collection(slug);
  if(!col||col.metadata?.ref!==expectedRef)return {status:"unavailable",count:null,ref:null,mode:null};
  const count=await call("GET",location(col)+"/count");
  if(!Number.isSafeInteger(count)||count<0)throw Error("Chroma invalid count");
  return {status:"ready",count,ref:expectedRef,mode:col.metadata.mode||null};
 }
 return {replace,search,describe,mode:embedding?embedding.mode:"lexical-hash (not semantic AI)"};
}
module.exports={createPrivateChroma,assertVectorBudget};