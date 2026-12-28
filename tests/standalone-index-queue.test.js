"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path"),net=require("node:net"),{once}=require("node:events"),{DatabaseSync}=require("node:sqlite");
const {installLocalWorkspace}=require("../standalone/install"),{startLocalWorkspace}=require("../standalone"),{addSource,indexSource,activateSource}=require("../standalone/source-registry");
const terminal=(answers=[])=>({ask:async q=>answers.length?answers.shift():(/Type ((?:SCAN|REGISTER|INDEX|ACTIVATE) [^:]+):/.exec(q)?.[1]??""),write:()=>{}});
test("approved registration queues actual initial indices FIFO, one existing worker publishes selected access online without a paid call or restart, failed new source does not block the next",{skip:process.platform!=="linux",timeout:30000},async t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),"pb-index-queue-")),source=path.join(base,"primary"),runtime=path.join(base,"runtime");let ws;
 t.after(async()=>{try{await ws?.close();}finally{fs.rmSync(base,{recursive:true,force:true});}});
 fs.mkdirSync(source);fs.writeFileSync(path.join(source,"README.md"),"Primary fixture");
 const server=net.createServer();server.listen(0,"127.0.0.1");await once(server,"listening");const port=server.address().port;await new Promise(r=>server.close(r));
 const answers=[source,"primary",runtime,String(port),"y","y"],installed=await installLocalWorkspace({sourceKind:"local-folder",ask:async()=>answers.shift(),write:()=>{},verifyAssets:()=>true}),origin=installed.config.origin;
 const timers=new Map();let serial=0;
 const start=()=>startLocalWorkspace(installed.config,{requireInstallerConfig:true,schedulerEnabled:false,schedulerTimers:{pollMs:1000,setTimer(fn){const id=++serial;timers.set(id,fn);return id;},clearTimer(id){timers.delete(id);}},workloadRequest:async()=>assert.fail("No AI call"),vectorRequest:async()=>assert.fail("No vector call")});
 async function tick(){assert.equal(timers.size,1);const [id,fn]=timers.entries().next().value;timers.delete(id);await fn();}
 ws=await start();let cookie="",csrf="";async function post(route,body={}){return fetch(origin+route,{method:"POST",headers:{"Content-Type":"application/json",Origin:origin,Connection:"close",...(cookie?{Cookie:cookie}:{}),...(csrf?{"X-AI-Brain-CSRF":csrf}:{})},body:JSON.stringify(body)});}
 async function login(route,body){const result=await post(route,body);assert.equal(result.status,200);csrf=(await result.json()).csrf;cookie=result.headers.get("set-cookie").split(";")[0];}
 const password="synthetic index queue owner password";await login("/auth/local/login",{accessKey:installed.accessKey});assert.equal((await post("/auth/local/password/setup",{password})).status,200);await ws.close();ws=null;
 const candidates={};for(const slug of ["z-first","a-second","m-third"]){const dir=path.join(base,slug);fs.mkdirSync(dir);fs.writeFileSync(path.join(dir,"README.md"),"Synthetic "+slug);fs.writeFileSync(path.join(dir,"worker.js"),"export function example(){return '"+slug+"';}");candidates[slug]=await addSource({configFile:installed.configFile,...terminal(["local-folder",dir,slug,slug])});}
 const db=new DatabaseSync(path.join(runtime,"workspace.sqlite"));t.after(()=>db.close());const queue=()=>db.prepare("SELECT slug,state,attempts,reason FROM local_source_index_queue ORDER BY queued_at,rowid").all().map(r=>({...r}));assert.deepEqual(queue().map(r=>[r.slug,r.state]),[["z-first","initial_required"],["a-second","initial_required"],["m-third","initial_required"]]);assert.equal(db.prepare("SELECT count(*) n FROM local_knowledge_checkpoint").get().n,1);
 fs.appendFileSync(path.join(base,"a-second","README.md"),"Changed without approval");
 ws=await start();await login("/auth/local/password/login",{password});
 const catalog=async()=>{const result=await post("/local/researcher/source-catalog");assert.equal(result.status,200);return (await result.json()).sources;};
 assert.equal((await catalog()).length,1);await tick();assert.equal(queue()[0].state,"ready");assert.equal((await catalog()).find(s=>s.slug==="z-first").ref,candidates["z-first"].ref);
 const z=candidates["z-first"];assert.equal(db.prepare("SELECT ref,state FROM local_knowledge_checkpoint WHERE slug=?").get(z.slug).state,"ready");assert.equal(db.prepare("SELECT count(*) n FROM demo_graph_nodes WHERE slug=?").get(z.slug).n,2);assert.equal(db.prepare("SELECT count(*) n FROM wiki_search WHERE path LIKE ?").get(z.slug+"/%").n,2);
 await tick();assert.equal(queue()[1].state,"failed");assert.equal(queue()[1].attempts,1);assert.equal(db.prepare("SELECT ref FROM local_knowledge_checkpoint WHERE slug='a-second'").get(),undefined);assert(!(await catalog()).some(s=>s.slug==="a-second"));
 await tick();assert.equal(queue()[2].state,"ready");assert.equal((await catalog()).find(s=>s.slug==="m-third").ref,candidates["m-third"].ref);assert.equal(timers.size,0);assert(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='local_workload_ledger'").get());
 const original=db.prepare("SELECT * FROM local_knowledge_checkpoint WHERE slug='primary'").get();assert.equal(original.ref,installed.config.source.ref);
 const state=await post("/local/source-management/status");assert.equal(state.status,200);const inventory=(await state.json()).sources;assert.equal(inventory.find(s=>s.slug==="a-second").indexQueue.state,"failed");assert.equal(inventory.find(s=>s.slug==="m-third").indexQueue.state,"ready");
});
