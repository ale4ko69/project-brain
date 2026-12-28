"use strict";
const {lexicalVector}=require("./knowledge");
const {createHash}=require("node:crypto");
const {splitEmbeddingChunks,BGE_MODEL,BGE_DIMENSIONS,CHUNK_SIZE,CHUNK_STRIDE,semanticChunkLimit,DEFAULT_VECTOR_CHUNKS}=require("./semantic");
const {canonicalSourcePath}=require("../shared/source-access-policy");
function assertVectorBudget(count,semantic){return assertChunkLimit(count,semantic?DEFAULT_VECTOR_CHUNKS:2000);}
function assertChunkLimit(count,limit){if(!Number.isSafeInteger(count)||count<0||count>limit)throw Error("Demo vector chunk budget exceeded");}
function createPrivateChroma(base,{request=fetch,embedding=null,namespace=null,brainMaxChunks=DEFAULT_VECTOR_CHUNKS}={}){
 if(namespace!==null&&(typeof namespace!=="string"||!/^pb-local-[a-f0-9]{16}$/.test(namespace)))throw Error("Invalid vector namespace");
 const strictLocal=Boolean(namespace),strictSemantic=Boolean(namespace&&embedding);semanticChunkLimit("project-brain",brainMaxChunks);if(brainMaxChunks!==DEFAULT_VECTOR_CHUNKS&&!strictSemantic)throw Error("Brain chunk budget requires strict semantic namespace");
 const limit=slug=>embedding?semanticChunkLimit(slug,brainMaxChunks):2000;
 if(strictSemantic&&(embedding.model!==BGE_MODEL||embedding.dimensions!==BGE_DIMENSIONS||embedding.mode!=="semantic-bge-small-en-v1.5"))throw Error("Invalid local BGE adapter contract");
 const bodyContract="semantic-body-v2",artifactDigest=strictSemantic?embedding.artifactDigest:null;
 if(strictSemantic&&(typeof artifactDigest!=="string"||! /^[a-f0-9]{64}$/.test(artifactDigest)))throw Error("Verified local BGE artifact identity required");
 const hash=value=>createHash("sha256").update(value).digest("hex");
 const vectorId=p=>hash(p.path+":"+p.chunk);
 const vectorDigest=v=>hash(JSON.stringify(v.map(Math.fround)));
 const validVector=v=>Array.isArray(v)&&v.length===BGE_DIMENSIONS&&v.every(x=>typeof x==="number"&&Number.isFinite(x))&&Math.abs(Math.hypot(...v)-1)<=0.05;
 const localModel=embedding?embedding.model:"lexical-hash-v1",localDimensions=embedding?embedding.dimensions:256,localMode=embedding?embedding.mode:"lexical-hash-v1";
 const url=new URL(base);
 if(url.protocol!=="http:"||!["127.0.0.1","localhost","[::1]"].includes(url.hostname)||url.username||url.password||url.pathname!=="/"||url.search||url.hash)throw Error("Chroma must be explicit VM loopback HTTP");
 const prefix="/api/v2/tenants/default_tenant/databases/default_database/collections";
 async function call(method,p,body,allow404=false,signal=null,maxBytes=null){
  if(signal?.aborted)throw Error("Knowledge retrieval cancelled");
  const res=await request(url.origin+p,{method,headers:{"Content-Type":"application/json"},body:body===undefined?undefined:JSON.stringify(body),redirect:"error",signal:signal?AbortSignal.any([signal,AbortSignal.timeout(20000)]):AbortSignal.timeout(20000)});
  if(allow404&&res.status===404)return null;
  if(!res.ok)throw Error("Private Chroma request failed: "+res.status);
  let text;
  if(maxBytes!==null){const reader=res.body?.getReader();if(!reader)throw Error("Private Chroma response unavailable");const parts=[];let size=0;
   try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>maxBytes)throw Error("Private Chroma response exceeds bound");parts.push(Buffer.from(value));}text=Buffer.concat(parts).toString("utf8");}finally{await reader.cancel().catch(()=>{});}
  }else text=await res.text();
  if(signal?.aborted)throw Error("Knowledge retrieval cancelled");return text?JSON.parse(text):null;
 }
 const incomplete=()=>Object.assign(Error("Local vector collection incomplete; explicit recovery required"),{code:"LOCAL_SEMANTIC_INCOMPLETE"});
 const incompatible=()=>Object.assign(Error("Refusing to replace foreign or incompatible vector collection"),{code:"LOCAL_SEMANTIC_INCOMPATIBLE"});
 const fullRef=ref=>typeof ref==="string"&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(ref);
 function name(slug,ref=null){
  if(!/^[a-z0-9][a-z0-9-]{0,63}$/.test(slug))throw Error("Invalid slug");
  if(strictLocal){
   if(!fullRef(ref))throw Error("Explicit current local vector source revision required");
   // Fixed length (60 chars), safe URL/collection alphabet. Full slug and ref
   // also live in metadata, so even a hash collision cannot reuse another snapshot.
   return namespace+"-v-"+createHash("sha256").update(slug+"\0"+ref+(strictSemantic?"\0"+bodyContract+"\0"+artifactDigest:"")).digest("hex").slice(0,32);
  }
  return (namespace?namespace+"-":embedding?"ai-brain-bge-":"ai-brain-demo-")+slug;
 }
 function contract(slug,ref,count,digest,state,delta=null){return {ref,mode:localMode,model:localModel,dimensions:localDimensions,chunkSize:embedding?CHUNK_SIZE:0,chunkStride:embedding?CHUNK_STRIDE:0,namespace,sourceSlug:slug,expectedCount:count,snapshotDigest:digest,state,...(strictSemantic?{bodyContract,artifactDigest,embeddedCount:delta?.embeddedCount,reusedCount:delta?.reusedCount}:{})};}
 function validCollection(col,slug,ref,count=null,digest=null,state="complete"){
  if(!strictLocal)return Boolean(col);
  if(!col?.metadata||!fullRef(ref))return false;
  const metadata=col.metadata;
  const expected=contract(slug,ref,metadata.expectedCount,metadata.snapshotDigest,state,metadata);
  return Boolean(col.name===name(slug,ref)&&typeof col.id==="string"&&col.id&&
   Number.isSafeInteger(metadata.expectedCount)&&metadata.expectedCount>0&&metadata.expectedCount<=limit(slug)&&
   (!strictSemantic||Number.isSafeInteger(metadata.embeddedCount)&&metadata.embeddedCount>=0&&Number.isSafeInteger(metadata.reusedCount)&&metadata.reusedCount>=0&&metadata.embeddedCount+metadata.reusedCount===metadata.expectedCount)&&
   typeof metadata.snapshotDigest==="string"&&/^[a-f0-9]{64}$/.test(metadata.snapshotDigest)&&
   (count===null||metadata.expectedCount===count)&&(digest===null||metadata.snapshotDigest===digest)&&
   Object.entries(expected).every(([key,value])=>metadata[key]===value)&&
   (state==="complete"?col.dimension===localDimensions:col.dimension==null||col.dimension===localDimensions));
 }
 async function collection(slug,ref=null,signal=null){return call("GET",prefix+"/"+encodeURIComponent(name(slug,ref)),undefined,true,signal); }
 function location(col){if(!col||typeof col.id!=="string"||!col.id)throw Error("Invalid Chroma collection");return prefix+"/"+encodeURIComponent(col.id);}
 function chunksFor(slug,ref,pages){
  if(!Array.isArray(pages))throw Error("Invalid local vector source snapshot");
  const chunks=embedding?pages.flatMap(p=>splitEmbeddingChunks(p.content).map((content,i)=>({path:p.path,content,chunk:i}))):pages.map(p=>({...p,chunk:0}));
  assertChunkLimit(chunks.length,limit(slug));
  let snapshotDigest=null;
  if(strictLocal){
   if(!chunks.length||!fullRef(ref)||chunks.some(c=>canonicalSourcePath(c.path)!==slug)||new Set(chunks.map(vectorId)).size!==chunks.length)throw Error("Invalid local vector source snapshot");
   snapshotDigest=hash(JSON.stringify(chunks.map(p=>JSON.stringify([p.path,p.chunk,hash(p.content)])).sort()));
  }
  return {chunks,snapshotDigest};
 }
 // Chroma v2 get is POST with exact known IDs. Verify all requested rows,
 // without depending on response ordering or trusting arbitrary metadata.
 async function readVerifiedChunks(col,slug,ref,chunks,snapshotDigest,state="complete",signal=null,exportRows=null,authorize=()=>true){
  const guard=()=>{if(signal?.aborted||authorize()!==true)throw Error("Vector verification approval changed");};guard();
  if(!validCollection(col,slug,ref,chunks.length,snapshotDigest,state)||col.dimension!==localDimensions||await call("GET",location(col)+"/count",undefined,false,signal)!==chunks.length)throw Error("Prior local vector collection contract mismatch");
  const reusable=new Map();
  for(let i=0;i<chunks.length;i+=16){
   guard();const batch=chunks.slice(i,i+16),expected=new Map(batch.map(p=>[vectorId(p),p]));
   const result=await call("POST",location(col)+"/get",{ids:[...expected.keys()],include:["embeddings","metadatas"]},false,signal,512*1024);guard();
   if(!Array.isArray(result?.ids)||!Array.isArray(result.embeddings)||!Array.isArray(result.metadatas)||result.ids.length!==batch.length||result.embeddings.length!==batch.length||result.metadatas.length!==batch.length)throw Error("Local vector chunk read invalid");
   for(let j=0;j<result.ids.length;j++){
    const p=expected.get(result.ids[j]),meta=result.metadatas[j],vector=result.embeddings[j];
    if(!p||!meta||meta.path!==p.path||meta.ref!==ref||meta.chunk!==p.chunk)throw Error("Local vector chunk integrity mismatch");
    if(strictSemantic){if(meta.chunkHash!==hash(p.content)||!validVector(vector)||meta.vectorDigest!==vectorDigest(vector))throw Error("Local vector chunk integrity mismatch");}
    else if(!Array.isArray(vector)||vector.length!==localDimensions||vector.some(x=>typeof x!=="number"||!Number.isFinite(x))||vectorDigest(vector)!==vectorDigest(lexicalVector(p.content)))throw Error("Local lexical vector integrity mismatch");
    expected.delete(result.ids[j]);reusable.set(hash(p.content),vector.map(Math.fround));
    if(exportRows)exportRows.push({id:result.ids[j],path:p.path,chunk:p.chunk,chunkHash:hash(p.content),vectorDigest:vectorDigest(vector),vector:vector.map(Math.fround)});
   }
   if(expected.size)throw Error("Local vector chunk read incomplete");
  }
  guard();const current=await collection(slug,ref,signal);
  if(!validCollection(current,slug,ref,chunks.length,snapshotDigest,state)||current.dimension!==localDimensions||current.id!==col.id||await call("GET",location(current)+"/count",undefined,false,signal)!==chunks.length)throw Error("Local vector collection changed during chunk verification");
  guard();return reusable;
 }
 async function replace(slug,ref,pages,{previousRef=null,previousPages=null,previousProof=null,signal=null,authorize=()=>true}={}){
  const guard=()=>{if(signal?.aborted||authorize()!==true)throw Error("Vector stage approval changed");};guard();
  const {chunks,snapshotDigest}=chunksFor(slug,ref,pages);
  const old=await collection(slug,ref,signal);
  if(old){
   if(strictLocal){
    // A completed immutable revision is reused, not rebuilt. A partial or
    // incompatible collection is left intact, even after a failed restart.
    if(validCollection(old,slug,ref,chunks.length,snapshotDigest,"building"))throw incomplete();
    if(!validCollection(old,slug,ref,chunks.length,snapshotDigest))throw incompatible();
    guard();const count=await call("GET",location(old)+"/count",undefined,false,signal);
    if(count!==chunks.length)throw incomplete();
    const confirmed=await collection(slug,ref,signal);
    if(!validCollection(confirmed,slug,ref,count,snapshotDigest)||confirmed.id!==old.id)throw Error("Local vector collection changed during verification");
    if(strictSemantic)await readVerifiedChunks(confirmed,slug,ref,chunks,snapshotDigest,"complete",signal,null,authorize);
    guard();return;
   }
   guard();await call("DELETE",prefix+"/"+encodeURIComponent(name(slug)),undefined,false,signal);
  }
  let priorVectors=new Map();
  if(strictSemantic&&previousRef!==null){
   if(!fullRef(previousRef)||previousRef===ref||!Array.isArray(previousPages))throw Error("Invalid approved prior vector snapshot");
   const prior=await collection(slug,previousRef,signal);
   // Legacy headered or other-artifact collections have different names.
   // Never modify them, never assume they contain body-compatible embeddings.
   if(previousProof!==null&&(!prior||!matchesProof(prior,slug,previousRef,previousProof)))throw Error("Prior vector collection identity differs from approved proof");
   if(prior){const previous=chunksFor(slug,previousRef,previousPages);priorVectors=await readVerifiedChunks(prior,slug,previousRef,previous.chunks,previous.snapshotDigest,"complete",signal,null,authorize);}
  }
  const reusedCount=strictSemantic?chunks.filter(p=>priorVectors.has(hash(p.content))).length:0,delta={reusedCount,embeddedCount:chunks.length-reusedCount};
  guard();const col=await call("POST",prefix,{name:name(slug,ref),metadata:strictLocal?contract(slug,ref,chunks.length,snapshotDigest,"building",delta):{ref,mode:embedding?embedding.mode:"lexical-hash-v1"},get_or_create:false},false,signal);
  if(strictLocal&&(!validCollection(col,slug,ref,chunks.length,snapshotDigest,"building")||await call("GET",location(col)+"/count",undefined,false,signal)!==0))throw Error("Invalid or nonempty local vector collection");
  const batchSize=embedding?4:16;
  for(let i=0;i<chunks.length;i+=batchSize){
   guard();const batch=chunks.slice(i,i+batchSize);let vectors;
   if(strictSemantic){
    const missing=batch.filter(p=>!priorVectors.has(hash(p.content))),generated=missing.length?await embedding.embed(missing.map(p=>p.content),{signal}):[];
    let cursor=0;vectors=batch.map(p=>(priorVectors.get(hash(p.content))||generated[cursor++]).map(Math.fround));
    if(vectors.some(v=>!validVector(v)))throw Error("Invalid local vector batch");
   }else vectors=embedding?await embedding.embed(batch.map(p=>p.content),{signal}):batch.map(p=>lexicalVector(p.content));
   guard();await call("POST",location(col)+"/upsert",{ids:batch.map(vectorId),embeddings:vectors,metadatas:batch.map((p,j)=>({path:p.path,ref,chunk:p.chunk,...(strictSemantic?{chunkHash:hash(p.content),vectorDigest:vectorDigest(vectors[j])}:{})}))},false,signal);
  }
  guard();const count=await call("GET",location(col)+"/count",undefined,false,signal);
  if(count!==chunks.length)throw Error("Chroma count mismatch");
  if(strictLocal){
   const candidate=await collection(slug,ref,signal);
   if(!validCollection(candidate,slug,ref,count,snapshotDigest,"building")||candidate.id!==col.id||candidate.dimension!==localDimensions)throw Error("Local vector collection contract changed during indexing");
   if(strictSemantic)await readVerifiedChunks(candidate,slug,ref,chunks,snapshotDigest,"building",signal,null,authorize);
   // Only promote a complete, verified candidate. Never delete or rename any
   // prior revision. If promotion itself fails, leave the candidate for recovery.
   guard();await call("PUT",location(candidate),{new_metadata:contract(slug,ref,count,snapshotDigest,"complete",delta)},false,signal);
   const complete=await collection(slug,ref,signal);
   if(!validCollection(complete,slug,ref,count,snapshotDigest)||complete.id!==col.id||await call("GET",location(complete)+"/count",undefined,false,signal)!==count)throw Error("Local vector collection completion could not be verified");
  }
  guard();
 }
 // The registry may persist this exact private proof only after a read-only
 // verification of the source-derived snapshot. The collection name is already
 // slug/ref/artifact scoped; the proof additionally pins its immutable actual
 // identity and content digest, avoiding a metadata-only same-ref substitution.
 function makeProof(col,slug,ref){return Object.freeze({version:1,namespace,slug,ref,mode:localMode,model:localModel,dimensions:localDimensions,chunkSize:embedding?CHUNK_SIZE:0,chunkStride:embedding?CHUNK_STRIDE:0,count:col.metadata.expectedCount,snapshotDigest:col.metadata.snapshotDigest,collectionIdentityHash:hash(col.id),bodyContract:strictSemantic?bodyContract:null,artifactDigest:strictSemantic?artifactDigest:null});}
 function matchesProof(col,slug,ref,proof){
  if(!strictLocal||!proof||typeof proof!=="object"||Array.isArray(proof)||!validCollection(col,slug,ref,proof.count,proof.snapshotDigest))return false;
  const expected=makeProof(col,slug,ref),keys=Object.keys(expected).sort();return Object.keys(proof).sort().join(",")===keys.join(",")&&keys.every(k=>proof[k]===expected[k]);
 }
 async function verifyProof(slug,ref,proof,{signal=null,authorize=()=>true}={}){
  const guard=()=>{if(signal?.aborted||authorize()!==true)throw Error("Vector proof approval changed");};guard();
  if(!strictLocal||!fullRef(ref))throw Error("Explicit local immutable vector proof required");
  const col=await collection(slug,ref,signal);
  if(!matchesProof(col,slug,ref,proof)||await call("GET",location(col)+"/count",undefined,false,signal)!==proof.count)throw Error("Local vector proof mismatch");
  guard();const current=await collection(slug,ref,signal);
  if(!matchesProof(current,slug,ref,proof)||current.id!==col.id||await call("GET",location(current)+"/count",undefined,false,signal)!==proof.count)throw Error("Local vector proof changed");
  guard();return makeProof(current,slug,ref);
 }
 async function verifySnapshot(slug,ref,pages,{signal=null,authorize=()=>true}={}){
  if(signal?.aborted||authorize()!==true)throw Error("Vector snapshot approval changed");
  if(!strictLocal||!fullRef(ref))throw Error("Explicit local immutable vector snapshot required");
  const {chunks,snapshotDigest}=chunksFor(slug,ref,pages),col=await collection(slug,ref,signal);
  if(!validCollection(col,slug,ref,chunks.length,snapshotDigest)||col.dimension!==localDimensions)throw Error("Local vector snapshot is incomplete or incompatible");
  await readVerifiedChunks(col,slug,ref,chunks,snapshotDigest,"complete",signal,null,authorize);
  return verifyProof(slug,ref,makeProof(col,slug,ref),{signal,authorize});
 }
 async function exportSnapshot(slug,ref,pages,proof){
  if(!strictLocal||!fullRef(ref))throw Error("Explicit immutable vector export required");
  const {chunks,snapshotDigest}=chunksFor(slug,ref,pages),col=await collection(slug,ref),rows=[];
  if(!matchesProof(col,slug,ref,proof)||snapshotDigest!==proof.snapshotDigest)throw Error("Vector export proof mismatch");
  await readVerifiedChunks(col,slug,ref,chunks,snapshotDigest,"complete",null,rows);
  await verifyProof(slug,ref,proof);
  return rows.sort((a,b)=>a.id.localeCompare(b.id));
 }
 async function importSnapshot(slug,ref,pages,oldProof,rows){
  if(!strictLocal||!fullRef(ref)||oldProof?.namespace===namespace||oldProof?.slug!==slug||oldProof?.ref!==ref||oldProof?.mode!==localMode||oldProof?.model!==localModel||oldProof?.dimensions!==localDimensions||oldProof?.bodyContract!==(strictSemantic?bodyContract:null)||oldProof?.artifactDigest!==(strictSemantic?artifactDigest:null))throw Error("Verified distinct namespace vector import required");
  const {chunks,snapshotDigest}=chunksFor(slug,ref,pages),expected=new Map(chunks.map(p=>[vectorId(p),p]));
  if(snapshotDigest!==oldProof.snapshotDigest||!Array.isArray(rows)||rows.length!==chunks.length||rows.length!==oldProof.count)throw Error("Vector import snapshot mismatch");
  for(const r of rows){const p=expected.get(r?.id),v=r?.vector;if(!p||r.path!==p.path||r.chunk!==p.chunk||r.chunkHash!==hash(p.content)||!Array.isArray(v)||v.length!==localDimensions||v.some(x=>typeof x!=="number"||!Number.isFinite(x)||Math.fround(x)!==x)||r.vectorDigest!==vectorDigest(v)||strictSemantic&&!validVector(v)||!strictSemantic&&vectorDigest(v)!==vectorDigest(lexicalVector(p.content)))throw Error("Vector import row integrity mismatch");expected.delete(r.id);}
  if(expected.size||await collection(slug,ref))throw Error("Fresh isolated vector collection required; no overwrite");
  const delta={reusedCount:chunks.length,embeddedCount:0},col=await call("POST",prefix,{name:name(slug,ref),metadata:contract(slug,ref,chunks.length,snapshotDigest,"building",delta),get_or_create:false});
  if(!validCollection(col,slug,ref,chunks.length,snapshotDigest,"building")||await call("GET",location(col)+"/count")!==0)throw Error("Fresh vector import collection mismatch");
  for(let i=0;i<rows.length;i+=16){const batch=rows.slice(i,i+16);await call("POST",location(col)+"/upsert",{ids:batch.map(r=>r.id),embeddings:batch.map(r=>r.vector),metadatas:batch.map(r=>({path:r.path,ref,chunk:r.chunk,...(strictSemantic?{chunkHash:r.chunkHash,vectorDigest:r.vectorDigest}:{})}))});}
  const candidate=await collection(slug,ref);if(candidate?.id!==col.id)throw Error("Vector import identity changed");
  await readVerifiedChunks(candidate,slug,ref,chunks,snapshotDigest,"building");
  await call("PUT",location(candidate),{new_metadata:contract(slug,ref,chunks.length,snapshotDigest,"complete",delta)});
  const proof=await verifySnapshot(slug,ref,pages);
  if(proof.collectionIdentityHash===oldProof.collectionIdentityHash)throw Error("Restored collection identity reused");
  // Exact exported numeric row digests, not merely a valid semantic norm.
  const actual=await exportSnapshot(slug,ref,pages,proof),expectedRows=rows.slice().sort((a,b)=>a.id.localeCompare(b.id));
  if(JSON.stringify(actual)!==JSON.stringify(expectedRows))throw Error("Restored vector bytes differ from verified backup");
  return proof;
 }
 async function search(slug,question,expectedRef,{signal=null,proof=null}={}){
  if(strictLocal&&!fullRef(expectedRef))throw Error("Explicit current local vector source revision required");
  const col=await collection(slug,expectedRef,signal);if(!col||expectedRef&&col.metadata?.ref!==expectedRef||strictLocal&&!validCollection(col,slug,expectedRef)||proof!==null&&!matchesProof(col,slug,expectedRef,proof))throw Error("Chroma collection unavailable or ref mismatch");
  const count=await call("GET",location(col)+"/count",undefined,false,signal);if(!Number.isInteger(count)||count<0||strictLocal&&!validCollection(col,slug,expectedRef,count))throw Error("Chroma invalid count");
  if(!count)return [];
  const result=await call("POST",location(col)+"/query",{query_embeddings:embedding?await embedding.embed([question],{query:true,signal}):[lexicalVector(question)],n_results:Math.min(count,15),include:["metadatas"]},false,signal);
  if(!Array.isArray(result?.metadatas?.[0]))throw Error("Chroma response invalid");
  if(strictLocal){const current=await collection(slug,expectedRef,signal);if(!validCollection(current,slug,expectedRef,count)||current.id!==col.id||proof!==null&&(!matchesProof(current,slug,expectedRef,proof)||await call("GET",location(current)+"/count",undefined,false,signal)!==proof.count))throw Error("Local vector collection changed during retrieval");}
  return [...new Set(result.metadatas[0].filter(x=>(!expectedRef||x?.ref===expectedRef)&&(!strictLocal||canonicalSourcePath(x?.path)===slug&&Number.isSafeInteger(x.chunk)&&x.chunk>=0&&x.chunk<count)).map(x=>x?.path).filter(x=>typeof x==="string"))].slice(0,8);
 }
 async function describe(slug,expectedRef,{signal=null}={}){
  const col=await collection(slug,expectedRef,signal);
  if(!col||col.metadata?.ref!==expectedRef||strictLocal&&!validCollection(col,slug,expectedRef))return {status:"unavailable",count:null,ref:null,mode:null};
  const count=await call("GET",location(col)+"/count",undefined,false,signal);
  if(!Number.isSafeInteger(count)||count<0||strictLocal&&!validCollection(col,slug,expectedRef,count))throw Error("Chroma invalid count");
  return {status:"ready",count,ref:expectedRef,mode:col.metadata.mode||null,...(strictSemantic?{indexChanges:{embedded:col.metadata.embeddedCount,reused:col.metadata.reusedCount}}:{})};
 }
 return {replace,search,describe,verifySnapshot,verifyProof,exportSnapshot,importSnapshot,mode:embedding?embedding.mode:"lexical-hash (not semantic AI)",versionedSnapshot:strictLocal,bodyOnlySemantic:strictSemantic};
}
module.exports={createPrivateChroma,assertVectorBudget};