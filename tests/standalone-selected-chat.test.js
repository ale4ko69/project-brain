"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),os=require("node:os"),net=require("node:net"),{once}=require("node:events"),{randomUUID}=require("node:crypto"),{DatabaseSync}=require("node:sqlite");
const {installLocalWorkspace}=require("../standalone/install"),{startLocalWorkspace}=require("../standalone"),{addSource,indexSource,activateSource}=require("../standalone/source-registry");
const PASSWORD="synthetic selected chat password",PREFIX="/local/sources/chats/",CHAT="/local/sources/chat";
async function port(){const s=net.createServer();s.listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(resolve=>s.close(resolve));return p;}
function folder(base,name,text){const dir=path.join(base,name);fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,"README.md"),text);return dir;}
const terminal=(answers=[])=>({ask:async q=>answers.length?answers.shift():/Type ((?:SCAN|REGISTER|INDEX|ACTIVATE) [^:]+):/.exec(q)?.[1]??"",write:()=>{}});
function client(origin){let cookie="",csrf="";async function post(route,body={},headers={}){return fetch(origin+route,{method:"POST",headers:{"Content-Type":"application/json",Origin:origin,Connection:"close",...(cookie?{Cookie:cookie}:{}),...(csrf?{"X-AI-Brain-CSRF":csrf}:{}),...headers},body:JSON.stringify(body)});}async function login(value=PASSWORD,password=true){const r=await post(password?"/auth/local/password/login":"/auth/local/login",password?{password:value}:{accessKey:value});assert.equal(r.status,200);csrf=(await r.json()).csrf;cookie=r.headers.get("set-cookie").split(";")[0];}return {post,login};}
async function data(res,status=200){assert.equal(res.status,status);return res.json();}
const proof=(p,body={})=>({sourceId:p.sourceId??p.id,ref:p.ref,...body});
function events(response){assert.match(response.headers.get("content-type"),/application\/x-ndjson/);const reader=response.body.getReader(),decoder=new TextDecoder();let pending="";return {async next(){while(!pending.includes("\n")){const {done,value}=await reader.read();if(done)return null;pending+=decoder.decode(value,{stream:true});}const i=pending.indexOf("\n"),line=pending.slice(0,i);pending=pending.slice(i+1);return JSON.parse(line);},cancel:()=>reader.cancel()};}
async function sections(stream){assert.equal((await stream.next()).stage,"retrieving");assert.equal((await stream.next()).stage,"generating");const section=await stream.next();assert.equal(section.type,"section");return section;}
test("selected-source Chat exact history/retrieval, per-source context, real grounded SSE, shared gate, Stop, revocation and one ledger attempt",{skip:process.platform!=="linux"},async t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),"pb-selected-chat-")),source=folder(base,"primary","Orchid primary evidence."),runtime=path.join(base,"runtime"),secret="synthetic-selected-chat-key",calls=[];let workspace,active;
 t.after(async()=>{try{await workspace?.close();}finally{fs.rmSync(base,{recursive:true,force:true});}});
 const answers=[source,"primary",runtime,String(await port()),"y","y"],installed=await installLocalWorkspace({sourceKind:"local-folder",ask:async()=>answers.shift(),write:()=>{},verifyAssets:()=>true}),config=installed.config;
 const model={enabled:true,provider:"openai-compatible",model:"fixture-chat",endpoint:"https://fixture.example.invalid/v1/chat/completions",credential:"environment",allowHttpLoopback:false,timeoutMs:5000,budget:{perDeployment:12,perPrincipal:12,maxInputTokens:16000,maxOutputTokens:256,maxDailyTokens:1000000}};
 const official={...model,provider:"openai",endpoint:"https://api.openai.com/v1/chat/completions"};
 const workloadRequest=async(url,opts)=>{
  const body=JSON.parse(opts.body),prompt=JSON.parse(body.messages[1].content),evidence=prompt.evidence,p=evidence[0].path;
  assert.equal(opts.headers.Authorization,"Bearer "+secret);assert(evidence.every(e=>e.path.split("/")[0]===p.split("/")[0]));
  calls.push({url,prompt,stream:body.stream===true});const text=p.startsWith("primary/")?"Primary answer.":"Candidate answer.";
  if(!body.stream)return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({text,citations:[p]})}}],usage:{prompt_tokens:100,completion_tokens:12}}));
  assert.equal(body.stream_options.include_usage,true);const enc=new TextEncoder();let controller,cancelled=false;const stream=new ReadableStream({start(c){controller=c;},cancel(){cancelled=true;}});
  const send=x=>controller.enqueue(enc.encode("data: "+JSON.stringify(x)+"\n\n"));
  send({choices:[{delta:{content:'{"sections":['+JSON.stringify({text:"Grounded candidate section.",citations:[p]})}}]});
  active={finish(){send({choices:[{delta:{content:'],"relatedQuestions":[]}'},finish_reason:"stop"}]});send({choices:[],usage:{prompt_tokens:100,completion_tokens:12}});controller.enqueue(enc.encode("data: [DONE]\n\n"));controller.close();},get cancelled(){return cancelled;}};
  return new Response(stream,{headers:{"Content-Type":"text/event-stream"}});
 };
 async function start(){workspace=await startLocalWorkspace(config,{requireInstallerConfig:true,schedulerEnabled:false,workloadEnv:{CHAT_AI_API_KEY:secret},workloadRequest});}
 await start();const a=client(config.origin);await a.login(installed.accessKey,false);assert.equal((await a.post(CHAT,{})).status,401);assert.equal((await a.post("/auth/local/password/setup",{password:PASSWORD})).status,200);await a.login();const primary=(await data(await a.post(PREFIX+"available"))).sources[0];
 const pChat=(await data(await a.post("/auth/chats/create"))).chat;
 await data(await a.post("/local/settings/save",{role:"chat",version:0,settings:model}));const primaryRequest=randomUUID();await data(await a.post("/search",{question:"Primary prior",mode:"ai",chatId:pChat.id,requestId:primaryRequest}));assert.equal(calls.length,1);
 const primaryReplay=await data(await a.post(CHAT,proof(primary,{question:"Primary prior",mode:"ai",chatId:pChat.id,requestId:primaryRequest})));assert.equal(primaryReplay.source.sourceId,primary.sourceId);assert.equal(primaryReplay.answer,"Primary answer.");assert.equal(calls.length,1);
 await workspace.close();
 const dir=folder(base,"candidate","Cedar candidate evidence."),candidate=await addSource({configFile:installed.configFile,...terminal(["local-folder",dir,"candidate","Candidate"])});await indexSource({configFile:installed.configFile,slug:candidate.slug,...terminal()});await activateSource({configFile:installed.configFile,slug:candidate.slug,...terminal()});
 await start();await a.login();const sources=(await data(await a.post(PREFIX+"available"))).sources,selected=sources.find(v=>v.sourceId===candidate.id);assert(selected);
 const cChat=(await data(await a.post(PREFIX+"create",proof(selected)))).chat;
 const query=(question,mode="ai",requestId=randomUUID())=>proof(selected,{chatId:cChat.id,requestId,question,mode});
 const retrieval=query("Cedar","retrieval"),retrieved=await data(await a.post(CHAT,retrieval));assert.equal(retrieved.status,"retrieval-only");assert.equal(retrieved.source.sourceId,candidate.id);assert(retrieved.citations.every(c=>c.path.startsWith("candidate/")&&c.ref===candidate.ref));assert.equal(calls.length,1);
 for(const wrong of [{...query("Cedar"),chatId:pChat.id},{...query("Cedar"),ref:"f".repeat(40)},{...query("Cedar"),sourceId:randomUUID()},{...query("Cedar"),mode:"fallback"}])assert.notEqual((await a.post(CHAT,wrong)).status,200);
 assert.equal((await a.post(CHAT,query("Cedar"),{"X-AI-Brain-CSRF":"bad"})).status,401);assert.equal(calls.length,1);
 const compatible=query("Cedar prior"),stream=events(await a.post(CHAT,compatible,{Accept:"application/x-ndjson"}));const frames=[];for(let frame;frame=await stream.next();)frames.push(frame);assert.deepEqual(frames.map(e=>e.type),["stage","stage","stage","stage","final"]);assert.equal(frames.at(-1).result.answer,"Candidate answer.");assert.equal(calls.length,2);assert.equal(calls[1].stream,false);assert.equal(calls[1].prompt.priorDialogue,undefined);
 await data(await a.post(CHAT,query("What about Cedar?")));assert.equal(calls.length,3);assert.deepEqual(calls[2].prompt.priorDialogue,[{question:"Cedar prior",answer:"Candidate answer."}]);
 await data(await a.post("/local/settings/save",{role:"chat",version:1,settings:official}));
 const firstQuery=query("Cedar stream"),s=events(await a.post(CHAT,firstQuery,{Accept:"application/x-ndjson"})),section=await sections(s);assert.equal(section.sourceId,candidate.id);assert.equal(section.ref,candidate.ref);assert(section.citations.every(p=>p.startsWith("candidate/")));assert.equal(section.text,"Grounded candidate section.");
 assert.equal((await data(await a.post(PREFIX+"get",proof(selected,{id:cChat.id})))).turns.length,3);
 assert.equal((await a.post("/search",{question:"Primary during selected",mode:"ai",chatId:pChat.id,requestId:randomUUID()})).status,429);assert.equal((await a.post(CHAT,firstQuery)).status,429);assert.equal(calls.length,4);
 active.finish();assert.equal((await s.next()).stage,"validating");assert.equal((await s.next()).stage,"saving");const final=await s.next();assert.equal(final.type,"final");assert.equal(final.result.answer,section.text);assert.equal(final.result.source.sourceId,candidate.id);assert.equal(await s.next(),null);
 await data(await a.post("/local/settings/save",{role:"chat",version:2,settings:{enabled:false}}));const replay=await data(await a.post(CHAT,firstQuery));assert.equal(replay.answer,section.text);assert.equal(calls.length,4);assert.equal((await a.post(CHAT,query("New disabled AI request"))).status,503);assert.equal(calls.length,4);
 await data(await a.post("/local/settings/save",{role:"chat",version:3,settings:official}));
 let stopped=events(await a.post(CHAT,query("Stop candidate stream"),{Accept:"application/x-ndjson"}));await sections(stopped);await stopped.cancel();for(let i=0;i<100&&!active.cancelled;i++)await new Promise(r=>setTimeout(r,20));assert(active.cancelled);
 assert.equal((await data(await a.post(PREFIX+"get",proof(selected,{id:cChat.id})))).turns.length,4);
 let revoked=events(await a.post(CHAT,query("Revoke candidate stream"),{Accept:"application/x-ndjson"}));await sections(revoked);
 const db=new DatabaseSync(path.join(runtime,"workspace.sqlite"));try{db.prepare("UPDATE local_source_activation SET enabled=0,version=version+1 WHERE source_id=?").run(candidate.id);}finally{db.close();}
 active.finish();const failed=await revoked.next();assert.equal(failed.type,"error");assert(!JSON.stringify(failed).includes("Grounded candidate section"));assert.equal(await revoked.next(),null);
 assert.equal((await a.post(CHAT,query("Revoked"))).status,403);assert.equal(calls.length,6);
 const inspection=new DatabaseSync(path.join(runtime,"workspace.sqlite"),{readOnly:true});try{const rows=inspection.prepare("SELECT role,status FROM local_workload_ledger ORDER BY rowid").all();assert.equal(rows.length,6);assert(rows.every(r=>r.role==="chat"));assert.deepEqual(rows.map(r=>r.status),["complete","complete","complete","complete","failed","failed"]);assert.equal(inspection.prepare("SELECT count(*) n FROM demo_chat_turns WHERE chat_id=?").get(cChat.id).n,4);}finally{inspection.close();}
 assert.equal((await data(await a.post("/auth/chats/get",{id:pChat.id}))).turns.length,1);await workspace.close();
});
