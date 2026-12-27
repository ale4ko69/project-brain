"use strict";
const {normalizeConfigEnv}=require("./config-env");
const questions=[
 "What are the main architectural components of AI Agent Fabric?",
 "How does a repository keep its current release when the shared runtime is upgraded?",
 "How does the workflow progress through tasks and approval gates?",
 "Where are agents defined and how does orchestration select them?",
 "How is AI Agent Fabric installed and updated?",
 "How does Socrates participate in workflow control?",
 "What is the purpose of the feedback kit?",
 "How do agents communicate task status and outcomes?",
 "What kinds of workflow state are persisted and where are they documented?",
 "Which components manage repository-specific configuration?",
 "What is the relationship between an agent adapter and the underlying CLI?",
 "How is an agent task assigned and tracked?",
 "How does the system handle failures and recovery?",
 "Where are rules and project guidance documented?",
 "How does the release mechanism protect existing repositories?",
 "What steps are needed to adopt Fabric in a new repository?",
 "How are approval decisions represented in a workflow?",
 "What integrations are explicitly described in the documentation?",
 "How does the code organize reusable tools and agent workflows?",
 "What is the recommended way to inspect the development and test workflow?"
];
function options(args){
 const out={count:20,execute:false};for(let i=0;i<args.length;i++){const k=args[i];if(k==="--execute"){out.execute=true;continue;}if(k==="--dry-run"){out.execute=false;continue;}const field={"--count":"count","--input-rate":"inputRate","--output-rate":"outputRate","--cached-rate":"cachedRate"}[k];if(!field||i+1>=args.length)throw Error("Unknown benchmark option");out[field]=Number(args[++i]);}
 if(!Number.isSafeInteger(out.count)||out.count<1||out.count>20||["inputRate","outputRate","cachedRate"].some(k=>out[k]!=null&&(!Number.isFinite(out[k])||out[k]<0)))throw Error("Benchmark requires a bounded 1..20 count and nonnegative quoted rates");
 if(out.execute&&(out.inputRate==null||out.outputRate==null))throw Error("Explicit current official input/output rates per million required");
 return out;
}
function summarize(rows,rates){
 const measured=rows.filter(r=>Number.isSafeInteger(r.input)&&Number.isSafeInteger(r.output));
 const input=measured.reduce((n,r)=>n+r.input,0),output=measured.reduce((n,r)=>n+r.output,0),cached=measured.every(r=>Number.isSafeInteger(r.cached))?measured.reduce((n,r)=>n+r.cached,0):null;
 const complete=measured.length===rows.length,priced=complete&&rates.inputRate!=null&&rates.outputRate!=null;
 const usd=priced?((input-(cached??0))*rates.inputRate+(cached??0)*(rates.cachedRate??rates.inputRate)+output*rates.outputRate)/1e6:null;
 return {requests:rows.length,measuredRequests:measured.length,inputTokens:complete?input:null,outputTokens:complete?output:null,totalTokens:complete?input+output:null,cachedInputTokens:cached,latencyTotalMs:rows.reduce((n,r)=>n+r.latencyMs,0),latencyAverageMs:rows.length?Math.round(rows.reduce((n,r)=>n+r.latencyMs,0)/rows.length):null,calculatedUsd:usd==null?null:Number(usd.toFixed(8)),pricingBasis:priced?(cached==null||cached>0&&rates.cachedRate==null?"nominal uncached-rate calculation; provider cached pricing unavailable":"reported usage at supplied rates; not invoice reconciliation"):"unavailable"};
}
async function measure({count,answer,usage,clock=()=>Date.now(),rates}){
 if(!Number.isSafeInteger(count)||count<1||count>20)throw Error("Bounded benchmark required");
 const rows=[],checkpoints=[];
 for(let i=0;i<count;i++){
  const before=usage(),start=clock();let result;
  try{result=await answer(questions[i]);}catch{result={status:"unavailable"};}
  const after=usage(),record=after&&after.rowid!==before?.rowid?after:null;
  rows.push({number:i+1,status:result.status,latencyMs:clock()-start,input:record?.actual_input_tokens??null,output:record?.actual_output_tokens??null,cached:record?.cached_input_tokens??null});
  if([10,15,20].includes(rows.length))checkpoints.push(summarize(rows,rates));
  if(result.status!=="grounded-ai"||!record)break; // no automatic retries or redundant requests
 }
 return {role:"chat",principal:"demo-benchmark",rows,checkpoints,final:summarize(rows,rates)};
}
async function main(){
 const opts=options(process.argv.slice(2));
 if(!opts.execute){console.log(JSON.stringify({mode:"dry-run",role:"chat",count:opts.count,questions:questions.slice(0,opts.count),modelCalls:0},null,2));return;}
 const env=normalizeConfigEnv(process.env);
 if(env.DEMO_BENCHMARK_APPROVED!=="public-fabric-openai-benchmark"||env.CHAT_AI_ENABLED!=="true"||env.CHAT_AI_PROVIDER!=="openai"||(env.CHAT_AI_IDENTITY_MODE||"organization-managed")!=="organization-managed")throw Error("Explicit approved OpenAI org benchmark required");
 const {DatabaseSync}=require("node:sqlite"),path=require("node:path"),{config}=require("./index"),{createKnowledge}=require("../runtime/knowledge"),{createDemoChat}=require("./chat");
 const c=config(env),db=new DatabaseSync(path.join(c.actual,"demo-knowledge.sqlite"));db.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;");const sourceDb=env.DEMO_BENCHMARK_SOURCE_DB?new DatabaseSync(env.DEMO_BENCHMARK_SOURCE_DB,{readOnly:true}):null;
 try{
  const knowledge=createKnowledge(db,{vectorAdapter:c.vector}),chat=createDemoChat({db,knowledge,env,operatorPrincipal:"demo-benchmark"});
  const check=(database)=>{const p=database.prepare("SELECT state,scope FROM demo_source_acl WHERE slug=?").get("ai-agent-fabric"),cp=database.prepare("SELECT state,ref FROM local_knowledge_checkpoint WHERE slug=?").get("ai-agent-fabric");return p?.state==="active"&&p.scope==="public-demo"&&cp?.state==="ready"?cp.ref:null;};const approvedRef=check(db);const authorized=()=>Boolean(approvedRef)&&check(db)===approvedRef&&(!sourceDb||check(sourceDb)===approvedRef);
  if(!authorized())throw Error("Approved public source unavailable");
  const usage=()=>db.prepare("SELECT rowid,actual_input_tokens,actual_output_tokens,cached_input_tokens FROM local_workload_ledger WHERE role='chat' AND principal='demo-benchmark' ORDER BY rowid DESC LIMIT 1").get();
  const report=await measure({count:opts.count,rates:opts,usage,answer:question=>chat.answer(question,{authorized})});console.log(JSON.stringify(report,null,2));
 }finally{sourceDb?.close();db.close();}
}
if(require.main===module)main().catch(()=>{console.error("Benchmark unavailable or unauthorized; no retry attempted.");process.exitCode=1;});
module.exports={questions,options,summarize,measure};
