"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),os=require("node:os"),net=require("node:net"),{once}=require("node:events"),{randomUUID,createHash}=require("node:crypto"),{execFileSync}=require("node:child_process"),{DatabaseSync}=require("node:sqlite");
const {installLocalWorkspace}=require("../standalone/install"),{startLocalWorkspace}=require("../standalone"),{backupWorkspace,restoreWorkspace}=require("../standalone/workspace-backup"),{readLocalOwnerBinding}=require("../shared/local-owner-auth");
const PASSWORD="synthetic private backup owner password",TEXT="Orchid architectural evidence.\n",APPROVE={ask:async q=>q.includes("BACKUP:")?"BACKUP":"RESTORE",write:()=>{}},options={skip:process.platform!=="linux"&&"Linux private backup required"};
const hash=b=>createHash("sha256").update(b).digest("hex");
async function port(){const s=net.createServer();s.listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(resolve=>s.close(resolve));return p;}
function client(origin){let cookie="",csrf="";async function post(route,body={}){return fetch(origin+route,{method:"POST",headers:{"Content-Type":"application/json",Origin:origin,Connection:"close",...(cookie?{Cookie:cookie}:{}),...(csrf?{"X-AI-Brain-CSRF":csrf}:{})},body:JSON.stringify(body)});}async function login(value,password=true){const r=await post(password?"/auth/local/password/login":"/auth/local/login",password?{password:value}:{accessKey:value});assert.equal(r.status,200);csrf=(await r.json()).csrf;cookie=r.headers.get("set-cookie").split(";")[0];}return {post,login,async setup(key){await login(key,false);assert.equal((await post("/auth/local/password/setup",{password:PASSWORD})).status,200);await login(PASSWORD);}};}
function dbFile(runtime){return path.join(runtime,"workspace.sqlite");}
function files(dir){return Object.fromEntries(fs.readdirSync(dir).filter(f=>fs.lstatSync(path.join(dir,f)).isFile()).sort().map(f=>[f,hash(fs.readFileSync(path.join(dir,f)))]));}
async function fixture(t,sourceKind="local-folder"){
 const base=fs.mkdtempSync(path.join(os.tmpdir(),"pb-backup-")),source=path.join(base,"source"),runtime=path.join(base,"runtime"),backup=path.join(base,"backup"),restored=path.join(base,"restored");let ws;
 t.after(async()=>{try{await ws?.close();}finally{fs.rmSync(base,{recursive:true,force:true});}});
 fs.mkdirSync(source);fs.writeFileSync(path.join(source,"README.md"),TEXT);fs.writeFileSync(path.join(source,"worker.js"),"function orchidWorker(){return 'approved';}\n");
 if(sourceKind==="git"){const git=(...args)=>execFileSync("git",args,{cwd:source,stdio:["ignore","pipe","ignore"]});git("init","-q");git("config","user.name","Fixture");git("config","user.email","fixture@example.invalid");git("add",".");git("commit","-qm","fixture");}
 const answers=[source,"orchid",runtime,String(await port()),"y",...(sourceKind==="local-folder"?["y"]:[])],installed=await installLocalWorkspace({sourceKind,ask:async()=>answers.shift(),write:()=>{},verifyAssets:()=>true});
 ws=await startLocalWorkspace(installed.config,{requireInstallerConfig:true});const o=client(installed.config.origin);await o.setup(installed.accessKey);
 const chat=(await(await o.post("/auth/chats/create")).json()).chat,result=await o.post("/search",{question:"Orchid",mode:"retrieval",chatId:chat.id,requestId:randomUUID()});assert.equal(result.status,200);assert((await result.json()).citations.length);
 let token=null;const issued=await o.post("/auth/local/api-grants/issue",{clientKind:"sdk-cli",extensionOrigin:null,ttlMinutes:60});if(issued.status===200)token=(await issued.json()).result.credential;else assert.equal(issued.status,503);
 // Configure both workloads with synthetic environment keys; no invocation.
 const provider={enabled:true,provider:"openai-compatible",model:"fixture",endpoint:"https://fixture.example.invalid/v1/chat/completions",allowHttpLoopback:false,credential:"environment",timeoutMs:5000,budget:{perDeployment:4,perPrincipal:2,maxInputTokens:24000,maxOutputTokens:256,maxDailyTokens:100000}};
 await ws.close();ws=await startLocalWorkspace(installed.config,{schedulerEnabled:false,workloadEnv:{CHAT_AI_API_KEY:"synthetic-chat-secret",RESEARCHER_AI_API_KEY:"synthetic-research-secret"},workloadRequest:async()=>{throw Error("No fixture provider request expected");}});await o.login(PASSWORD);
 for(const role of ["chat","researcher"])assert.equal((await o.post("/local/settings/save",{role,version:0,settings:provider})).status,200);
 const approved=await o.post("/local/researcher/schedule-approve",{approved:true,path:"orchid/README.md",ref:installed.config.source.ref,intervalMinutes:60,maxOccurrences:2});assert.equal(approved.status,201);const schedule=(await approved.json()).schedule;
 const queued=await o.post("/local/researcher/enqueue",{approved:true,path:"orchid/README.md",ref:installed.config.source.ref});assert.equal(queued.status,201);const queuedJob=(await queued.json()).job;
 // Synthetic persisted SMTP candidate; never execute it. The active
 // schedule and queued Researcher job were approved via actual HTTP routes.
 await ws.close();
 const db=new DatabaseSync(dbFile(runtime));try{
  db.prepare("INSERT INTO local_smtp_settings VALUES(1,1,NULL,?,1)").run(JSON.stringify({fixture:"synthetic SMTP config"}));
  db.prepare("UPDATE local_research_schedules SET next_due=? WHERE id=?").run(Date.now()-60_000,schedule.id);

 }finally{db.close();}
 fs.mkdirSync(path.join(runtime,"credentials"),{mode:0o700});fs.writeFileSync(path.join(runtime,"credentials","chat.credential"),"synthetic excluded secret",{mode:0o600});fs.writeFileSync(path.join(runtime,"extra-private.txt"),"excluded",{mode:0o600});
 return {base,source,runtime,backup,restored,config:installed.config,configFile:installed.configFile,chatId:chat.id,token,scheduleId:schedule.id,jobId:queuedJob.id,start:async (config,options={})=>{ws=await startLocalWorkspace(config,{workloadEnv:{CHAT_AI_API_KEY:"synthetic-chat-secret",RESEARCHER_AI_API_KEY:"synthetic-research-secret"},workloadRequest:async()=>{assert.fail("Restored runtime must not dispatch provider requests");},requireInstallerConfig:true,schedulerEnabled:false,...options});return ws;},close:async()=>ws.close()};
}
test("verified backup, actual isolated folder restore, owner password/history/citations kept and copied dispatch authority disabled",options,async t=>{
 const f=await fixture(t),original=files(f.runtime),owner=readLocalOwnerBinding({directory:f.runtime});
 const backup=await backupWorkspace({configFile:f.configFile,destination:f.backup,...APPROVE});assert.equal(backup.status,"backed-up");assert.equal(backup.ref,f.config.source.ref);assert.deepEqual(files(f.runtime),original);
 assert.deepEqual(fs.readdirSync(f.backup).sort(),["backup-manifest.json","config.json","local-owner.json","workspace.json","workspace.sqlite"]);
 const manifest=JSON.parse(fs.readFileSync(path.join(f.backup,"backup-manifest.json")));for(const entry of manifest.files){assert.equal(entry.sha256,hash(fs.readFileSync(path.join(f.backup,entry.name))));assert.equal(fs.statSync(path.join(f.backup,entry.name)).mode&0o777,0o600);}
 assert.equal(fs.statSync(f.backup).mode&0o777,0o700);const backupFiles=files(f.backup);
 const restorePort=await port();
 fs.writeFileSync(path.join(f.source,"README.md"),"different folder content");await assert.rejects(()=>restoreWorkspace({backup:f.backup,destination:f.restored,port:restorePort,...APPROVE}));assert(!fs.existsSync(f.restored));fs.writeFileSync(path.join(f.source,"README.md"),TEXT);
 const result=await restoreWorkspace({backup:f.backup,destination:f.restored,port:restorePort,...APPROVE});assert.equal(result.status,"restored");assert.deepEqual(files(f.runtime),original);assert.deepEqual(files(f.backup),backupFiles);
 assert(!fs.existsSync(path.join(f.restored,"credentials")));assert(!fs.existsSync(path.join(f.restored,".workspace.lock")));
 const identity=readLocalOwnerBinding({directory:f.restored});assert.equal(identity.subject,owner.subject);assert.notEqual(identity.generation,owner.generation);
 const config=JSON.parse(fs.readFileSync(result.configFile));assert.equal(config.runtimeDir,f.restored);assert.equal(config.origin,"http://127.0.0.1:"+restorePort);assert.deepEqual(config.source,f.config.source);
 const db=new DatabaseSync(dbFile(f.restored),{readOnly:true});try{assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check,"ok");assert.equal(db.prepare("SELECT count(*) n FROM local_smtp_settings").get().n,0);assert.equal(db.prepare("SELECT state FROM local_research_schedules").get().state,"paused");assert.equal(db.prepare("SELECT state FROM local_research_jobs WHERE id=?").get(f.jobId).state,"interrupted");assert(db.prepare("SELECT settings_json FROM local_workload_settings").all().every(x=>JSON.parse(x.settings_json).enabled===false));if(f.token)assert(db.prepare("SELECT revoked_at FROM local_api_grants").get().revoked_at>0);}finally{db.close();}
 let calls=0,tick=null;
 await f.start(config,{schedulerEnabled:true,schedulerClock:()=>new Date(),schedulerTimers:{pollMs:1000,setTimer(fn){tick=fn;return 1;},clearTimer(){tick=null;}},workloadRequest:async()=>{calls++;throw Error("Unexpected provider call");}});
 assert.equal(typeof tick,"function");await tick();assert.equal(calls,0);
 const o=client(config.origin);await o.login(PASSWORD);const scheduling=(await(await o.post("/local/researcher/status")).json()).scheduling;assert.equal(scheduling.worker.lastTick,"idle");assert.equal(scheduling.schedules[0].state,"paused");const history=await(await o.post("/auth/chats/get",{id:f.chatId})).json();assert.equal(history.turns.length,1);assert(history.turns[0].result.citations.every(c=>c.ref===config.source.ref));const read=await o.post("/source/read",{path:"orchid/README.md",ref:config.source.ref});assert.equal(read.status,200);assert.match((await read.json()).text,/Orchid architectural evidence/);assert.notEqual((await o.post("/source/read",{path:"orchid/README.md",ref:"a".repeat(64)})).status,200);
 if(f.token){const r=await fetch(config.origin+"/api/knowledge/v1/capabilities",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+f.token},body:"{}"});assert.equal(r.status,401);}
 await f.close();assert.deepEqual(files(f.runtime),original);assert.deepEqual(files(f.backup),backupFiles);
});
test("cancel, running lock, unsupported vector, unresolved journals, symlink and existing destinations are refused",options,async t=>{
 const f=await fixture(t),original=files(f.runtime);
 await assert.rejects(()=>backupWorkspace({configFile:f.configFile,destination:f.backup,...APPROVE,ask:async()=>"NO"}),/cancelled/);assert(!fs.existsSync(f.backup));
 await f.start(f.config);await assert.rejects(()=>backupWorkspace({configFile:f.configFile,destination:f.backup,...APPROVE}),/Stop the workspace/);await f.close();
 for(const name of ["folder-repin.json","workspace.sqlite-wal",".local-owner.lock"]){fs.writeFileSync(path.join(f.runtime,name),"fixture",{mode:0o600});await assert.rejects(()=>backupWorkspace({configFile:f.configFile,destination:f.backup,...APPROVE}),/pending journal/);fs.unlinkSync(path.join(f.runtime,name));}
 const config=fs.readFileSync(f.configFile);fs.writeFileSync(f.configFile,JSON.stringify({...f.config,vector:{mode:"semantic-bge"}}));await assert.rejects(()=>backupWorkspace({configFile:f.configFile,destination:f.backup,...APPROVE}),/vector-disabled/);fs.writeFileSync(f.configFile,config);
 fs.mkdirSync(f.backup,{mode:0o700});await assert.rejects(()=>backupWorkspace({configFile:f.configFile,destination:f.backup,...APPROVE}),/no overwrite/);fs.rmdirSync(f.backup);
 const owner=path.join(f.runtime,"local-owner.json");fs.renameSync(owner,owner+".old");fs.symlinkSync(owner+".old",owner);await assert.rejects(()=>backupWorkspace({configFile:f.configFile,destination:f.backup,...APPROVE}));fs.unlinkSync(owner);fs.renameSync(owner+".old",owner);
 await assert.rejects(()=>backupWorkspace({configFile:f.configFile,destination:path.join(f.source,"backup"),...APPROVE}),/no overwrite/);
 const unrelated=path.join(f.base,"another-repo");fs.mkdirSync(unrelated,{mode:0o700});execFileSync("git",["init","-q"],{cwd:unrelated,stdio:"ignore"});await assert.rejects(()=>backupWorkspace({configFile:f.configFile,destination:path.join(unrelated,"backup"),...APPROVE}),/Git checkout/);
 assert(!fs.existsSync(f.backup));assert(!fs.existsSync(path.join(f.runtime,".workspace.lock")));assert.equal(files(f.runtime)["config.json"],original["config.json"]);
});
test("Git restore on exact pinned checkout works; tampered, partial, symlink, wrong source/port and overwrite denied",options,async t=>{
 const f=await fixture(t,"git");await backupWorkspace({configFile:f.configFile,destination:f.backup,...APPROVE});const backup=files(f.backup),newPort=await port(),args={backup:f.backup,destination:f.restored,port:newPort,...APPROVE};
 await assert.rejects(()=>restoreWorkspace({...args,ask:async()=>"NO"}),/cancelled/);assert(!fs.existsSync(f.restored));
 await assert.rejects(()=>restoreWorkspace({...args,destination:f.runtime}),/no overwrite/);await assert.rejects(()=>restoreWorkspace({...args,port:Number(new URL(f.config.origin).port)}),/distinct loopback/);
 const manifestFile=path.join(f.backup,"backup-manifest.json"),manifest=fs.readFileSync(manifestFile);fs.unlinkSync(manifestFile);await assert.rejects(()=>restoreWorkspace(args));fs.writeFileSync(manifestFile,manifest,{mode:0o600});
 const configFile=path.join(f.backup,"config.json"),config=fs.readFileSync(configFile);fs.writeFileSync(configFile,Buffer.concat([config,Buffer.from("\n")]));await assert.rejects(()=>restoreWorkspace(args),/checksum or size mismatch/);fs.writeFileSync(configFile,config);
 fs.renameSync(configFile,configFile+".old");fs.symlinkSync(configFile+".old",configFile);await assert.rejects(()=>restoreWorkspace(args));fs.unlinkSync(configFile);fs.renameSync(configFile+".old",configFile);
 // An accidental/crafted rewrite with updated file checksum still fails
 // the independently verified index manifest/storage digest.
 const dbName=path.join(f.backup,"workspace.sqlite"),dbBytes=fs.readFileSync(dbName),tamperedDb=new DatabaseSync(dbName);try{tamperedDb.exec("UPDATE wiki_search SET content='changed evidence' WHERE path='orchid/README.md'");}finally{tamperedDb.close();}
 const changedManifest=JSON.parse(manifest);const dbEntry=changedManifest.files.find(x=>x.name==="workspace.sqlite");const changedDb=fs.readFileSync(dbName);dbEntry.size=changedDb.length;dbEntry.sha256=hash(changedDb);fs.writeFileSync(manifestFile,JSON.stringify(changedManifest));
 await assert.rejects(()=>restoreWorkspace(args),/index integrity/);fs.writeFileSync(dbName,dbBytes);fs.writeFileSync(manifestFile,manifest);
 fs.appendFileSync(path.join(f.source,"README.md"),"unapproved dirty content");await assert.rejects(()=>restoreWorkspace(args));fs.writeFileSync(path.join(f.source,"README.md"),TEXT);assert(!fs.existsSync(f.restored));
 assert.deepEqual(files(f.backup),backup);const result=await restoreWorkspace(args);assert.equal(result.status,"restored");assert.deepEqual(files(f.backup),backup);
 const restored=JSON.parse(fs.readFileSync(result.configFile));await f.start(restored);const o=client(restored.origin);await o.login(PASSWORD);assert.equal((await o.post("/source/read",{path:"orchid/README.md",ref:restored.source.ref})).status,200);await f.close();
});


