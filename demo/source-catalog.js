"use strict";
const {createDemoHistory}=require("../runtime/history"),{canonicalSourcePath}=require("../shared/source-access-policy");
const FABRIC="ai-agent-fabric",BRAIN="project-brain",ORIGIN="https://github.com/ale4ko69/project-brain.git",REF=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const selectedRoute=url=>url==="/search"||url==="/source/read"||url.startsWith("/auth/chats/");
const selection=req=>{
 const source=req.headers["x-project-brain-source"],ref=req.headers["x-project-brain-ref"];
 if(source===undefined&&ref===undefined)return null;
 return [FABRIC,BRAIN].includes(source)&&typeof ref==="string"&&REF.test(ref)?{source,ref}:false;
};
function gate(){let busy=false;return Object.freeze({tryAcquire(){if(busy)return null;busy=true;let released=false;return ()=>{if(!released){released=true;busy=false;}};}});}
function createHostedCatalog({knowledge,history,sourcePolicy,secondary=null,sourceCounts=null}={}){
 if(!secondary)return null;
 if(!history||typeof sourcePolicy?.proof!=="function"||typeof sourcePolicy.admitted!=="function"||secondary.slug!==BRAIN||secondary.origin!==ORIGIN||!REF.test(secondary.ref||"")||!secondary.historyDb||typeof secondary.currentProof!=="function"||typeof secondary.knowledge?.search!=="function"||typeof secondary.knowledge?.readIndexedFile!=="function")throw Error("Explicit approved second public source required");
 const secondaryRef=secondary.ref,historyDb=secondary.historyDb,expected=secondary.currentProof();
 if(expected?.slug!==BRAIN||expected.ref!==secondaryRef||!Number.isSafeInteger(expected.version)||expected.version<1||!expected.vectorProof)throw Error("Verified secondary index publication required");
 const expectedProof=JSON.stringify(expected.vectorProof),expectedVersion=expected.version;
 const has=name=>Boolean(historyDb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
 if(has("local_history_scope")||has("demo_history_source_scope")&&historyDb.prepare("SELECT source_slug FROM demo_history_source_scope").get()?.source_slug!==BRAIN)throw Error("Separate secondary history database required");
 if(has("hosted_secondary_history_ref")){if(historyDb.prepare("SELECT ref FROM hosted_secondary_history_ref WHERE singleton=1").get()?.ref!==secondaryRef)throw Error("Secondary history revision mismatch");}
 else{if(has("demo_chats"))throw Error("Explicit new revision-bound secondary history required");historyDb.exec("CREATE TABLE hosted_secondary_history_ref(singleton INTEGER PRIMARY KEY CHECK(singleton=1),ref TEXT NOT NULL)");historyDb.prepare("INSERT INTO hosted_secondary_history_ref VALUES(1,?)").run(secondaryRef);}
 const brainHistory=createDemoHistory(historyDb,{sourceSlug:BRAIN,relationRef:secondaryRef});
 // Trusted, server-side proof callback is supplied only by future independently
 // staged public index activation. It cannot be supplied by HTTP or a guest.
 function brainProof(identity){
  try{if(!sourcePolicy.admitted(identity))return null;const cp=secondary.knowledge.checkpoint.get(BRAIN),proof=secondary.currentProof();
   if(cp?.state!=="ready"||cp.ref!==secondaryRef||proof?.slug!==BRAIN||proof.ref!==secondaryRef||proof.version!==expectedVersion||JSON.stringify(proof.vectorProof)!==expectedProof)return null;
   return proof;
  }catch{return null;}
 }
 function proof(identity,slug,ref){
  if(slug===FABRIC){const cp=knowledge.checkpoint?.get(FABRIC),v=sourcePolicy.proof(identity,FABRIC);return cp?.state==="ready"&&cp.ref===ref&&v!=null?v:null;}
  if(slug===BRAIN&&ref===secondaryRef)return brainProof(identity)?.version??null;
  return null;
 }
 function guarded(req,identity,slug){const pick=selection(req);if(!pick)return pick===null&&slug===FABRIC;if(pick.source!==slug)return false;return proof(identity,slug,pick.ref)!==null;}
 // The scoped adapter captures a single immutable secondary revision.
 // Every citation/page is independently checked before release.
 function checkedProof(){const cp=secondary.knowledge.checkpoint.get(BRAIN),p=secondary.currentProof();if(cp?.state!=="ready"||cp.ref!==secondaryRef||p?.slug!==BRAIN||p.ref!==secondaryRef||p.version!==expectedVersion||JSON.stringify(p.vectorProof)!==expectedProof)throw Error("Secondary source unavailable");return p;}
 const permitted=p=>typeof p==="string"&&canonicalSourcePath(p)===BRAIN;
 const scopedKnowledge=Object.freeze({checkpoint:secondary.knowledge.checkpoint,async search(slug,question,opts={}){
  if(slug!==BRAIN)throw Error("Wrong source");const before=checkedProof(),r=await secondary.knowledge.search(BRAIN,question,{...opts,vectorProof:before.vectorProof});
  const after=checkedProof();if(before.version!==after.version||JSON.stringify(before.vectorProof)!==JSON.stringify(after.vectorProof)||r.status!=="retrieval-only"||r.retrievalStatus?.vector!=="ready"||!Array.isArray(r.citations)||r.citations.some(c=>!permitted(c.path)||c.ref!==secondaryRef)||!Array.isArray(r.graph)||r.graph.some(e=>!permitted(e.source)||!permitted(e.target))||Object.values(r.retrievalSources||{}).some(list=>!Array.isArray(list)||list.some(p=>!permitted(p)))||r.graphContext?.symbols?.some(e=>!permitted(e.path))||r.graphContext?.relations?.some(e=>!permitted(e.source)||!permitted(e.target))||r.symbolRelations?.some(e=>!permitted(e.source)||!permitted(e.target)||e.ref!==secondaryRef))throw Error("Secondary evidence unavailable");
  return r;
 },readIndexedFile(slug,path,ref){if(slug!==BRAIN||ref!==secondaryRef||!permitted(path))throw Error("Wrong source");const before=checkedProof(),r=secondary.knowledge.readIndexedFile(BRAIN,path,ref);const after=checkedProof();if(before.version!==after.version||r.path!==path||r.ref!==ref)throw Error("Source changed");return r;}});
 const brainPolicy=Object.freeze({...sourcePolicy,proof:(identity,slug)=>slug===BRAIN?proof(identity,BRAIN,secondaryRef):null});
 async function available(identity){
  const out=[];
  for(const [slug,label,ref] of [[FABRIC,"AI Agent Fabric",knowledge.checkpoint?.get(FABRIC)?.ref],[BRAIN,"Project Brain",secondaryRef]]){
   const before=REF.test(ref||"")?proof(identity,slug,ref):null;if(before===null)continue;
   let counts=null;try{const c=await sourceCounts?.(slug,ref);if(c&&["indexedFiles","graphNodes","graphEdges","vectorCount"].every(k=>c[k]===null||Number.isSafeInteger(c[k])&&c[k]>=0))counts=Object.fromEntries(["indexedFiles","graphNodes","graphEdges","vectorCount"].map(k=>[k,c[k]]));}catch{}
   if(proof(identity,slug,ref)===before)out.push({slug,label,ref,counts});
  }
  return out;
 }
 return Object.freeze({guarded,selection,selectedRoute,brainHistory,brainPolicy,scopedKnowledge,secondaryRef,available,proofVersion:proof,permitted:(identity,slug,ref)=>proof(identity,slug,ref)!==null,gate:gate()});
}
module.exports={createHostedCatalog,selection,selectedRoute,FABRIC,BRAIN,ORIGIN};
