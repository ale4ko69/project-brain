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
function requests(origin){
 let cookie="",csrf="";
 async function get(route,extra={}){return fetch(origin+route,{redirect:"manual",headers:{...(cookie?{Cookie:cookie}:{}),...extra}});}
 async function post(route,body={},extra={}){return fetch(origin+route,{method:"POST",redirect:"manual",headers:{"Content-Type":"application/json",Origin:origin,...(cookie?{Cookie:cookie}:{}),...(csrf?{"X-AI-Brain-CSRF":csrf}:{}),...extra},body:JSON.stringify(body)});}
 async function login(accessKey,password=false){const response=await post(password?"/auth/local/password/login":"/auth/local/login",password?{password:accessKey}:{accessKey});assert.equal(response.status,200);const payload=await response.json();csrf=payload.csrf;cookie=response.headers.get("set-cookie").split(";")[0];return payload;}
 return {get,post,login};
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
 await client.login(accessKey);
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
 await client.login(accessKey);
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
 const client=requests(config.origin);await client.login(accessKey);const chat=(await (await client.post("/auth/chats/create")).json()).chat;
 const result=await (await client.post("/search",{question:"orchid",chatId:chat.id,requestId:randomUUID()})).json();
 assert.equal(result.retrievalStatus.vector,"ready");assert.match(result.vectorMode,/lexical-hash \(not semantic AI\)/);assert(names.length>0);assert(stored.every(m=>m.path.startsWith("orchid-project/")));await workspace.close();
});

test("real standalone password transition keeps private workspace identity and history after restart",async t=>{
 const {config,accessKey}=await fixture(t);
 let workspace=await startLocalWorkspace(config);t.after(()=>workspace.close());
 const client=requests(config.origin),password="synthetic private workspace password";
 await client.login(accessKey);
 const chat=(await (await client.post("/auth/chats/create")).json()).chat;
 const done=await client.post("/auth/local/password/setup",{password});assert.equal(done.status,200);
 assert.equal((await done.json()).status,"sign-in-required");
 assert.equal((await client.get("/auth/session")).status,401);
 await workspace.close();workspace=await startLocalWorkspace(config);
 assert.equal((await client.post("/auth/local/login",{accessKey})).status,401);
 const status=await (await client.get("/auth/status")).json();assert.equal(status.method,"local-owner-password");
 await client.login(password,true);
 assert.equal((await client.post("/auth/chats/get",{id:chat.id})).status,200);
 await workspace.close();
});
