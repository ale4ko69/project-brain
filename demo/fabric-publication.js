"use strict";
// Operator-approved, immutable primary knowledge. The legacy operational
// SQLite (admission, policy, provider, quota, profiles, journals) is never
// copied or opened here. Default startup remains the existing legacy pin.
const fs=require("node:fs"),path=require("node:path"),{createHash}=require("node:crypto"),{DatabaseSync}=require("node:sqlite");
const {readFabricPrior}=require("../tools/stage-public-project-brain"),{createLocalVector,validateLocalVector}=require("../standalone/vector-runtime"),{createKnowledge}=require("../runtime/knowledge");
const FABRIC="ai-agent-fabric",ORIGIN="https://github.com/ale4ko69/ai-agent-fabric.git",SHA=/^[a-f0-9]{64}$/,REF=/^[a-f0-9]{40}$/;
const exact=(v,fields)=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).sort().join(",")===fields,hash=v=>createHash("sha256").update(v).digest("hex"),same=(a,b)=>a&&b&&Object.keys(a).sort().join(",")===Object.keys(b).sort().join(",")&&Object.keys(a).every(k=>a[k]===b[k]),fail=()=>Error("Approved immutable Fabric publication unavailable");
function privateStat(p,dir=false){const s=fs.lstatSync(p);if(!(dir?s.isDirectory():s.isFile())||s.isSymbolicLink()||fs.realpathSync(p)!==p||s.uid!==process.getuid()||(s.mode&0o077)!==0||!dir&&s.nlink!==1)throw fail();return s;}
function sameStat(a,b){return ["dev","ino","size","mtimeMs","ctimeMs"].every(k=>a[k]===b[k]);}
function readPointer(root,sha){
 if(typeof root!=="string"||!path.isAbsolute(root)||path.resolve(root)!==root||!SHA.test(sha??""))throw fail();privateStat(root,true);
 const file=path.join(root,"fabric-active.json"),s=privateStat(file);if(s.size<1||s.size>4096)throw fail();
 const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));let bytes;try{if(!sameStat(s,fs.fstatSync(fd)))throw fail();bytes=fs.readFileSync(fd);if(!sameStat(s,fs.fstatSync(fd))||bytes.length!==s.size||hash(bytes)!==sha)throw fail();}finally{fs.closeSync(fd);}
 const p=JSON.parse(bytes),expected=p?.expected;
 if(!exact(p,"directory,expected,policyVersion,proofSha256,schemaVersion")||p.schemaVersion!==1||!Number.isSafeInteger(p.policyVersion)||p.policyVersion<1||!/^fabric-publication-[a-f0-9]{32}$/.test(p.directory??"")||!SHA.test(p.proofSha256??"")||!exact(expected,"bodyChunks,combinedManifest,files,origin,ref,slug")||expected.slug!==FABRIC||expected.origin!==ORIGIN||!REF.test(expected.ref??"")||!SHA.test(expected.combinedManifest??"")||!Number.isSafeInteger(expected.files)||expected.files<1||expected.files>1000||!Number.isSafeInteger(expected.bodyChunks)||expected.bodyChunks<1||expected.bodyChunks>2600)throw fail();
 return {pointer:p,descriptor:{directory:path.join(root,p.directory),expected,proofSha256:p.proofSha256}};
}
async function loadFabricPublication({env,root,sourcePolicy,request=fetch,embeddingRequest=fetch}={}){
 if(env?.DEMO_FABRIC_PUBLICATION_ENABLED!=="true")return null;
 const {pointer,descriptor}=readPointer(root,env.DEMO_FABRIC_PUBLICATION_POINTER_SHA256);
 if(env.SOURCE_PINNED_REF!==pointer.expected.ref)throw fail();
 return loadFabricDescriptor({env,root,sourcePolicy,descriptor,policyVersion:pointer.policyVersion,request,embeddingRequest});
}
async function loadFabricDescriptor({env,root,sourcePolicy,descriptor,policyVersion,request=fetch,embeddingRequest=fetch,signal=null,authorizeExternal=()=>true}={}){
 let db;
 try{
  if(env?.DEMO_FABRIC_PUBLICATION_ENABLED!=="true"||env.AUTH_CENTER_ENABLED!=="true"||env.VECTOR_MODE!=="bge"||typeof sourcePolicy?.record!=="function"||!Number.isSafeInteger(policyVersion)||policyVersion<1||!exact(descriptor,"directory,expected,proofSha256")||path.dirname(descriptor.directory)!==root||!/^fabric-publication-[a-f0-9]{32}$/.test(path.basename(descriptor.directory)))throw fail();
  privateStat(root,true);const expected=descriptor.expected;
  const authorized=()=>{const p=sourcePolicy.record(FABRIC);return !signal?.aborted&&authorizeExternal()===true&&p?.state==="active"&&p.version===policyVersion;};
  if(!authorized())throw fail();
  const prior=readFabricPrior(descriptor,expected,{allowSame:true}),file=path.join(descriptor.directory,"knowledge.sqlite");
  if(!prior.current())throw fail();
  db=new DatabaseSync(file,{readOnly:true});db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF");
  const rows=db.prepare("SELECT path,content FROM wiki_search ORDER BY path").all();
  if(!prior.current()||rows.length!==expected.files||!authorized())throw fail();
  const vector=validateLocalVector({mode:"semantic-bge",url:typeof env.CHROMA_INTERNAL_HTTP_URL==="string"?env.CHROMA_INTERNAL_HTTP_URL.replace(/\/?$/,"/"):null,embeddingUrl:typeof env.EMBEDDING_INTERNAL_HTTP_URL==="string"?env.EMBEDDING_INTERNAL_HTTP_URL.replace(/\/?$/,"/"):null},"");
  const {adapter}=await createLocalVector({vector,namespace:prior.proof.namespace,request,embeddingRequest,signal});
  const actual=await adapter.verifySnapshot(FABRIC,expected.ref,rows,{signal,authorize:()=>authorized()&&prior.current()});
  if(!same(actual,prior.proof.vectorProof)||!prior.current()||!authorized())throw fail();
  const base=createKnowledge(db,{atomicLocal:true,vectorAdapter:adapter});
  const publication=Object.freeze({slug:FABRIC,ref:expected.ref,version:policyVersion,vectorProof:Object.freeze({...actual})});
  const currentProof=()=>{try{return prior.current()?publication:null;}catch{return null;}};
  const counts=Object.freeze({indexedFiles:rows.length,graphNodes:db.prepare("SELECT count(*) n FROM demo_graph_nodes WHERE slug=?").get(FABRIC).n,graphEdges:db.prepare("SELECT count(*) n FROM demo_graph_edges WHERE slug=?").get(FABRIC).n,vectorCount:actual.count});
  if(counts.graphNodes!==rows.length)throw fail();
  const checked=(slug,ref=expected.ref)=>{if(slug!==FABRIC||ref!==expected.ref||!currentProof())throw fail();};
  const knowledge=Object.freeze({checkpoint:Object.freeze({get(slug){return slug===FABRIC&&currentProof()?base.checkpoint.get(FABRIC):null;}}),async search(slug,q,opts={}){
   checked(slug);const authorized=async()=>!!currentProof()&&(!opts.authorized||await opts.authorized());
   const r=await base.search(slug,q,{...opts,authorized,vectorProof:publication.vectorProof});checked(slug);
   if(r.status!=="retrieval-only"||r.retrievalStatus?.vector!=="ready"||!await authorized())throw fail();return r;
  },readIndexedFile(slug,p,ref){checked(slug,ref);const result=base.readIndexedFile(slug,p,ref);checked(slug,ref);return result;}});
  async function verifyCurrent({signal=null}={}){checked(FABRIC);const verified=await adapter.verifyProof(FABRIC,expected.ref,publication.vectorProof,{signal});checked(FABRIC);if(signal?.aborted||!same(verified,publication.vectorProof))throw fail();return {...counts};}
  // A published count is not current service availability. Verify only the
  // exact collection identity/metadata and count (four bounded read requests,
  // no embedding, row scan or writes); concurrent status reads share one check.
  let statusPending=null;
  async function currentCounts(){checked(FABRIC);if(!statusPending)statusPending=verifyCurrent({signal:AbortSignal.timeout(3000)}).catch(()=>({...counts,vectorCount:null})).finally(()=>{statusPending=null;});const value=await statusPending;checked(FABRIC);return value;}
  const readOnlyVector=Object.freeze({mode:adapter.mode,async describe(slug,ref){checked(slug,ref);const c=await currentCounts();return c.vectorCount===null?{status:"unavailable",count:null,ref:null,mode:null}:{status:"ready",count:c.vectorCount,ref,mode:adapter.mode};}});
  return Object.freeze({slug:FABRIC,ref:expected.ref,descriptor,knowledge,db,vector:readOnlyVector,counts,currentCounts,currentProof,indexedPaths(){checked(FABRIC);return rows.map(r=>r.path);},verifyCurrent,close(){db.close();}});
 }catch{try{db?.close();}catch{}throw fail();}
}
// Same-pin adoption preserves the existing history store as-is. Reject mixed
// or unproven grounded answers rather than silently relabeling old history.
function assertSamePinHistory(db,ref,indexedPaths=null){
 if(!REF.test(ref??"")||indexedPaths!==null&&!Array.isArray(indexedPaths))throw fail();
 const allowedPaths=indexedPaths===null?null:new Set(indexedPaths);
 if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='demo_chat_turns'").get())return;
 for(const row of db.prepare("SELECT result_json FROM demo_chat_turns").iterate()){
  const r=JSON.parse(row.result_json);
  if(!Array.isArray(r.citations)||r.citations.some(c=>!c||c.ref!==ref||typeof c.path!=="string"||require("../shared/source-access-policy").canonicalSourcePath(c.path)!==FABRIC||allowedPaths&&!allowedPaths.has(c.path))||r.status==="grounded-ai"&&!r.citations.length||!["grounded-ai","retrieval-only","no-evidence","imported-transcript"].includes(r.status))throw fail();
 }
}
module.exports={loadFabricPublication,loadFabricDescriptor,readPointer,assertSamePinHistory};
