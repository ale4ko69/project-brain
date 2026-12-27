"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{DatabaseSync}=require("node:sqlite"),{createWorkloadLedger}=require("../shared/workload-ledger"),{createDemoChat}=require("../demo/chat"),{createHandler}=require("../demo"),{createKnowledge}=require("../runtime/knowledge"),{createPrivateChroma}=require("../runtime/vector"),{createBgeEmbedding}=require("../runtime/semantic");
const role={verified:true,role:"admin",clientId:"ai-brain",subject:"11111111-1111-4111-8111-111111111111",dailyLimit:null};
const env={CHAT_AI_ENABLED:"true",CHAT_AI_PROVIDER:"openai",CHAT_AI_MODEL:"fixture",CHAT_AI_ENDPOINT:"https://api.openai.com/v1/chat/completions",CHAT_AI_API_KEY:"fixture",DEMO_AI_POLICY_ACK:"public-fabric-only",CHAT_AI_DAILY_REQUESTS:"1"};
const ref="a".repeat(40),path="ai-agent-fabric/README.md";
const evidence={status:"retrieval-only",citations:[{path,excerpt:"fixture",ref,channels:["fts"]}]};
test("exhausted Chat allowance fails before retrieval; explicit fallback and its admission are separate; credential input never reaches search",async()=>{
 for(const fallback of [false,true]){const db=new DatabaseSync(":memory:");try{let reads=0,calls=0,admitted=0;const k={checkpoint:{get:()=>({state:"ready",ref})},search:async()=>{reads++;return evidence;}},chat=createDemoChat({db,knowledge:k,env:{...env,CHAT_AI_RETRIEVAL_FALLBACK:String(fallback)},request:async()=>{calls++;return Response.json({choices:[{message:{content:JSON.stringify({text:"fixture",citations:[path]})}}]});}});
 const options={identity:role,authorized:()=>true,admitRetrieval:()=>{admitted++;return true;}};
 assert.equal((await chat.answer("How does this project work?",options)).status,"grounded-ai");
 if(fallback)assert.equal((await chat.answer("What about indexing?",options)).fallbackReason,"quota-exhausted");else await assert.rejects(()=>chat.answer("What about indexing?",options),e=>e.code==="QUOTA_EXCEEDED");
 assert.equal(reads,fallback?2:1);assert.equal(calls,1);assert.equal(admitted,reads);
 for(const secret of ["password=fixture-secret","re_"+"x".repeat(30),"Bearer "+"a".repeat(32),"OTP 123456"])await assert.rejects(()=>chat.answer(secret,options),e=>e.code==="CREDENTIAL_INPUT");assert.equal(reads,fallback?2:1);
 if(fallback)await assert.rejects(()=>chat.answer("Legitimate follow-up",{...options,admitRetrieval:()=>false}),e=>e.code==="RETRIEVAL_LIMIT");
 assert.equal(calls,1);assert.equal(reads,fallback?2:1);
 }finally{db.close();}}
});
test("HTTP rejects secret before retrieval/history, separate subject and project limits return 429 Retry-After; legitimate key discussion allowed",async()=>{
 let reads=0,saves=0,subject=role.subject;const handler=createHandler({auth:{authenticate:async()=>({...role,subject})},knowledge:{search:async()=>{reads++;return evidence;}},history:{completed:()=>null,ensureCapacity(){},append(i,c,r,q,m,result){saves++;return result;}}});
 async function ask(question){let code,raw,headers={};await handler({method:"POST",url:"/search",headers:{"content-type":"application/json"},async *[Symbol.asyncIterator](){yield JSON.stringify({question,mode:"retrieval"});}},{setHeader(k,v){headers[k]=v;},writeHead(c){code=c;},end(v){raw=v;}});return {code,headers,raw};}
 const secrets=["password=fixture-secret","re_"+"x".repeat(30),"github_pat_"+"x".repeat(30),"Bearer "+"a".repeat(32),"eyJ"+"a".repeat(12)+"."+"b".repeat(12)+"."+"c".repeat(16),"OTP 123456"];for(const secret of secrets){const bad=await ask(secret);assert.equal(bad.code,400);assert(!bad.raw.includes(secret));}assert.equal(reads,0);assert.equal(saves,0);
 for(let i=0;i<10;i++)assert.equal((await ask("How do API keys work?")).code,200);
 const limited=await ask("More discussion");assert.equal(limited.code,429);assert(Number(limited.headers["Retry-After"])>=1);assert.equal(reads,10);
 subject="22222222-2222-4222-8222-222222222222";for(let i=0;i<10;i++)assert.equal((await ask("What is knowledge retrieval?")).code,200);
 subject="33333333-3333-4333-8333-333333333333";const all=await ask("Still legitimate");assert.equal(all.code,429);assert.equal(reads,20);assert.equal(saves,20);
});
