"use strict";
// Private operator staging only: never writes the active deployment, never
// fetches Git or calls an LLM. Only the reviewed immutable public snapshot.
const fs=require("node:fs"),path=require("node:path"),{createHash,randomBytes}=require("node:crypto"),{DatabaseSync}=require("node:sqlite");
const {loadApprovedGitSource}=require("../shared/approved-git-source"),{loadReviewedRuntimePolicy}=require("../shared/reviewed-public-runtime");
const {sourceManifest,storageDigest,createLocalIndexManifest}=require("../shared/local-index-manifest"),{createKnowledge}=require("../runtime/knowledge"),{splitEmbeddingChunks,DEFAULT_VECTOR_CHUNKS,semanticChunkLimit}=require("../runtime/semantic");
const {createLocalVector,validateLocalVector}=require("../standalone/vector-runtime"),{proofValid}=require("../standalone/source-vector-proof");
const FABRIC="ai-agent-fabric",FABRIC_ORIGIN="https://github.com/ale4ko69/ai-agent-fabric.git",SLUG="project-brain",REF="e6c3011ee4e6b769d3a705350a99e98cc509b88f",ORIGIN="https://github.com/ale4ko69/project-brain.git",DB="knowledge.sqlite",PROOF="source-proof.json";
const hash=data=>createHash("sha256").update(data).digest("hex");
function sync(file){const fd=fs.openSync(file,"r");try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function privateDestination(dir){
 if(process.platform!=="linux"||typeof dir!=="string"||!path.isAbsolute(dir)||path.resolve(dir)!==dir||dir==="/")throw Error("Explicit new private absolute staging directory required");
 const parent=path.dirname(dir),stat=fs.lstatSync(parent);
 if(fs.realpathSync(parent)!==parent||!stat.isDirectory()||stat.uid!==process.getuid()||(stat.mode&0o077)!==0)throw Error("Staging parent must be owner-only, canonical directory");
 fs.mkdirSync(dir,{mode:0o700});return dir;
}
const SHA=/^[a-f0-9]{64}$/,GIT_REF=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/,MAX_DB=128*1024*1024,exact=(v,fields)=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).sort().join(",")===fields,same=(a,b)=>a&&b&&Object.keys(a).sort().join(",")===Object.keys(b).sort().join(",")&&Object.keys(a).every(k=>a[k]===b[k]);
const sourceTables=new Set(["wiki_search","wiki_search_config","wiki_search_content","wiki_search_data","wiki_search_docsize","wiki_search_idx","wiki_page_hashes","demo_graph_nodes","demo_graph_edges","demo_graph_search","demo_graph_search_config","demo_graph_search_content","demo_graph_search_data","demo_graph_search_docsize","demo_graph_search_idx","demo_graph_search_state","demo_graph_search_edges","local_graph_symbol_relations","local_graph_symbol_relation_stats","local_graph_ts_relation_stats","local_graph_js_ast_stats","local_graph_parse_cache","local_graph_parse_stats","local_index_files","local_index_manifest","local_knowledge_checkpoint","local_knowledge_builds"]);
function approvedExpected(expected,brainMaxChunks=DEFAULT_VECTOR_CHUNKS){return expected&&typeof expected.slug==="string"&&GIT_REF.test(expected.ref??"")&&SHA.test(expected.combinedManifest??"")&&Number.isSafeInteger(expected.files)&&expected.files>=1&&expected.files<=1000&&Number.isSafeInteger(expected.bodyChunks)&&expected.bodyChunks>=1&&expected.bodyChunks<=semanticChunkLimit(expected.slug,brainMaxChunks);}
function readPrivate(file,max){const before=fs.lstatSync(file);if(!before.isFile()||before.isSymbolicLink()||before.uid!==process.getuid()||before.nlink!==1||before.mode&0o077||before.size<1||before.size>max||fs.realpathSync(file)!==file)throw Error("Invalid private staged file");const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));try{const info=fs.fstatSync(fd);if(info.dev!==before.dev||info.ino!==before.ino||info.size!==before.size)throw Error("Staged file changed");const bytes=fs.readFileSync(fd),after=fs.fstatSync(fd);if(bytes.length!==before.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs||after.size!==before.size)throw Error("Staged file changed");return {bytes,stat:before};}finally{fs.closeSync(fd);}}
function currentStat(file,stat){try{const s=fs.lstatSync(file);return !s.isSymbolicLink()&&s.isFile()&&s.dev===stat.dev&&s.ino===stat.ino&&s.size===stat.size&&s.mtimeMs===stat.mtimeMs&&s.ctimeMs===stat.ctimeMs&&s.uid===process.getuid()&&s.nlink===1&&(s.mode&0o077)===0;}catch{return false;}}
function pureKnowledgeSchema(db){
 const rows=d=>d.prepare("SELECT type,name,tbl_name,sql FROM sqlite_master ORDER BY type,name").all(),reference=new DatabaseSync(":memory:");
 try{
  createKnowledge(reference,{atomicLocal:true,vectorDisabled:true});
  reference.exec("CREATE TABLE IF NOT EXISTS local_knowledge_builds(slug TEXT PRIMARY KEY,ref TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('pending','ready','failed')),lease TEXT NOT NULL)");
  const actual=rows(db),expected=rows(reference);return actual.every(r=>r.type!=="table"||sourceTables.has(r.name))&&JSON.stringify(actual)===JSON.stringify(expected);
 }finally{reference.close();}
}
function readApprovedPrior(previous,expected,{allowSame=false,brainReview=null,brainReviewSha256=null,brainMaxChunks=DEFAULT_VECTOR_CHUNKS}={}){
 const source=expected?.slug,origin=source===FABRIC?FABRIC_ORIGIN:source===SLUG?ORIGIN:null;let review=null,reviewFile=null;
 if(source===SLUG){review=require("../shared/reviewed-runtime-successor").validateReviewRecord(brainReview,brainMaxChunks);const m=review.manifest,p=previous?.expected;if(m.ref===REF&&review.digest!==require("../shared/reviewed-runtime-successor").baseBrainReview().digest||m.ref!==REF&&!SHA.test(brainReviewSha256??"")||m.ref!==p?.ref||m.combinedManifest!==p.combinedManifest||m.files!==p.files||m.bodyChunks!==p.bodyChunks)throw Error("Prior reviewed Brain manifest mismatch");}
 if(!exact(previous,"directory,expected,proofSha256")||!approvedExpected(previous.expected,brainMaxChunks)||!origin||previous.expected.slug!==source||previous.expected.origin!==origin||expected.origin!==origin||source===FABRIC&&(brainReview!==null||brainReviewSha256!==null)||!allowSame&&previous.expected.ref===expected.ref||!SHA.test(previous.proofSha256)||typeof previous.directory!=="string"||!path.isAbsolute(previous.directory)||path.resolve(previous.directory)!==previous.directory)throw Error("Exact prior Fabric staged approval required");
 const dir=previous.directory,stat=fs.lstatSync(dir);if(!stat.isDirectory()||stat.isSymbolicLink()||stat.uid!==process.getuid()||(stat.mode&0o077)!==0||fs.realpathSync(dir)!==dir)throw Error("Invalid prior staged directory");
 const proofFile=path.join(dir,PROOF),dbFile=path.join(dir,DB),p=readPrivate(proofFile,65536),d=readPrivate(dbFile,MAX_DB),proof=JSON.parse(p.bytes);
 if(hash(p.bytes)!==previous.proofSha256||!exact(proof,"db,fileCount,manifestDigest,namespace,origin,ref,schemaVersion,source,storageDigest,vectorProof")||proof.schemaVersion!==1||proof.source!==source||proof.origin!==origin||proof.ref!==previous.expected.ref||proof.manifestDigest!==previous.expected.combinedManifest||proof.fileCount!==previous.expected.files||!SHA.test(proof.storageDigest??"")||!/^pb-local-[a-f0-9]{16}$/.test(proof.namespace??"")||!exact(proof.db,"bytes,name,sha256")||proof.db.name!==DB||proof.db.bytes!==d.bytes.length||proof.db.sha256!==hash(d.bytes)||!proofValid(proof.vectorProof,{slug:source,ref:proof.ref,mode:"semantic-bge",namespace:proof.namespace,brainMaxChunks})||proof.vectorProof.count!==previous.expected.bodyChunks||["-wal","-shm","-journal"].some(x=>fs.existsSync(dbFile+x)))throw Error("Prior staged Fabric proof mismatch");
 if(review&&review.manifest.ref!==REF){const file=path.join(dir,"runtime-review.json"),r=readPrivate(file,65536),stored=require("../shared/reviewed-runtime-successor").validateReviewRecord(JSON.parse(r.bytes),brainMaxChunks);if(stored.digest!==review.digest||hash(r.bytes)!==brainReviewSha256)throw Error("Prior reviewed Brain record mismatch");reviewFile={file,stat:r.stat};}
 const current=()=>!reviewFile||currentStat(reviewFile.file,reviewFile.stat);const originalCurrent=()=>current()&&currentStat(proofFile,p.stat)&&currentStat(dbFile,d.stat)&&!["-wal","-shm","-journal"].some(x=>fs.existsSync(dbFile+x));
 if(!originalCurrent())throw Error("Prior staged source changed");
 const db=new DatabaseSync(dbFile,{readOnly:true});try{db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF");
  if(!pureKnowledgeSchema(db)||db.prepare("PRAGMA integrity_check").get().integrity_check!=="ok"||db.prepare("PRAGMA foreign_key_check").get()||!originalCurrent())throw Error("Prior pure knowledge DB required");
  const m=db.prepare("SELECT * FROM local_index_manifest").all(),cp=db.prepare("SELECT * FROM local_knowledge_checkpoint").all(),build=db.prepare("SELECT * FROM local_knowledge_builds").all(),materialize=createLocalIndexManifest(db).publishedMaterializer(source,proof.ref);
  if(m.length!==1||m[0].slug!==source||m[0].ref!==proof.ref||m[0].source_digest!==proof.manifestDigest||m[0].storage_digest!==proof.storageDigest||m[0].file_count!==proof.fileCount||m[0].wiki_format!==2||cp.length!==1||cp[0].slug!==source||cp[0].ref!==proof.ref||cp[0].state!=="ready"||build.length!==1||build[0].slug!==source||build[0].ref!==proof.ref||build[0].state!=="ready"||!materialize||storageDigest(db,source)!==proof.storageDigest)throw Error("Prior staged knowledge proof mismatch");
  const rows=db.prepare("SELECT path,title,category,content,teams FROM wiki_search ORDER BY path").all(),entries=db.prepare("SELECT path,blob_hash AS blobHash FROM local_index_files WHERE slug=? ORDER BY path").all(source);
  if(rows.length!==proof.fileCount||entries.length!==rows.length||rows.some((r,i)=>!materialize(r)||r.path!==entries[i].path))throw Error("Prior staged source rows mismatch");
  const files=rows.map((r,i)=>({relativePath:r.path.slice(source.length+1),content:r.content,hash:entries[i].blobHash}));
  if(sourceManifest(source,files).digest!==proof.manifestDigest||!originalCurrent())throw Error("Prior staged source manifest changed");
  if(review&&review.manifest.allow.some(e=>files.find(f=>f.relativePath===e.path)?.hash!==e.sha256))throw Error("Prior reviewed Brain source coverage mismatch");
  return {bytes:d.bytes,proof,current:originalCurrent,files};
 }finally{db.close();}
}
function readFabricPrior(previous,expected,options={}){if(expected?.slug!==FABRIC)throw Error("Exact prior Fabric staged approval required");return readApprovedPrior(previous,expected,options);}
async function stageSnapshot({snapshot,origin,expected,outputDir,vector,request=fetch,embeddingRequest=fetch,previous=null,previousReview=null,previousReviewSha256=null,reviewRecord=null,brainMaxChunks=DEFAULT_VECTOR_CHUNKS,authorize=()=>true,finalAuthorize=authorize,signal=null}){
 const guard=()=>{if(signal?.aborted||authorize()!==true)throw Error("Staging approval changed");};
 guard();if(!approvedExpected(expected,brainMaxChunks)||typeof authorize!=="function"||typeof finalAuthorize!=="function")throw Error("Explicit approved staging manifest required");
 const {slug,ref,files}=snapshot,manifest=sourceManifest(slug,files),chunks=files.reduce((n,f)=>n+splitEmbeddingChunks(f.content).length,0);
 if(slug!==expected.slug||ref!==expected.ref||origin!==expected.origin||manifest.digest!==expected.combinedManifest||files.length!==expected.files||chunks!==expected.bodyChunks||chunks<1||chunks>semanticChunkLimit(slug,brainMaxChunks))throw Error("Approved staging source manifest mismatch");
 vector=validateLocalVector(vector,"");if(vector.mode!=="semantic-bge")throw Error("Explicit strict semantic staging required");
 const prior=previous===null?null:readApprovedPrior(previous,expected,{brainReview:previousReview,brainReviewSha256:previousReviewSha256,brainMaxChunks});
 if( reviewRecord!==null){const checked=require("../shared/reviewed-runtime-successor").validateReviewRecord(reviewRecord,brainMaxChunks);if(slug!==SLUG||checked.manifest.ref!==ref||checked.manifest.combinedManifest!==manifest.digest||checked.manifest.files!==files.length||checked.manifest.bodyChunks!==chunks||previousReview&&checked.manifest.parentReviewDigest!==previousReview.digest)throw Error("Staged reviewed Brain record mismatch");reviewRecord=checked;}else if(prior&&slug===SLUG)throw Error("Reviewed Brain successor record required");
 const alive=()=>{guard();if(prior&&!prior.current())throw Error("Prior staged publication changed");return true;};alive();
 const dir=privateDestination(outputDir),dbFile=path.join(dir,DB),proofFile=path.join(dir,PROOF),namespace=prior?.proof.namespace??"pb-local-"+randomBytes(8).toString("hex");
 // Reserve a private NEW destination; only a fully verified source-only DB
 // may seed an ordinary Fabric increment. Never copy the operational DB.
 if(prior)fs.writeFileSync(dbFile,prior.bytes,{flag:"wx",mode:0o600});else{const fd=fs.openSync(dbFile,"wx",0o600);fs.closeSync(fd);}
 const db=new DatabaseSync(dbFile);let vectorProof,storedDigest,indexChanges=null;
 try{
  db.exec("PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL");
  alive();const {adapter}=await createLocalVector({vector,namespace,request,embeddingRequest,signal,brainMaxChunks});alive();
  const knowledge=createKnowledge(db,{vectorAdapter:adapter,atomicLocal:true,...(prior?{repinTransaction:{
   verifyPrior:async({slug,ref,pages})=>{alive();if(slug!==snapshot.slug||ref!==prior.proof.ref)throw Error("Prior source mismatch");const p=await adapter.verifySnapshot(slug,ref,pages,{signal,authorize:alive});if(!same(p,prior.proof.vectorProof))throw Error("Prior vector proof changed");alive();return p;},
   verifyStaged:async({slug,ref:stagedRef,pages})=>{alive();if(slug!==snapshot.slug||stagedRef!==ref)throw Error("Staged source mismatch");vectorProof=await adapter.verifySnapshot(slug,stagedRef,pages,{signal,authorize:alive});await adapter.verifyProof(slug,prior.proof.ref,prior.proof.vectorProof,{signal,authorize:alive});alive();},
   bindLease:({slug,ref:stagedRef})=>{alive();if(slug!==snapshot.slug||stagedRef!==ref)throw Error("Build scope mismatch");},
   publish:({slug,ref:stagedRef,manifest:next,previous:old})=>{alive();if(slug!==snapshot.slug||stagedRef!==ref||old?.ref!==prior.proof.ref||next.digest!==manifest.digest||!vectorProof)throw Error("Staged publication proof mismatch");}
  }}:{})});
  const indexed=await knowledge.index(slug,files,ref,{signal,authorize:alive});alive();
  if(indexed?.state!=="ready"||indexed.ref!==ref)throw Error("Staged source not ready");
  if(prior){const p=await adapter.verifyProof(slug,ref,vectorProof,{signal,authorize:alive});if(!same(p,vectorProof))throw Error("New vector proof changed");await adapter.verifyProof(slug,prior.proof.ref,prior.proof.vectorProof,{signal,authorize:alive});}
  else vectorProof=await adapter.verifySnapshot(slug,ref,files.map(f=>({path:slug+"/"+f.relativePath,content:f.content})),{signal,authorize:alive});
  alive();if(!proofValid(vectorProof,{slug,ref,mode:vector.mode,namespace,brainMaxChunks})||vectorProof.count!==chunks)throw Error("Staged vector proof mismatch");
  const detail=await adapter.describe(slug,ref,{signal});alive();if(detail?.status!=="ready"||detail.count!==chunks||!Number.isSafeInteger(detail.indexChanges?.embedded)||!Number.isSafeInteger(detail.indexChanges?.reused)||detail.indexChanges.embedded<0||detail.indexChanges.reused<0||detail.indexChanges.embedded+detail.indexChanges.reused!==chunks)throw Error("Staged vector delta unavailable");indexChanges=detail.indexChanges;
  const row=db.prepare("SELECT * FROM local_index_manifest WHERE slug=?").get(slug);
  storedDigest=storageDigest(db,slug);
  if(!row||row.ref!==ref||row.source_digest!==manifest.digest||row.file_count!==files.length||row.storage_digest!==storedDigest||row.wiki_format!==2||
    db.prepare("SELECT count(*) n FROM local_knowledge_checkpoint").get().n!==1||
    db.prepare("SELECT count(*) n FROM wiki_search").get().n!==files.length||
    db.prepare("PRAGMA integrity_check").get().integrity_check!=="ok")throw Error("Staged SQLite proof mismatch");
 }finally{db.close();}
 alive();sync(dbFile);
 const stat=fs.lstatSync(dbFile);
 if(!stat.isFile()||stat.nlink!==1||stat.size<1||stat.size>MAX_DB||stat.mode&0o077)throw Error("Invalid staged DB");
 const proof={schemaVersion:1,source:slug,ref,origin,manifestDigest:manifest.digest,storageDigest:storedDigest,fileCount:files.length,namespace,vectorProof,db:{name:DB,bytes:stat.size,sha256:hash(fs.readFileSync(dbFile))}};
 const raw=Buffer.from(JSON.stringify(proof,null,2)+"\n");let reviewSha256=null;if(reviewRecord){const reviewedRaw=Buffer.from(JSON.stringify(reviewRecord,null,2)+"\n"),reviewFile=path.join(dir,"runtime-review.json");fs.writeFileSync(reviewFile,reviewedRaw,{flag:"wx",mode:0o600});sync(reviewFile);reviewSha256=hash(reviewedRaw);alive();}
 // Atomic candidate readiness marker only. Never mutate live activation.
 const tmp=path.join(dir,".source-proof.pending");fs.writeFileSync(tmp,raw,{flag:"wx",mode:0o600});sync(tmp);alive();if(finalAuthorize()!==true)throw Error("Final staging authority changed");alive();fs.renameSync(tmp,proofFile);sync(dir);sync(path.dirname(dir));
 return {proof,proofSha256:hash(raw),indexChanges,...(reviewSha256?{reviewSha256}:{})};
}
async function stageFixedCandidate({expected,checkoutDir,outputDir,vector,authorize,signal,request,embeddingRequest}){
 if(typeof authorize!=="function"||authorize()!==true||signal?.aborted||!approvedExpected(expected)||![[FABRIC,FABRIC_ORIGIN],[SLUG,ORIGIN]].some(([slug,origin])=>expected.slug===slug&&expected.origin===origin)||typeof checkoutDir!=="string"||!path.isAbsolute(checkoutDir)||fs.realpathSync(checkoutDir)!==checkoutDir||path.resolve(checkoutDir)!==checkoutDir)throw Error("Explicit approved fixed-pin candidate required");
 const reviewedRuntime=expected.slug===SLUG;if(reviewedRuntime){const {manifest}=loadReviewedRuntimePolicy({slug:expected.slug,expectedOrigin:expected.origin,ref:expected.ref});if(expected.combinedManifest!==manifest.combinedManifest||expected.files!==manifest.files||expected.bodyChunks!==manifest.bodyChunks)throw Error("Exact reviewed Brain manifest required");}
 const snapshot=await loadApprovedGitSource({approvedSource:true,slug:expected.slug,sourceRoot:checkoutDir,checkoutDir,ref:expected.ref,expectedOrigin:expected.origin},{reviewedRuntime,allowed:()=>!signal?.aborted&&authorize()===true});
 return stageSnapshot({snapshot,origin:expected.origin,expected,outputDir,vector,authorize,signal,request,embeddingRequest});
}
// Explicit managed-origin candidate only, not a runtime tracking switch.
// The approved target manifest must be supplied independently of observation.
// Current fixed-pin deployments never call this function.
const FABRIC_STAGE_ID="ce762f36-7c48-474d-a15e-cac2aa01ec02";
function reuseFabricBlobs(files,ref){
 const byOid=new Map();for(const file of files){const plain=Buffer.from(file.content,"utf8"),raw=[plain,Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),plain])].find(v=>hash(v)===file.hash);if(!raw)continue;const oid=createHash(ref.length===40?"sha1":"sha256").update("blob "+raw.length+"\0").update(raw).digest("hex");byOid.set(oid+":"+raw.length,{content:file.content,hash:file.hash});}
 return ({oid,size})=>byOid.get(oid+":"+size)??null;
}
async function stageObservedFabricCandidate({policy,previous,expected,checkoutDir,outputDir,vector,originSync,authorize,signal,request,embeddingRequest}){
 if(!exact(policy,"branch,mode,origin,sourceId")||policy.mode!=="explicit-tracked-candidate"||policy.sourceId!==FABRIC_STAGE_ID||policy.origin!==FABRIC_ORIGIN||typeof policy.branch!=="string"||!approvedExpected(expected)||expected.slug!==FABRIC||expected.origin!==FABRIC_ORIGIN||typeof originSync?.observe!=="function"||typeof originSync?.exact!=="function"||typeof originSync?.fence!=="function"||originSync.refName!=="refs/project-brain/observed"||typeof authorize!=="function"||authorize()!==true||signal?.aborted||typeof checkoutDir!=="string"||!path.isAbsolute(checkoutDir)||fs.realpathSync(checkoutDir)!==checkoutDir)throw Error("Explicit approved Fabric candidate tracking required");
 const prior=readFabricPrior(previous,expected,{allowSame:true}),currentRef=prior.proof.ref,allowed=()=>!signal?.aborted&&authorize()===true&&prior.current();if(!allowed())throw Error("Fabric candidate authorization changed");
 const observed=await originSync.observe({sourceId:policy.sourceId,origin:policy.origin,branch:policy.branch,currentRef,signal,authorize:allowed});
 if(!allowed()||!GIT_REF.test(observed?.ref??""))throw Error("Fabric candidate observation changed");
 if(observed.ref===currentRef)return {state:"unchanged",ref:currentRef,blobReads:{read:0,reused:0}};
 if(observed.ref!==expected.ref)return {state:"approval-required",ref:observed.ref};
 const observation={sourceId:policy.sourceId,ref:observed.ref,directory:observed.directory},exactObserved=()=>allowed()&&originSync.exact(observation)===true;
 if(!exactObserved())throw Error("Observed Fabric candidate pin unavailable");const fenced=originSync.fence(observation),stageAllowed=()=>allowed()&&fenced();
 const snapshot=await loadApprovedGitSource({approvedSource:true,slug:FABRIC,sourceRoot:checkoutDir,checkoutDir,ref:observed.ref,expectedOrigin:FABRIC_ORIGIN},{allowed:stageAllowed,reuseVerified:reuseFabricBlobs(prior.files,observed.ref),objectStore:{directory:observed.directory,refName:originSync.refName}});
 if(!stageAllowed()||!exactObserved()||!snapshot.blobReads)throw Error("Fabric candidate approval changed");
 const stage=await stageSnapshot({snapshot,origin:FABRIC_ORIGIN,expected,outputDir,vector,previous,authorize:stageAllowed,finalAuthorize:exactObserved,signal,request,embeddingRequest});
 return {state:"staged",ref:observed.ref,blobReads:snapshot.blobReads,...stage};
}
// Only the operator-approved hosted Fabric main policy can derive an ordinary
// public candidate manifest automatically. Project Brain's reviewed runtime
// policy is intentionally excluded. No activation or mutable serving state.
async function stageTrackedFabricCandidate({policy,previous,checkoutDir,outputDir,vector,originSync,authorize,signal,request,embeddingRequest}){
 if(!exact(policy,"branch,mode,origin,sourceId")||policy.mode!=="approved-ordinary-tracking"||policy.sourceId!==FABRIC_STAGE_ID||policy.origin!==FABRIC_ORIGIN||policy.branch!=="main"||!approvedExpected(previous?.expected)||previous.expected.slug!==FABRIC||previous.expected.origin!==FABRIC_ORIGIN||typeof originSync?.observe!=="function"||typeof originSync?.exact!=="function"||typeof originSync?.fence!=="function"||originSync.refName!=="refs/project-brain/observed"||typeof authorize!=="function"||authorize()!==true||signal?.aborted||typeof checkoutDir!=="string"||!path.isAbsolute(checkoutDir)||fs.realpathSync(checkoutDir)!==checkoutDir)throw Error("Explicit ordinary Fabric tracking approval required");
 const prior=readFabricPrior(previous,previous.expected,{allowSame:true}),currentRef=prior.proof.ref,allowed=()=>!signal?.aborted&&authorize()===true&&prior.current();
 const observed=await originSync.observe({sourceId:policy.sourceId,origin:policy.origin,branch:policy.branch,currentRef,signal,authorize:allowed});
 if(!allowed()||!GIT_REF.test(observed?.ref??""))throw Error("Fabric tracking observation changed");
 if(observed.ref===currentRef)return {state:"unchanged",ref:currentRef,blobReads:{read:0,reused:0},filesChanged:0,indexChanges:{embedded:0,reused:0}};
 const observation={sourceId:policy.sourceId,ref:observed.ref,directory:observed.directory},exactObserved=()=>allowed()&&originSync.exact(observation)===true;if(!exactObserved())throw Error("Tracked Fabric candidate unavailable");const fenced=originSync.fence(observation),stageAllowed=()=>allowed()&&fenced();
 const snapshot=await loadApprovedGitSource({approvedSource:true,slug:FABRIC,sourceRoot:checkoutDir,checkoutDir,ref:observed.ref,expectedOrigin:FABRIC_ORIGIN},{allowed:stageAllowed,reuseVerified:reuseFabricBlobs(prior.files,observed.ref),objectStore:{directory:observed.directory,refName:originSync.refName}});
 if(!stageAllowed()||!exactObserved()||!snapshot.blobReads)throw Error("Tracked Fabric candidate approval changed");
 const manifest=sourceManifest(FABRIC,snapshot.files),expected={slug:FABRIC,origin:FABRIC_ORIGIN,ref:observed.ref,combinedManifest:manifest.digest,files:snapshot.files.length,bodyChunks:snapshot.files.reduce((n,f)=>n+splitEmbeddingChunks(f.content).length,0)};
 if(!approvedExpected(expected))throw Error("Tracked Fabric manifest outside approved limits");
 const old=new Map(prior.files.map(f=>[f.relativePath,f.hash])),fresh=new Map(snapshot.files.map(f=>[f.relativePath,f.hash])),filesChanged=[...new Set([...old.keys(),...fresh.keys()])].filter(p=>old.get(p)!==fresh.get(p)).length;
 const staged=await stageSnapshot({snapshot,origin:FABRIC_ORIGIN,expected,outputDir,vector,previous,authorize:stageAllowed,finalAuthorize:exactObserved,signal,request,embeddingRequest});return {state:"staged",ref:observed.ref,expected,blobReads:snapshot.blobReads,filesChanged,...staged};
}
async function stageTrackedBrainCandidate({policy,previous,previousReview,previousReviewSha256=null,approval=null,brainMaxChunks=DEFAULT_VECTOR_CHUNKS,checkoutDir,outputDir,vector,originSync,authorize,signal,request,embeddingRequest}){
 const REVIEW=require("../shared/reviewed-runtime-successor"),sourceId="05578896-af0d-4bbb-ac88-2142ab0dbe48";
 if(!exact(policy,"branch,mode,origin,sourceId")||policy.mode!=="approved-reviewed-tracking"||policy.sourceId!==sourceId||policy.origin!==ORIGIN||policy.branch!=="main"||!approvedExpected(previous?.expected,brainMaxChunks)||previous.expected.slug!==SLUG||previous.expected.origin!==ORIGIN||typeof originSync?.observe!=="function"||typeof originSync?.exact!=="function"||typeof originSync?.fence!=="function"||originSync.refName!=="refs/project-brain/observed"||typeof authorize!=="function"||authorize()!==true||signal?.aborted||typeof checkoutDir!=="string"||!path.isAbsolute(checkoutDir)||fs.realpathSync(checkoutDir)!==checkoutDir)throw Error("Explicit reviewed Brain tracking approval required");
 const reviewed=REVIEW.validateReviewRecord(previousReview,brainMaxChunks),prior=readApprovedPrior(previous,previous.expected,{allowSame:true,brainReview:reviewed,brainReviewSha256:previousReviewSha256,brainMaxChunks}),currentRef=prior.proof.ref,allowed=()=>!signal?.aborted&&authorize()===true&&prior.current()&&(!approval||approval.current()===true);
 const observed=await originSync.observe({sourceId,origin:ORIGIN,branch:"main",currentRef,signal,authorize:allowed});if(!allowed()||!GIT_REF.test(observed?.ref??""))throw Error("Brain tracking observation changed");
 if(observed.ref===currentRef)return {state:"unchanged",ref:currentRef,blobReads:{read:0,reused:0},filesChanged:0,indexChanges:{embedded:0,reused:0}};
 const observation={sourceId,ref:observed.ref,directory:observed.directory},exactObserved=()=>allowed()&&originSync.exact(observation)===true;if(!exactObserved())throw Error("Tracked Brain candidate unavailable");const fenced=originSync.fence(observation),stageAllowed=()=>allowed()&&fenced();
 const effectiveApproval=approval?.ref===observed.ref?approval:null;let snapshot;try{snapshot=await loadApprovedGitSource({approvedSource:true,slug:SLUG,sourceRoot:checkoutDir,checkoutDir,ref:observed.ref,expectedOrigin:ORIGIN},{reviewedTracking:REVIEW.createBrainReviewContext({previousReview:reviewed,ref:observed.ref,approval:effectiveApproval,brainMaxChunks}),allowed:stageAllowed,reuseVerified:reuseFabricBlobs(prior.files,observed.ref),objectStore:{directory:observed.directory,refName:originSync.refName}});}catch(e){if(e?.code==="REVIEWED_RUNTIME_REQUIRED"&&stageAllowed()&&exactObserved())return {state:"review-required",ref:observed.ref,review:e.review};if(e?.code==="BRAIN_VECTOR_CAP_REQUIRED"&&stageAllowed()&&exactObserved())return {state:"capacity-required",ref:observed.ref,capacity:e.capacity};throw e;}
 if(!stageAllowed()||!exactObserved()||!snapshot.reviewRecord||!snapshot.blobReads)throw Error("Tracked Brain review changed");
 const m=snapshot.reviewRecord.manifest,expected={slug:SLUG,origin:ORIGIN,ref:observed.ref,combinedManifest:m.combinedManifest,files:m.files,bodyChunks:m.bodyChunks};
 const old=new Map(prior.files.map(f=>[f.relativePath,f.hash])),fresh=new Map(snapshot.files.map(f=>[f.relativePath,f.hash])),filesChanged=[...new Set([...old.keys(),...fresh.keys()])].filter(p=>old.get(p)!==fresh.get(p)).length;
 const staged=await stageSnapshot({snapshot,origin:ORIGIN,expected,outputDir,vector,previous,previousReview:reviewed,previousReviewSha256,reviewRecord:snapshot.reviewRecord,brainMaxChunks,authorize:stageAllowed,finalAuthorize:exactObserved,signal,request,embeddingRequest});return {state:"staged",ref:observed.ref,expected,reviewRecord:snapshot.reviewRecord,approvalSha256:effectiveApproval?.approvalSha256??null,blobReads:snapshot.blobReads,filesChanged,...staged};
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
module.exports={stagePublicProjectBrain,stageSnapshot,stageFixedCandidate,stageObservedFabricCandidate,stageTrackedFabricCandidate,stageTrackedBrainCandidate,readFabricPrior,readApprovedPrior};