test("pre-relation local backup retains exact legacy digest offline and upgrades atomically after verified restore",options,async t=>{
 const f=await fixture(t);
 const {storageDigest}=require("../shared/local-index-manifest"),db=new DatabaseSync(dbFile(f.runtime));
 let legacyDigest;
 try{
  // Represent the actual old schema, with original storage-digest algorithm
  // (no relation tables or relation stats) and unchanged approved source.
  db.exec("DROP TABLE local_graph_symbol_relations; DROP TABLE local_graph_symbol_relation_stats");
  legacyDigest=storageDigest(db,"orchid");db.prepare("UPDATE local_index_manifest SET storage_digest=? WHERE slug='orchid'").run(legacyDigest);
 }finally{db.close();}
 const original=files(f.runtime);
 await backupWorkspace({configFile:f.configFile,destination:f.backup,...APPROVE});const saved=files(f.backup);
 const restore=await restoreWorkspace({backup:f.backup,destination:f.restored,port:await port(),...APPROVE});
 const config=JSON.parse(fs.readFileSync(restore.configFile));
 const old=new DatabaseSync(dbFile(f.restored),{readOnly:true});try{assert.equal(storageDigest(old,"orchid"),legacyDigest);assert(!old.prepare("SELECT name FROM sqlite_master WHERE name='local_graph_symbol_relations'").get());}finally{old.close();}
 await f.start(config);await f.close();
 const upgraded=new DatabaseSync(dbFile(f.restored),{readOnly:true});try{
  assert.equal(upgraded.prepare("SELECT ref FROM local_graph_symbol_relation_stats WHERE slug='orchid'").get().ref,config.source.ref);
  assert.notEqual(storageDigest(upgraded,"orchid"),legacyDigest);assert.equal(storageDigest(upgraded,"orchid"),upgraded.prepare("SELECT storage_digest FROM local_index_manifest WHERE slug='orchid'").get().storage_digest);
 }finally{upgraded.close();}
 assert.deepEqual(files(f.runtime),original);assert.deepEqual(files(f.backup),saved);
});
