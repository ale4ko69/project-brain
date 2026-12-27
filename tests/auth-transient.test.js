"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{createAuthAdapter}=require("../demo/auth-adapter"),{createHandler}=require("../demo");
const subject="12345678-1234-1234-1234-123456789abc",challengeId="abcdefab-1234-1234-1234-123456789abc",now=Date.parse("2026-01-01T00:00:00Z"),origin="https://demo.example.invalid",token="A".repeat(43),ref="a".repeat(40);
const env={AUTH_CENTER_ENABLED:"true",AUTH_CENTER_CONTRACT_ACK:"ai-brain-dedicated-client-verified",AUTH_BASE_URL:"https://auth.example.invalid",AUTH_INTROSPECT_BASE_URL:"https://auth.example.invalid",APP_PUBLIC_ORIGIN:origin,AUTH_ISSUER:"fixture-issuer",AUTH_INTROSPECT_SERVICE_TOKEN:"x".repeat(32),ADMIN_EMAIL:"owner@example.invalid"};
const value=c=>c.split(";")[0].split("=")[1];
async function fixture(){
 let condition="ok",calls=0,events=[],elapsed=0,pendingGate=null,verifyCount=0;
 const request=async(url)=>{let p=new URL(url).pathname;
  if(p.endsWith("/challenges"))return Response.json({challengeId,expiresAt:new Date(now+600000).toISOString()});
  if(p.endsWith("/verify"))return Response.json({accountId:subject,email:env.ADMIN_EMAIL,token:(++verifyCount===1?token:"B".repeat(43)),expiresAt:now+3600000});
  calls++;
  if(pendingGate)await pendingGate;
  if(condition==="429-no-header")return new Response("",{status:429});
  if(condition==="429-long")return new Response("",{status:429,headers:{"Retry-After":"60"}});
  if(condition==="429-once"){condition="ok";return new Response("",{status:429,headers:{"Retry-After":"1"}});}
  if(condition==="timeout")throw Error("mock timeout");
  if(condition==="malformed")return new Response("invalid json");
  if(condition==="shape")return Response.json({active:true});
  if(condition==="429"||condition==="503"||condition==="credential")return new Response("",{status:condition==="credential"?401:Number(condition),headers:condition==="429"?{"Retry-After":"1"}:undefined});
  return Response.json({active:condition!=="revoked",accountId:subject,clientId:"ai-brain",audience:condition==="wrong-audience"?"other":"ai-brain",issuer:env.AUTH_ISSUER,expiresAt:now+3600000});
 };
 const adapter=createAuthAdapter({env,request,lookupInvitation:()=>null,clock:()=>now+elapsed,wait:async ms=>{elapsed+=ms;},jitter:()=>0,diagnostic:v=>events.push(v)});
 const challenge=await adapter.start({email:env.ADMIN_EMAIL,requestOrigin:origin,requestKey:"fixture"});
 const s=await adapter.verify({handle:value(challenge.cookie),code:"123456",requestOrigin:origin});
 const args={sessionId:value(s.cookie),csrf:s.csrf,requestOrigin:origin},headers={cookie:"__Host-ai-brain-session="+args.sessionId,"x-ai-brain-csrf":s.csrf,origin,"content-type":"application/json",accept:"application/x-ndjson"};
 return {adapter,args,headers,set:v=>{condition=v;if(v==="ok")elapsed+=5000;},calls:()=>calls,events,advance:ms=>{elapsed+=ms;},addSession:async()=>{const c=await adapter.start({email:env.ADMIN_EMAIL,requestOrigin:origin,requestKey:"fixture-2"});const n=await adapter.verify({handle:value(c.cookie),code:"123456",requestOrigin:origin});return {sessionId:value(n.cookie),csrf:n.csrf,requestOrigin:origin};},hold:()=>{let release;pendingGate=new Promise(r=>release=r);return ()=>{pendingGate=null;release();};}};
}
async function req(handler,f,url="/search",method="POST",body={question:"fixture",mode:"ai"}){
 let status,raw="",headers={};
 await handler({method,url,headers:f.headers,async *[Symbol.asyncIterator](){yield JSON.stringify(body);}}, {setHeader(){},writeHead(code,h){status=code;headers=h||{};},write(v){raw+=v;},end(v){raw+=v||"";}});
 return {status,headers,raw};
}
test("valid local session survives every transient introspection failure; retries always revalidate, revoked and mismatched identities do not recover",async()=>{
 const f=await fixture();
 for(const kind of ["429","503","timeout","malformed","shape","credential"]){
  f.set(kind);await assert.rejects(()=>f.adapter.authenticate(f.args),e=>e.publicCode==="unavailable");const before=f.calls();
  f.set("ok");assert.equal((await f.adapter.authenticate(f.args)).subject,subject);assert.equal(f.calls(),before+1);
 }
 assert.equal(f.events.filter(e=>e.event==="session-revalidation"&&e.phase==="unavailable").length,6);
 const serialized=JSON.stringify(f.events);assert(!serialized.includes(token));assert(!serialized.includes(subject));assert(!serialized.includes(env.ADMIN_EMAIL));
 f.set("revoked");await assert.rejects(()=>f.adapter.resume(f.args),e=>e.publicCode!=="unavailable");f.set("ok");await assert.rejects(()=>f.adapter.resume(f.args));
 const g=await fixture();g.set("wrong-audience");await assert.rejects(()=>g.adapter.resume(g.args));g.set("ok");await assert.rejects(()=>g.adapter.resume(g.args));
});
test("bootstrap, page and protected APIs report transient 503 instead of redirecting; recovery without a new OTP",async()=>{
 const f=await fixture(),h=createHandler({auth:f.adapter,knowledge:{},profiles:{get:()=>({displayName:"Fixture"})}});
 f.set("timeout");
 for(const [url,method] of [["/auth/session","GET"],["/","GET"],["/preview","GET"],["/auth/profile/get","POST"],["/search","POST"]])assert.equal((await req(h,f,url,method)).status,503,url);
 f.set("ok");assert.equal((await req(h,f,"/auth/session","GET")).status,200);
});
test("stream sends one valid section, fails closed with 503 on temporary revalidation; no extra model call or save, same cookie resumes",async()=>{
 const f=await fixture();let calls=0,saves=0;
 const chat={answer:async(q,{authorized,onSection})=>{calls++;assert(await authorized());await onSection({text:"Verified first section",citations:["ai-agent-fabric/README.md"]});f.set("429");assert.equal(await authorized(),false);f.set("ok");assert.equal(await authorized(),false);throw Error("Stream access revoked");}};
 const history={completed:()=>null,ensureCapacity(){},append(){saves++;}},h=createHandler({auth:f.adapter,knowledge:{checkpoint:{get:()=>({ref,state:"ready"})}},history,chat});
 const result=await req(h,f);assert.equal(result.status,200);const lines=result.raw.trim().split("\n").map(JSON.parse);assert.equal(lines[0].type,"section");assert.equal(lines[1].type,"error");assert.equal(lines[1].status,503);assert.equal(calls,1);assert.equal(saves,0);assert.equal((await req(h,f,"/auth/session","GET")).status,200);
});
test("explicit revocation during streaming remains 401; source policy change remains 403",async()=>{
 for(const revoke of [true,false]){
  const f=await fixture();let access=1,saves=0;
  const h=createHandler({auth:f.adapter,knowledge:{checkpoint:{get:()=>({ref,state:"ready"})}},history:{completed:()=>null,ensureCapacity(){},append(){saves++;}},sourcePolicy:{proof:()=>access},chat:{answer:async(q,{onSection,authorized})=>{await onSection({text:"Verified section",citations:[]});if(revoke)f.set("revoked");else access=2;assert.equal(await authorized(),false);throw Error("revoked");}}});
  const r=await req(h,f);assert.equal(JSON.parse(r.raw.trim().split("\n").at(-1)).status,revoke?401:403);assert.equal(saves,0);
 }
});
test("only concurrent same-token introspections coalesce; completed success never cached; logout during inflight denies",async()=>{
 const f=await fixture();const before=f.calls(),release=f.hold();
 const a=f.adapter.resume(f.args),b=f.adapter.authenticate(f.args),c=f.adapter.resume(f.args);await new Promise(r=>setImmediate(r));
 assert.equal(f.calls(),before+1);release();await Promise.all([a,b,c]);assert.equal(f.calls(),before+1);
 await f.adapter.resume(f.args);assert.equal(f.calls(),before+2);
 const release2=f.hold(),inflight=f.adapter.resume(f.args);await new Promise(r=>setImmediate(r));await f.adapter.logout(f.args);release2();await assert.rejects(()=>inflight);
});
test("429 bounded backoff, Retry-After long cooldown avoids requests, successful retry does not cache",async()=>{
 const f=await fixture(),before=f.calls();f.set("429-once");assert.equal((await f.adapter.resume(f.args)).identity.subject,subject);assert.equal(f.calls(),before+2);
 await f.adapter.resume(f.args);assert.equal(f.calls(),before+3);
 f.set("429-long");await assert.rejects(()=>f.adapter.resume(f.args),e=>e.publicCode==="unavailable"&&e.upstreamStatus===429);assert.equal(f.calls(),before+4);
 f.set("ok");await assert.rejects(()=>f.adapter.resume(f.args),e=>e.publicCode==="unavailable");assert.equal(f.calls(),before+4);
 f.advance(60000);assert.equal((await f.adapter.resume(f.args)).identity.subject,subject);assert.equal(f.calls(),before+5);
});

