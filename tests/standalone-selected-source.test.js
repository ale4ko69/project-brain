"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),os=require("node:os"),net=require("node:net"),http=require("node:http"),{once}=require("node:events"),{randomUUID}=require("node:crypto"),{DatabaseSync}=require("node:sqlite");
const {installLocalWorkspace}=require("../standalone/install"),{startLocalWorkspace}=require("../standalone"),{addSource,indexSource,activateSource,deactivateSource,disableSource,listSources,createSelectedSourceAuthority}=require("../standalone/source-registry"),{createSelectedSourceHttp}=require("../standalone/selected-source-http"),{createLocalOwnerAuth,configureLocalOwnerEmail}=require("../shared/local-owner-auth"),{backupWorkspace,restoreWorkspace}=require("../standalone/workspace-backup"),{createKnowledge}=require("../runtime/knowledge");
const PASSWORD="synthetic selected-source password",NEW_PASSWORD="synthetic replacement selected-source password",PREFIX="/local/sources/",options={skip:process.platform!=="linux"&&"Linux selected-source workspace required"};
async function port(){const s=net.createServer();s.listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(resolve=>s.close(resolve));return p;}
function folder(base,name,text){const dir=path.join(base,name);fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,"README.md"),text);return dir;}
function terminal(answers=[],hook=()=>{}){return {ask:async q=>{if(answers.length)return answers.shift();const m=/Type ((?:SCAN|REGISTER|INDEX|ACTIVATE|DEACTIVATE|DISABLE) [^:]+|BACKUP|RESTORE):/.exec(q);hook(q);return m?.[1]??"";},write:()=>{}};}
function client(origin){let cookie="",csrf="";async function post(route,body={},headers={}){return fetch(origin+route,{method:"POST",headers:{"Content-Type":"application/json",Origin:origin,Connection:"close",...(cookie?{Cookie:cookie}:{}),...(csrf?{"X-AI-Brain-CSRF":csrf}:{}),...headers},body:JSON.stringify(body)});}async function login(value=PASSWORD,password=true){const r=await post(password?"/auth/local/password/login":"/auth/local/login",password?{password:value}:{accessKey:value});assert.equal(r.status,200);csrf=(await r.json()).csrf;cookie=r.headers.get("set-cookie").split(";")[0];}return {post,login,get cookie(){return cookie;},get csrf(){return csrf;},async setup(key){await login(key,false);assert.equal((await post(PREFIX+"available")).status,401);assert.equal((await post("/auth/local/password/setup",{password:PASSWORD})).status,200);await login();}};}
async function data(res,status=200){assert.equal(res.status,status);return res.json();}
async function fixture(t){
 const base=fs.mkdtempSync(path.join(os.tmpdir(),"pb-selected-")),source=folder(base,"primary","Orchid primary evidence.\n"),runtime=path.join(base,"runtime");let ws;
 t.after(async()=>{try{await ws?.close();}finally{fs.rmSync(base,{recursive:true,force:true});}});
 const answers=[source,"primary",runtime,String(await port()),"y","y"],installed=await installLocalWorkspace({sourceKind:"local-folder",ask:async()=>answers.shift(),write:()=>{},verifyAssets:()=>true});
 const start=async(config=installed.config)=>{ws=await startLocalWorkspace(config,{requireInstallerConfig:true,schedulerEnabled:false,workloadRequest:async()=>{assert.fail("Selected retrieval must not contact a provider");}});return ws;};
 await start();const o=client(installed.config.origin);await o.setup(installed.accessKey);
 const chat=(await data(await o.post("/auth/chats/create"))).chat;assert.equal((await o.post("/search",{question:"Orchid",mode:"retrieval",chatId:chat.id,requestId:randomUUID()})).status,200);
 const issued=await o.post("/auth/local/api-grants/issue",{clientKind:"sdk-cli",extensionOrigin:null,ttlMinutes:60});let token=null;if(issued.status===200)token=(await issued.json()).result.credential;else assert.equal(issued.status,503);
 await ws.close();
 const f={base,source,runtime,config:installed.config,configFile:installed.configFile,chatId:chat.id,token,start,close:async()=>ws.close()};
 return f;
}
const add=(f,dir,slug)=>addSource({configFile:f.configFile,...terminal(["local-folder",dir,slug,slug])});
const index=(f,slug)=>indexSource({configFile:f.configFile,slug,...terminal()});
const activate=(f,slug,hook)=>activateSource({configFile:f.configFile,slug,...terminal([],hook)});
const deactivate=(f,slug)=>deactivateSource({configFile:f.configFile,slug,...terminal()});
const disable=(f,slug)=>disableSource({configFile:f.configFile,slug,...terminal()});
const payload=(row,other={})=>({sourceId:row.id,ref:row.ref,...other});
const selectedList=async o=>(await data(await o.post(PREFIX+"available"))).sources;
async function candidates(f){
 const one=folder(f.base,"one/docs","Cedar candidate evidence.\n"),two=folder(f.base,"two/docs","Maple second candidate.\n"),three=folder(f.base,"three/docs","Birch not indexed.\n");
 fs.writeFileSync(path.join(one,"main.py"),"def cedar():\n    return helper()\n\ndef helper():\n    return 'cedar'\n");
 await add(f,one,"cedar");await add(f,two,"maple");const pending=await add(f,three,"birch");const a=await index(f,"cedar"),b=await index(f,"maple");return {one,two,three,a,b,pending};
}
test("actual selected UUID/ref contract only serves explicitly activated verified source; primary chat/history/API untouched",options,async t=>{
 const f=await fixture(t),{a,b,pending}=await candidates(f);
 await f.start();let o=client(f.config.origin);await o.login();assert.deepEqual(await selectedList(o),[]);assert.equal((await o.post(PREFIX+"search",payload(a,{question:"Cedar"}))).status,403);await f.close();
 await assert.rejects(()=>activate(f,pending.slug),/verified registered candidate/);
 await assert.rejects(()=>activateSource({configFile:f.configFile,slug:a.slug,...terminal(["SCAN cedar","NO"])}),/cancelled/);
 const activated=await activate(f,a.slug);assert.equal(activated.selectedAccess,"activated");assert.equal(activated.serving,false);
 await f.start();o=client(f.config.origin);await o.login();const list=await selectedList(o);assert.deepEqual(list.map(x=>x.sourceId),[a.id]);assert(!JSON.stringify(list).includes(f.base));assert(!JSON.stringify(list).includes("owner"));
 const result=await data(await o.post(PREFIX+"search",payload(a,{question:"cedar"})));assert.equal(result.source.sourceId,a.id);assert.equal(result.source.ref,a.ref);assert.equal(result.result.status,"retrieval-only");assert(result.result.citations.length>0);assert(result.result.citations.every(c=>c.path.startsWith("cedar/")&&c.ref===a.ref));assert(!("answer" in result.result));assert(result.result.symbolRelations.every(r=>r.ref===a.ref&&r.source.startsWith("cedar/")&&r.target.startsWith("cedar/")));assert(!JSON.stringify(result).includes("Maple"));
 const page=await data(await o.post(PREFIX+"page",payload(a,{path:"cedar/README.md"})));assert.match(page.result.text,/Cedar candidate/);assert.equal(page.result.ref,a.ref);
 for(const [route,body] of [[PREFIX+"search",payload(b,{question:"Maple"})],[PREFIX+"page",payload(a,{path:"maple/README.md"})],[PREFIX+"page",payload(a,{path:"primary/README.md"})],[PREFIX+"page",payload(a,{path:"cedar/../README.md"})],[PREFIX+"search",{...payload(a,{question:"Cedar"}),ref:"a".repeat(64)}],[PREFIX+"search",{...payload(a,{question:"Cedar"}),sourceId:randomUUID()}]])assert.equal((await o.post(route,body)).status,403);
 assert.equal((await o.post(PREFIX+"search",{...payload(a,{question:"Cedar"}),mode:"ai"})).status,400);
 assert.equal((await o.post(PREFIX+"search",payload(a,{question:"password: synthetic-secret"}))).status,400);
 assert.equal((await o.post(PREFIX+"available",{},{"X-AI-Brain-CSRF":"wrong"})).status,401);
 assert.notEqual((await o.post(PREFIX+"available",{},{Origin:"https://evil.invalid"})).status,200);
 assert.equal((await o.post(PREFIX+"available",{},{"Authorization":"Bearer synthetic"})).status,401);
 assert.equal((await o.post(PREFIX+"available",{},{"Content-Type":"text/plain"})).status,415);
 assert.equal((await fetch(f.config.origin+PREFIX+"available",{headers:{Cookie:o.cookie}})).status,405);
 assert.equal((await client(f.config.origin).post(PREFIX+"available")).status,401);
 assert.notEqual((await o.post("/source/read",{path:"cedar/README.md",ref:a.ref})).status,200);
 assert.equal((await o.post("/source/read",{path:"primary/README.md",ref:f.config.source.ref})).status,200);
 const history=await data(await o.post("/auth/chats/get",{id:f.chatId}));assert.equal(history.turns.length,1);assert(history.turns[0].result.citations.every(c=>c.path.startsWith("primary/")));
 if(f.token){const api=await fetch(f.config.origin+"/api/knowledge/v1/search",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+f.token},body:JSON.stringify({source:a.slug,query:"Cedar"})});assert.equal(api.status,403);}
 await f.close();
});
test("changed source startup isolates one candidate; deactivate and permanent disable revoke selected access without source reads",options,async t=>{
 const f=await fixture(t),{a,b,one,two}=await candidates(f);await activate(f,a.slug);await activate(f,b.slug);
 fs.writeFileSync(path.join(two,"README.md"),"Unapproved change");await f.start();const o=client(f.config.origin);await o.login();assert.deepEqual((await selectedList(o)).map(x=>x.sourceId),[a.id]);assert.equal((await o.post(PREFIX+"page",payload(b,{path:"maple/README.md"}))).status,403);assert.equal((await o.post(PREFIX+"page",payload(a,{path:"cedar/README.md"}))).status,200);assert.equal((await o.post("/source/read",{path:"primary/README.md",ref:f.config.source.ref})).status,200);await f.close();
 fs.rmSync(one,{recursive:true});const paused=await deactivate(f,a.slug);assert.equal(paused.selectedAccess,"deactivated");assert.equal(paused.indexStatus,"ready");const tombstone=await disable(f,b.slug);assert.equal(tombstone.selectedAccess,"disabled");assert.equal(tombstone.indexStatus,"disabled");
 await assert.rejects(()=>activate(f,b.slug),/verified registered candidate/);await f.start();await o.login();assert.deepEqual(await selectedList(o),[]);assert.equal((await o.post(PREFIX+"page",payload(a,{path:"cedar/README.md"}))).status,403);assert.equal((await o.post("/source/read",{path:"primary/README.md",ref:f.config.source.ref})).status,200);await f.close();
});
test("owner generation rotation invalidates activation; restored backup explicitly disables copied activation",options,async t=>{
 const f=await fixture(t),{a,one}=await candidates(f);await activate(f,a.slug);await f.start();let o=client(f.config.origin);await o.login();assert.equal((await selectedList(o)).length,1);
 assert.equal((await o.post("/auth/local/password/change",{currentPassword:PASSWORD,password:NEW_PASSWORD})).status,200);assert.equal((await o.post(PREFIX+"available")).status,401);await o.login(NEW_PASSWORD);assert.deepEqual(await selectedList(o),[]);await f.close();
 assert.equal((await listSources({configFile:f.configFile})).find(x=>x.id===a.id).selectedAccess,"invalidated");
 await activate(f,a.slug);await f.start();o=client(f.config.origin);await o.login(NEW_PASSWORD);assert.equal((await selectedList(o)).length,1);await f.close();
 const backup=path.join(f.base,"backup"),restored=path.join(f.base,"restored");await backupWorkspace({configFile:f.configFile,destination:backup,...terminal()});
 fs.rmSync(one,{recursive:true});const result=await restoreWorkspace({backup,destination:restored,port:await port(),...terminal()});const config=JSON.parse(fs.readFileSync(result.configFile));
 const rows=await listSources({configFile:result.configFile});assert.equal(rows.find(x=>x.id===a.id).selectedAccess,"deactivated");
 const db=new DatabaseSync(path.join(restored,"workspace.sqlite"),{readOnly:true});try{assert.equal(db.prepare("SELECT enabled FROM local_source_activation WHERE source_id=?").get(a.id).enabled,0);}finally{db.close();}
 await f.start(config);o=client(config.origin);await o.login(NEW_PASSWORD);assert.deepEqual(await selectedList(o),[]);assert.equal((await o.post(PREFIX+"page",payload(a,{path:"cedar/README.md"}))).status,403);await f.close();
 assert.equal((await listSources({configFile:f.configFile})).find(x=>x.id===a.id).selectedAccess,"activated");
});
test("in-flight access revocation and foreign result withholding on actual loopback selected-source handler",options,async t=>{
 const f=await fixture(t),{a}=await candidates(f),email="owner@example.invalid";configureLocalOwnerEmail({directory:f.runtime,email});await activate(f,a.slug);let code;
 const db=new DatabaseSync(path.join(f.runtime,"workspace.sqlite")),auth=createLocalOwnerAuth({directory:f.runtime,origin:f.config.origin,mailTransport:{sendCode:async message=>{code=message.code;}}}),binding=JSON.parse(fs.readFileSync(path.join(f.runtime,"workspace.json"),"utf8"));
 const authority=await createSelectedSourceAuthority({db,auth,config:f.config,workspaceIdentity:binding.identity}),actual=createKnowledge(db,{atomicLocal:true,vectorDisabled:true});
 let mode="foreign",entered,release;const knowledge={readIndexedFile:actual.readIndexedFile,async search(slug,question,options){const value=await actual.search(slug,question,options);if(mode==="foreign")return {...value,citations:[...value.citations,{path:"primary/README.md",title:"Foreign",excerpt:"DO NOT RETURN",ref:a.ref,channels:["fts"]}]};entered();await new Promise(resolve=>release=resolve);return value;}};
 const routes=createSelectedSourceHttp({auth,authority,knowledge}),server=http.createServer(async(req,res)=>{if(!await routes.handle(req,res)){res.writeHead(404);res.end();}});server.listen(Number(new URL(f.config.origin).port),"127.0.0.1");await once(server,"listening");
 t.after(async()=>{await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});db.close();});
 const challenge=await auth.otp.start({email,requestOrigin:f.config.origin}),otp=await auth.otp.verify({handle:challenge.cookie.split(";")[0].split("=")[1],code,requestOrigin:f.config.origin});
 const otpResponse=await fetch(f.config.origin+PREFIX+"available",{method:"POST",headers:{"Content-Type":"application/json",Origin:f.config.origin,Cookie:otp.cookie.split(";")[0],"X-AI-Brain-CSRF":otp.csrf},body:"{}"});assert.equal(otpResponse.status,401);
 const login=await auth.loginPassword({password:PASSWORD,requestOrigin:f.config.origin}),headers={"Content-Type":"application/json",Origin:f.config.origin,Cookie:login.cookie.split(";")[0],"X-AI-Brain-CSRF":login.csrf};
 const request=()=>fetch(f.config.origin+PREFIX+"search",{method:"POST",headers,body:JSON.stringify(payload(a,{question:"Cedar"}))});
 const denied=await request();assert.equal(denied.status,503);assert(!JSON.stringify(await denied.json()).includes("DO NOT RETURN"));
 mode="hold";const started=new Promise(resolve=>entered=resolve),inFlight=request();await started;db.prepare("UPDATE local_source_activation SET enabled=0,version=version+1 WHERE source_id=?").run(a.id);release();
 const revoked=await inFlight;assert.equal(revoked.status,403);assert(!JSON.stringify(await revoked.json()).includes("Cedar candidate"));assert.equal((await request()).status,403);
});
