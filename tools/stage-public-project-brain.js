"use strict";
// Private operator staging only: never writes the active deployment, never
// fetches Git or calls an LLM. Only the reviewed immutable public snapshot.
const fs=require("node:fs"),path=require("node:path"),{createHash,randomBytes}=require("node:crypto"),{DatabaseSync}=require("node:sqlite");
const {loadApprovedGitSource}=require("../shared/approved-git-source"),{loadReviewedRuntimePolicy}=require("../shared/reviewed-public-runtime");
const {sourceManifest,storageDigest}=require("../shared/local-index-manifest"),{createKnowledge}=require("../runtime/knowledge"),{splitEmbeddingChunks}=require("../runtime/semantic");
const {createLocalVector,validateLocalVector}=require("../standalone/vector-runtime"),{proofValid}=require("../standalone/source-vector-proof");
const SLUG="project-brain",REF="e6c3011ee4e6b769d3a705350a99e98cc509b88f",ORIGIN="https://github.com/ale4ko69/project-brain.git",DB="knowledge.sqlite",PROOF="source-proof.json";
const hash=data=>createHash("sha256").update(data).digest("hex");
function sync(file){const fd=fs.openSync(file,"r");try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function privateDestination(dir){
 if(process.platform!=="linux"||typeof dir!=="string"||!path.isAbsolute(dir)||path.resolve(dir)!==dir||dir==="/")throw Error("Explicit new private absolute staging directory required");
 const parent=path.dirname(dir),stat=fs.lstatSync(parent);
 if(fs.realpathSync(parent)!==parent||!stat.isDirectory()||stat.uid!==process.getuid()||(stat.mode&0o077)!==0)throw Error("Staging parent must be owner-only, canonical directory");
 fs.mkdirSync(dir,{mode:0o700});return dir;
}
async function stageSnapshot({snapshot,origin,expected,outputDir,vector,request=fetch,embeddingRequest=fetch}){
 const {slug,ref,files}=snapshot,manifest=sourceManifest(slug,files),chunks=files.reduce((n,f)=>n+splitEmbeddingChunks(f.content).length,0);
 if(slug!==expected.slug||ref!==expected.ref||origin!==expected.origin||manifest.digest!==expected.combinedManifest||files.length!==expected.files||chunks!==expected.bodyChunks||chunks<1||chunks>2600)throw Error("Approved staging source manifest mismatch");
 vector=validateLocalVector(vector,"");if(vector.mode!=="semantic-bge")throw Error("Explicit strict semantic staging required");
 const dir=privateDestination(outputDir),dbFile=path.join(dir,DB),proofFile=path.join(dir,PROOF),namespace="pb-local-"+randomBytes(8).toString("hex");
 // Reserve a private NEW destination before any service calls. Failures retain
 // the partial directory and immutable orphan; no proof means not activatable.
 const fd=fs.openSync(dbFile,"wx",0o600);fs.closeSync(fd);
 const db=new DatabaseSync(dbFile);let vectorProof,storedDigest;
 try{
  db.exec("PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL");
  const {adapter}=await createLocalVector({vector,namespace,request,embeddingRequest});
  const knowledge=createKnowledge(db,{vectorAdapter:adapter,atomicLocal:true});
  const indexed=await knowledge.index(slug,files,ref);
  if(indexed?.state!=="ready"||indexed.ref!==ref)throw Error("Staged source not ready");
  vectorProof=await adapter.verifySnapshot(slug,ref,files.map(f=>({path:slug+"/"+f.relativePath,content:f.content})));
  if(!proofValid(vectorProof,{slug,ref,mode:vector.mode,namespace})||vectorProof.count!==chunks)throw Error("Staged vector proof mismatch");
  const row=db.prepare("SELECT * FROM local_index_manifest WHERE slug=?").get(slug);
  storedDigest=storageDigest(db,slug);
  if(!row||row.ref!==ref||row.source_digest!==manifest.digest||row.file_count!==files.length||row.storage_digest!==storedDigest||row.wiki_format!==2||
    db.prepare("SELECT count(*) n FROM local_knowledge_checkpoint").get().n!==1||
    db.prepare("SELECT count(*) n FROM wiki_search").get().n!==files.length||
    db.prepare("PRAGMA integrity_check").get().integrity_check!=="ok")throw Error("Staged SQLite proof mismatch");
 }finally{db.close();}
 sync(dbFile);
 const stat=fs.lstatSync(dbFile);
 if(!stat.isFile()||stat.nlink!==1||stat.size<1||stat.size>128*1024*1024||stat.mode&0o077)throw Error("Invalid staged DB");
 const proof={schemaVersion:1,source:slug,ref,origin,manifestDigest:manifest.digest,storageDigest:storedDigest,fileCount:files.length,namespace,vectorProof,db:{name:DB,bytes:stat.size,sha256:hash(fs.readFileSync(dbFile))}};
 const raw=Buffer.from(JSON.stringify(proof,null,2)+"\n");
 // Atomic readiness marker. No running service reads a staging directory by
 // default. A separate operator activation pins the exact proof SHA256.
 const tmp=path.join(dir,".source-proof.pending");fs.writeFileSync(tmp,raw,{flag:"wx",mode:0o600});sync(tmp);fs.renameSync(tmp,proofFile);sync(dir);sync(path.dirname(dir));
 return {proof,proofSha256:hash(raw)};
}
async function stagePublicProjectBrain({checkoutDir,outputDir,chromaUrl,bgeUrl}){
 if(typeof checkoutDir!=="string"||!path.isAbsolute(checkoutDir)||fs.realpathSync(checkoutDir)!==checkoutDir||path.resolve(checkoutDir)!==checkoutDir)throw Error("Explicit canonical approved checkout required");
 const {manifest}=loadReviewedRuntimePolicy({slug:SLUG,expectedOrigin:ORIGIN,ref:REF});
 const snapshot=await loadApprovedGitSource({approvedSource:true,slug:SLUG,sourceRoot:checkoutDir,checkoutDir,ref:REF,expectedOrigin:ORIGIN},{reviewedRuntime:true});
 return stageSnapshot({snapshot,origin:ORIGIN,expected:manifest,outputDir,vector:{mode:"semantic-bge",url:chromaUrl,embeddingUrl:bgeUrl}});
}
if(require.main===module){
 const [checkoutDir,outputDir,chromaUrl,bgeUrl,...extra]=process.argv.slice(2);
 if(!checkoutDir||!outputDir||!chromaUrl||!bgeUrl||extra.length){console.error("Usage: node tools/stage-public-project-brain.js <approved checkout> <new private directory> <loopback Chroma URL> <loopback BGE URL>");process.exitCode=2;}
 else stagePublicProjectBrain({checkoutDir,outputDir,chromaUrl,bgeUrl}).then(({proof,proofSha256})=>console.log(JSON.stringify({source:proof.source,ref:proof.ref,fileCount:proof.fileCount,chunkCount:proof.vectorProof.count,proofSha256}))).catch(()=>{console.error("Staging failed; no activation performed. Retain partial artifacts for operator review.");process.exitCode=1;});
}
module.exports={stagePublicProjectBrain,stageSnapshot};
