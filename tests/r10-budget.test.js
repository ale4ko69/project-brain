"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{DatabaseSync}=require("node:sqlite");
const {createDemoInvitations}=require("../demo/invitations"),{createDemoChat}=require("../demo/chat"),{createWorkloadLedger}=require("../shared/workload-ledger"),{options,measure,summarize}=require("../demo/benchmark");
const owner={verified:true,role:"admin",clientId:"ai-brain",subject:"11111111-1111-4111-8111-111111111111"},guest={verified:true,role:"demo",clientId:"ai-brain",subject:"22222222-2222-4222-8222-222222222222",dailyLimit:30};
test("legacy 3/day invitation migration preserves grant and expiry; new default 30, explicit admin edit only",()=>{
 const db=new DatabaseSync(":memory:");try{
  db.exec("CREATE TABLE demo_invitations(email TEXT PRIMARY KEY,subject TEXT,active INTEGER NOT NULL CHECK(active IN(0,1)),expires_at INTEGER NOT NULL,daily_limit INTEGER NOT NULL CHECK(daily_limit BETWEEN 1 AND 10),grant_id TEXT)");
  const expiry=Date.now()+600000;db.prepare("INSERT INTO demo_invitations VALUES(?,?,?,?,?,?)").run("old@example.invalid",guest.subject,1,expiry,3,"fixture-grant");let notices=0;
  const invites=createDemoInvitations(db,{onGrant:()=>notices++});invites.bindIdentity({email:"owner@example.invalid",subject:owner.subject,role:"admin"});
  const old=invites.lookupInvitation("old@example.invalid");assert.equal(old.dailyLimit,3);assert.equal(old.grantId,"fixture-grant");assert.equal(old.expiresAt,expiry);
  assert.equal(invites.create(owner,{email:"old@example.invalid"}).dailyLimit,3);assert.equal(notices,0);
  const fresh=invites.create(owner,{email:"new@example.invalid"});assert.equal(fresh.dailyLimit,30);assert.equal(notices,1);
  assert.throws(()=>invites.updateLimit(guest,{email:"old@example.invalid",dailyLimit:30}));
  const changed=invites.updateLimit(owner,{email:"old@example.invalid",dailyLimit:30});assert.equal(changed.grantId,"fixture-grant");assert.equal(changed.expiresAt,expiry);assert.equal(notices,1);
  assert.throws(()=>invites.create(owner,{email:"over@example.invalid",dailyLimit:101}));
 }finally{db.close();}
});
const env={DEMO_AI_ENABLED:"true",DEMO_AI_POLICY_ACK:"public-fabric-only",DEMO_AI_PROVIDER:"openai",DEMO_AI_MODEL:"gpt-6-luna",DEMO_AI_ENDPOINT:"https://api.openai.com/v1/chat/completions",DEMO_AI_API_KEY:"synthetic-openai-key",DEMO_AI_DAILY_REQUESTS:"30",DEMO_AI_PER_PRINCIPAL_DAILY_REQUESTS:"30",DEMO_AI_MAX_INPUT_TOKENS:"3000",DEMO_AI_MAX_OUTPUT_TOKENS:"128",DEMO_AI_DAILY_TOKEN_CAP:"100000",DEMO_AI_REASONING_EFFORT:"low",DEMO_AI_RETRIEVAL_FALLBACK:"true"};
const knowledge={checkpoint:{get:()=>({state:"ready",ref:"a".repeat(40)})},search:async()=>({status:"retrieval-only",citations:[{path:"ai-agent-fabric/a",excerpt:"public fixture"}]})};
test("direct OpenAI body has official endpoint, max_completion_tokens, low reasoning, no tools; usage and quota fallback recorded",async()=>{
 const db=new DatabaseSync(":memory:");try{
  let calls=0;const request=async(url,opts)=>{calls++;assert.equal(url,env.DEMO_AI_ENDPOINT);const b=JSON.parse(opts.body);assert.equal(b.max_completion_tokens,128);assert.equal(b.reasoning_effort,"low");assert(!("max_tokens" in b));assert(!("tools" in b));return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({text:"grounded",citations:["ai-agent-fabric/a"]})}}],usage:{prompt_tokens:500,completion_tokens:50,prompt_tokens_details:{cached_tokens:100}}}));};
  assert.throws(()=>createDemoChat({db,knowledge,env:{...env,DEMO_AI_ENDPOINT:"https://other.example.invalid/v1/chat/completions"},request}));
  const chat=createDemoChat({db,knowledge,env:{...env,DEMO_AI_DAILY_REQUESTS:"1"},request});assert.equal(chat.capability(guest).remainingRequests,1);
  assert.equal((await chat.answer("q",{identity:guest,authorized:()=>true})).status,"grounded-ai");
  const usage=db.prepare("SELECT role,provider,model,actual_input_tokens,actual_output_tokens,cached_input_tokens,output_token_bound FROM local_workload_ledger").get();assert.equal(usage.role,"chat");assert.equal(usage.provider,"openai");assert.equal(usage.actual_input_tokens,500);assert.equal(usage.actual_output_tokens,50);assert.equal(usage.cached_input_tokens,100);assert.equal(usage.output_token_bound,128);
  const fallback=await chat.answer("q",{identity:guest,authorized:()=>true});assert.equal(fallback.status,"retrieval-only");assert.equal(fallback.fallbackReason,"quota-exhausted");assert.equal(calls,1);assert.equal(chat.capability(guest).remainingRequests,0);
  await assert.rejects(()=>chat.answer("q",{identity:guest,authorized:()=>false}));
 }finally{db.close();}
});
test("provider failure fallback is labeled once, never retries; revoked permission prevents evidence fallback",async()=>{
 const db=new DatabaseSync(":memory:");try{let calls=0,allowed=true;const chat=createDemoChat({db,knowledge,env,request:async()=>{calls++;return new Response("",{status:429});}});
 const fallback=await chat.answer("q",{identity:guest,authorized:()=>allowed});assert.equal(fallback.fallbackReason,"provider-unavailable");assert.equal(calls,1);
 assert.equal(db.prepare("SELECT status FROM local_workload_ledger").get().status,"failed");
 allowed=false;await assert.rejects(()=>chat.answer("q",{identity:guest,authorized:()=>allowed}));assert.equal(calls,1);
 }finally{db.close();}
});
test("aggregate token cap rejects before dispatch; legacy unknown usage charged conservatively",()=>{
 const db=new DatabaseSync(":memory:");try{
 const lim={perPrincipal:30,perDeployment:30,maxInputBytes:24000,maxConcurrent:1,maxInputTokens:1000,maxOutputTokens:100,maxDailyTokens:1100};
 const limits={chat:lim,researcher:lim},ledger=createWorkloadLedger(db,{limits});
 const r=ledger.reserve({role:"chat",userId:"u",runner:{role:"chat",userId:"u"},inputTokenBound:1000});assert(r.allowed);ledger.finalize(r,"failed");
 assert(!ledger.reserve({role:"chat",userId:"v",runner:{role:"chat",userId:"v"},inputTokenBound:1}).allowed);
 assert(ledger.reserve({role:"researcher",runner:{role:"researcher"},inputTokenBound:1000}).allowed);
 }finally{db.close();}
});
test("benchmark bounded 20 once, checkpoints cumulative 10/15/20 and stops on first fallback",async()=>{
 assert.throws(()=>options(["--count","21"]));assert.throws(()=>options(["--execute"]));assert.equal(options([]).execute,false);
 let seq=0,row=null,time=0;const rates={inputRate:1,outputRate:2,cachedRate:0.5};
 const report=await measure({count:20,rates,clock:()=>time,usage:()=>row,answer:async()=>{seq++;time+=10;row={rowid:seq,actual_input_tokens:100,actual_output_tokens:20,cached_input_tokens:10};return {status:"grounded-ai"};}});
 assert.equal(seq,20);assert.deepEqual(report.checkpoints.map(r=>r.requests),[10,15,20]);assert.equal(report.final.totalTokens,2400);assert.equal(report.final.calculatedUsd,0.0027);
 let n=0;const stopped=await measure({count:20,rates,usage:()=>row,answer:async()=>{n++;return {status:"retrieval-only"};}});assert.equal(n,1);assert.equal(stopped.final.measuredRequests,0);assert.equal(stopped.final.calculatedUsd,null);
});
test("manual changed-file enrichment skips unchanged hashes, writes separate grounded notes, no raw index changes",async()=>{
 const {createKnowledge}=require("../runtime/knowledge"),{createDemoResearcher}=require("../demo/researcher"),{createManualEnrichment}=require("../demo/researcher-enrichment"),{createHash}=require("node:crypto");
 const db=new DatabaseSync(":memory:");try{
 const vector={replace:async()=>{},search:async()=>[]},k=createKnowledge(db,{vectorAdapter:vector});
 const hash=text=>createHash("sha256").update(text).digest("hex"),file=(relativePath,content)=>({relativePath,content,hash:hash(content)});
 await k.index("ai-agent-fabric",[file("a.md"," public fixture A"),file("b.md","public fixture B")],"a".repeat(40));
 let calls=0;const researchEnv={DEMO_RESEARCHER_ENABLED:"true",DEMO_RESEARCHER_POLICY_ACK:"public-fabric-only",DEMO_RESEARCHER_PROVIDER:"openai",DEMO_RESEARCHER_MODEL:"gpt-6-luna",DEMO_RESEARCHER_ENDPOINT:"https://api.openai.com/v1/chat/completions",DEMO_RESEARCHER_API_KEY:"synthetic-research-key",DEMO_RESEARCHER_DAILY_REQUESTS:"5",DEMO_RESEARCHER_MAX_OUTPUT_TOKENS:"128"};
 const r=createDemoResearcher({db,knowledge:k,env:researchEnv,request:async(url,opts)=>{calls++;const p=JSON.parse(JSON.parse(opts.body).messages[1].content);assert.equal(p.evidence.length,1);const item=p.evidence[0];return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({text:"grounded note",citations:[item.path]})}}]}));}});
 const e=createManualEnrichment(db,{knowledge:k,researcher:r});assert.equal(e.plan().changed.length,2);
 await assert.rejects(()=>e.enrich({approved:false,count:2,sourceAllowed:()=>true}));assert.equal(calls,0);
 const first=await e.enrich({approved:true,count:1,sourceAllowed:()=>true});assert.equal(first.written,1);assert.equal(first.remaining,1);assert.equal(calls,1);
 await e.enrich({approved:true,count:1,sourceAllowed:()=>true});assert.equal(calls,2);
 await k.index("ai-agent-fabric",[file("a.md"," public fixture A"),file("b.md","changed public B")],"b".repeat(40));
 assert.deepEqual(e.plan().changed.map(x=>x.path),["ai-agent-fabric/b.md"]);await e.enrich({approved:true,count:1,sourceAllowed:()=>true});assert.equal(calls,3);
 assert.equal(db.prepare("SELECT count(*) n FROM demo_generated_file_notes").get().n,2);assert.equal(db.prepare("SELECT count(*) n FROM wiki_search").get().n,2);assert.equal(db.prepare("SELECT count(*) n FROM local_workload_ledger WHERE role='researcher'").get().n,3);
 }finally{db.close();}
});

