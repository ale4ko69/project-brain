"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),os=require("node:os"),net=require("node:net"),{once}=require("node:events"),{execFileSync}=require("node:child_process"),{randomUUID}=require("node:crypto"),{DatabaseSync}=require("node:sqlite");
const {installLocalWorkspace}=require("../standalone/install"),{startLocalWorkspace}=require("../standalone"),{addSource,indexSource,activateSource,deactivateSource,renameSource,listSources}=require("../standalone/source-registry");
const PASSWORD="synthetic selected history password",PREFIX="/local/sources/chats/";
async function port(){const s=net.createServer();s.listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(resolve=>s.close(resolve));return p;}
function folder(base,name,text){const dir=path.join(base,name);fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,"README.md"),text);return dir;}
function terminal(answers=[]){return {ask:async q=>answers.length?answers.shift():/Type ((?:SCAN|REGISTER|INDEX|ACTIVATE|DEACTIVATE) [^:]+):/.exec(q)?.[1]??"",write:()=>{}};}
function client(origin){let cookie="",csrf="";async function post(route,body={},headers={}){return fetch(origin+route,{method:"POST",headers:{"Content-Type":"application/json",Origin:origin,Connection:"close",...(cookie?{Cookie:cookie}:{}),...(csrf?{"X-AI-Brain-CSRF":csrf}:{}),...headers},body:JSON.stringify(body)});}async function login(value=PASSWORD,password=true){const r=await post(password?"/auth/local/password/login":"/auth/local/login",password?{password:value}:{accessKey:value});assert.equal(r.status,200);csrf=(await r.json()).csrf;cookie=r.headers.get("set-cookie").split(";")[0];}return {post,login,get cookie(){return cookie;},get csrf(){return csrf;}};}
async function data(res,status=200){assert.equal(res.status,status);return res.json();}
const proof=(p,body={})=>({sourceId:p.sourceId??p.id,ref:p.ref,...body});
test("actual password-only per-source history: metadata, primary legacy consistency, isolated tabs, exact actions/ref, restart and deactivation",{skip:process.platform!=="linux"},async t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),"pb-selected-history-")),source=folder(base,"primary","Orchid primary evidence."),runtime=path.join(base,"runtime");let workspace;
 t.after(async()=>{try{await workspace?.close();}finally{fs.rmSync(base,{recursive:true,force:true});}});
 const answers=[source,"primary",runtime,String(await port()),"y","y"],installed=await installLocalWorkspace({sourceKind:"local-folder",ask:async()=>answers.shift(),write:()=>{},verifyAssets:()=>true}),config=installed.config;
 async function start(){workspace=await startLocalWorkspace(config,{requireInstallerConfig:true,schedulerEnabled:false,workloadRequest:async()=>assert.fail("History must never call a model")});}
 await start();const a=client(config.origin),b=client(config.origin);
 assert.equal((await a.post(PREFIX+"available")).status,401);await a.login(installed.accessKey,false);assert.equal((await a.post(PREFIX+"available")).status,401);
 assert.equal((await a.post("/auth/local/password/setup",{password:PASSWORD})).status,200);await a.login();
 const first=(await data(await a.post(PREFIX+"available"))).sources;assert.equal(first.length,1);const primary=first[0];assert.equal(primary.primary,true);assert.equal(primary.slug,"primary");assert.equal(primary.branchState,"not-applicable");assert.equal(primary.ref,config.source.ref);assert.equal(primary.indexMode,"fts-only");
 const legacy=(await data(await a.post("/auth/chats/create"))).chat;const legacyRequest=randomUUID();await data(await a.post("/search",{question:"Orchid",mode:"retrieval",chatId:legacy.id,requestId:legacyRequest}));
 assert.equal((await data(await a.post(PREFIX+"list",proof(primary)))).chats[0].id,legacy.id);assert.equal((await data(await a.post(PREFIX+"get",proof(primary,{id:legacy.id})))).turns[0].sourceRef,primary.ref);
 await workspace.close();
 const gitFolder=folder(base,"one/docs","Cedar candidate."),folderTwo=folder(base,"two/docs","Maple candidate.");
 const git=(...args)=>execFileSync("git",args,{cwd:gitFolder,encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim();git("init","-q","-b","develop");git("config","user.name","Fixture");git("config","user.email","fixture@example.invalid");git("add",".");git("commit","-qm","fixture");
 const configFile=installed.configFile;
 const cedar=await addSource({configFile,...terminal(["git",gitFolder,"cedar","Shared label","LOCAL"])}),maple=await addSource({configFile,...terminal(["local-folder",folderTwo,"maple","Shared label"])});
 for(const candidate of [cedar,maple]){await indexSource({configFile,slug:candidate.slug,...terminal()});await activateSource({configFile,slug:candidate.slug,...terminal()});}
 await start();await a.login();await b.login();
 const sources=(await data(await a.post(PREFIX+"available"))).sources,selectedCedar=sources.find(x=>x.sourceId===cedar.id),selectedMaple=sources.find(x=>x.sourceId===maple.id);
 assert.equal(sources.length,3);assert.equal(sources[0].sourceId,primary.sourceId);assert.equal(selectedCedar.branch,"develop");assert.equal(selectedCedar.branchState,"branch");assert.equal(selectedCedar.label,selectedMaple.label);assert.equal(selectedCedar.ref,git("rev-parse","HEAD"));assert(!JSON.stringify(sources).includes(base));assert(!JSON.stringify(sources).includes("vectorProof"));
 const ca=(await data(await a.post(PREFIX+"create",proof(cedar)))).chat,cb=(await data(await b.post(PREFIX+"create",proof(maple)))).chat;
 assert.equal(ca.sourceId,cedar.id);assert.equal(cb.sourceId,maple.id);
 const imported=(await data(await a.post(PREFIX+"import",proof(cedar,{format:"markdown",text:"# Imported\n\n## Question\n\nQuestion?\n\n## Answer\n\nCedar private imported text"})))).chat;
 const importedRead=await data(await a.post(PREFIX+"get",proof(cedar,{id:imported.id})));assert.equal(importedRead.turns[0].result.status,"imported-transcript");const turn=importedRead.turns[0].requestId;
 assert.equal((await data(await a.post(PREFIX+"rename",proof(cedar,{id:ca.id,title:"Cedar chat"})))).chat.title,"Cedar chat");assert.equal((await data(await a.post(PREFIX+"pin",proof(cedar,{id:ca.id,pinned:true})))).chat.pinned,true);
 assert.deepEqual((await data(await b.post(PREFIX+"list",proof(maple)))).chats.map(c=>c.id),[cb.id]);
 for(const [action,extra] of [["get",{id:ca.id}],["rename",{id:ca.id,title:"Wrong"}],["pin",{id:ca.id,pinned:false}],["delete",{id:ca.id}],["delete-turn",{id:imported.id,requestId:turn}],["delete-turns",{id:imported.id,requestIds:[turn]}]]){
  assert.equal((await b.post(PREFIX+action,proof(maple,extra))).status,403);
  assert.equal((await a.post(PREFIX+action,proof(primary,extra))).status,403);
 }
 assert.equal((await a.post(PREFIX+"list",{sourceId:cedar.id,ref:"f".repeat(40)})).status,403);
 assert.equal((await a.post(PREFIX+"list",{sourceId:[cedar.id],ref:cedar.ref})).status,400);
 assert.equal((await a.post(PREFIX+"list",{...proof(cedar),source:"primary"})).status,400);
 assert.equal((await a.post(PREFIX+"available",{},{"X-AI-Brain-CSRF":"wrong"})).status,401);
 assert.equal((await a.post(PREFIX+"available",{},{"Authorization":"Bearer synthetic"})).status,401);
 assert.notEqual((await a.post(PREFIX+"available",{},{Origin:"https://foreign.invalid"})).status,200);
 assert.equal((await fetch(config.origin+PREFIX+"available",{headers:{Cookie:a.cookie}})).status,405);
 const oldList=(await data(await a.post("/auth/chats/list"))).chats;assert.deepEqual(oldList.map(x=>x.id),[legacy.id]);assert.notEqual((await a.post("/auth/chats/get",{id:ca.id})).status,200);
 assert.equal((await data(await a.post(PREFIX+"delete-turns",proof(cedar,{id:imported.id,requestIds:[turn]})))).deleted,1);
 assert.equal((await data(await a.post(PREFIX+"delete",proof(cedar,{id:imported.id})))).deleted,true);
 await assert.rejects(renameSource({configFile,slug:cedar.slug,...terminal()}),/Stop the workspace/);
 await workspace.close();
 const beforeRename=await listSources({configFile}),capture=()=>{const db=new DatabaseSync(path.join(runtime,"workspace.sqlite"),{readOnly:true});try{return Object.fromEntries(["local_source_activation","local_source_index_modes","local_index_manifest","local_chat_source","local_chat_turn_ref","demo_chats","demo_chat_turns"].map(name=>[name,db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name)?db.prepare("SELECT * FROM "+name).all():null]));}finally{db.close();}};
 const prior=capture();
 for(const bad of ["", "x".repeat(81),"a\u0000b","a\u202Eb","password: synthetic-secret"]){await assert.rejects(renameSource({configFile,slug:cedar.slug,...terminal([bad])}),/non-sensitive display label/);}
 await assert.rejects(renameSource({configFile,slug:cedar.slug,...terminal(["Cancelled new label","no"])}),/Rename cancelled/);
 assert.deepEqual(await listSources({configFile}),beforeRename);assert.deepEqual(capture(),prior);
 const r1=await renameSource({configFile,slug:cedar.slug,...terminal(["Cedar renamed","RENAME cedar"])}),r2=await renameSource({configFile,slug:primary.slug,...terminal(["Primary renamed","RENAME primary"])});
 assert.deepEqual(r1,{...beforeRename.find(x=>x.id===cedar.id),label:"Cedar renamed"});assert.deepEqual(r2,{...beforeRename.find(x=>x.id===primary.sourceId),label:"Primary renamed"});assert.deepEqual(capture(),prior);
 let prompted=0;const noop=await renameSource({configFile,slug:cedar.slug,ask:async()=>{prompted++;return "Cedar renamed";},write:()=>{}});assert.equal(prompted,1);assert.deepEqual(noop,r1);
 await start();await a.login();assert.equal((await data(await a.post(PREFIX+"get",proof(cedar,{id:ca.id})))).chat.title,"Cedar chat");
 const renamedAvailable=(await data(await a.post(PREFIX+"available"))).sources;
 assert.deepEqual(renamedAvailable.find(x=>x.sourceId===cedar.id),{...selectedCedar,label:"Cedar renamed"});assert.deepEqual(renamedAvailable.find(x=>x.sourceId===primary.sourceId),{...primary,label:"Primary renamed"});
 await workspace.close();await deactivateSource({configFile,slug:cedar.slug,...terminal()});await start();await a.login();
 assert.equal((await a.post(PREFIX+"get",proof(cedar,{id:ca.id}))).status,403);assert(!((await data(await a.post(PREFIX+"available"))).sources.some(x=>x.sourceId===cedar.id)));
 assert.equal((await data(await a.post(PREFIX+"get",proof(maple,{id:cb.id})))).chat.id,cb.id);assert.equal((await data(await a.post(PREFIX+"get",proof(primary,{id:legacy.id})))).turns[0].requestId,legacyRequest);
 const newPassword="synthetic changed selected history password";assert.equal((await a.post("/auth/local/password/change",{currentPassword:PASSWORD,password:newPassword})).status,200);assert.equal((await a.post(PREFIX+"available")).status,401);await a.login(newPassword);assert.deepEqual((await data(await a.post(PREFIX+"available"))).sources.map(x=>x.sourceId),[primary.sourceId]);assert.equal((await a.post(PREFIX+"get",proof(maple,{id:cb.id}))).status,403);assert.equal((await data(await a.post(PREFIX+"get",proof(primary,{id:legacy.id})))).chat.id,legacy.id);
 const db=new DatabaseSync(path.join(runtime,"workspace.sqlite"),{readOnly:true});try{assert.equal(db.prepare("SELECT source_id FROM local_chat_source WHERE chat_id=?").get(ca.id).source_id,cedar.id);}finally{db.close();}
});