test("429 without Retry-After respects central fixed minute, shared negative cooldown across two distinct opaque tokens",async()=>{
 const f=await fixture(),second=await f.addSession(),before=f.calls();
 f.set("429-no-header");await assert.rejects(()=>f.adapter.resume(f.args),e=>e.publicCode==="unavailable"&&e.upstreamStatus===429);assert.equal(f.calls(),before+1);
 f.set("ok");await assert.rejects(()=>f.adapter.resume(second),e=>e.publicCode==="unavailable");assert.equal(f.calls(),before+1);
 f.advance(60000);await f.adapter.resume(second);assert.equal(f.calls(),before+2);await f.adapter.resume(f.args);assert.equal(f.calls(),before+3);
});
test("full HTTP + real chat + knowledge + actual SSE parser stays under central request cap for 300+ deltas",async t=>{
 const f=await fixture(),{DatabaseSync}=require("node:sqlite"),{createKnowledge}=require("../runtime/knowledge"),{createDemoChat}=require("../demo/chat");
 const db=new DatabaseSync(":memory:");try{
 const k=createKnowledge(db,{vectorAdapter:{replace:async()=>{},search:async()=>["ai-agent-fabric/README.md"]}});await k.index("ai-agent-fabric",[{relativePath:"README.md",content:"Fixture durable state documented",hash:"fixture"}],ref);
 const path="ai-agent-fabric/README.md",a={text:"Fixture "+"a".repeat(500),citations:[path]},b={text:"Fixture "+"b".repeat(500),citations:[path]},parts=JSON.stringify({sections:[a,b],relatedQuestions:["What is documented?"]}).match(/.{1,3}/g);assert(parts.length>300);
 let providerCalls=0,saves=0;const chat=createDemoChat({db,knowledge:k,env:{CHAT_AI_ENABLED:"true",CHAT_AI_PROVIDER:"openai",CHAT_AI_MODEL:"fixture",CHAT_AI_ENDPOINT:"https://api.openai.com/v1/chat/completions",CHAT_AI_API_KEY:"fixture",DEMO_AI_POLICY_ACK:"public-fabric-only",CHAT_AI_DAILY_REQUESTS:"2"},request:async()=>{providerCalls++;return new Response(new ReadableStream({start(c){const enc=new TextEncoder();for(const part of parts)c.enqueue(enc.encode("data: "+JSON.stringify({choices:[{delta:{content:part}}]})+"\n\n"));c.enqueue(enc.encode("data: "+JSON.stringify({choices:[{finish_reason:"stop",delta:{}}],usage:{prompt_tokens:200,completion_tokens:300,prompt_tokens_details:{cached_tokens:0}}})+"\n\ndata: [DONE]\n\n"));c.close();}}),{headers:{"content-type":"text/event-stream"}});}});
 const h=createHandler({auth:f.adapter,knowledge:k,chat,history:{completed:()=>null,ensureCapacity(){},append(i,c,r,q,m,result){saves++;return result;}}});
 const before=f.calls(),result=await req(h,f,"/search","POST",{question:"Fixture durable state",mode:"ai"}),count=f.calls()-before;
 const events=result.raw.trim().split("\n").map(JSON.parse);assert.equal(events.filter(x=>x.type==="section").length,2);assert.equal(events.at(-1).type,"final");assert.equal(events.at(-1).result.status,"grounded-ai");assert.equal(providerCalls,1);assert.equal(saves,1);assert(count<=20&&count>=5);t.diagnostic("central introspection calls="+count+", raw deltas="+parts.length+", model requests="+providerCalls);
 }finally{db.close();}
});
