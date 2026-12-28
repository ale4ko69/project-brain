"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),os=require("node:os"),net=require("node:net"),{once}=require("node:events"),{DatabaseSync}=require("node:sqlite"),{randomUUID}=require("node:crypto");
const {installLocalWorkspace}=require("../standalone/install"),{startLocalWorkspace}=require("../standalone"),{addSource,indexSource,activateSource,deactivateSource}=require("../standalone/source-registry"),{currentResearchWeek}=require("../shared/research-week");
const terminal=(answers=[])=>({ask:async q=>answers.length?answers.shift():(/Type ((?:SCAN|REGISTER|INDEX|ACTIVATE|DEACTIVATE) [^:]+):/.exec(q)?.[1]??""),write:()=>{}});
test("Researcher exact source inventory and actual stored counts use candidate owner authority without scans or model requests",{skip:process.platform!=="linux",timeout:30000},async t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),"pb-research-status-")),source=path.join(base,"source"),runtime=path.join(base,"runtime");let ws;
 t.after(async()=>{try{await ws?.close();}finally{fs.rmSync(base,{recursive:true,force:true});}});
 fs.mkdirSync(source);fs.writeFileSync(path.join(source,"README.md"),"Primary fixture");
 const server=net.createServer();server.listen(0,"127.0.0.1");await once(server,"listening");const port=server.address().port;await new Promise(r=>server.close(r));
 const answers=[source,"primary",runtime,String(port),"y","y"],installed=await installLocalWorkspace({sourceKind:"local-folder",ask:async()=>answers.shift(),write:()=>{},verifyAssets:()=>true}),origin=installed.config.origin;
 const start=()=>startLocalWorkspace(installed.config,{requireInstallerConfig:true,schedulerEnabled:false,workloadRequest:async()=>assert.fail("No AI call"),vectorRequest:async()=>assert.fail("No vector call")});
 ws=await start();const password="synthetic owner Researcher source status password";
 function client(){let cookie="",csrf="";return {async post(route,body={},extra={}){return fetch(origin+route,{method:"POST",headers:{"Content-Type":"application/json",Origin:origin,Connection:"close",...(cookie?{Cookie:cookie}:{}),...(csrf?{"X-AI-Brain-CSRF":csrf}:{}),...extra},body:JSON.stringify(body)});},async login(route,body){const res=await this.post(route,body);assert.equal(res.status,200);csrf=(await res.json()).csrf;cookie=res.headers.get("set-cookie").split(";")[0];},async get(route){return fetch(origin+route,{headers:{Cookie:cookie},redirect:"manual"});}};}
 const c=client(),catalog="/local/researcher/source-catalog",status="/local/researcher/source-status";
 await c.login("/auth/local/login",{accessKey:installed.accessKey});assert.equal((await c.post(catalog)).status,401);assert.equal((await c.post("/auth/local/password/setup",{password})).status,200);await c.login("/auth/local/password/login",{password});
 const primary=(await(await c.post(catalog)).json()).sources;assert.equal(primary.length,1);assert.equal(primary[0].primary,true);
 await ws.close();ws=null;
 for(const slug of ["candidate","other"]){const dir=path.join(base,slug);fs.mkdirSync(dir);fs.writeFileSync(path.join(dir,"README.md"),"Synthetic "+slug);await addSource({configFile:installed.configFile,...terminal(["local-folder",dir,slug,slug])});await indexSource({configFile:installed.configFile,slug,...terminal()});await activateSource({configFile:installed.configFile,slug,...terminal()});}
 ws=await start();await c.login("/auth/local/password/login",{password});const available=(await(await c.post(catalog)).json()).sources;assert.equal(available.length,3);const selected=available.find(s=>s.slug==="candidate"),other=available.find(s=>s.slug==="other"),weekStart=currentResearchWeek(),payload={sourceId:selected.sourceId,ref:selected.ref,weekStart};
 // Fixture inserts only stored metadata for different source and exact pins;
 // the new endpoint must not infer research from index counts or mix records.
 const db=new DatabaseSync(path.join(runtime,"workspace.sqlite"));let owner;
 try{owner=JSON.parse(fs.readFileSync(path.join(runtime,"owner.json"))).subject;}catch{owner=db.prepare("SELECT owner_subject FROM local_source_registry_meta").get().owner_subject;}
 const insert=db.prepare("INSERT INTO local_research_jobs VALUES(?,?,?,?,?,?,?,?,?,?,NULL,NULL,NULL,NULL)"),time=Date.now(),digest="a".repeat(64);
 for(const [slug,ref,state] of [["candidate",selected.ref,"complete"],["other",other.ref,"failed"],["candidate","e".repeat(64),"failed"]])insert.run(randomUUID(),owner,slug,ref,slug+"/README.md",digest,state,state,time,time);
 const before=db.prepare("SELECT * FROM local_research_jobs ORDER BY id").all();const result=await c.post(status,payload);assert.equal(result.status,200);const body=await result.json();assert.deepEqual(body.files,["candidate/README.md"]);assert.equal(body.indexedFileCount,1);assert.equal(body.jobs.complete,1);assert.equal(body.jobs.failed,0);assert.equal(body.week.jobs.complete,1);assert.equal(body.capabilities.manualExecution,false);assert.equal(body.capabilities.scheduling,false);assert(!JSON.stringify(body).includes(base));
 assert.deepEqual(db.prepare("SELECT * FROM local_research_jobs ORDER BY id").all(),before);db.close();
 for(const bad of [{...payload,ref:other.ref},{...payload,sourceId:randomUUID()},{...payload,sourceId:null},{...payload,extra:true}])assert.notEqual((await c.post(status,bad)).status,200);
 assert.equal((await c.post(status,payload,{"X-AI-Brain-CSRF":"wrong"})).status,401);assert.notEqual((await client().post(status,payload)).status,200);assert.notEqual((await c.post(status,payload,{Authorization:"Bearer invalid"})).status,200);assert.notEqual((await c.post(status,payload,{Origin:"https://evil.invalid"})).status,200);
 const prior=await c.post("/local/researcher/status",{});assert.equal(prior.status,200);assert.equal((await prior.json()).source.slug,"primary");
 assert.match(await(await c.get("/researcher")).text(),/id="researchSourcePicker"/);
 await ws.close();ws=null;await deactivateSource({configFile:installed.configFile,slug:"candidate",...terminal()});ws=await start();await c.login("/auth/local/password/login",{password});assert.equal((await c.post(status,payload)).status,403);assert(!(await(await c.post(catalog)).json()).sources.some(s=>s.sourceId===selected.sourceId));
});
