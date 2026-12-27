"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),os=require("node:os"),net=require("node:net"),{execFileSync}=require("node:child_process"),{randomUUID}=require("node:crypto");
const {startLocalWorkspace,initializeRuntime}=require("../standalone");
const {createHandler}=require("../demo");
async function port(){
 const server=net.createServer();await new Promise((ok,fail)=>{server.once("error",fail);server.listen(0,"127.0.0.1",ok);});
 const value=server.address().port;await new Promise(ok=>server.close(ok));return value;
}
const git=(cwd,...args)=>execFileSync("git",args,{cwd,encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim();
async function fixture(t,vector={mode:"disabled"}){
 const base=fs.mkdtempSync(path.join(os.tmpdir(),"pb-standalone-")),sourceRoot=path.join(base,"sources"),checkoutDir=path.join(sourceRoot,"orchid"),runtimeDir=path.join(base,"runtime");
 t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 fs.mkdirSync(checkoutDir,{recursive:true});
 git(checkoutDir,"init","-q");git(checkoutDir,"config","user.name","Fixture");git(checkoutDir,"config","user.email","fixture@example.invalid");
 fs.writeFileSync(path.join(checkoutDir,"README.md"),"Orchid architecture supports an independent processor module.\n");
 fs.writeFileSync(path.join(checkoutDir,"processor.js"),'const {helper}=require("./helper");\nfunction orchidProcessor(){return helper();}\nmodule.exports={orchidProcessor};\n');
 fs.writeFileSync(path.join(checkoutDir,"helper.js"),'function helper(){return "orchid";} module.exports={helper};\n');
 git(checkoutDir,"add",".");git(checkoutDir,"commit","-qm","fixture");
 const {accessKey}=initializeRuntime(runtimeDir);
 return {accessKey,config:{runtimeDir,origin:"http://127.0.0.1:"+await port(),source:{approvedSource:true,slug:"orchid-project",sourceRoot,checkoutDir,ref:git(checkoutDir,"rev-parse","HEAD"),expectedOrigin:null},vector}};
}
const password="synthetic private workspace password";
function requests(origin){
 let cookie="",csrf="";
 async function get(route,extra={}){return fetch(origin+route,{redirect:"manual",headers:{...(cookie?{Cookie:cookie}:{}),...extra}});}
 async function post(route,body={},extra={}){return fetch(origin+route,{method:"POST",redirect:"manual",headers:{"Content-Type":"application/json",Origin:origin,...(cookie?{Cookie:cookie}:{}),...(csrf?{"X-AI-Brain-CSRF":csrf}:{}),...extra},body:JSON.stringify(body)});}
 async function login(accessKey,password=false){const response=await post(password?"/auth/local/password/login":"/auth/local/login",password?{password:accessKey}:{accessKey});assert.equal(response.status,200);const payload=await response.json();csrf=payload.csrf;cookie=response.headers.get("set-cookie").split(";")[0];return payload;}
 async function finishSetup(accessKey){await login(accessKey);const response=await post("/auth/local/password/setup",{password});assert.equal(response.status,200);assert.equal((await response.json()).status,"sign-in-required");await login(password,true);}
 return {get,post,login,finishSetup};
}
test("standalone clean local workspace starts real FTS/graph, private owner login, arbitrary citations and restart persistence",async t=>{
 const {config,accessKey}=await fixture(t);
 let workspace=await startLocalWorkspace(config);t.after(()=>workspace.close());
 const client=requests(config.origin),before=await client.get("/");
 assert.equal(before.status,200);const login=await before.text();assert(login.includes("Local owner sign in"));assert(!login.includes("Try the demo"));assert(!login.includes("Email Authentication"));assert(!login.includes(accessKey));
 assert.equal((await client.get("/auth/status")).status,200);
 assert.equal((await client.post("/search",{question:"orchid"})).status,401);
 assert.equal((await client.post("/auth/chats/list")).status,401);
 assert.equal((await client.post("/auth/start",{email:"fixture@example.invalid"})).status,404);
 assert.equal((await client.post("/auth/local/login",{accessKey:"x".repeat(43)})).status,401);
 assert.equal((await client.get("/",{"X-Forwarded-For":"127.0.0.1"})).status,403);
 await client.finishSetup(accessKey);
 const chatPage=await client.get("/");const html=await chatPage.text();assert(html.includes('data-workspace="local"'));assert(html.includes("Local source: orchid-project"));assert(!html.includes("What is AI Agent Fabric architecture?"));assert(!html.includes("public AI Agent Fabric"));
 assert.equal((await client.get("/admin")).status,404);assert.equal((await client.get("/dashboard")).status,404);
 const chat=(await (await client.post("/auth/chats/create")).json()).chat;
 const query={question:"orchidProcessor",mode:"retrieval",chatId:chat.id,requestId:randomUUID()};
 const result=await client.post("/search",query);assert.equal(result.status,200);const saved=await result.json();
 assert.equal(saved.status,"retrieval-only");assert.equal(saved.answer,null);assert.equal(saved.retrievalStatus.vector,"unavailable");assert.equal(saved.retrievalStatus.fts,"ready");assert.equal(saved.retrievalStatus.graph,"ready");assert(saved.vectorMode.startsWith("disabled"));assert(saved.citations.length>0);
 assert(saved.citations.every(c=>c.path.startsWith("orchid-project/")&&c.ref===config.source.ref));assert(saved.graph.some(e=>e.source==="orchid-project/processor.js"&&e.target==="orchid-project/helper.js"));
 const file=await client.post("/source/read",{path:saved.citations[0].path,ref:config.source.ref});assert.equal(file.status,200);assert((await file.json()).text.includes("orchid"));
 for(const bad of ["other/README.md","orchid-project/../README.md"])assert.notEqual((await client.post("/source/read",{path:bad,ref:config.source.ref})).status,200);
 assert.notEqual((await client.post("/source/read",{path:saved.citations[0].path,ref:"b".repeat(40)})).status,200);
 assert.notEqual((await client.post("/search",{...query,requestId:randomUUID(),mode:"ai"})).status,200);
 assert.equal((await client.post("/search",{...query,requestId:randomUUID()},{"X-AI-Brain-CSRF":"!wrong"})).status,401);
 assert.equal((await client.post("/auth/chats/get",{id:chat.id},{Origin:"http://example.invalid"})).status,403);
 await workspace.close();workspace=await startLocalWorkspace(config);
 assert.equal((await client.get("/auth/session")).status,401);
 await client.login(password,true);
 const history=await (await client.post("/auth/chats/get",{id:chat.id})).json();assert.equal(history.turns.length,1);assert.equal(history.turns[0].result.citations[0].path,saved.citations[0].path);
 await workspace.close();
 await assert.rejects(()=>startLocalWorkspace({...config,source:{...config.source,slug:"different-project"}}),/Runtime already belongs/);
});
test("standalone refuses unapproved source, dirty source, wrong ref, non-local origin and hosted handler override",async t=>{
 const {config}=await fixture(t);
 await assert.rejects(()=>startLocalWorkspace({...config,source:{...config.source,approvedSource:false}}),/Explicit approved/);
 await assert.rejects(()=>startLocalWorkspace({...config,origin:"http://0.0.0.0:8080"}),/loopback|127/);
 await assert.rejects(()=>startLocalWorkspace({...config,source:{...config.source,ref:"f".repeat(40)}}),/mismatch/);
 fs.appendFileSync(path.join(config.source.checkoutDir,"README.md"),"dirty");
 await assert.rejects(()=>startLocalWorkspace(config),/clean/);
 assert.throws(()=>createHandler({auth:{method:"email-otp"},knowledge:{},history:{},localWorkspace:{sourceSlug:"other",loginHtml:"",renderChat:s=>s}}),/local-only/);
});
test("explicit Chroma mode uses isolated namespaced protocol fixture, not live semantic retrieval",async t=>{
 const {config,accessKey}=await fixture(t,{mode:"lexical-chroma",url:"http://127.0.0.1:8000/"});
 let collection=null,stored=[],names=[];
 const transport=async(url,opts)=>{
  const route=new URL(url).pathname,body=opts.body?JSON.parse(opts.body):null,reply=(status,v)=>new Response(JSON.stringify(v),{status});
  if(opts.method==="GET"&&/\/pb-local-[a-f0-9]{16}-orchid-project$/.test(route)){names.push(route);return collection?reply(200,collection):reply(404,{});}
  if(opts.method==="POST"&&route.endsWith("/collections")){assert.match(body.name,/^pb-local-[a-f0-9]{16}-orchid-project$/);collection={id:"fixture",metadata:body.metadata};return reply(200,collection);}
  if(route.endsWith("/upsert")){stored.push(...body.metadatas);return reply(200,{});}
  if(route.endsWith("/count"))return reply(200,stored.length);
  if(route.endsWith("/query"))return reply(200,{metadatas:[stored]});
  throw Error("Unexpected Chroma fixture request");
 };
 const workspace=await startLocalWorkspace(config,{vectorRequest:transport});t.after(()=>workspace.close());
 const client=requests(config.origin);await client.finishSetup(accessKey);const chat=(await (await client.post("/auth/chats/create")).json()).chat;
 const result=await (await client.post("/search",{question:"orchid",chatId:chat.id,requestId:randomUUID()})).json();
 assert.equal(result.retrievalStatus.vector,"ready");assert.match(result.vectorMode,/lexical-hash \(not semantic AI\)/);assert(names.length>0);assert(stored.every(m=>m.path.startsWith("orchid-project/")));await workspace.close();
});

test("real standalone password transition keeps private workspace identity and history after restart",async t=>{
 const {config,accessKey}=await fixture(t);
 let workspace=await startLocalWorkspace(config);t.after(()=>workspace.close());
 const client=requests(config.origin);
 await client.login(accessKey);
 const setup=(await (await client.get("/")).text());assert(setup.includes('id="passwordSetup"'));assert(setup.includes('id="confirmPassword"'));assert(!setup.includes('id="chatLayout"'));
 for(const route of ["/search","/source/read","/auth/chats/create","/auth/chats/list","/auth/profile/get","/auth/provider/status"])assert.equal((await client.post(route)).status,403);
 assert.equal((await client.post("/auth/local/password/setup",{password},{"X-AI-Brain-CSRF":"incorrect"})).status,401);
 assert.equal((await client.post("/auth/local/password/setup",{password:"short"})).status,401);
 assert((await (await client.get("/")).text()).includes('id="passwordSetup"'));
 const done=await client.post("/auth/local/password/setup",{password});assert.equal(done.status,200);
 assert.equal((await done.json()).status,"sign-in-required");
 assert.equal((await client.get("/auth/session")).status,401);
 await client.login(password,true);
 const chat=(await (await client.post("/auth/chats/create")).json()).chat;
 await workspace.close();workspace=await startLocalWorkspace(config);
 assert.equal((await client.post("/auth/local/login",{accessKey})).status,401);
 const status=await (await client.get("/auth/status")).json();assert.equal(status.method,"local-owner-password");
 await client.login(password,true);
 assert.equal((await client.post("/auth/chats/get",{id:chat.id})).status,200);
 await workspace.close();
});

test("interactive installer prepares private config exactly once and recovery preserves owner identity",async t=>{
 const {config}=await fixture(t),{installLocalWorkspace,recoverLocalOwner}=require("../standalone/install");
 const runtimeDir=path.join(path.dirname(config.runtimeDir),"installed"),portNumber=await port(),answers=[config.source.checkoutDir,"installed-project",runtimeDir,String(portNumber),"y"];
 const written=[];
 const installed=await installLocalWorkspace({ask:async()=>answers.shift(),write:line=>written.push(line),verifyAssets:()=>true});
 assert.equal(answers.length,0);assert.equal(installed.config.origin,"http://127.0.0.1:"+portNumber);
 assert.equal(installed.configFile,path.join(runtimeDir,"config.json"));
 assert.equal(fs.statSync(runtimeDir).mode&0o077,0);assert.equal(fs.statSync(installed.configFile).mode&0o077,0);
 const source=JSON.parse(fs.readFileSync(installed.configFile,"utf8"));assert.deepEqual(source,installed.config);
 const ownerBefore=JSON.parse(fs.readFileSync(path.join(runtimeDir,"local-owner.json"),"utf8"));
 for(const file of fs.readdirSync(runtimeDir))assert(!fs.readFileSync(path.join(runtimeDir,file),"utf8").includes(installed.accessKey));
 assert(!written.join("\n").includes(installed.accessKey));
 const retry=[config.source.checkoutDir,"other-project",runtimeDir];await assert.rejects(()=>installLocalWorkspace({ask:async()=>retry.shift(),write:()=>{},verifyAssets:()=>true}),/Runtime already exists/);
 assert.deepEqual(JSON.parse(fs.readFileSync(path.join(runtimeDir,"local-owner.json"),"utf8")),ownerBefore);
 let workspace=await startLocalWorkspace(source);const client=requests(source.origin);
 try{
  await client.finishSetup(installed.accessKey);assert.throws(()=>recoverLocalOwner(runtimeDir),/Stop the workspace first/);
  const chat=(await (await client.post("/auth/chats/create")).json()).chat;await workspace.close();
  const recovered=recoverLocalOwner(runtimeDir);assert.notEqual(recovered.accessKey,installed.accessKey);
  const newOwner=JSON.parse(fs.readFileSync(path.join(runtimeDir,"local-owner.json"),"utf8"));assert.equal(newOwner.subject,ownerBefore.subject);
  workspace=await startLocalWorkspace(source);
  assert.equal((await client.post("/auth/local/password/login",{password})).status,401);
  await client.finishSetup(recovered.accessKey);
  assert.equal((await client.post("/auth/chats/get",{id:chat.id})).status,200);
 }finally{await workspace.close();}
});
test("installer cancellation, wrong port, dirty source, missing assets and download retry leave runtime untouched until successful",async t=>{
 const {config}=await fixture(t),{installLocalWorkspace}=require("../standalone/install");
 const runtimeDir=path.join(path.dirname(config.runtimeDir),"new-install"),portNumber=await port();
 async function attempt(tail,options={},portText=String(portNumber)){
  const answers=[config.source.checkoutDir,"new-project",runtimeDir,portText,...tail];
  return installLocalWorkspace({ask:async()=>answers.shift(),write:()=>{},verifyAssets:()=>true,...options});
 }
 await assert.rejects(()=>attempt(["y"],{},"80"),/port from 1024/);assert(!fs.existsSync(runtimeDir));
 await assert.rejects(()=>attempt(["n"]),/approval declined/);assert(!fs.existsSync(runtimeDir));
 let downloads=0;await assert.rejects(()=>attempt(["y","n"],{verifyAssets:()=>false,downloadAssets:()=>{downloads++;return true;}}),/assets unavailable/);assert.equal(downloads,0);assert(!fs.existsSync(runtimeDir));
 await assert.rejects(()=>attempt(["y","y"],{verifyAssets:()=>false,downloadAssets:()=>{downloads++;return false;}}),/verification failed/);assert.equal(downloads,1);assert(!fs.existsSync(runtimeDir));
 const readme=path.join(config.source.checkoutDir,"README.md"),original=fs.readFileSync(readme);
 fs.appendFileSync(readme,"dirty");await assert.rejects(()=>attempt(["y"]),/clean Git checkout/);assert(!fs.existsSync(runtimeDir));fs.writeFileSync(readme,original);
 const occupied=net.createServer();await new Promise(resolve=>occupied.listen(portNumber,"127.0.0.1",resolve));
 try{await assert.rejects(()=>attempt(["y"]),/port is already unavailable/);assert(!fs.existsSync(runtimeDir));}finally{await new Promise(resolve=>occupied.close(resolve));}
 let checks=0;
 const installed=await attempt(["y","y"],{verifyAssets:()=>++checks>1,downloadAssets:()=>{downloads++;return true;}});
 assert.equal(downloads,2);assert.equal(installed.config.runtimeDir,runtimeDir);assert(fs.existsSync(installed.configFile));
});

test("password setup browser controller requires matching password and CSRF and performs fresh sign-in",async()=>{
 const vm=require("node:vm"),elements={};
 for(const id of ["passwordSetup","newPassword","confirmPassword","setupStatus","setupCancel","submit"]){
  elements[id]={value:"",textContent:"",disabled:false,events:{},addEventListener(name,fn){this.events[name]=fn;},focus(){}};
 }
 elements.passwordSetup.querySelector=()=>elements.submit;
 const calls=[],navigations=[],csrf="C".repeat(43);
 const fetch=async(url,options)=>{calls.push({url,options});return {ok:true,status:200,json:async()=>url==="/auth/session"?{status:"authenticated",csrf}:{status:"sign-in-required"}};};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,"../standalone/ui-password-setup.js"),"utf8"),{document:{getElementById:id=>elements[id]},fetch,location:{replace:url=>navigations.push(url)}});
 await new Promise(resolve=>setImmediate(resolve));
 elements.newPassword.value=password;elements.confirmPassword.value="different";await elements.passwordSetup.events.submit({preventDefault(){}});
 assert.equal(calls.length,1);assert.equal(elements.newPassword.value,"");assert.equal(elements.confirmPassword.value,"");assert.match(elements.setupStatus.textContent,/do not match/);
 elements.newPassword.value=password;elements.confirmPassword.value=password;await elements.passwordSetup.events.submit({preventDefault(){}});
 assert.equal(calls[1].url,"/auth/local/password/setup");assert.equal(calls[1].options.headers["X-AI-Brain-CSRF"],csrf);assert.deepEqual(JSON.parse(calls[1].options.body),{password});assert.deepEqual(navigations,["/login"]);assert.equal(elements.newPassword.value,"");assert.equal(elements.confirmPassword.value,"");
});

