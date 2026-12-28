"use strict";
const fs=require("node:fs"),path=require("node:path"),{createHash}=require("node:crypto"),{DatabaseSync}=require("node:sqlite");
const {createKnowledge}=require("../runtime/knowledge"),{createBgeEmbedding,DEFAULT_VECTOR_CHUNKS,semanticChunkLimit}=require("../runtime/semantic"),{createPrivateChroma}=require("../runtime/vector");
const {createLocalIndexManifest,storageDigest}=require("../shared/local-index-manifest");
const {proofValid}=require("../standalone/source-vector-proof");
const {BRAIN,ORIGIN}=require("./source-catalog");
const PIN=Object.freeze({ref:"e6c3011ee4e6b769d3a705350a99e98cc509b88f",manifestDigest:"6498f5da41603575053107104f7fa357d1ab86e51916e4feda1e06b95736571c",fileCount:202});
const SHA=/^[a-f0-9]{64}$/,NS=/^pb-local-[a-f0-9]{16}$/,hash=bytes=>createHash("sha256").update(bytes).digest("hex");
const exact=(value,fields)=>value&&typeof value==="object"&&!Array.isArray(value)&&Object.keys(value).sort().join(",")===fields.split(",").sort().join(",");
const same=(a,b)=>a&&b&&Object.keys(a).sort().join(",")===Object.keys(b).sort().join(",")&&Object.keys(a).every(k=>a[k]===b[k]);
const fail=()=>Error("Secondary source publication unavailable");
function privatePath(file,{directory=false}={}){
 const stat=fs.lstatSync(file);
 if(!(directory?stat.isDirectory():stat.isFile())||stat.isSymbolicLink()||process.platform!=="win32"&&(stat.uid!==process.getuid()||(stat.mode&0o077)!==0)||!directory&&stat.nlink!==1||fs.realpathSync(file)!==file)throw fail();
 return stat;
}
function readPrivate(file,max){
 const stat=privatePath(file);if(stat.size<1||stat.size>max)throw fail();
 const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));try{const opened=fs.fstatSync(fd);if(opened.dev!==stat.dev||opened.ino!==stat.ino||opened.size!==stat.size)throw fail();const bytes=fs.readFileSync(fd),after=fs.fstatSync(fd);if(bytes.length!==stat.size||after.size!==stat.size||after.ctimeMs!==stat.ctimeMs||after.mtimeMs!==stat.mtimeMs)throw fail();return {bytes,stat};}finally{fs.closeSync(fd);}
}
function validateProof(value,pin,brainMaxChunks=DEFAULT_VECTOR_CHUNKS){
 if(!exact(value,"schemaVersion,source,ref,origin,manifestDigest,storageDigest,fileCount,namespace,vectorProof,db")||value.schemaVersion!==1||value.source!==BRAIN||value.origin!==ORIGIN||value.ref!==pin.ref||value.manifestDigest!==pin.manifestDigest||value.fileCount!==pin.fileCount||!SHA.test(value.storageDigest||"")||!NS.test(value.namespace||"")||!exact(value.db,"name,bytes,sha256")||value.db.name!=="knowledge.sqlite"||!Number.isSafeInteger(value.db.bytes)||value.db.bytes<1||value.db.bytes>128*1024*1024||!SHA.test(value.db.sha256||"")||!proofValid(value.vectorProof,{slug:BRAIN,ref:value.ref,mode:"semantic-bge",namespace:value.namespace,brainMaxChunks}))throw fail();
 return value;
}
// Only the trusted hosted startup calls this operation; optional injected
// adapters/pin support synthetic tests, never environment or HTTP overrides.
async function loadSecondaryRuntime({env,root,pin=PIN,embeddingFactory=createBgeEmbedding,vectorFactory=createPrivateChroma,descriptor=null,signal=null,authorize=()=>true,openHistory=true,resourcePolicy=null}={}){
 if(env.DEMO_SECONDARY_SOURCE_ENABLED!=="true")return null;
 let db,historyDb;
 try{
  const brainMaxChunks=semanticChunkLimit(BRAIN,resourcePolicy?.maxVectorChunks??DEFAULT_VECTOR_CHUNKS),resourceCurrent=()=>!resourcePolicy||resourcePolicy.current()===true;
  const guard=()=>{if(signal?.aborted||authorize()!==true||!resourceCurrent())throw fail();};guard();
  let prior=null,sourceDir=env.DEMO_SECONDARY_SOURCE_DIR,proofSha=env.DEMO_SECONDARY_SOURCE_PROOF_SHA256;
  if(descriptor){const {validateReviewRecord}=require("../shared/reviewed-runtime-successor"),r=validateReviewRecord(descriptor.reviewRecord,brainMaxChunks),m=r.manifest;
   if(!exact(descriptor,"directory,expected,proofSha256,reviewRecord,reviewSha256,approvalSha256")||m.ref!==descriptor.expected?.ref||m.combinedManifest!==descriptor.expected.combinedManifest||m.files!==descriptor.expected.files||m.bodyChunks!==descriptor.expected.bodyChunks)throw fail();
   sourceDir=descriptor.directory;proofSha=descriptor.proofSha256;pin={ref:m.ref,manifestDigest:m.combinedManifest,fileCount:m.files};const priorDescriptor={directory:sourceDir,expected:descriptor.expected,proofSha256:proofSha};prior=require("../tools/stage-public-project-brain").readApprovedPrior(priorDescriptor,descriptor.expected,{allowSame:true,brainReview:r,brainReviewSha256:descriptor.reviewSha256,brainMaxChunks});
  }
  if(env.AUTH_CENTER_ENABLED!=="true"||!descriptor&&env.DEMO_SECONDARY_SOURCE_REF!==pin.ref||!SHA.test(proofSha||"")||typeof sourceDir!=="string"||!path.isAbsolute(sourceDir))throw fail();guard();
  const dir=path.resolve(sourceDir);if(!dir.startsWith(root+path.sep)||path.dirname(dir)!==root)throw fail();privatePath(dir,{directory:true});
  const proofFile=path.join(dir,"source-proof.json"),proofBytes=readPrivate(proofFile,64*1024).bytes;
  if(hash(proofBytes)!==proofSha)throw fail();const proof=validateProof(JSON.parse(proofBytes),pin,brainMaxChunks);
  const dbFile=path.join(dir,proof.db.name),read=readPrivate(dbFile,128*1024*1024);
  if(read.bytes.length!==proof.db.bytes||hash(read.bytes)!==proof.db.sha256||["-wal","-shm","-journal"].some(s=>fs.existsSync(dbFile+s)))throw fail();
  db=new DatabaseSync(dbFile,{readOnly:true});
  db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF");
  const opened=privatePath(dbFile);if(opened.dev!==read.stat.dev||opened.ino!==read.stat.ino||opened.mtimeMs!==read.stat.mtimeMs)throw fail();
  if(db.prepare("PRAGMA integrity_check").get().integrity_check!=="ok"||db.prepare("PRAGMA foreign_key_check").get())throw fail();
  const cp=db.prepare("SELECT slug,ref,state FROM local_knowledge_checkpoint").all();
  const manifest=db.prepare("SELECT * FROM local_index_manifest").all();
  if(cp.length!==1||cp[0].slug!==BRAIN||cp[0].ref!==pin.ref||cp[0].state!=="ready"||manifest.length!==1||manifest[0].slug!==BRAIN||manifest[0].ref!==pin.ref||manifest[0].source_digest!==pin.manifestDigest||manifest[0].storage_digest!==proof.storageDigest||manifest[0].file_count!==pin.fileCount||manifest[0].wiki_format!==2||storageDigest(db,BRAIN)!==proof.storageDigest)throw fail();
  const materialize=createLocalIndexManifest(db).publishedMaterializer(BRAIN,pin.ref);if(!materialize)throw fail();
  const rows=db.prepare("SELECT path,title,content,teams FROM wiki_search ORDER BY path").all();
  if(rows.length!==pin.fileCount||rows.some(r=>!materialize(r)))throw fail();
  const pages=rows.map(r=>({path:r.path,content:r.content}));
  const embedding=embeddingFactory(env.EMBEDDING_INTERNAL_HTTP_URL||"",{strictArtifact:true});await embedding.health({signal});guard();
  if(embedding.artifactDigest!==proof.vectorProof.artifactDigest)throw fail();
  const vector=vectorFactory(env.CHROMA_INTERNAL_HTTP_URL||"",{embedding,namespace:proof.namespace,brainMaxChunks});
  const verified=await vector.verifySnapshot(BRAIN,pin.ref,pages,{signal,authorize:()=>!signal?.aborted&&authorize()===true&&resourceCurrent()&&(!prior||prior.current())});guard();
  if(!same(verified,proof.vectorProof))throw fail();
  // The staged DB already contains all runtime graph/manifest schema. It is
  // opened read-only; missing schema or attempted regeneration fails closed.
  const knowledge=createKnowledge(db,{atomicLocal:true,vectorAdapter:vector});
  const count=table=>db.prepare("SELECT count(*) n FROM "+table+" WHERE slug=?").get(BRAIN).n;
  const counts={indexedFiles:rows.length,graphNodes:count("demo_graph_nodes"),graphEdges:count("demo_graph_edges"),vectorCount:verified.count};
  if(counts.graphNodes!==pin.fileCount)throw fail();
  const historyFile=path.join(root,"project-brain-chat-"+pin.ref+".sqlite");
  if(openHistory){if(!fs.existsSync(historyFile)){const fd=fs.openSync(historyFile,"wx",0o600);fs.closeSync(fd);}privatePath(historyFile);historyDb=new DatabaseSync(historyFile);historyDb.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL");}
  const publication=Object.freeze({slug:BRAIN,ref:pin.ref,version:1,vectorProof:Object.freeze({...verified})});
  // Never trust a changed/replaced staged artifact while the current runtime
  // is serving it. No automatic rescan, replacement, deletion or fallback.
  const currentProof=()=>{try{const current=privatePath(dbFile),p=privatePath(proofFile);if(!resourceCurrent()&&Math.max(proof.vectorProof.count,descriptor?.reviewRecord?.manifest?.headerChunks??0)>DEFAULT_VECTOR_CHUNKS||prior&&!prior.current()||current.dev!==opened.dev||current.ino!==opened.ino||current.size!==opened.size||current.mtimeMs!==opened.mtimeMs||current.ctimeMs!==opened.ctimeMs||hash(readPrivate(proofFile,64*1024).bytes)!==proofSha||p.size!==proofBytes.length)return null;return publication;}catch{return null;}};
  const paths=Object.freeze(rows.map(row=>row.path));
  const indexedPaths=()=>{if(!currentProof())throw fail();return paths.slice();};
 const verifyCurrent=async({signal=null}={})=>{const before=currentProof();if(!before||signal?.aborted)throw fail();const actual=await vector.verifyProof(BRAIN,pin.ref,before.vectorProof,{signal});const after=currentProof();if(!after||signal?.aborted||!same(actual,before.vectorProof)||JSON.stringify(after)!==JSON.stringify(before))throw fail();return {...counts};};
  let statusPending=null;async function currentCounts(){if(!currentProof())throw fail();if(!statusPending)statusPending=verifyCurrent({signal:AbortSignal.timeout(3000)}).catch(()=>({...counts,vectorCount:null})).finally(()=>statusPending=null);const c=await statusPending;if(!currentProof())throw fail();return c;}
  return {slug:BRAIN,origin:ORIGIN,ref:pin.ref,brainMaxChunks,...(descriptor?{descriptor}:{}),knowledge,historyDb,currentProof,counts,currentCounts,indexedPaths,verifyCurrent,close(){historyDb?.close();db.close();}};
 }catch{try{historyDb?.close();}catch{}try{db?.close();}catch{}return null;}
}
async function loadBrainDescriptor(options){const r=await loadSecondaryRuntime(options);if(!r)throw fail();return r;}
module.exports={loadSecondaryRuntime,loadBrainDescriptor,PIN,validateProof};
