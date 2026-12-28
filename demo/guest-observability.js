"use strict";
const slug="ai-agent-fabric";
const {scanWeekly}=require("./scan-weekly");
const {currentResearchWeek}=require("../shared/research-week");
// Explicit minimal projection for invited-demo users. Never calls admin
// dashboard/listSources, and never returns runtime, usage, account/team or keys.
function createDemoObservability({db,knowledgeDb=db,knowledge=null,sourcePolicy,vector,fixedWorker=null,clock=()=>new Date()}={}){
 if(!sourcePolicy)throw Error("Demo source policy required");
 function requireDemo(identity){if(identity?.verified!==true||identity.clientId!=="ai-brain"||identity.role!=="demo")throw Error("Demo viewer required");}
 const empty=()=>({mode:"demo-read-only",checkedAt:clock().toISOString(),source:null,counts:null,vectors:null,scan:null});
 async function view(identity,weekStart){
  requireDemo(identity);const version=sourcePolicy.proof(identity,slug);if(version==null)return empty();
  const checkpoint=()=>knowledge?knowledge.checkpoint.get(slug):knowledgeDb.prepare("SELECT slug,state,ref FROM local_knowledge_checkpoint WHERE slug=?").get(slug);const cp=checkpoint();
  if(cp?.state!=="ready")return {...empty(),source:{label:"AI Agent Fabric",state:"not-ready",ref:null}};
  const counts={indexedFiles:knowledgeDb.prepare("SELECT count(*) n FROM wiki_search WHERE path LIKE ?").get(slug+"/%").n,graphNodes:knowledgeDb.prepare("SELECT count(*) n FROM demo_graph_nodes WHERE slug=?").get(slug).n,graphEdges:knowledgeDb.prepare("SELECT count(*) n FROM demo_graph_edges WHERE slug=?").get(slug).n};
  let vectors=null;if(typeof vector?.describe==="function"){try{const detail=await vector.describe(slug,cp.ref);if(detail?.status==="ready"&&detail.ref===cp.ref&&Number.isSafeInteger(detail.count)&&detail.count>=0)vectors={count:detail.count,status:"ready"};}catch{}}
  const fresh=checkpoint();if(sourcePolicy.proof(identity,slug)!==version||fresh?.state!=="ready"||fresh.ref!==cp.ref)return empty();
  const hasCycles=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='demo_scan_cycles'").get();const last=hasCycles?db.prepare("SELECT state,indexed_files,finished_at FROM demo_scan_cycles WHERE slug=? AND ref=? ORDER BY started_at DESC LIMIT 1").get(slug,cp.ref):null;
  return {mode:"demo-read-only",checkedAt:clock().toISOString(),source:{label:"AI Agent Fabric",state:"ready",ref:cp.ref},counts,vectors,scan:{mode:fixedWorker?.status(slug,cp.ref)?.tracking?"shared-fixed-and-tracking":fixedWorker?"fixed-pin-verification":"manual-pinned",schedulerEnabled:Boolean(fixedWorker),latestState:last?.state||null,finishedAt:last?.finished_at||null,generatedWikiQuality:null,weekly:scanWeekly(db,{slug,ref:cp.ref,weekStart:weekStart??currentResearchWeek(clock().getTime())})}};
 }
 return {view};
}
module.exports={createDemoObservability};
