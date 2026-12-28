"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),os=require("node:os"),net=require("node:net"),{once}=require("node:events"),{DatabaseSync}=require("node:sqlite");
const {installLocalWorkspace}=require("../standalone/install"),{startLocalWorkspace}=require("../standalone"),{addSource,indexSource,activateSource,deactivateSource}=require("../standalone/source-registry"),{fuseGroup,createGroupRetrieval}=require("../standalone/group-retrieval");
const PASSWORD="synthetic multi-repo owner password",PREFIX="/local/project-groups/";
async function port(){const s=net.createServer();s.listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}
function client(origin){let cookie="",csrf="";async function post(route,body={},extra={}){return fetch(origin+route,{method:"POST",headers:{"Content-Type":"application/json",Origin:origin,Connection:"close",...(cookie?{Cookie:cookie}:{}),...(csrf?{"X-AI-Brain-CSRF":csrf}:{}),...extra},body:JSON.stringify(body)});}async function login(route,input){const r=await post(route,input);assert.equal(r.status,200);csrf=(await r.json()).csrf;cookie=r.headers.get("set-cookie").split(";")[0];}return{post,login};}
async function json(r,status=200){assert.equal(r.status,status);return r.json();}
const terminal=(answers=[])=>({ask:async q=>answers.length?answers.shift():(/Type ((?:SCAN|REGISTER|INDEX|ACTIVATE|DEACTIVATE) [^:]+):/.exec(q)?.[1]??""),write:()=>{}});
test("real group search merges independently pinned repositories and shared package, page scoped by exact manifest; no writes or model calls",{skip:process.platform!=="linux",timeout:30000},async t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),"pb-group-query-")),source=path.join(base,"app"),runtime=path.join(base,"runtime");let ws;
 t.after(async()=>{try{await ws?.close();}finally{fs.rmSync(base,{recursive:true,force:true});}});
 function dir(name,text){const d=path.join(base,name);fs.mkdirSync(d,{recursive:true});fs.writeFileSync(path.join(d,"README.md"),text);return d;}
 dir("app","Orchid application, package validation and dashboard.");
 const answers=[source,"app",runtime,String(await port()),"y","y"],installed=await installLocalWorkspace({sourceKind:"local-folder",ask:async()=>answers.shift(),write:()=>{},verifyAssets:()=>true}),start=async()=>ws=await startLocalWorkspace(installed.config,{requireInstallerConfig:true,schedulerEnabled:false,workloadRequest:async()=>assert.fail("No model call"),vectorRequest:async()=>assert.fail("No vector call")});
 let o=client(installed.config.origin);await start();await o.login("/auth/local/login",{accessKey:installed.accessKey});assert.equal((await o.post("/auth/local/password/setup",{password:PASSWORD})).status,200);await o.login("/auth/local/password/login",{password:PASSWORD});await json(await o.post(PREFIX+"list"));await ws.close();
 for(const [slug,text] of [["shared-package","Orchid package validation implementation."],["service","Orchid service validates requests."],["other","Orchid unapproved other repository."]]){await addSource({configFile:installed.configFile,...terminal(["local-folder",dir(slug,text),slug,slug])});await indexSource({configFile:installed.configFile,slug,...terminal()});if(slug!=="other")await activateSource({configFile:installed.configFile,slug,...terminal()});}
 await start();await o.login("/auth/local/password/login",{password:PASSWORD});const sources=(await json(await o.post(PREFIX+"list"))).sources,src=slug=>sources.find(s=>s.slug===slug),id=slug=>src(slug).sourceId;
 const groupData={label:"Product",mainSourceId:id("app"),sourceIds:[id("app"),id("shared-package"),id("service")]};
 const g=(await json(await o.post(PREFIX+"create",groupData))).group,g2=(await json(await o.post(PREFIX+"create",{label:"Second product",mainSourceId:id("service"),sourceIds:[id("service"),id("shared-package")]}))).group;
 const query=(group=g)=>o.post(PREFIX+"search",{groupId:group.id,version:group.version,question:"Orchid validation"});
 const a=await json(await query());assert.equal(a.status,"retrieval-only");assert.equal(a.answer,null);assert.deepEqual(a.scope.sources.map(s=>s.sourceId),groupData.sourceIds);assert.equal(a.scope.sources[0].sourceRole,"main");assert(a.citations.some(c=>c.slug==="app"));assert(a.citations.some(c=>c.slug==="shared-package"));assert(a.citations.some(c=>c.slug==="service"));assert(a.citations.every(c=>c.path===c.slug+"/README.md"&&c.ref===src(c.slug).ref));assert.equal(a.coverage.sourcesSearched,3);assert(!JSON.stringify(a).includes("unapproved other"));assert(!JSON.stringify(a).includes("sourceProof"));
 const second=await json(await query(g2));assert(second.citations.some(c=>c.slug==="shared-package"));assert(!second.citations.some(c=>c.slug==="app"));
 const one=await json(await o.post("/local/sources/search",{sourceId:id("shared-package"),ref:src("shared-package").ref,question:"Orchid validation"}));assert(one.result.citations.every(c=>c.path.startsWith("shared-package/")));assert(a.citations.some(c=>c.path==="shared-package/README.md"));
 const page={groupId:g.id,version:g.version,scopeDigest:a.scope.scopeDigest,sourceId:id("shared-package"),ref:src("shared-package").ref,path:"shared-package/README.md"};assert.match((await json(await o.post(PREFIX+"page",page))).result.text,/Orchid package/);
 for(const invalid of [{...page,path:"service/README.md"},{...page,sourceId:id("other"),ref:src("other").ref,path:"other/README.md"},{...page,scopeDigest:"0".repeat(64)},{...page,ref:"a".repeat(64)}])assert.equal((await o.post(PREFIX+"page",invalid)).status,403);
 assert.notEqual((await client(installed.config.origin).post(PREFIX+"search",{groupId:g.id,version:g.version,question:"Orchid"})).status,200);
 assert.notEqual((await o.post(PREFIX+"search",{groupId:g.id,version:g.version,question:"Orchid"},{Authorization:"Bearer invalid"})).status,200);
 const unavailable=(await json(await o.post(PREFIX+"create",{label:"Unavailable",mainSourceId:id("app"),sourceIds:[id("app"),id("other")]}))).group;assert.equal((await query(unavailable)).status,403);
 const changed=(await json(await o.post(PREFIX+"update",{...groupData,id:g.id,version:g.version,sourceIds:[id("app"),id("shared-package")]}))).group;assert.equal((await query()).status,403);assert.equal((await o.post(PREFIX+"page",page)).status,403);
 const fresh=await json(await query(changed));assert.notEqual(fresh.scope.scopeDigest,a.scope.scopeDigest);
 const db=new DatabaseSync(path.join(runtime,"workspace.sqlite"));try{db.prepare("UPDATE local_source_activation SET enabled=0,version=version+1 WHERE source_id=?").run(id("shared-package"));assert.equal((await query(changed)).status,403);assert.equal((await query(g2)).status,403);}finally{db.close();}
});
test("global fusion is stable and reserves real repository candidates, truncates multibyte excerpts and bounds graph evidence",()=>{
 const scope={sources:Array.from({length:8},(_,i)=>({sourceId:"id-"+i,slug:"repo-"+i,ref:"a".repeat(64)}))},results=scope.sources.map(source=>({source,checked:{graph:[],symbolRelations:[],retrievalStatus:{fts:"ready",vector:"unavailable",graph:"ready"},vectorMode:"disabled"},ranked:Array.from({length:8},(_,n)=>({score:1/(31+n),citation:{...source,path:source.slug+"/"+n+".md",excerpt:"界".repeat(2000),channels:["fts"]}}))}));
 const r=fuseGroup(scope,results);assert.equal(r.coverage.candidateCitations,64);assert.equal(r.citations.length,8);assert.equal(new Set(r.citations.map(c=>c.sourceId)).size,8);assert.equal(r.citations[0].sourceId,scope.sources[0].sourceId);assert(r.coverage.excerptBytes<=16384);assert(r.citations.every(c=>c.excerpt.length>0&&!c.excerpt.includes("�")));assert.deepEqual(r,fuseGroup(scope,results));
});


