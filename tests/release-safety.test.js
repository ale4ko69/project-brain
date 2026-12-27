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
test("cancellation propagates to BGE and prevents Chroma query and any evidence publication",async()=>{
 const db=new DatabaseSync(":memory:");try{const signal=new AbortController();let embedCalls=0,chromaQuery=0;
 const embedding=createBgeEmbedding("http://127.0.0.1:8092",{request:async(_,opts)=>{embedCalls++;assert(!opts.signal.aborted);signal.abort();assert(opts.signal.aborted);throw Error("cancelled");}});
 const transport=async(url,opts)=>{assert(!opts.signal.aborted);const u=new URL(url).pathname;if(u.endsWith("/count"))return Response.json(1);if(u.endsWith("/query")){chromaQuery++;return Response.json({metadatas:[]});}return Response.json({id:"fixture",metadata:{ref}});};
 const adapter=createPrivateChroma("http://127.0.0.1:8000",{request:transport,embedding});
 const k=createKnowledge(db,{vectorAdapter:{replace:async()=>{},search:(...a)=>adapter.search(...a)}});await k.index("ai-agent-fabric",[{relativePath:"README.md",content:"fixture evidence",hash:"fixture"}],ref);
 const result=await k.search("ai-agent-fabric","fixture",{signal:signal.signal});assert.equal(result.status,"unavailable");assert.deepEqual(result.citations,[]);assert.equal(embedCalls,1);assert.equal(chromaQuery,0);
 }finally{db.close();}
});
const limits={chat:{perPrincipal:3,perDeployment:3,maxInputBytes:2000,maxConcurrent:1,maxInputTokens:100,maxOutputTokens:50,maxDailyTokens:450},researcher:{perPrincipal:3,perDeployment:3,maxInputBytes:2000,maxConcurrent:1}};
const owner={machine:"a".repeat(64),boot:"b".repeat(64),namespace:"c".repeat(64),uid:1000,pid:10,start:"123"},other={...owner,pid:20,start:"456"};
const reserve=l=>l.reserve({role:"chat",userId:"fixture",runner:{role:"chat",userId:"fixture"},inputTokenBound:100});
test("stale lease recovery requires explicit dead proof, does not release spent quota; alive/unprovable and legacy reservations remain blocked",()=>{
 const db=new DatabaseSync(":memory:");try{const a=createWorkloadLedger(db,{limits,leaseOwner:owner,ownerStatus:()=>"alive"});const old=reserve(a);assert(old.allowed);
 const alive=createWorkloadLedger(db,{limits,leaseOwner:other,ownerStatus:()=>"alive"});assert.equal(alive.remaining("chat",{userId:"fixture"}).concurrencyAvailable,false);
 const unknown=createWorkloadLedger(db,{limits,leaseOwner:other,ownerStatus:()=>"unknown"});assert.equal(unknown.recoverAbandoned(),0);
 const dead=createWorkloadLedger(db,{limits,leaseOwner:other,ownerStatus:()=> "dead"});assert.equal(db.prepare("SELECT status FROM local_workload_ledger WHERE id=?").get(old.id).status,"failed");assert.equal(dead.remaining("chat",{userId:"fixture"}).requests,2);assert.equal(db.prepare("SELECT actual_input_tokens FROM local_workload_ledger WHERE id=?").get(old.id).actual_input_tokens,null);assert.equal(a.finalize(old,"complete"),false);
 const fresh=reserve(dead);assert(fresh.allowed);assert(dead.finalize(fresh,"complete"));
 const legacy=createWorkloadLedger(db,{limits,leaseOwner:null});const legacyRow=reserve(legacy);assert(legacyRow.allowed);assert.equal(dead.recoverAbandoned(),0);assert.equal(dead.remaining("chat",{userId:"fixture"}).concurrencyAvailable,false);
 }finally{db.close();}
});
test("real Linux lease owner stays active until child process dies; reserve charged once after recovery",{skip:process.platform!=="linux"},async()=>{
 const fs=require("node:fs"),os=require("node:os"),p=require("node:path"),{spawn}=require("node:child_process"),{once}=require("node:events");const dir=fs.mkdtempSync(p.join(os.tmpdir(),"pb-lease-fixture-")),file=p.join(dir,"ledger.sqlite"),modulePath=p.resolve(__dirname,"../shared/workload-ledger.js");
 const child=spawn(process.execPath,["-e",'const {DatabaseSync}=require("node:sqlite"),{createWorkloadLedger}=require(process.argv[1]);const d=new DatabaseSync(process.argv[2]),l=createWorkloadLedger(d,{limits:JSON.parse(process.argv[3])});const r=l.reserve({role:"chat",userId:"fixture",runner:{role:"chat",userId:"fixture"},inputTokenBound:100});console.log(JSON.stringify(r));setInterval(()=>{},1000);',modulePath,file,JSON.stringify(limits)],{stdio:["ignore","pipe","ignore"]});let db;
 try{const [chunk]=await once(child.stdout,"data");const r=JSON.parse(chunk);assert(r.allowed);db=new DatabaseSync(file);const active=createWorkloadLedger(db,{limits});assert.equal(active.remaining("chat",{userId:"fixture"}).concurrencyAvailable,false);child.kill("SIGTERM");await once(child,"exit");assert.equal(active.recoverAbandoned(),1);const remaining=active.remaining("chat",{userId:"fixture"});assert.equal(remaining.requests,2);assert.equal(remaining.concurrencyAvailable,true);assert.equal(db.prepare("SELECT status FROM local_workload_ledger WHERE id=?").get(r.id).status,"failed");}finally{if(child.exitCode===null&&!child.killed)child.kill("SIGTERM");db?.close();}
});