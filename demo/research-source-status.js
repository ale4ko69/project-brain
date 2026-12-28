"use strict";
const {canonicalSourcePath}=require("../shared/source-access-policy"),{containsCredential}=require("../runtime/history"),{researchWeek}=require("../shared/research-week"),{scanWeekly}=require("./scan-weekly");
const FABRIC="ai-agent-fabric",BRAIN="project-brain",REF=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const fail=()=>Error("Hosted Researcher source unavailable");
function createHostedResearchSourceReader({db,knowledgeDb=db,knowledge,secondary,sourceCounts,fixedWorker=null,manualVerificationEnabled=false}){
 if(typeof sourceCounts!=="function"||!knowledge?.checkpoint||!db)throw fail();
 return async function read(slug,ref,weekStart){
  researchWeek(weekStart);if(![FABRIC,BRAIN].includes(slug)||!REF.test(ref??""))throw fail();
  const current=()=>slug===FABRIC?knowledge.checkpoint.get(FABRIC)?.state==="ready"&&knowledge.checkpoint.get(FABRIC)?.ref===ref:secondary?.ref===ref&&secondary.currentProof()?.ref===ref&&secondary.knowledge.checkpoint.get(BRAIN)?.ref===ref&&secondary.knowledge.checkpoint.get(BRAIN)?.state==="ready";
  if(!current())throw fail();
  const files=slug===FABRIC?knowledgeDb.prepare("SELECT path FROM wiki_search WHERE path LIKE ? ORDER BY path LIMIT 1001").all(FABRIC+"/%").map(row=>row.path):secondary?.indexedPaths?.();
  if(!Array.isArray(files)||files.length<1||files.length>1000||new Set(files).size!==files.length||files.some(p=>typeof p!=="string"||p.length>512||canonicalSourcePath(p)!==slug||containsCredential(p)))throw fail();
  const counts=await sourceCounts(slug,ref);if(!current()||counts?.indexedFiles!==files.length||!["graphNodes","graphEdges","vectorCount"].every(k=>counts[k]===null||Number.isSafeInteger(counts[k])&&counts[k]>=0))throw fail();
  const week=slug===FABRIC?scanWeekly(db,{slug,ref,weekStart}):{weekStart,mode:"staged-read-only",available:false,counts:null};
  if(!current())throw fail();const scheduler=fixedWorker?.status(slug,ref)??null,verificationWeek=fixedWorker?.weekly(slug,ref,weekStart)??null,trackingWeek=fixedWorker?.trackingWeekly?.(slug,ref,weekStart)??null;
  return {source:{slug,ref,label:slug===FABRIC?"AI Agent Fabric":"Project Brain"},index:{state:"ready",files:files.length,graphNodes:counts.graphNodes,graphEdges:counts.graphEdges,vectorChunks:counts.vectorCount},files:[...files],scheduler,verificationWeek,...(trackingWeek?{trackingWeek}:{}),researcher:{browserExecution:false,schedulingEnabled:Boolean(scheduler?.enabled),manualVerificationEnabled:Boolean(scheduler?.enabled&&manualVerificationEnabled),scannerMode:scheduler?.tracking?"shared-fixed-and-tracking":scheduler?"fixed-pin-verification":slug===FABRIC?"manual-pinned":"staged-read-only",reason:scheduler?.tracking?(slug===BRAIN?"One shared dispatcher follows approved public Brain main. Ordinary changes keep exact reviewed runtime coverage; changed runtime requires explicit review before staging. Current requests drain before promotion. No LLM execution.":"One shared dispatcher verifies the active immutable publication and follows explicitly approved public Fabric main. An unchanged commit causes no index/vector writes. Changed candidates are separately proved and promoted only after the current requests drain. No LLM execution."):scheduler?"Shared fixed-pin scheduler verifies the existing approved publication. Unchanged means zero index or vector writes; no model execution or automatic commit advancement.":slug===FABRIC?"Existing Fabric scanner and operator-only Researcher; browser model execution and scheduling are not enabled.":"Verified staged index; Researcher execution and scan-cycle history are not configured for this repository."},week};
 };
}
module.exports={createHostedResearchSourceReader};
