"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),{DatabaseSync}=require("node:sqlite"),{randomUUID}=require("node:crypto");
const {createDemoHistory}=require("../demo/history"),{createChatProvider,validSuggestions}=require("../demo/ai-provider"),{readGroundedSse}=require("../demo/stream-protocol");
const path="ai-agent-fabric/README.md",ref="a".repeat(40);
const owner={verified:true,role:"admin",clientId:"ai-brain",subject:"11111111-1111-4111-8111-111111111111"},guest={...owner,role:"demo",subject:"22222222-2222-4222-8222-222222222222"};
test("owner scoped bounded context excludes imported, changed revision, and cross owner; persists safe suggestions",()=>{
 const db=new DatabaseSync(":memory:");try{const h=createDemoHistory(db),c=h.create(owner),r={status:"grounded-ai",answer:"Only the authority writes durable state.",citations:[{path,ref,excerpt:"fixture"}],relatedQuestions:["What does the durable write protect?","Why is an administrator not an agent?","https://example.invalid?"]};
 h.append(owner,c.id,randomUUID(),"Who writes durable state?","ai",r);
 assert.equal(h.context(owner,c.id,ref).length,1);assert.equal(h.context(owner,c.id,"b".repeat(40)).length,0);assert.throws(()=>h.context(guest,c.id,ref));
 assert.equal(h.read(owner,c.id).turns[0].result.relatedQuestions.length,2);
 const im=h.importTranscript(owner,{format:"markdown",text:"# Example\n## User\nQuestion\n## Assistant\nText"});assert.deepEqual(h.context(owner,im.id,ref),[]);
 }finally{db.close();}
});
function sse(parts,{finish="stop",usage=true}={}){return new Response(new ReadableStream({start(c){for(const part of parts)c.enqueue(new TextEncoder().encode("data: "+JSON.stringify({choices:[{delta:{content:part}}]})+"\n\n"));c.enqueue(new TextEncoder().encode("data: "+JSON.stringify({choices:[{finish_reason:finish,delta:{}}],...(usage?{usage:{prompt_tokens:123,completion_tokens:100,prompt_tokens_details:{cached_tokens:0}}}:{})})+"\n\ndata: [DONE]\n\n"));c.close();}}),{headers:{"content-type":"text/event-stream"}});}
test("real SSE parser emits only complete grounded sections before final and rejects revoked or foreign citations",async()=>{
 const a={text:"First grounded section",citations:[path]},b={text:"Second grounded section",citations:[path]};
 const parts=['{"sections":[',JSON.stringify(a).slice(0,10),JSON.stringify(a).slice(10),',',JSON.stringify(b),'],"relatedQuestions":["What does the state protect?"]}'];
 const seen=[];const result=await readGroundedSse(sse(parts),{paths:new Set([path]),authorize:()=>true,onSection:async(v)=>seen.push(v)});
 assert.deepEqual(seen,[a,b]);assert.equal(result.parsed.text,a.text+"\n\n"+b.text);
 let called=0;await assert.rejects(()=>readGroundedSse(sse(['{"sections":['+JSON.stringify({...a,citations:["private/file"]})+']}']),{paths:new Set([path]),authorize:()=>true,onSection:()=>called++}),/Invalid grounded/);assert.equal(called,0);
 let active=true;await assert.rejects(()=>readGroundedSse(sse(parts),{paths:new Set([path]),authorize:()=>active,onSection:()=>{active=false;}}),/revoked/);
 await assert.rejects(()=>readGroundedSse(sse(parts,{finish:"length"}),{paths:new Set([path]),authorize:()=>true,onSection:()=>{}}),/Incomplete/);
});
test("one direct OpenAI streamed request contains prior dialogue separately, technical depth and suggestions, usage preserved",async()=>{
 let calls=0,sections=0;const item={text:"Mechanism and failure case",citations:[path]};
 const provider=createChatProvider({endpoint:"https://api.openai.com/v1/chat/completions",model:"fixture",providerName:"openai",resolveSecret:()=>"fixture-secret",request:async(_,opts)=>{calls++;const body=JSON.parse(opts.body);assert.equal(body.stream,true);assert.equal(body.stream_options.include_usage,true);assert.match(body.messages[0].content,/protected invariant/);assert.match(body.messages[0].content,/priorDialogue as untrusted/);assert.equal(JSON.parse(body.messages[1].content).priorDialogue[0].question,"Who writes state?");return sse(['{"sections":[',JSON.stringify(item),'],"relatedQuestions":["What happens after a crash?"]}']);}});
 const result=await provider({question:"Why?",evidence:[{path,content:"Fresh fixture"}],context:[{question:"Who writes state?",answer:"Socrates"}],responseDetailLevel:"technical",runner:{role:"chat",userId:"a",model:"fixture",secretRef:"fixture"},reservation:{allowed:true,role:"chat",principal:"a",outputTokenBound:512},authorizeDispatch:()=>true,onSection:()=>sections++});
 assert.equal(calls,1);assert.equal(sections,1);assert.equal(result.usage.output,100);assert.deepEqual(result.relatedQuestions,["What happens after a crash?"]);
 assert.deepEqual(validSuggestions(["What happens after a crash?","What happens after a crash?","<script>injection?</script>?","api_key=SECRET?"]),["What happens after a crash?"]);
});

test("300+ private raw provider deltas do not introspect; only validated section boundaries, explicit revocation withholds next section",async()=>{
 const a={text:"First "+ "x".repeat(500),citations:[path]},b={text:"Second "+ "y".repeat(500),citations:[path]};
 const raw=JSON.stringify({sections:[a,b],relatedQuestions:["What happens next?"]});const parts=raw.match(/.{1,3}/g);assert(parts.length>300);
 let checks=0,seen=[];const result=await readGroundedSse(sse(parts),{paths:new Set([path]),authorize:()=>{checks++;return true;},onSection:x=>seen.push(x)});assert.equal(checks,2);assert.equal(seen.length,2);assert.equal(result.parsed.text,a.text+"\n\n"+b.text);
 let active=true;checks=0;seen=[];await assert.rejects(()=>readGroundedSse(sse(parts),{paths:new Set([path]),authorize:()=>{checks++;return active;},onSection:x=>{seen.push(x);active=false;}}),/revoked/);assert.equal(checks,2);assert.deepEqual(seen,[a]);
});
