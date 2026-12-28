"use strict";
const {createWorkloadLedger}=require("../shared/workload-ledger"),{estimateInputTokens}=require("../runtime/ai-provider"),{containsCredential}=require("../runtime/history");
const inactive={perPrincipal:1,perDeployment:1,maxInputBytes:1,maxConcurrent:1},fail=()=>Error("Group AI unavailable");
function createGroupAI({db,workloads,retrieval}){
 const ledgerFor=prepared=>createWorkloadLedger(db,{limits:{chat:prepared.limits,researcher:inactive}});
 function prepare(owner){const p=workloads.prepare("chat"),r=ledgerFor(p).remaining("chat",{userId:owner.subject});if(!p.isCurrent()||r.requests<=0||!r.concurrencyAvailable||!r.tokenBudgetAvailable)throw fail();return p;}
 function capability(owner){try{prepare(owner);return true;}catch{return false;}}
 async function answer({owner,prepared,scope,signal,deadline,result,question,context=[],beginAttempt,commit}){
  const ledger=ledgerFor(prepared);
  const current=async()=>{if(signal.aborted||Date.now()>=deadline||!scope.current()||!prepared.isCurrent())return false;await retrieval.verifyScope(scope,signal,deadline);return !signal.aborted&&Date.now()<deadline&&scope.current()&&prepared.isCurrent();};
  if(!await current())throw fail();
  if(!result.citations.length)return commit({...result,status:"no-evidence"});
  // Canonical source slugs make paths unique even for identical basenames;
  // each accepted path maps back only to its original source UUID and pin.
  let evidence=result.citations.map(c=>({path:c.path,ref:c.ref,content:c.excerpt,channels:c.channels}));
  const paths=new Set(evidence.map(c=>c.path));if(paths.size!==evidence.length)throw fail();
  const estimate=()=>estimateInputTokens({question,evidence,context});
  while(context.length&&estimate()>prepared.limits.maxInputTokens)context=context.slice(1);
  for(const max of [1600,1200,800,400]){if(estimate()<=prepared.limits.maxInputTokens)break;evidence=evidence.map(c=>{let excerpt="";for(const cp of c.content){if(Buffer.byteLength(excerpt+cp)>max)break;excerpt+=cp;}return {...c,content:excerpt};});}
  if(!await current())throw fail();const runner={role:"chat",userId:owner.subject,provider:prepared.provider,model:prepared.model,secretRef:prepared.secretRef};
  const reservation=ledger.reserve({role:"chat",userId:owner.subject,runner,questionChars:question.length,evidenceBytes:evidence.reduce((n,c)=>n+Buffer.byteLength(c.content),0),inputTokenBound:estimate()});
  if(!reservation.allowed)throw fail();
  let completed=false,usage=null;
  try{
   // Commit the durable request fence before dispatch; a disconnected or
   // uncertain provider attempt cannot be replayed with the same UUID.
   beginAttempt();
   const response=await prepared.answer({question,evidence,context,runner,reservation,signal,authorizeDispatch:current});
   usage=response.usage||null;
   if(!await current()||response.citations.some(p=>!paths.has(p))||containsCredential(response.text))throw fail();
   const cited=new Set(response.citations),citations=result.citations.filter(c=>cited.has(c.path)),graph=result.graph.filter(e=>cited.has(e.source)&&cited.has(e.target)),symbolRelations=result.symbolRelations.filter(e=>cited.has(e.source)&&cited.has(e.target));
   if(!citations.length)throw fail();
   const output={...result,status:"grounded-ai",answer:response.text,provider:prepared.provider,model:prepared.model,citations,graph,symbolRelations,coverage:{...result.coverage,returnedCitations:citations.length,excerptBytes:citations.reduce((n,c)=>n+Buffer.byteLength(c.excerpt),0)}};
   // No asynchronous gap from final full verification to atomic append.
   const saved=commit(output);completed=true;return saved;
  }catch(e){if(e?.usage)usage=e.usage;throw fail();}finally{ledger.finalize(reservation,completed?"complete":"failed",usage);}
 }
 return Object.freeze({prepare,capability,answer});
}
module.exports={createGroupAI};
