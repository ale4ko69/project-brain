"use strict";
const {normalizeConfigEnv}=require("./config-env");
const {createChatProvider,estimateInputTokens}=require("../runtime/ai-provider");const {providerBudget}=require("./provider-budget");const {createProviderSettings}=require("./provider-settings");
const {createWorkloadLedger}=require("../shared/workload-ledger");
const {validateRoleAssignments,requireRoleAssignment}=require("../shared/role-assignments");
const slug="ai-agent-fabric",secretRef="secret://demo/researcher";
// VM operator invokes this independent manual system workload explicitly.
// This is an analytical report about approved source excerpts, not the indexer.
function createDemoResearcher({db,knowledge,env={},request=fetch,clock=()=>new Date(),providerSettings=null}={}){
 env=normalizeConfigEnv(env);
 if(!env.RESEARCHER_AI_ENABLED||env.RESEARCHER_AI_ENABLED==="false")return null;
 if(env.RESEARCHER_AI_ENABLED!=="true"||env.DEMO_RESEARCHER_POLICY_ACK!=="public-fabric-only")throw Error("Explicit public-source Researcher policy required");
 const budget=providerBudget(env,"RESEARCHER_AI",{maxRequests:100,defaultPersonal:100}),daily=budget.perDeployment;
 if(!env.RESEARCHER_AI_PROVIDER||!env.RESEARCHER_AI_MODEL||!env.RESEARCHER_AI_ENDPOINT||!env.RESEARCHER_AI_API_KEY)throw Error("Explicit independent Researcher credentials and budget required");
 const models=providerSettings||createProviderSettings(db,{env});const roles=model=>validateRoleAssignments({chat:null,researcher:{mode:"system-managed",provider:env.RESEARCHER_AI_PROVIDER,model,secretRef,budget:daily}});
 const ledger=createWorkloadLedger(db,{clock,limits:{chat:{perPrincipal:1,perDeployment:1,maxInputBytes:1,maxConcurrent:1},researcher:budget}});
 const providerFor=model=>createChatProvider({role:"researcher",endpoint:env.RESEARCHER_AI_ENDPOINT,model,providerName:env.RESEARCHER_AI_PROVIDER,reasoningEffort:env.RESEARCHER_AI_REASONING_EFFORT||"low",request,resolveSecret:(ref,runner)=>{
  if(ref!==secretRef||runner.role!=="researcher"||runner.userId!=null)throw Error("Researcher credential unavailable");
  return env.RESEARCHER_AI_API_KEY;
 }});providerFor(env.RESEARCHER_AI_MODEL);
 async function analyze(question,{operatorApproved=false,signal,sourceAllowed=()=>true,indexedFile=null}={}){
  if(require("../runtime/history").containsCredential(question))throw Error("Remove credentials before submitting a question");
  if(!sourceAllowed()||operatorApproved!==true||typeof question!=="string"||!question.trim()||question.length>980)throw Error("Explicit manual Researcher analysis required");
  const chosenModel=models.current("researcher");if(!chosenModel.model)throw Error("Researcher model unavailable");const before=knowledge.checkpoint.get(slug);
  if(before?.state!=="ready")throw Error("Approved source unavailable");
  const cheap=ledger.remaining("researcher");if(cheap.requests<=0||!cheap.tokenBudgetAvailable||!cheap.concurrencyAvailable)throw Error("Researcher budget exceeded");if(signal?.aborted)throw Error("Researcher request cancelled");
  let result;if(indexedFile!=null){if(indexedFile.ref!==before.ref||typeof indexedFile.path!=="string"||!indexedFile.path.startsWith(slug+"/"))throw Error("Approved indexed file required");const file=knowledge.readIndexedFile(slug,indexedFile.path,before.ref);result={status:"retrieval-only",citations:[{path:file.path,excerpt:file.text.slice(0,8000)}]};}else result=await knowledge.search(slug,question,{signal:signal?AbortSignal.any([signal,AbortSignal.timeout(15000)]):AbortSignal.timeout(15000)});
  const isCurrent=()=>{const v=knowledge.checkpoint.get(slug);const current=models.current("researcher");return current.model===chosenModel.model&&current.version===chosenModel.version&&sourceAllowed()&&!signal?.aborted&&v?.state==="ready"&&v.ref===before.ref;};
  if(!isCurrent()||result.status!=="retrieval-only")throw Error("Approved source changed");
  const evidence=result.citations.slice(0,8).filter(row=>typeof row.path==="string"&&row.path.startsWith(slug+"/")&&typeof row.excerpt==="string").map(row=>({path:row.path,content:row.excerpt}));
  if(!evidence.length)return {status:"no-evidence",role:"researcher",ref:before.ref,citations:[],analysis:null};
  const runner=requireRoleAssignment(roles(chosenModel.model),"researcher");
  const reservation=ledger.reserve({role:"researcher",runner,questionChars:question.length,evidenceBytes:evidence.reduce((n,e)=>n+Buffer.byteLength(e.content),0),inputTokenBound:estimateInputTokens({question:"Research analysis: "+question,evidence,role:"researcher"})});
  if(!reservation.allowed)throw Error("Researcher budget exceeded");
  let completed=false,actualUsage=null;
  try{
   if(!isCurrent())throw Error("Approved source changed");
   const output=await providerFor(chosenModel.model)({question:"Research analysis: "+question,evidence,runner,reservation,signal,authorizeDispatch:isCurrent});
   actualUsage=output.usage||null;if(!isCurrent())throw Error("Approved source changed");
   completed=true;
   return {status:"generated-analysis",role:"researcher",source:slug,ref:before.ref,provider:runner.provider,model:runner.model,analysis:output.text,citations:output.citations};
  }catch(e){if(e?.usage)actualUsage=e.usage;throw e;}finally{ledger.finalize(reservation,completed?"complete":"failed",actualUsage);}
 }
 return {analyze};
}
module.exports={createDemoResearcher};