test("local Project Settings requires durable owner, saves independent workloads, rejects raw/missing credentials and persists safely",async t=>{
 const {config,accessKey}=await fixture(t);
 const secret="synthetic-private-chat-credential",researchSecret="synthetic-private-research-credential",workloadEnv={CHAT_AI_API_KEY:secret};
 let workspace=await startLocalWorkspace(config,{workloadEnv});const client=requests(config.origin);
 const model=(overrides={})=>({enabled:true,provider:"openai-compatible",model:"fixture-model",endpoint:"https://fixture.example.invalid/v1/chat/completions",credential:"environment",allowHttpLoopback:false,timeoutMs:10000,budget:{perDeployment:20,perPrincipal:10,maxInputTokens:8192,maxOutputTokens:1024,maxDailyTokens:24000},...overrides});
 try{
  assert.equal((await client.get("/settings")).status,302);
  assert.equal((await client.post("/local/settings/get")).status,401);
  await client.login(accessKey);
  assert.equal((await client.get("/settings")).status,302);
  assert.equal((await client.post("/local/settings/get")).status,403);
  const setup=await client.post("/auth/local/password/setup",{password});assert.equal(setup.status,200);await client.login(password,true);
  assert.equal((await client.post("/local/settings/get",{},{"X-AI-Brain-CSRF":"wrong"})).status,401);
  assert.equal((await client.post("/local/settings/get",{},{Origin:"https://other.invalid"})).status,403);
  assert.equal((await client.get("/settings",{"X-Forwarded-For":"127.0.0.1"})).status,403);
  const page=await (await client.get("/settings")).text();assert(page.includes("Project Settings"));assert(page.includes("Chat and Researcher execution are not enabled"));assert(page.includes('id="passwordChange"'));assert(page.includes("About &amp; notices"));assert(!page.includes(secret));
  const chatPage=await (await client.get("/")).text();assert(chatPage.includes('id="localSettingsNav" href="/settings"'));
  const base=await (await client.post("/local/settings/get")).json();
  assert.equal(base.source.slug,config.source.slug);assert.equal(base.source.ref,config.source.ref);assert.equal(base.source.indexStatus,"ready");
  for(const role of ["chat","researcher"]){assert.equal(base.workloads[role].enabled,false);assert.equal(base.workloads[role].runtimeEnabled,false);assert.equal(base.workloads[role].externallyVerified,false);}
  const save=(role,version,settings)=>client.post("/local/settings/save",{role,version,settings});
  const missing=await save("researcher",0,model());assert.equal(missing.status,422);
  assert.equal((await save("chat",0,model({model:secret}))).status,422);
  assert.equal((await save("chat",0,model({apiKey:secret}))).status,422);
  assert.equal((await save("chat",0,model({endpoint:"https://fixture.example.invalid/v1/"+secret+"/chat/completions"}))).status,422);
  const chatSaved=await save("chat",0,model()),chatBody=await chatSaved.json();assert.equal(chatSaved.status,200);assert.equal(chatBody.workloads.chat.configurationComplete,true);assert.equal(chatBody.workloads.chat.runtimeEnabled,false);assert.equal(chatBody.workloads.researcher.enabled,false);assert(!JSON.stringify(chatBody).includes(secret));
  assert.equal((await save("chat",0,model({model:"stale"}))).status,409);
  const credentialDir=path.join(config.runtimeDir,"credentials");fs.mkdirSync(credentialDir,{mode:0o700});const researcherFile=path.join(credentialDir,"researcher.credential");fs.writeFileSync(researcherFile,researchSecret,{mode:0o600});
  const researchSaved=await save("researcher",0,model({credential:"private-file",model:"research-model",endpoint:"https://research.example.invalid/v1/chat/completions",budget:{...model().budget,perDeployment:5,perPrincipal:5}}));assert.equal(researchSaved.status,200);
  const saved=await researchSaved.json();assert.equal(saved.workloads.researcher.configurationComplete,true);assert.equal(saved.workloads.researcher.model,"research-model");assert(!JSON.stringify(saved).includes(researchSecret));
  assert.equal(saved.workloads.chat.model,"fixture-model");
  fs.chmodSync(researcherFile,0o644);assert.equal((await (await client.post("/local/settings/get")).json()).workloads.researcher.credentialConfigured,false);fs.chmodSync(researcherFile,0o600);
  const chat=(await (await client.post("/auth/chats/create")).json()).chat;assert.notEqual((await client.post("/search",{mode:"ai",question:"orchid",chatId:chat.id,requestId:randomUUID()})).status,200);
  await workspace.close();workspace=await startLocalWorkspace(config,{workloadEnv:{}});await client.login(password,true);
  const persisted=await (await client.post("/local/settings/get")).json();assert.equal(persisted.workloads.chat.model,"fixture-model");assert.equal(persisted.workloads.chat.credentialConfigured,false);assert.equal(persisted.workloads.researcher.credentialConfigured,true);
  const disabled=await (await save("chat",1,{enabled:false})).json();assert.equal(disabled.workloads.chat.enabled,false);assert.equal(disabled.workloads.researcher.enabled,true);
  const nextPassword="synthetic replacement owner password";const changed=await client.post("/auth/local/password/change",{currentPassword:password,password:nextPassword});assert.equal(changed.status,200);
  assert.equal((await client.post("/local/settings/get")).status,401);await client.login(nextPassword,true);assert.equal((await client.post("/local/settings/get")).status,200);
 }finally{await workspace.close();}
});

