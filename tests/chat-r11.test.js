"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),{DatabaseSync}=require("node:sqlite"),{randomUUID}=require("node:crypto");
const {createDemoHistory}=require("../runtime/history"),{createChatProvider,validSuggestions}=require("../runtime/ai-provider"),{readGroundedSse}=require("../runtime/stream-protocol");
const path="ai-agent-fabric/README.md",ref="a".repeat(40);
const owner={verified:true,role:"admin",clientId:"ai-brain",subject:"11111111-1111-4111-8111-111111111111"},guest={...owner,role:"demo",subject:"22222222-2222-4222-8222-222222222222"};
test("owner scoped bounded context excludes imported, changed revision, and cross owner; persists safe suggestions",()=>{
 const db=new DatabaseSync(":memory:");try{const h=createDemoHistory(db,{sourceSlug:"ai-agent-fabric"}),c=h.create(owner),r={status:"grounded-ai",answer:"Only the authority writes durable state.",citations:[{path,ref,excerpt:"fixture"}],relatedQuestions:["What does the durable write protect?","Why is an administrator not an agent?","https://example.invalid?"]};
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

test("browser NDJSON consumer exposes only real stages, bounded sections, terminal result and elapsed clock",async()=>{
 const {readChatResponse,previewText,elapsedLabel}=require("../ui/assets/ui-chat");
 const enc=new TextEncoder();let controller,notified,finished=false;
 const signal=new AbortController(),events=[];
 const response=new Response(new ReadableStream({start(c){controller=c;}}),{headers:{"Content-Type":"application/x-ndjson"}});
 const sectionReady=new Promise(resolve=>notified=resolve),pending=readChatResponse(response,{signal:signal.signal,onStage:s=>events.push(s),onSection:s=>{events.push(previewText(s));notified();}}).then(x=>{finished=true;return x;});
 const frame=x=>controller.enqueue(enc.encode(JSON.stringify(x)+"\n"));
 frame({type:"stage",stage:"retrieving"});frame({type:"stage",stage:"generating"});frame({type:"stage",stage:"fake-progress"});
 frame({type:"section",text:"```mermaid\nflowchart TD\nA-->B"});await sectionReady;
 assert.equal(finished,false);assert.deepEqual(events,["retrieving","generating","Diagram available after the answer is validated."]);
 frame({type:"stage",stage:"validating"});frame({type:"stage",stage:"saving"});frame({type:"final",status:200,result:{status:"grounded-ai",answer:"Complete"}});controller.close();
 assert.equal((await pending).result.answer,"Complete");assert.deepEqual(events.slice(-2),["validating","saving"]);
 assert.equal(elapsedLabel(65999),"1:05");assert.equal(elapsedLabel(0),"0:00");assert.equal(previewText("ordinary Markdown"),"ordinary Markdown");assert(!previewText("> ~~~mmd\ngraph TD\nsecret").includes("secret"));
 const complete=await readChatResponse(new Response(JSON.stringify({status:"grounded-ai",answer:"Compatible complete"})));
 assert.equal(complete.result.answer,"Compatible complete");
});
test("browser stream disconnect and Stop discard unfinished response; saved recovery only matches exact request",async()=>{
 const {readChatResponse,savedTurn}=require("../ui/assets/ui-chat");let controller,cancelled=false,sectionReady;
 const response=new Response(new ReadableStream({start(c){controller=c;},cancel(){cancelled=true;}}),{headers:{"Content-Type":"application/x-ndjson"}});
 const signal=new AbortController(),ready=new Promise(resolve=>sectionReady=resolve),pending=readChatResponse(response,{signal:signal.signal,onSection:sectionReady});
 controller.enqueue(new TextEncoder().encode(JSON.stringify({type:"section",text:"partial only"})+"\n"));await ready;signal.abort();await assert.rejects(pending,/cancelled|Incomplete/);assert(cancelled);
 const truncated=new Response(JSON.stringify({type:"section",text:"partial"})+"\n",{headers:{"Content-Type":"application/x-ndjson"}});await assert.rejects(readChatResponse(truncated),/Incomplete/);
 const request={chatId:"chat",requestId:"req",question:"Question?",mode:"ai"},turn={requestId:"req",question:"Question?",mode:"ai",result:{status:"grounded-ai",answer:"Saved"}};
 assert.equal(savedTurn({chat:{id:"chat"},turns:[turn]},request),turn);
 for(const value of [{chat:{id:"foreign"},turns:[turn]},{chat:{id:"chat"},turns:[{...turn,requestId:"other"}]},{chat:{id:"chat"},turns:[{...turn,mode:"retrieval"}]},{chat:{id:"chat"},turns:[{...turn,question:"Other?"}]},{chat:{id:"chat"},turns:[{...turn,result:{status:"unavailable"}}]},{chat:{id:"chat"},turns:[]}])assert.equal(savedTurn(value,request),null);
});

test("actual local composer DOM controller stops, removes ephemeral preview and recovers lost final without resubmission",async()=>{
 const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm"),{readChatResponse,previewText,savedTurn,elapsedLabel,chatStages}=require("../ui/assets/ui-chat");
 const source=fs.readFileSync(path.join(__dirname,"../ui/assets/ui-chat.js"),"utf8"),start=source.indexOf(' const stopButton=el("btnStop")'),end=source.indexOf(' input.addEventListener("keydown"',start);
 assert(start>0&&end>start);
 const nodes=[],handlers={},renders=[],queries=[],urls=[],lookup=[],intervals=[];let transport,committed=null,now=1000,cancelled=0;
 function element(tag,cls="",text=""){
  const children=[],classes=new Set((cls||"").split(" ").filter(Boolean)),obj={tag,cls,textContent:text,children,hidden:false,disabled:false,removed:false,events:{},classList:{add:x=>classes.add(x),toggle:(x,v)=>v?classes.add(x):classes.delete(x),contains:x=>classes.has(x)},setAttribute(){},addEventListener:(n,f)=>obj.events[n]=f,append:(...items)=>children.push(...items),remove:()=>{obj.removed=true;},closest:()=>obj,querySelectorAll:()=>[],focus(){}};
  nodes.push(obj);return obj;
 }
 const send=element("button"),stop=element("button"),input=element("textarea");input.value="Question?";stop.hidden=true;
 const form=element("form"),dot=element("span"),messages=element("div");messages.querySelector=()=>null;
 const map={btnStop:stop,chatComposerForm:form,connectionDot:dot,chatHeaderTitle:element("div")},el=id=>map[id];
 const mockFetch=async(_url,opts)=>{urls.push(_url);const request=JSON.parse(opts.body);queries.push(request);let controller;const stream=new ReadableStream({start(c){controller=c;},cancel(){cancelled++;}});transport={frame(x){controller.enqueue(new TextEncoder().encode(JSON.stringify(x)+"\n"));},close(){controller.close();}};return new Response(stream,{headers:{"Content-Type":"application/x-ndjson"}});};
 const context={localWorkspace:true,hostedSelected:false,sourceScope:null,scopeCurrent:scope=>context.sourceScope===scope,staleSource:()=>Error("stale"),showScopedError:()=>{},el,button:send,input,messages,node:element,append:(kind,text)=>element(kind,"bubble",text),mode(){},markdownFragment:text=>element("fragment","",text),clearSelection(){},historyVersion:0,invalidateHistory(){},rememberHistory(){},busy:false,csrf:"fixture",historyReady:true,selectionBusy:false,activeChatId:"chat",answerMode:"ai",generation:0,controller:null,chats:[],readChatResponse,previewText,savedTurn,elapsedLabel,chatStages,AbortController,crypto:{randomUUID:()=>String(queries.length+1)},Date:{now:()=>now},setInterval:fn=>{intervals.push(fn);return intervals.length;},clearInterval(){},fetch:mockFetch,historyPost:async(route,body,scope)=>{lookup.push([route,body,scope]);return {chat:{id:"chat",title:"Recovered",...(scope?{sourceId:scope.sourceId}:{})},...(scope?{source:scope}:{}),turns:committed?[committed]:[]};},render:(result,chatId,requestId)=>renders.push({result,chatId,requestId}),refreshChats:async()=>{},location:{replace(){throw Error("unexpected redirect");}}};
 vm.runInNewContext(source.slice(start,end),context);
 const submit=()=>form.events.submit({preventDefault(){}}),tick=()=>new Promise(resolve=>setImmediate(resolve));
 let pending=submit();await tick();assert.equal(stop.hidden,false);assert.equal(send.hidden,true);
 transport.frame({type:"stage",stage:"retrieving"});transport.frame({type:"stage",stage:"generating"});transport.frame({type:"section",text:"```mermaid\nflowchart TD\nA-->B"});await tick();
 assert(nodes.some(n=>n.textContent==="Generating grounded answer"));assert(nodes.some(n=>n.textContent==="Diagram available after the answer is validated."));assert(!nodes.some(n=>n.textContent.includes("flowchart TD")));
 now=3000;intervals.at(-1)();assert(nodes.some(n=>n.textContent==="0:02"));
 stop.events.click();await pending;assert.equal(cancelled,1);assert.equal(stop.hidden,true);assert.equal(send.hidden,false);assert.equal(renders.length,0);assert(nodes.filter(n=>n.classList.contains("stream-preview")).every(n=>n.removed));assert(nodes.filter(n=>n.cls==="typing-indicator").every(n=>n.removed));
 let check=nodes.filter(n=>n.textContent==="Check saved response").at(-1);await check.events.click();assert.equal(queries.length,1);assert.equal(renders.length,0);assert.equal(lookup.at(-1)[0],"get");
 const selected={sourceId:"a".repeat(8)+"-aaaa-aaaa-aaaa-"+"a".repeat(12),slug:"candidate",ref:"b".repeat(40),primary:false};context.sourceScope=selected;
 input.value="Second?";pending=submit();await tick();const request=queries.at(-1);assert.equal(urls.at(-1),"/local/sources/chat");assert.equal(request.sourceId,selected.sourceId);assert.equal(request.ref,selected.ref);
 transport.frame({type:"section",sourceId:selected.sourceId,ref:selected.ref,citations:["candidate/README.md"],text:"Discard this partial"});await tick();committed={requestId:request.requestId,question:request.question,mode:request.mode,sourceRef:selected.ref,result:{status:"grounded-ai",answer:"Saved final"}};transport.close();await pending;
 assert.equal(renders.length,0);check=nodes.filter(n=>n.textContent==="Check saved response").at(-1);await check.events.click();assert.equal(queries.length,2);assert.equal(renders.length,1);assert.equal(renders[0].result.answer,"Saved final");assert.equal(lookup.at(-1)[0],"get");assert.equal(dot.classList.contains("disconnected"),false);assert.equal(lookup.at(-1)[2],selected);
 input.value="Switch now";pending=submit();await tick();transport.frame({type:"section",sourceId:selected.sourceId,ref:selected.ref,citations:["candidate/README.md"],text:"Old source provisional"});await tick();context.sourceScope={...selected,sourceId:"c".repeat(8)+"-cccc-cccc-cccc-"+"c".repeat(12)};context.generation++;context.controller.abort();await pending;assert.equal(renders.length,1);assert.equal(queries.length,3);assert(nodes.filter(n=>n.classList.contains("stream-preview")).every(n=>n.removed));
});
