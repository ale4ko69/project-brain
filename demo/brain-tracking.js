"use strict";
// Hosted Brain uses the same durable registry/worker queue protocol as
// Fabric, with an independently approved reviewed-runtime policy chain.
const fs=require("node:fs"),path=require("node:path"),{createHash}=require("node:crypto"),{baseBrainReview,validateReviewRecord,readBrainRuntimeApproval}=require("../shared/reviewed-runtime-successor"),{stageTrackedBrainCandidate}=require("../tools/stage-public-project-brain"),{createTrackingRegistry,createHostedTrackingQueue}=require("./fabric-tracking");
const {DEFAULT_VECTOR_CHUNKS,semanticChunkLimit}=require("../runtime/semantic");
const B="project-brain",ID="05578896-af0d-4bbb-ac88-2142ab0dbe48",ORIGIN="https://github.com/ale4ko69/project-brain.git",REF=/^[a-f0-9]{40}$/,SHA=/^[a-f0-9]{64}$/,fail=()=>Error("Hosted reviewed Brain tracking unavailable"),hash=b=>createHash("sha256").update(b).digest("hex"),eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b),exact=(o,k)=>o&&typeof o==="object"&&!Array.isArray(o)&&Object.keys(o).sort().join(",")===k;
function stat(file,dir=false){const s=fs.lstatSync(file);if(!(dir?s.isDirectory():s.isFile())||s.isSymbolicLink()||fs.realpathSync(file)!==file||s.uid!==process.getuid()||(s.mode&0o077)!==0||!dir&&s.nlink!==1)throw fail();return s;}
const same=(a,b)=>["dev","ino","mode","uid","nlink","size","mtimeMs","ctimeMs"].every(k=>a[k]===b[k]);
function read(file,sha,max=65536){const s=stat(file);if(s.size<1||s.size>max||!SHA.test(sha??""))throw fail();const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));let bytes;try{if(!same(s,fs.fstatSync(fd)))throw fail();bytes=fs.readFileSync(fd);if(!same(s,fs.fstatSync(fd))||bytes.length!==s.size||hash(bytes)!==sha)throw fail();}finally{fs.closeSync(fd);}return {bytes,current:()=>{try{return same(s,stat(file));}catch{return false;}}};}
function readBrainTrackingPolicy({env,root}={}){
 if(env?.DEMO_BRAIN_TRACKING_ENABLED!=="true")return null;
 if(env.DEMO_SECONDARY_SOURCE_ENABLED!=="true"||env.DEMO_FABRIC_PUBLICATION_ENABLED!=="true"||env.AUTH_CENTER_ENABLED!=="true"||typeof root!=="string"||!path.isAbsolute(root)||path.resolve(root)!==root)throw fail();stat(root,true);
 const reviewed=baseBrainReview(),m=reviewed.manifest,baseDir=env.DEMO_SECONDARY_SOURCE_DIR;
 if(env.DEMO_SECONDARY_SOURCE_REF!==m.ref||typeof baseDir!=="string"||path.dirname(baseDir)!==root||!path.isAbsolute(baseDir))throw fail();stat(baseDir,true);
 const baseProof=read(path.join(baseDir,"source-proof.json"),env.DEMO_SECONDARY_SOURCE_PROOF_SHA256),file=path.join(root,"brain-tracking-policy.json"),raw=read(file,env.DEMO_BRAIN_TRACKING_POLICY_SHA256,4096),p=JSON.parse(raw.bytes);
 if(!exact(p,"baseProofSha256,baseRef,baseReviewDigest,branch,intervalMinutes,maxGenerations,origin,schemaVersion,sourceId")||p.schemaVersion!==1||p.sourceId!==ID||p.origin!==ORIGIN||p.branch!=="main"||p.baseRef!==m.ref||p.baseReviewDigest!==reviewed.digest||p.baseProofSha256!==env.DEMO_SECONDARY_SOURCE_PROOF_SHA256||!Number.isSafeInteger(p.intervalMinutes)||p.intervalMinutes<60||p.intervalMinutes>10080||!Number.isSafeInteger(p.maxGenerations)||p.maxGenerations<2||p.maxGenerations>30)throw fail();
 const policyHash=hash(raw.bytes),resourcePolicy=readBrainVectorCap({env,root,policyHash,baseReviewDigest:reviewed.digest});
 const runtimeApproval=env.DEMO_BRAIN_RUNTIME_REVIEW_REF!==undefined||env.DEMO_BRAIN_RUNTIME_REVIEW_SHA256!==undefined?readBrainRuntimeApproval({directory:root,ref:env.DEMO_BRAIN_RUNTIME_REVIEW_REF,sha256:env.DEMO_BRAIN_RUNTIME_REVIEW_SHA256}):null;
 const baseDescriptor={directory:baseDir,expected:{slug:B,origin:ORIGIN,ref:m.ref,combinedManifest:m.combinedManifest,files:m.files,bodyChunks:m.bodyChunks},proofSha256:p.baseProofSha256,reviewRecord:reviewed,reviewSha256:null,approvalSha256:null};
 return Object.freeze({policy:Object.freeze(p),policyHash,baseDescriptor,runtimeApproval,resourcePolicy,current:()=>raw.current()&&baseProof.current()&&(!runtimeApproval||runtimeApproval.current())&&(!resourcePolicy||resourcePolicy.current())});
}
// Retain the original generation-chain policy hash. Budget authority is a
// separate owner-only companion, independently hashed and bound to that chain.
function readBrainVectorCap({env,root,policyHash,baseReviewDigest}){
 if(env.DEMO_BRAIN_VECTOR_CAP_SHA256===undefined)return null;
 if(typeof root!=="string"||!path.isAbsolute(root)||path.resolve(root)!==root)throw fail();stat(root,true);
 const raw=read(path.join(root,"brain-vector-cap.json"),env.DEMO_BRAIN_VECTOR_CAP_SHA256,4096),p=JSON.parse(raw.bytes);
 if(!exact(p,"baseReviewDigest,maxVectorChunks,schemaVersion,slug,sourceId,trackingPolicySha256")||p.schemaVersion!==1||p.slug!==B||p.sourceId!==ID||p.trackingPolicySha256!==policyHash||p.baseReviewDigest!==baseReviewDigest||!SHA.test(policyHash??"")||!SHA.test(baseReviewDigest??""))throw fail();
 const maxVectorChunks=semanticChunkLimit(B,p.maxVectorChunks);if(maxVectorChunks===DEFAULT_VECTOR_CHUNKS)throw fail();
 return Object.freeze({maxVectorChunks,sha256:hash(raw.bytes),current:raw.current});
}
function brainSpec(root,approval){
 const base=approval.baseDescriptor,p=approval.policy,brainMaxChunks=semanticChunkLimit(B,approval.resourcePolicy?.maxVectorChunks??DEFAULT_VECTOR_CHUNKS);
 function validDescriptor(d,where,ref){try{
  if(where!==root||!exact(d,"approvalSha256,directory,expected,proofSha256,reviewRecord,reviewSha256")||typeof d.directory!=="string"||path.dirname(d.directory)!==root||!path.isAbsolute(d.directory)||!SHA.test(d.proofSha256??"")||!REF.test(ref??"")||!exact(d.expected,"bodyChunks,combinedManifest,files,origin,ref,slug"))return false;
  const r=validateReviewRecord(d.reviewRecord,brainMaxChunks),m=r.manifest,e=d.expected;if(Math.max(m.bodyChunks,m.headerChunks)>DEFAULT_VECTOR_CHUNKS&&approval.resourcePolicy?.current()!==true)return false;if(m.ref!==ref||e.ref!==ref||e.slug!==B||e.origin!==ORIGIN||e.combinedManifest!==m.combinedManifest||e.files!==m.files||e.bodyChunks!==m.bodyChunks)return false;
  stat(d.directory,true);if(ref===p.baseRef)return eq(d,base);
  if(!/^brain-publication-[a-f0-9]{32}$/.test(path.basename(d.directory))||!SHA.test(d.reviewSha256??"")||d.approvalSha256!==null&&!SHA.test(d.approvalSha256??""))return false;
  const disk=validateReviewRecord(JSON.parse(read(path.join(d.directory,"runtime-review.json"),d.reviewSha256).bytes),brainMaxChunks);if(disk.digest!==r.digest)return false;
  if(d.approvalSha256){const a=readBrainRuntimeApproval({directory:root,ref,sha256:d.approvalSha256});if(a.parentReviewDigest!==m.parentReviewDigest||!eq(a.allow,m.allow)||!eq(a.excluded,m.excluded)||!eq(a.removed,m.removed))return false;}
  return true;
 }catch{return false;}}
 function link(parent,child){const a=parent.reviewRecord,b=child.reviewRecord;if(b.manifest.parentReviewDigest!==a.digest)return false;const removed=a.manifest.allow.filter(e=>!b.manifest.allow.some(v=>v.path===e.path)).map(e=>e.path).sort();if(!eq(removed,b.manifest.removed))return false;
  return child.approvalSha256!==null||eq(a.manifest.allow,b.manifest.allow)&&eq(a.manifest.excluded,b.manifest.excluded)&&b.manifest.removed.length===0;
 }
 return Object.freeze({kind:"brain",sourceId:ID,brainMaxChunks,validDescriptor,link,stage:stageTrackedBrainCandidate,stagePolicy:Object.freeze({sourceId:ID,origin:ORIGIN,branch:"main",mode:"approved-reviewed-tracking"}),priorArgs:d=>({previous:{directory:d.directory,expected:d.expected,proofSha256:d.proofSha256},previousReview:d.reviewRecord,previousReviewSha256:d.reviewSha256,approval:approval.runtimeApproval,brainMaxChunks}),descriptorFrom:(directory,r)=>({directory,expected:r.expected,proofSha256:r.proofSha256,reviewRecord:r.reviewRecord,reviewSha256:r.reviewSha256,approvalSha256:r.approvalSha256??null})});
}
function createBrainTrackingRegistry({db,root,approval,clock}={}){const spec=brainSpec(root,approval),registry=createTrackingRegistry({db,root,approval,clock,spec});if(approval.runtimeApproval)registry.resumeReview(approval.runtimeApproval);if(approval.resourcePolicy)registry.resumeCapacity(approval.resourcePolicy);return registry;}
function createHostedBrainTrackingQueue(options){return createHostedTrackingQueue({...options,spec:brainSpec(options.root,options.approval)});}
module.exports={readBrainVectorCap,readBrainTrackingPolicy,createBrainTrackingRegistry,createHostedBrainTrackingQueue,brainSpec};
