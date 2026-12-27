"use strict";
const {canonicalSourcePath}=require("../shared/source-access-policy");
const {createWorkloadLedger}=require("../shared/workload-ledger");
const {estimateInputTokens}=require("../runtime/ai-provider");
const {containsCredential}=require("../runtime/history");
const error=code=>Object.assign(Error(code),{code});
const inactiveResearchBudget={perPrincipal:1,perDeployment:1,maxInputBytes:1,maxConcurrent:1};
function createLocalChat({db,auth,knowledge,source,workloads,clock=()=>new Date()}={}){
 const proofs=new WeakMap();
 function owner(identity){try{return auth.status().passwordSetupRequired===false&&identity?.verified===true&&identity.role==="admin"&&identity.clientId==="ai-brain"&&identity.identityProvider==="local-owner"&&identity.subject===auth.getAdminSubject();}catch{return false;}}
 function sourceReady(){try{const current=knowledge.checkpoint.get(source.slug);return current?.state==="ready"&&current.ref===source.ref;}catch{return false;}}
 function ledgerFor(prepared){return createWorkloadLedger(db,{clock,limits:{chat:prepared.limits,researcher:inactiveResearchBudget}});}
 function capability(identity){
  const unavailable={available:false,mode:"none",options:[],choiceAllowed:false,personalConnected:false,retrievalFallback:false,completeOnly:true};
  if(!owner(identity)||!sourceReady())return unavailable;
  try{
   const prepared=workloads.prepare("chat"),remaining=ledgerFor(prepared).remaining("chat",{userId:identity.subject});
   return {...unavailable,available:prepared.isCurrent(),completeOnly:prepared.streaming!=="grounded-sections",model:prepared.model,provider:prepared.provider,remainingRequests:remaining.requests,tokenBudgetAvailable:remaining.tokenBudgetAvailable,quota:{personalLimit:remaining.personalLimit,personalUsed:remaining.personalUsed,projectDailyLimit:prepared.limits.perDeployment,resetAt:remaining.resetAt}};
  }catch{return unavailable;}
 }
 function resultCurrent(result,identity){const proof=proofs.get(result);return Boolean(proof&&proof.subject===identity?.subject&&owner(identity)&&sourceReady()&&proof.prepared.isCurrent());}
 async function answer(question,{signal,authorized=()=>false,identity=null,responseDetailLevel="standard",context=[],personalInstructions="",admitRetrieval=()=>true,onStage=null,onSection=null}={}){
  if(containsCredential(question))throw error("CREDENTIAL_INPUT");
  if(!owner(identity)||!await authorized())throw error("UNAUTHORIZED");
  if(!sourceReady()||signal?.aborted)throw error("SOURCE_UNAVAILABLE");
  let prepared;try{prepared=workloads.prepare("chat");}catch{throw error("AI_UNAVAILABLE");}
  const isCurrent=async()=>!signal?.aborted&&owner(identity)&&sourceReady()&&prepared.isCurrent()&&await authorized()&&!signal?.aborted&&sourceReady()&&prepared.isCurrent();
  const ledger=ledgerFor(prepared),userId=identity.subject,remaining=ledger.remaining("chat",{userId});
  if(remaining.requests<=0||!remaining.tokenBudgetAvailable||!remaining.concurrencyAvailable)throw error("QUOTA_EXCEEDED");
  if(!await isCurrent())throw error("AI_UNAVAILABLE");
  if(!admitRetrieval())throw error("RETRIEVAL_LIMIT");
  if(onStage)await onStage("retrieving");
  const retrievalSignal=signal?AbortSignal.any([signal,AbortSignal.timeout(15000)]):AbortSignal.timeout(15000);
  context=Array.isArray(context)?context.slice(-3):[];
  const prior=context.at(-1);
  const query=prior&&(/^(?:and|what about|how about|why|how|which|where|what happens|а |почему|как|что|где|какие)/i.test(question)||question.length<80)?(question+" "+prior.question).slice(0,1000):question;
  const result=await knowledge.search(source.slug,query,{authorized:isCurrent,signal:retrievalSignal});
  if(retrievalSignal.aborted||!await isCurrent()||result.status!=="retrieval-only")throw error("SOURCE_UNAVAILABLE");
  if(!Array.isArray(result.citations)||result.citations.length>8||result.citations.some(c=>canonicalSourcePath(c?.path)!==source.slug||c.ref!==source.ref||typeof c.excerpt!=="string"))throw error("SOURCE_UNAVAILABLE");
  let evidence=result.citations.map(c=>({path:c.path,ref:c.ref,content:c.excerpt,channels:Array.isArray(c.channels)?c.channels:[]}));
  if(!evidence.length){const output={...result,status:"no-evidence",answer:null};proofs.set(output,{prepared,subject:userId});return output;}
  const paths=new Set(evidence.map(e=>e.path)),graph=result.graphContext||{};
  const symbolRelations=(result.symbolRelations||[]).filter(r=>paths.has(r.source)&&paths.has(r.target)&&r.ref===source.ref&&!containsCredential(r.sourceSymbol)&&!containsCredential(r.targetSymbol)).slice(0,8);
  const graphContext={symbols:(graph.symbols||[]).filter(s=>paths.has(s.path)),relations:(graph.relations||[]).filter(r=>paths.has(r.source)&&paths.has(r.target)),...(symbolRelations.length?{symbolRelations}:{})};
  const streaming=prepared.streaming==="grounded-sections"&&typeof onSection==="function";
  const estimate=()=>estimateInputTokens({question,evidence,responseDetailLevel,context,graphContext,personalInstructions,stream:streaming});
  while(context.length&&estimate()>prepared.limits.maxInputTokens)context=context.slice(1);
  while(graphContext.symbolRelations?.length&&estimate()>prepared.limits.maxInputTokens)graphContext.symbolRelations.pop();
  function clip(value,cap){let end=value.length;while(Buffer.byteLength(value.slice(0,end))>cap)end=Math.floor(end*.85);return value.slice(0,end);}
  for(const cap of [1600,1200,800,400]){if(estimate()<=prepared.limits.maxInputTokens)break;evidence=evidence.map(e=>({...e,content:clip(e.content,cap)}));}
  if(!await isCurrent())throw error("AI_UNAVAILABLE");
  const runner={role:"chat",userId,provider:prepared.provider,model:prepared.model,secretRef:prepared.secretRef};
  const reservation=ledger.reserve({role:"chat",userId,runner,questionChars:question.length,evidenceBytes:evidence.reduce((n,e)=>n+Buffer.byteLength(e.content),0),inputTokenBound:estimate()});
  if(!reservation.allowed)throw error("QUOTA_EXCEEDED");
  let complete=false,usage=null;
  try{
   if(!await isCurrent())throw error("AI_UNAVAILABLE");
   if(onStage)await onStage("generating");
   const response=await prepared.answer({question,evidence,runner,reservation,signal,authorizeDispatch:isCurrent,responseDetailLevel,context,graphContext,personalInstructions,onSection:streaming?async(section,index)=>{
    if(!await isCurrent()||section.citations.some(p=>!paths.has(p)))throw error("AI_UNAVAILABLE");
    await onSection(section,index);
   }:null});
   usage=response.usage||null;
   if(onStage)await onStage("validating");
   if(!await isCurrent()||response.citations.some(p=>!paths.has(p)))throw error("AI_UNAVAILABLE");
   const cited=new Set(response.citations),output={...result,status:"grounded-ai",answer:response.text,citations:result.citations.filter(c=>cited.has(c.path)),symbolRelations:(result.symbolRelations||[]).filter(r=>cited.has(r.source)&&cited.has(r.target)),provider:runner.provider,model:runner.model,...(response.relatedQuestions?{relatedQuestions:response.relatedQuestions}:{})};
   proofs.set(output,{prepared,subject:userId});complete=true;return output;
  }catch(e){if(e?.usage)usage=e.usage;throw error("AI_UNAVAILABLE");}
  finally{ledger.finalize(reservation,complete?"complete":"failed",usage);}
 }
 return Object.freeze({kind:"local-grounded-chat",sourceSlug:source.slug,answer,capability,resultCurrent});
}
module.exports={createLocalChat};