test("settings route denies wrong principal and non-admin identity, even if an adapter reports a valid session",async()=>{
 const {DatabaseSync}=require("node:sqlite"),{createProjectSettings}=require("../standalone/project-settings");const db=new DatabaseSync(":memory:");
 try{
  let identity={verified:true,role:"demo",subject:"owner",clientId:"ai-brain",identityProvider:"local-owner"};
  const auth={method:"local-owner-key",cookieName:"pb-local-session-8080",checkRequest(){},getAdminSubject:()=>"owner",status:()=>({passwordSetupRequired:false}),authenticate:async()=>identity,resume:async()=>({identity,csrf:"X".repeat(43)})};
  const route=createProjectSettings({db,auth,knowledge:{checkpoint:{get:()=>null}},source:{slug:"fixture",ref:"a".repeat(40)},vectorMode:"disabled",runtimeDir:"/tmp",env:{}});
  async function get(){let status;await route.handle({method:"POST",url:"/local/settings/get",headers:{"content-type":"application/json"},async *[Symbol.asyncIterator](){yield "{}";}},{setHeader(){},writeHead(code){status=code;},end(){}});return status;}
  assert.equal(await get(),403);identity={...identity,role:"admin",subject:"other"};assert.equal(await get(),403);identity={...identity,subject:"owner",identityProvider:"hosted"};assert.equal(await get(),403);identity={...identity,identityProvider:"local-owner",verified:false};assert.equal(await get(),403);
 }finally{db.close();}
});