test("group cancellation drains the two active workers without dispatching additional sources",async()=>{
 const controller=new AbortController(),internal=Array.from({length:6},(_,i)=>({access:{slug:"s"+i,ref:"a".repeat(64),indexMode:"fts-only"},public:{sourceId:"id"+i,slug:"s"+i,ref:"a".repeat(64)}}));let calls=0,active=0,maximum=0,release;
 const both=new Promise(r=>release=r),resolver={open:()=>({scope:{sources:internal.map(v=>v.public)},internal,current:()=>true})},knowledge={search:async(_slug,_q,{signal})=>{calls++;active++;maximum=Math.max(maximum,active);if(calls===2)release();try{await new Promise(r=>{if(signal.aborted)r();else signal.addEventListener("abort",r,{once:true});});throw Error("cancelled");}finally{active--;}}};
 const pending=createGroupRetrieval({resolver,knowledge}).search({}, {groupId:"fixture",version:1,question:"test"},controller.signal);
 await both;controller.abort();await assert.rejects(pending);assert.equal(calls,2);assert.equal(maximum,2);assert.equal(active,0);
});

test("eight repository group performs bounded shared lookup on a multi-megabyte synthetic SQLite index",{skip:process.platform!=="linux",timeout:60000},async t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),"pb-group-scale-")),runtime=path.join(base,"runtime");let ws;
 t.after(async()=>{try{await ws?.close();}finally{fs.rmSync(base,{recursive:true,force:true});}});
 function source(slug){const dir=path.join(base,slug);fs.mkdirSync(dir);for(let i=0;i<6;i++)fs.writeFileSync(path.join(dir,"doc"+i+".md"),"Orchid "+slug+" line "+i+"\n"+("bounded evidence data "+slug+" "+i+"\n").repeat(1100));return dir;}
 const first=source("repo-0"),answers=[first,"repo-0",runtime,String(await port()),"y","y"],installed=await installLocalWorkspace({sourceKind:"local-folder",ask:async()=>answers.shift(),write:()=>{},verifyAssets:()=>true}),start=async()=>ws=await startLocalWorkspace(installed.config,{requireInstallerConfig:true,schedulerEnabled:false,workloadRequest:async()=>assert.fail("No model call"),vectorRequest:async()=>assert.fail("No vector call")});
 await start();const o=client(installed.config.origin);await o.login("/auth/local/login",{accessKey:installed.accessKey});await json(await o.post("/auth/local/password/setup",{password:PASSWORD}));await o.login("/auth/local/password/login",{password:PASSWORD});await json(await o.post(PREFIX+"list"));await ws.close();
 for(let i=1;i<8;i++){const slug="repo-"+i;await addSource({configFile:installed.configFile,...terminal(["local-folder",source(slug),slug,slug])});await indexSource({configFile:installed.configFile,slug,...terminal()});await activateSource({configFile:installed.configFile,slug,...terminal()});}
 await start();await o.login("/auth/local/password/login",{password:PASSWORD});const data=await json(await o.post(PREFIX+"list")),ids=data.sources.slice().sort((a,b)=>a.slug.localeCompare(b.slug)).map(s=>s.sourceId),g=(await json(await o.post(PREFIX+"create",{label:"Eight repositories",mainSourceId:ids[0],sourceIds:ids}))).group;
 const db=new DatabaseSync(path.join(runtime,"workspace.sqlite"),{readOnly:true});let bytes,count;try{const stats=db.prepare("SELECT sum(length(CAST(content AS BLOB))) AS bytes,count(*) AS count FROM wiki_search").get();bytes=stats.bytes;count=stats.count;}finally{db.close();}
 assert.equal(count,48);assert(bytes>1200000);
 const startAt=performance.now(),result=await json(await o.post(PREFIX+"search",{groupId:g.id,version:g.version,question:"Orchid bounded evidence"})),elapsed=Math.round(performance.now()-startAt);
 assert.equal(result.scope.sources.length,8);assert.equal(result.coverage.sourcesSearched,8);assert.equal(result.citations.length,8);assert.equal(new Set(result.citations.map(c=>c.sourceId)).size,8);
 t.diagnostic("Actual loopback: "+count+" files, "+bytes+" indexed UTF8 bytes, 8 groups sources, "+elapsed+" ms retrieval (this disposable cloud fixture, not a production benchmark).");
});