test("verified administrator exempt only from guest quota; aggregate allowance and token cap never bypassed",async()=>{
 const db=new DatabaseSync(":memory:");try{
 const clock=()=>new Date("2026-12-26T12:00:00Z"),expiry=Date.parse("2027-01-02T12:00:00Z"),invite={...guest,dailyLimit:1,invitationExpiresAt:expiry};let calls=0;
 const chat=createDemoChat({db,knowledge,clock,env:{...env,DEMO_AI_DAILY_REQUESTS:"3",DEMO_AI_PER_PRINCIPAL_DAILY_REQUESTS:"1"},request:async()=>{calls++;return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({text:"grounded",citations:["ai-agent-fabric/a"]})}}]}));}});
 const admin=chat.capability(owner);assert.equal(admin.remainingRequests,3);assert.equal(admin.quota.personalLimit,null);assert.equal(admin.quota.projectDailyLimit,3);
 const own=chat.capability(invite);assert.equal(own.quota.invitationExpiresAt,expiry);assert.equal(own.quota.personalLimit,1);assert.equal(own.quota.resetAt,Date.parse("2026-12-27T00:00:00Z"));assert.equal(own.quota.projectDailyLimit,null);
 assert.equal((await chat.answer("q",{identity:invite,authorized:()=>true})).status,"grounded-ai");assert.equal((await chat.answer("q",{identity:invite,authorized:()=>true})).fallbackReason,"quota-exhausted");
 for(let i=0;i<2;i++)assert.equal((await chat.answer("q",{identity:owner,authorized:()=>true})).status,"grounded-ai");assert.equal((await chat.answer("q",{identity:owner,authorized:()=>true})).fallbackReason,"quota-exhausted");assert.equal(calls,3);assert.equal(chat.capability(owner).remainingRequests,0);assert.equal(chat.capability(invite).quota.personalUsed,1);
 }finally{db.close();}
});