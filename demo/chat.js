"use strict";
const {normalizeConfigEnv}=require("./config-env");
const {createHash}=require("node:crypto"),path=require("node:path");const {containsCredential}=require("../runtime/history");
const {createChatProvider,estimateInputTokens}=require("../runtime/ai-provider");const {providerBudget}=require("./provider-budget");
const {createUserCredentialStore}=require("./user-credential-store");const {createProviderSettings}=require("./provider-settings");
const {createWorkloadLedger}=require("../shared/workload-ledger");
const {validateRoleAssignments,requireRoleAssignment}=require("../shared/role-assignments");
const defaultSlug="ai-agent-fabric",principal="demo-reviewer",orgRef="secret://demo/chat";
function demoError(code){return Object.assign(Error(code),{code});}
// Deployment chooses one exact allowlisted HTTPS endpoint/model. No per-request
// endpoint override and no fallback or cross-role borrowing.
function createDemoChat({db,knowledge,env={},request=fetch,clock=()=>new Date(),credentialStore=null,providerSettings=null,operatorPrincipal=null,enableSecondSource=false}={}){
 env=normalizeConfigEnv(env);
 if(!env.CHAT_AI_ENABLED||env.CHAT_AI_ENABLED==="false")return null;if(operatorPrincipal!==null&&operatorPrincipal!=="demo-benchmark")throw Error("Invalid operator workload attribution");
 if(env.CHAT_AI_ENABLED!=="true"||(enableSecondSource?env.DEMO_AI_POLICY_ACK!=="public-fabric-and-project-brain-only":!["public-fabric-only","public-fabric-and-project-brain-only"].includes(env.DEMO_AI_POLICY_ACK)))throw Error("Explicit public-source Chat policy required");
 const budget=providerBudget(env,"CHAT_AI"),daily=budget.perDeployment,mode=env.CHAT_AI_IDENTITY_MODE||"organization-managed",retrievalFallback=env.CHAT_AI_RETRIEVAL_FALLBACK==="true";
 if(!env.CHAT_AI_PROVIDER||!env.CHAT_AI_MODEL||!env.CHAT_AI_ENDPOINT||!["organization-managed","user-managed","choice"].includes(mode))throw Error("Explicit provider configuration and bounded daily limit required");
 const orgEnabled=mode!=="user-managed",userEnabled=mode!=="organization-managed";
 if(orgEnabled&&!env.CHAT_AI_API_KEY)throw Error("Explicit organization Chat credential required");
 const models=providerSettings||createProviderSettings(db,{env});const profileId=createHash("sha256").update([env.CHAT_AI_PROVIDER,env.CHAT_AI_ENDPOINT].join("\0")).digest("hex").slice(0,32);
 const store=userEnabled?(credentialStore||createUserCredentialStore({directory:env.CHAT_AI_USER_CREDENTIAL_DIR,encryptionKey:env.CHAT_AI_USER_ENCRYPTION_KEY,profileId,clock:()=>clock().getTime(),excludedRoots:[path.resolve(__dirname,".."),env.DATA_DIR]})):null;
 db.exec("CREATE TABLE IF NOT EXISTS demo_chat_provider_choice(subject TEXT PRIMARY KEY,mode TEXT NOT NULL CHECK(mode IN ('organization-managed','user-managed','none')),version INTEGER NOT NULL DEFAULT 1)");
 const assignments=(kind,model)=>validateRoleAssignments({chat:{mode:kind,provider:env.CHAT_AI_PROVIDER,model,...(kind==="organization-managed"?{secretRef:orgRef}:{}),budget:daily},researcher:null});
 const limits={chat:budget,researcher:{perPrincipal:1,perDeployment:1,maxInputBytes:1,maxConcurrent:1}};
 const ledger=createWorkloadLedger(db,{clock,limits});
 function verified(identity){return identity?.verified===true&&identity.clientId==="ai-brain"&&["admin","demo"].includes(identity.role)&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(identity.subject||"");}
 function selection(identity){if(mode!=="choice")return {mode,version:0};if(!verified(identity))return {mode:"none",version:0};return db.prepare("SELECT mode,version FROM demo_chat_provider_choice WHERE subject=?").get(identity.subject)||{mode:"none",version:0};}
 function capability(identity){const select=selection(identity),personal=store&&verified(identity)?store.status(identity):null;
  const model=models.current("chat").model;const adminExempt=verified(identity)&&identity.role==="admin";const remaining=verified(identity)?ledger.remaining("chat",{userId:identity.subject,principalLimit:identity.dailyLimit??null,principalExempt:adminExempt}):null;return {remainingRequests:remaining?.requests??null,quota:remaining?{invitationExpiresAt:identity.invitationExpiresAt??null,invitationDailyLimit:identity.role==="demo"?identity.dailyLimit:null,personalLimit:remaining.personalLimit,personalUsed:remaining.personalUsed,resetAt:remaining.resetAt,projectDailyLimit:adminExempt?budget.perDeployment:null}:null,tokenBudgetAvailable:remaining?.tokenBudgetAvailable??false,available:Boolean(model)&&(select.mode==="organization-managed"&&orgEnabled||select.mode==="user-managed"&&personal?.connected===true),mode:select.mode,options:[...(orgEnabled?["organization-managed"]:[]),...(userEnabled?["user-managed"]:[])],provider:env.CHAT_AI_PROVIDER,model,personalConnected:personal?.connected===true,expiresAt:personal?.expiresAt||null,choiceAllowed:mode==="choice",dailyLimit:adminExempt?null:Math.min(budget.perPrincipal,identity?.dailyLimit??budget.perPrincipal),retrievalFallback};
 }
 function choose(identity,{mode:next}={}){if(!verified(identity)||mode!=="choice"||!["none","organization-managed","user-managed"].includes(next)||next==="organization-managed"&&!orgEnabled||next==="user-managed"&&!userEnabled)throw demoError("AI_UNAVAILABLE");db.prepare("INSERT INTO demo_chat_provider_choice VALUES(?,?,1) ON CONFLICT(subject) DO UPDATE SET mode=excluded.mode,version=version+1").run(identity.subject,next);return capability(identity);}
 function connect(identity,input){if(!verified(identity)||!store)throw demoError("AI_UNAVAILABLE");store.connect(identity,input);return capability(identity);}
 function disconnect(identity){if(!verified(identity)||!store)throw demoError("AI_UNAVAILABLE");store.disconnect(identity);return capability(identity);}
 const providerFor=model=>createChatProvider({endpoint:env.CHAT_AI_ENDPOINT,model,providerName:env.CHAT_AI_PROVIDER,reasoningEffort:env.CHAT_AI_REASONING_EFFORT||"low",request,resolveSecret:(ref,runner)=>{
  if(runner.role!=="chat"||!runner.userId)throw demoError("AI_UNAVAILABLE");
  if(runner.mode==="organization-managed"){if(ref!==orgRef||!orgEnabled)throw demoError("AI_UNAVAILABLE");return env.CHAT_AI_API_KEY;}
  if(runner.mode!=="user-managed"||!store)throw demoError("AI_UNAVAILABLE");const [prefix,version]=ref.split("/").slice(-2);if(prefix!==runner.userId)throw demoError("AI_UNAVAILABLE");
  return store.resolve({verified:true,clientId:"ai-brain",role:"demo",subject:runner.userId},version);
 }});providerFor(env.CHAT_AI_MODEL);
 async function answerBound(question,{signal,authorized=()=>false,identity=null,responseDetailLevel="standard",context=[],personalInstructions="",onSection=null,admitRetrieval=()=>true}={},slug=defaultSlug,sourceKnowledge=knowledge,fixedRef=null){
  if(containsCredential(question))throw demoError("CREDENTIAL_INPUT");
  if(!await authorized())throw demoError("UNAUTHORIZED");
  const userId=identity?.verified===true?identity.subject:(operatorPrincipal||principal),principalLimit=identity?.verified===true?identity.dailyLimit??null:null,principalExempt=verified(identity)&&identity.role==="admin";
  if(identity&&(!identity.verified||!identity.subject||!["admin","demo"].includes(identity.role)))throw demoError("UNAUTHORIZED");
  const chosenModel=models.current("chat");if(!chosenModel.model)throw demoError("AI_UNAVAILABLE");const selected=selection(identity),personal=selected.mode==="user-managed"&&store&&verified(identity)?store.status(identity):null;
  if(selected.mode==="none"||selected.mode==="organization-managed"&&!orgEnabled||selected.mode==="user-managed"&&(!personal?.connected||!verified(identity)))throw demoError("AI_UNAVAILABLE");
  const activeSelection=()=>{const cur=selection(identity),currentModel=models.current("chat");return currentModel.model===chosenModel.model&&currentModel.version===chosenModel.version&&cur.mode===selected.mode&&cur.version===selected.version&&(selected.mode!=="user-managed"||store.usable(identity,personal.version));};
  const before=sourceKnowledge.checkpoint.get(slug);
  if(before?.state!=="ready"||fixedRef!==null&&before.ref!==fixedRef||!activeSelection())throw demoError("SOURCE_UNAVAILABLE");
  const cheap=ledger.remaining("chat",{userId,principalLimit,principalExempt});const quotaUnavailable=cheap.requests<=0||!cheap.tokenBudgetAvailable||!cheap.concurrencyAvailable;
  if(quotaUnavailable&&!retrievalFallback)throw demoError("QUOTA_EXCEEDED");
  if(signal?.aborted)throw demoError("SOURCE_UNAVAILABLE");if(!admitRetrieval())throw demoError("RETRIEVAL_LIMIT");
  const retrievalSignal=signal?AbortSignal.any([signal,AbortSignal.timeout(15000)]):AbortSignal.timeout(15000);
  const prior=context.at(-1);const anchored=prior&&(/^(?:and|what about|how about|why|how|which|where|what happens|а |почему|как|что|где|какие)/i.test(question)||question.length<80)?(question+" "+prior.question).slice(0,1000):question;const result=await sourceKnowledge.search(slug,anchored,{authorized,signal:retrievalSignal});
  const isCurrent=async()=>{if(!await authorized()||signal?.aborted||!activeSelection())return false;const v=sourceKnowledge.checkpoint.get(slug);return v?.state==="ready"&&v.ref===before.ref;};
  if(retrievalSignal.aborted||!await isCurrent()||result.status!=="retrieval-only")throw demoError("SOURCE_UNAVAILABLE");
  if(quotaUnavailable)return {...result,fallbackReason:"quota-exhausted"};
  let evidence=result.citations.slice(0,8).filter(row=>typeof row.path==="string"&&row.path.startsWith(slug+"/")&&typeof row.excerpt==="string").map(row=>({path:row.path,content:row.excerpt,channels:Array.isArray(row.channels)?row.channels:[]}));
  const graphContext=result.graphContext||{symbols:[],relations:[]};
  if(!evidence.length)return {...result,status:"no-evidence",answer:null};
  const runner=requireRoleAssignment(assignments(selected.mode,chosenModel.model),"chat",{userId,...(personal?{userSecretRef:"secret://demo/chat/"+userId+"/"+personal.version}:{})});
  const stream=env.CHAT_AI_PROVIDER==="openai"&&typeof onSection==="function";
  const estimate=()=>estimateInputTokens({question,evidence,responseDetailLevel,context,graphContext,personalInstructions,stream});
  // Keep each channel represented within the explicit input/financial cap.
  // Trim oldest dialogue first; then shorten every excerpt consistently.
  context=[...context];while(context.length&&estimate()>budget.maxInputTokens)context.shift();
  function clip(text,cap){if(Buffer.byteLength(text)<=cap)return text;let i=Math.min(text.length,cap);while(i>0&&Buffer.byteLength(text.slice(0,i))>cap)i--;return text.slice(0,i);}
  for(const cap of [1600,1200,800,400]){if(estimate()<=budget.maxInputTokens)break;evidence=evidence.map(e=>({...e,content:clip(e.content,cap)}));}
  const reservation=ledger.reserve({role:"chat",userId,runner,principalLimit,principalExempt,questionChars:question.length,evidenceBytes:evidence.reduce((n,e)=>n+Buffer.byteLength(e.content),0),inputTokenBound:estimate()});
  if(!reservation.allowed){if(retrievalFallback&&await isCurrent())return {...result,fallbackReason:reservation.reason==="input-token-limit"||reservation.reason==="input-limit"?"input-limit":"quota-exhausted"};throw demoError("QUOTA_EXCEEDED");}
  let completed=false,actualUsage=null;
  try{
   if(!await isCurrent())throw demoError("SOURCE_UNAVAILABLE");
   const response=await providerFor(chosenModel.model)({question,evidence,runner,reservation,signal,authorizeDispatch:isCurrent,responseDetailLevel,context,graphContext,personalInstructions,onSection});
   actualUsage=response.usage||null;if(!await isCurrent())throw demoError("SOURCE_UNAVAILABLE");
   completed=true;const allowed=new Set(response.citations);
   return {...result,status:"grounded-ai",answer:response.text,citations:result.citations.filter(c=>allowed.has(c.path)),provider:runner.provider,model:runner.model,...(response.relatedQuestions?{relatedQuestions:response.relatedQuestions}:{})};
  }catch(e){if(e?.usage)actualUsage=e.usage;if(retrievalFallback&&await isCurrent())return {...result,fallbackReason:"provider-unavailable"};throw e;}finally{ledger.finalize(reservation,completed?"complete":"failed",actualUsage);}
 }
 const answer=(question,opts)=>answerBound(question,opts);
 function bindPublicProjectBrain(ref,scopedKnowledge){
  if(!enableSecondSource||!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(ref||"")||typeof scopedKnowledge?.search!=="function")throw Error("Explicit second public source Chat policy required");
  return Object.freeze({answer:(question,opts)=>answerBound(question,opts,"project-brain",scopedKnowledge,ref),capability});
 }
 return {answer,capability,choose,connect,disconnect,bindPublicProjectBrain};
}
module.exports={createDemoChat};
