"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),os=require("node:os"),net=require("node:net"),{once}=require("node:events"),{execFileSync,spawnSync,spawn}=require("node:child_process"),{randomUUID,createHash}=require("node:crypto"),{DatabaseSync}=require("node:sqlite");
const {installLocalWorkspace}=require("../standalone/install"),{startLocalWorkspace}=require("../standalone"),{listSources,addSource,indexSource,disableSource,activateSource,deactivateSource,repinCandidate,recoverCandidateRepin,bindPrimaryGit}=require("../standalone/source-registry"),{repinLocalFolder,repinPrimaryGit,recoverFolderRepin}=require("../standalone/folder-repin"),{backupWorkspace,restoreWorkspace}=require("../standalone/workspace-backup");
const PASSWORD="synthetic source registry password",options={skip:process.platform!=="linux"&&"Linux registry required"};
async function port(){const s=net.createServer();s.listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(resolve=>s.close(resolve));return p;}
function client(origin){let cookie="",csrf="";async function post(route,body={}){return fetch(origin+route,{method:"POST",headers:{"Content-Type":"application/json",Origin:origin,Connection:"close",...(cookie?{Cookie:cookie}:{}),...(csrf?{"X-AI-Brain-CSRF":csrf}:{})},body:JSON.stringify(body)});}async function login(value,password=true){const r=await post(password?"/auth/local/password/login":"/auth/local/login",password?{password:value}:{accessKey:value});assert.equal(r.status,200);csrf=(await r.json()).csrf;cookie=r.headers.get("set-cookie").split(";")[0];}return{post,login,async setup(key){await login(key,false);assert.equal((await post("/auth/local/password/setup",{password:PASSWORD})).status,200);await login(PASSWORD);}};}
function folder(base,name,text){const dir=path.join(base,name);fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,"README.md"),text);return dir;}
const git=(dir,...args)=>execFileSync("git",args,{cwd:dir,encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim();
const terminal=(answers=[],hook=()=>{})=>({ask:async q=>{if(answers.length)return answers.shift();const match=/Type ((?:SCAN|REGISTER|INDEX|DISABLE|REPIN|ACTIVATE|DEACTIVATE|RECOVER|BIND) [^:]+|BACKUP|RESTORE|SCAN):/.exec(q);hook(q);return match?.[1]??"";},write:()=>{}});
async function makeFixture(t,sourceKind="local-folder"){
 const base=fs.mkdtempSync(path.join(os.tmpdir(),"pb-registry-")),source=folder(base,"primary","Orchid original primary evidence.\n"),runtime=path.join(base,"runtime");let ws;
 t.after(async()=>{try{await ws?.close();}finally{fs.rmSync(base,{recursive:true,force:true});}});
 if(sourceKind==="git"){git(source,"init","-q","-b","main");git(source,"config","user.name","Fixture");git(source,"config","user.email","fixture@example.invalid");git(source,"add",".");git(source,"commit","-qm","fixture");}
 const answers=[source,"primary",runtime,String(await port()),"y",...(sourceKind==="local-folder"?["y"]:[])],installed=await installLocalWorkspace({sourceKind,ask:async()=>answers.shift(),write:()=>{},verifyAssets:()=>true});
 ws=await startLocalWorkspace(installed.config,{requireInstallerConfig:true,schedulerEnabled:false});const o=client(installed.config.origin);await o.setup(installed.accessKey);
 const chat=(await(await o.post("/auth/chats/create")).json()).chat;const result=await o.post("/search",{question:"Orchid",mode:"retrieval",chatId:chat.id,requestId:randomUUID()});assert.equal(result.status,200);assert((await result.json()).citations.length);
 let token=null;const issued=await o.post("/auth/local/api-grants/issue",{clientKind:"sdk-cli",extensionOrigin:null,ttlMinutes:60});if(issued.status===200)token=(await issued.json()).result.credential;else assert.equal(issued.status,503);
 await ws.close();return {base,source,runtime,config:installed.config,configFile:installed.configFile,chatId:chat.id,token,start:async(config=JSON.parse(fs.readFileSync(installed.configFile)))=>{ws=await startLocalWorkspace(config,{requireInstallerConfig:true,schedulerEnabled:false});return ws;},close:async()=>ws.close()};
}
const addFolder=(f,dir,slug,label=slug,hook)=>addSource({configFile:f.configFile,...terminal(["local-folder",dir,slug,label],hook)});
const index=(f,slug,hook)=>indexSource({configFile:f.configFile,slug,...terminal([],hook)});
const disable=(f,slug)=>disableSource({configFile:f.configFile,slug,...terminal()});
function records(runtime){const db=new DatabaseSync(path.join(runtime,"workspace.sqlite"),{readOnly:true});try{return {sources:db.prepare("SELECT slug,state FROM local_source_registry ORDER BY slug").all(),checkpoints:db.prepare("SELECT slug,ref,state FROM local_knowledge_checkpoint ORDER BY slug").all()};}finally{db.close();}}
test("legacy migration is durable, staged same-basename sources never serve, disable retains tombstones without reading deleted source",options,async t=>{
 const f=await makeFixture(t),initial=await listSources({configFile:f.configFile});assert.equal(initial.length,1);assert.equal(initial[0].slug,"primary");assert.equal(initial[0].state,"primary");assert.equal(initial[0].serving,true);assert.equal(initial[0].ref,f.config.source.ref);assert.match(initial[0].id,/^[a-f0-9-]{36}$/);assert.deepEqual(await listSources({configFile:f.configFile}),initial);
 const a=folder(f.base,"repo-a/docs","Cedar staged evidence.\n"),b=folder(f.base,"repo-b/docs","Maple staged evidence.\n");
 const first=await addFolder(f,a,"cedar-docs","docs"),second=await addFolder(f,b,"maple-docs","docs");assert.equal(first.state,"registered");assert.equal(first.serving,false);assert.equal(first.label,second.label);assert.notEqual(first.id,second.id);assert.notEqual(first.slug,second.slug);assert(!JSON.stringify(await listSources({configFile:f.configFile})).includes(f.base));
 assert.deepEqual(records(f.runtime).checkpoints.map(x=>x.slug),["primary"]);
 const c=folder(f.base,"another","Other candidate");await assert.rejects(()=>addFolder(f,c,"cedar-docs"),/slug is already reserved/);await assert.rejects(()=>addFolder(f,a,"duplicate"),/overlap/);await assert.rejects(()=>addFolder(f,f.source,"same-primary"),/overlap/);const nested=folder(a,"nested","nested");await assert.rejects(()=>addFolder(f,nested,"nested"),/overlap/);await assert.rejects(()=>disable(f,"primary"),/primary cannot be disabled/);
 fs.rmSync(a,{recursive:true});const tombstone=await disable(f,"cedar-docs");assert.equal(tombstone.id,first.id);assert.equal(tombstone.state,"disabled");assert.equal(tombstone.serving,false);assert.deepEqual(await disable(f,"cedar-docs"),tombstone);await assert.rejects(()=>addFolder(f,c,"cedar-docs"),/already reserved/);
 await f.start();const o=client(f.config.origin);await o.login(PASSWORD);const history=await(await o.post("/auth/chats/get",{id:f.chatId})).json();assert.equal(history.turns.length,1);assert.equal((await o.post("/source/read",{path:"primary/README.md",ref:f.config.source.ref})).status,200);assert.notEqual((await o.post("/source/read",{path:"maple-docs/README.md",ref:second.ref})).status,200);
 if(f.token){const r=await fetch(f.config.origin+"/api/knowledge/v1/search",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+f.token},body:JSON.stringify({source:"maple-docs",query:"Maple"})});assert.equal(r.status,403);}
 await assert.rejects(()=>listSources({configFile:f.configFile}),/Stop the workspace first/);await f.close();assert.deepEqual(records(f.runtime).checkpoints.map(x=>x.slug),["primary"]);
});
test("approval cancellation, changed candidate, invalid origin and explicit Git branch pin are fail-closed",options,async t=>{
 const f=await makeFixture(t),candidate=folder(f.base,"new-folder","Initial synthetic file.\n");await listSources({configFile:f.configFile});
 await assert.rejects(()=>addSource({configFile:f.configFile,...terminal(["local-folder",candidate,"candidate","Candidate","NO"])}),/scan cancelled/);
 await assert.rejects(()=>addSource({configFile:f.configFile,...terminal(["local-folder",candidate,"candidate","Candidate","SCAN candidate","NO"])}),/Registration cancelled/);
 await assert.rejects(()=>addFolder(f,candidate,"candidate","Candidate",q=>{if(q.includes("REGISTER"))fs.writeFileSync(path.join(candidate,"README.md"),"Changed after approval");}),/registry operation refused|changed after approval/i);
 assert.equal((await listSources({configFile:f.configFile})).length,1);
 const repo=folder(f.base,"git-repo","Git candidate evidence.\n");git(repo,"init","-q","-b","develop");git(repo,"config","user.name","Fixture");git(repo,"config","user.email","fixture@example.invalid");git(repo,"remote","add","origin","https://example.invalid/owner/repo.git");git(repo,"add",".");git(repo,"commit","-qm","fixture");const ref=git(repo,"rev-parse","HEAD");
 await assert.rejects(()=>addSource({configFile:f.configFile,...terminal(["git",repo,"git-source","Git","https://user:secret@example.invalid/repo.git"])}),/credential-free/);
 await assert.rejects(()=>addSource({configFile:f.configFile,...terminal(["git",repo,"git-source","Git","https://example.invalid/different.git"])}));
 const result=await addSource({configFile:f.configFile,...terminal(["git",repo,"git-source","Git","https://example.invalid/owner/repo.git"])});assert.equal(result.branch,"develop");assert.equal(result.branchState,"branch");assert.equal(result.ref,ref);assert.equal(git(repo,"rev-parse","HEAD"),ref);assert.equal(git(repo,"status","--porcelain"),"");
 const alternate=path.join(f.base,"another-worktree");git(repo,"worktree","add","-qb","feature",alternate);const other=await addSource({configFile:f.configFile,...terminal(["git",alternate,"feature-source","Git","https://example.invalid/owner/repo.git"])});assert.equal(other.branch,"feature");assert.equal(other.ref,ref);assert.notEqual(other.id,result.id);assert.deepEqual(records(f.runtime).checkpoints.map(x=>x.slug),["primary"]);
 git(repo,"checkout","-qb","other-same-ref");assert.equal(git(repo,"rev-parse","HEAD"),ref);await assert.rejects(()=>index(f,"git-source"),/branch or commit changed/);git(repo,"checkout","-q","develop");assert.equal((await index(f,"git-source")).indexStatus,"ready");assert.equal((await index(f,"feature-source")).indexStatus,"ready");assert.deepEqual(records(f.runtime).checkpoints.map(x=>x.slug),["feature-source","git-source","primary"]);
 assert.notEqual(spawnSync(process.execPath,[path.join(__dirname,"../standalone/source-registry.js"),"list",f.configFile],{stdio:"pipe"}).status,0);
});
test("same-bound primary repin retains registry UUID; private backup/restore preserves inactive registry without candidate paths",options,async t=>{
 const f=await makeFixture(t),primary=(await listSources({configFile:f.configFile}))[0],dir=folder(f.base,"pending","Candidate evidence.\n");await addFolder(f,dir,"pending","Pending source");const candidate=await index(f,"pending");assert.equal(candidate.indexStatus,"ready");fs.rmSync(dir,{recursive:true});
 fs.writeFileSync(path.join(f.source,"README.md"),"Orchid revised primary evidence.\n");
 let failureDb=database(f);try{failureDb.exec("CREATE TRIGGER synthetic_primary_fail BEFORE INSERT ON wiki_page_hashes WHEN NEW.path LIKE 'primary/%' BEGIN SELECT RAISE(ABORT,'fixture repin failure'); END;");}finally{failureDb.close();}
 await assert.rejects(()=>repinLocalFolder({configFile:f.configFile,...terminal()}));const retained=await listSources({configFile:f.configFile});assert.equal(retained.find(x=>x.slug==="primary").ref,primary.ref);assert.equal(retained.find(x=>x.slug==="primary").indexStatus,"ready");assert.deepEqual(retained.find(x=>x.slug==="pending"),candidate);
 failureDb=database(f);try{failureDb.exec("DROP TRIGGER synthetic_primary_fail");}finally{failureDb.close();}
 const repin=await repinLocalFolder({configFile:f.configFile,...terminal()});assert.equal(repin.status,"published");
 const synced=await listSources({configFile:f.configFile});assert.equal(synced.find(x=>x.slug==="primary").id,primary.id);assert.equal(synced.find(x=>x.slug==="primary").ref,repin.ref);assert.deepEqual(synced.find(x=>x.slug==="pending"),candidate);
 const backup=path.join(f.base,"backup"),restored=path.join(f.base,"restore");await backupWorkspace({configFile:f.configFile,destination:backup,...terminal()});const output=await restoreWorkspace({backup,destination:restored,port:await port(),...terminal()});assert.equal(output.status,"restored");
 assert.deepEqual(await listSources({configFile:output.configFile}),synced);const disabled=await disableSource({configFile:output.configFile,slug:"pending",...terminal()});assert.equal(disabled.state,"disabled");assert.equal(disabled.id,candidate.id);assert.equal((await listSources({configFile:f.configFile})).find(x=>x.slug==="pending").state,"registered");
 assert.deepEqual(records(restored).checkpoints.map(x=>x.slug),["pending","primary"]);const config=JSON.parse(fs.readFileSync(output.configFile));await f.start(config);const o=client(config.origin);await o.login(PASSWORD);assert.equal((await o.post("/source/read",{path:"primary/README.md",ref:repin.ref})).status,200);assert.notEqual((await o.post("/source/read",{path:"primary/README.md",ref:primary.ref})).status,200);await f.close();
});

test("legacy Git migration never invents a branch, mismatched registry owner or unsafe directory is refused",options,async t=>{
 const f=await makeFixture(t,"git"),initial=await listSources({configFile:f.configFile});assert.equal(initial[0].kind,"git");assert.equal(initial[0].branch,null);assert.equal(initial[0].branchState,"unknown");assert.equal(initial[0].ref,f.config.source.ref);
 const dir=folder(f.base,"approved","Approved candidate."),alias=path.join(f.base,"symlink");fs.symlinkSync(dir,alias);await assert.rejects(()=>addFolder(f,alias,"unsafe"),/Canonical absolute/);
 await assert.rejects(()=>addFolder(f,f.runtime,"runtime"),/separate approved source/);
 const dbPath=path.join(f.runtime,"workspace.sqlite"),db=new DatabaseSync(dbPath);let old;try{old=db.prepare("SELECT owner_subject FROM local_source_registry_meta").get().owner_subject;db.prepare("UPDATE local_source_registry_meta SET owner_subject=?").run(randomUUID());}finally{db.close();}
 await assert.rejects(()=>listSources({configFile:f.configFile}),/different workspace or owner/);const restored=new DatabaseSync(dbPath);try{restored.prepare("UPDATE local_source_registry_meta SET owner_subject=?").run(old);}finally{restored.close();}
 assert.deepEqual(await listSources({configFile:f.configFile}),initial);
});

function database(f){return new DatabaseSync(path.join(f.runtime,"workspace.sqlite"));}
const SHA=b=>createHash("sha256").update(b).digest("hex");
test("actual isolated candidate FTS and CodeGraph publish exact same-name namespaces; failed build retries, disabled index never serves",options,async t=>{
 const f=await makeFixture(t),a=folder(f.base,"project-a/docs","Cedar candidate unique material.\n"),b=folder(f.base,"project-b/docs","Maple candidate unique material.\n");
 fs.writeFileSync(path.join(a,"worker.js"),"function cedarWorker(){return 'cedar';}\n");fs.writeFileSync(path.join(b,"worker.js"),"function mapleWorker(){return 'maple';}\n");
 await addFolder(f,a,"cedar","docs");await addFolder(f,b,"maple","docs");
 assert.equal((await listSources({configFile:f.configFile})).find(x=>x.slug==="maple").indexStatus,"not-indexed");
 const first=await index(f,"cedar");assert.equal(first.state,"registered");assert.equal(first.indexStatus,"ready");assert.equal(first.serving,false);
 assert.deepEqual(await index(f,"cedar"),first);
 const changed=()=>fs.writeFileSync(path.join(b,"README.md"),"Changed candidate revision");
 await assert.rejects(()=>index(f,"maple",q=>{if(q.includes("INDEX"))changed();}),/exact registered revision|differs/);
 assert.equal((await listSources({configFile:f.configFile})).find(x=>x.slug==="maple").indexStatus,"not-indexed");fs.writeFileSync(path.join(b,"README.md"),"Maple candidate unique material.\n");
 let db=database(f);try{db.exec("CREATE TRIGGER synthetic_fail_candidate BEFORE INSERT ON wiki_page_hashes WHEN NEW.path LIKE 'maple/%' BEGIN SELECT RAISE(ABORT,'fixture index failure'); END;");}finally{db.close();}
 await assert.rejects(()=>index(f,"maple"));assert.equal((await listSources({configFile:f.configFile})).find(x=>x.slug==="maple").indexStatus,"failed");assert.deepEqual(records(f.runtime).checkpoints.map(x=>x.slug),["cedar","primary"]);
 db=database(f);try{assert.equal(db.prepare("SELECT count(*) n FROM wiki_search WHERE path LIKE 'maple/%'").get().n,0);db.exec("DROP TRIGGER synthetic_fail_candidate");}finally{db.close();}
 const second=await index(f,"maple");assert.equal(second.indexStatus,"ready");assert.notEqual(first.ref,second.ref);
 db=database(f);try{const knowledge=require("../runtime/knowledge").createKnowledge(db,{atomicLocal:true,vectorDisabled:true});for(const [candidate,query,expected] of [[first,"cedarWorker","cedar"],[second,"mapleWorker","maple"]]){const hit=await knowledge.search(candidate.slug,query,{authorized:()=>true});assert.equal(hit.status,"retrieval-only");assert(hit.citations.some(c=>c.path===candidate.slug+"/worker.js"&&c.ref===candidate.ref&&c.channels.includes("graph")));assert(hit.citations.every(c=>c.path.startsWith(candidate.slug+"/")&&c.ref===candidate.ref));assert.match(knowledge.readIndexedFile(candidate.slug,candidate.slug+"/README.md",candidate.ref).text,new RegExp(expected,"i"));assert.throws(()=>knowledge.readIndexedFile(candidate.slug,"primary/README.md",candidate.ref));}}finally{db.close();}
 fs.rmSync(a,{recursive:true});assert.equal((await disable(f,"cedar")).indexStatus,"disabled");await assert.rejects(()=>index(f,"cedar"),/registered non-serving/);
 assert.deepEqual(records(f.runtime).checkpoints.map(x=>x.slug),["cedar","maple","primary"]);
 await f.start();const o=client(f.config.origin);await o.login(PASSWORD);const history=await(await o.post("/auth/chats/get",{id:f.chatId})).json();assert.equal(history.turns.length,1);
 for(const candidate of [first,second])assert.notEqual((await o.post("/source/read",{path:candidate.slug+"/README.md",ref:candidate.ref})).status,200);
 const chat=(await(await o.post("/auth/chats/create")).json()).chat,result=await o.post("/search",{question:"Maple Cedar",mode:"retrieval",chatId:chat.id,requestId:randomUUID()});assert.equal(result.status,200);assert((await result.json()).citations.every(c=>c.path.startsWith("primary/")&&c.ref===f.config.source.ref));
 if(f.token){const r=await fetch(f.config.origin+"/api/knowledge/v1/search",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+f.token},body:JSON.stringify({source:"maple",query:"Maple"})});assert.equal(r.status,403);}await f.close();
 // Backup/restore verifies all ready namespaces, including disabled retained
 // indexes, without scanning candidate paths. It refuses a candidate source
 // destination and detects tampering despite a refreshed SQLite file checksum.
 fs.chmodSync(b,0o700);await assert.rejects(()=>backupWorkspace({configFile:f.configFile,destination:path.join(b,"private-copy"),...terminal()}),/outside every registered source/);
 const backup=path.join(f.base,"indexed-backup");await backupWorkspace({configFile:f.configFile,destination:backup,...terminal()});fs.rmSync(b,{recursive:true});const configFile=(await restoreWorkspace({backup,destination:path.join(f.base,"indexed-restore"),port:await port(),...terminal()})).configFile;
 assert.equal((await listSources({configFile})).find(x=>x.slug==="maple").indexStatus,"ready");assert.equal((await listSources({configFile})).find(x=>x.slug==="cedar").indexStatus,"disabled");
 const dbName=path.join(backup,"workspace.sqlite"),manifestName=path.join(backup,"backup-manifest.json"),originalDb=fs.readFileSync(dbName),manifest=fs.readFileSync(manifestName);db=new DatabaseSync(dbName);try{db.exec("UPDATE wiki_search SET content='corrupt candidate' WHERE path='maple/README.md'");}finally{db.close();}
 const m=JSON.parse(manifest),newDb=fs.readFileSync(dbName),entry=m.files.find(e=>e.name==="workspace.sqlite");entry.size=newDb.length;entry.sha256=SHA(newDb);fs.writeFileSync(manifestName,JSON.stringify(m));
 const refused=path.join(f.base,"tampered-restore");await assert.rejects(async()=>restoreWorkspace({backup,destination:refused,port:await port(),...terminal()}),/candidate index failed verification/);assert(!fs.existsSync(refused));fs.writeFileSync(dbName,originalDb);fs.writeFileSync(manifestName,manifest);
});
test("actual post-publication child crash retains lock but ready proof is derived after verified stopped recovery; pending lease is never cleared",options,async t=>{
 const f=await makeFixture(t),a=folder(f.base,"crash-candidate","Crash candidate evidence.\n"),b=folder(f.base,"pending-candidate","Pending candidate evidence.\n");const first=await addFolder(f,a,"crash-source","Crash"),second=await addFolder(f,b,"pending-source","Pending");
 const entry=path.resolve(__dirname,"../standalone/source-registry.js"),program=`const {indexSource}=require(process.argv[1]);indexSource({configFile:process.argv[2],slug:'crash-source',ask:async q=>/Type ((?:SCAN|INDEX) [^:]+):/.exec(q)[1],write:()=>{},onPhase:name=>{if(name==='index-published')process.exit(73);}}).then(()=>process.exit(0),()=>process.exit(1));`;
 const child=spawn(process.execPath,["-e",program,entry,f.configFile],{stdio:["ignore","pipe","pipe"]});const [code]=await once(child,"exit");assert.equal(code,73);
 const lock=path.join(f.runtime,".workspace.lock");assert(fs.existsSync(lock));assert.equal(records(f.runtime).checkpoints.find(x=>x.slug==="crash-source").ref,first.ref);
 await assert.rejects(()=>listSources({configFile:f.configFile}),/Stop the workspace first/);await assert.rejects(()=>f.start(),e=>e.code==="EEXIST");
 // Synthetic child exit was observed above. Remove only this fixture's
 // known stopped lock; production never auto-clears it.
 fs.unlinkSync(lock);const ready=(await listSources({configFile:f.configFile})).find(x=>x.slug==="crash-source");assert.equal(ready.indexStatus,"ready");assert.equal(ready.serving,false);
 const moved=b+"-moved";fs.renameSync(b,moved);fs.cpSync(moved,b,{recursive:true});await assert.rejects(()=>index(f,second.slug),/physical binding changed|exact registered revision|folder identity changed/);fs.rmSync(b,{recursive:true});fs.renameSync(moved,b);
 const db=database(f);try{db.prepare("INSERT INTO local_knowledge_builds VALUES(?,?,?,?)").run(second.slug,second.ref,"pending",randomUUID());}finally{db.close();}
 assert.equal((await listSources({configFile:f.configFile})).find(x=>x.slug===second.slug).indexStatus,"pending");await assert.rejects(()=>index(f,second.slug),/pending or unverified/);
 await assert.rejects(()=>backupWorkspace({configFile:f.configFile,destination:path.join(f.base,"pending-backup"),...terminal()}),/candidate index failed verification/);
 assert(!fs.existsSync(lock));assert.deepEqual(records(f.runtime).checkpoints.map(x=>x.slug),["crash-source","primary"]);
 await f.start();const o=client(f.config.origin);await o.login(PASSWORD);assert.notEqual((await o.post("/source/read",{path:"crash-source/README.md",ref:first.ref})).status,200);assert.equal((await o.post("/source/read",{path:"primary/README.md",ref:f.config.source.ref})).status,200);await f.close();
});

test("backup/restore preserves migrated source-scoped history UUIDs, revisions and separate chats; invalid history refused",options,async t=>{
 const f=await makeFixture(t),primary=(await listSources({configFile:f.configFile}))[0],dir=folder(f.base,"history-candidate","Candidate scoped evidence.\n");await addFolder(f,dir,"history-candidate","Same label");const candidate=await index(f,"history-candidate");
 const {createLocalSourceHistory,verifyLocalHistoryBindings}=require("../standalone/local-source-history"),{readLocalOwnerBinding}=require("../shared/local-owner-auth");
 const ownerSubject=readLocalOwnerBinding({directory:f.runtime}).subject,workspaceIdentity=JSON.parse(fs.readFileSync(path.join(f.runtime,"workspace.json"))).identity,authority={ownerSubject,workspaceIdentity,primarySlug:primary.slug};
 const owner={subject:ownerSubject,verified:true,role:"admin",clientId:"ai-brain",identityProvider:"local-owner",email:null};
 const source=p=>({sourceId:p.id,slug:p.slug,ref:p.ref}),grant=(_identity,{sourceId,ref})=>[primary,candidate].map(source).find(p=>p.sourceId===sourceId&&p.ref===ref)||null;
 // Synthetic authorized store fixture only: no runtime route activates a
 // candidate here. Production authorization is a separate integration.
 const open=db=>createLocalSourceHistory(db,{...authority,authorize:grant});
 let db=database(f),candidateChatId,requestId=randomUUID();try{
  const scoped=open(db),a=scoped.forSource(source(primary)),b=scoped.forSource(source(candidate));assert.equal(a.list(owner)[0].id,f.chatId);assert.equal(a.read(owner,f.chatId).turns[0].sourceRef,primary.ref);assert.deepEqual(b.list(owner),[]);
  const chat=b.create(owner);candidateChatId=chat.id;b.append(owner,chat.id,requestId,"Candidate question","retrieval",{status:"retrieval-only",answer:null,citations:[{path:candidate.slug+"/README.md",ref:candidate.ref,title:"Fixture",excerpt:"Candidate evidence.",channels:["fts"]}],graph:[]});
  assert(verifyLocalHistoryBindings(db,authority));db.prepare("UPDATE local_chat_source SET source_id=? WHERE chat_id=?").run(primary.id,candidateChatId);
 }finally{db.close();}
 await assert.rejects(()=>backupWorkspace({configFile:f.configFile,destination:path.join(f.base,"invalid-history"),...terminal()}),/source-scoped history failed verification/);
 db=database(f);try{db.prepare("UPDATE local_chat_source SET source_id=? WHERE chat_id=?").run(candidate.id,candidateChatId);}finally{db.close();}
 const backup=path.join(f.base,"history-backup"),restored=path.join(f.base,"history-restore");await backupWorkspace({configFile:f.configFile,destination:backup,...terminal()});
 const output=await restoreWorkspace({backup,destination:restored,port:await port(),...terminal()});assert.equal(output.status,"restored");
 db=new DatabaseSync(path.join(restored,"workspace.sqlite"));try{assert(verifyLocalHistoryBindings(db,authority));const scoped=open(db),a=scoped.forSource(source(primary)),b=scoped.forSource(source(candidate));assert.equal(a.list(owner)[0].id,f.chatId);assert.equal(b.list(owner)[0].id,candidateChatId);assert.equal(b.completed(owner,candidateChatId,requestId).result.citations[0].ref,candidate.ref);assert.throws(()=>a.read(owner,candidateChatId));}finally{db.close();}
 const restoredConfig=JSON.parse(fs.readFileSync(output.configFile));await f.start(restoredConfig);const http=client(restoredConfig.origin);await http.login(PASSWORD);
 const list=(await (await http.post("/auth/chats/list")).json()).chats;assert.deepEqual(list.map(c=>c.id),[f.chatId]);
 for(const [route,body] of [["/auth/chats/get",{id:candidateChatId}],["/auth/chats/rename",{id:candidateChatId,title:"Cross-source"}],["/auth/chats/pin",{id:candidateChatId,pinned:true}],["/auth/chats/delete-turn",{id:candidateChatId,requestId}],["/auth/chats/delete",{id:candidateChatId}],["/search",{question:"Candidate question",mode:"retrieval",chatId:candidateChatId,requestId}]]){
  assert.notEqual((await http.post(route,body)).status,200,route);
 }
 assert.notEqual((await http.post("/local/sources/chats/list",{sourceId:candidate.id,ref:candidate.ref})).status,200);
 await f.close();db=new DatabaseSync(path.join(restored,"workspace.sqlite"));try{const scoped=open(db);assert.equal(scoped.forSource(source(candidate)).read(owner,candidateChatId).turns.length,1);}finally{db.close();}
});

test("candidate folder repin is atomic, approval scoped, preserves history and restores old ready index after transaction failure",options,async t=>{
 const f=await makeFixture(t),dir=folder(f.base,"refresh","Cedar old evidence."),candidate=await addFolder(f,dir,"refresh");
 await index(f,"refresh");await activateSource({configFile:f.configFile,slug:"refresh",...terminal()});
 const repin=(extra={})=>repinCandidate({configFile:f.configFile,slug:"refresh",...terminal(),...extra});
 fs.writeFileSync(path.join(dir,"README.md"),"Cedar revised evidence.");fs.writeFileSync(path.join(dir,"added.md"),"New evidence.");
 await assert.rejects(repin(),/deactivate/);await deactivateSource({configFile:f.configFile,slug:"refresh",...terminal()});
 const baseline=(await listSources({configFile:f.configFile})).find(x=>x.id===candidate.id);
 await assert.rejects(repin(terminal(["SCAN refresh","NO"])),/cancelled/);
 await assert.rejects(repin({onPhase:phase=>{if(phase==="registry-written")throw Error("synthetic failure");}}),/previous ready index/);
 assert.deepEqual((await listSources({configFile:f.configFile})).find(x=>x.id===candidate.id),baseline);
 const result=await repin();assert.equal(result.status,"published");assert.notEqual(result.ref,candidate.ref);assert.equal(result.source.id,candidate.id);assert.equal(result.source.selectedAccess,"deactivated");assert.deepEqual(result.counts,{added:1,modified:1,removed:0,renamed:0,unchanged:0});
 await activateSource({configFile:f.configFile,slug:"refresh",...terminal()});await f.start();const o=client(f.config.origin);await o.login(PASSWORD);
 const available=await(await o.post("/local/sources/available")).json();assert.equal(available.sources.find(x=>x.sourceId===candidate.id).ref,result.ref);
 const history=await(await o.post("/auth/chats/get",{id:f.chatId})).json();assert.equal(history.turns.length,1);
 const oldPage=await o.post("/local/sources/page",{sourceId:candidate.id,ref:candidate.ref,path:"refresh/README.md"});assert.notEqual(oldPage.status,200);
 const newPage=await o.post("/local/sources/page",{sourceId:candidate.id,ref:result.ref,path:"refresh/README.md"});assert.equal(newPage.status,200);assert.match(JSON.stringify(await newPage.json()),/revised/);await f.close();
});
test("candidate Git refresh preserves branch, crash journal requires exact recovery and previous ready index",options,async t=>{
 const f=await makeFixture(t),dir=folder(f.base,"git-refresh","Old evidence."),run=(...args)=>git(dir,...args);run("init","-q","-b","develop");run("config","user.name","Fixture");run("config","user.email","fixture@example.invalid");run("add",".");run("commit","-qm","old");
 const candidate=await addSource({configFile:f.configFile,...terminal(["git",dir,"git-refresh","Git refresh","LOCAL"])});await index(f,candidate.slug);
 fs.writeFileSync(path.join(dir,"README.md"),"New evidence.");run("add",".");run("commit","-qm","new");run("checkout","-qb","other");
 await assert.rejects(repinCandidate({configFile:f.configFile,slug:candidate.slug,...terminal()}),/branch changed/);run("checkout","-q","develop");
 const script="const {repinCandidate}=require("+JSON.stringify(path.join(__dirname,"../standalone/source-registry.js"))+");repinCandidate({configFile:process.argv[1],slug:'git-refresh',ask:async q=>q.match(/Type ([^:]+):/)[1],write:()=>{},onPhase:p=>{if(p==='registry-written')process.exit(77)}}).catch(()=>process.exit(78));";
 const child=spawnSync(process.execPath,["-e",script,f.configFile],{encoding:"utf8"});assert.equal(child.status,77,child.stderr);
 await assert.rejects(listSources({configFile:f.configFile}),/Stop the workspace/);
 const recovered=await recoverCandidateRepin({configFile:f.configFile,...terminal()});assert.equal(recovered.ref,candidate.ref);
 const preserved=(await listSources({configFile:f.configFile})).find(x=>x.id===candidate.id);assert.equal(preserved.ref,candidate.ref);assert.equal(preserved.indexStatus,"ready");
 const updated=await repinCandidate({configFile:f.configFile,slug:candidate.slug,...terminal()});assert.equal(updated.ref,run("rev-parse","HEAD"));assert.equal(updated.source.id,candidate.id);assert.equal(updated.source.branch,"develop");
});

test("legacy primary Git branch binding is explicit at exact existing commit and rejects later config, branch or physical changes before indexing",options,async t=>{
 const f=await makeFixture(t,"git"),original=(await listSources({configFile:f.configFile}))[0],run=(...args)=>git(f.source,...args),bind=(answers=[])=>bindPrimaryGit({configFile:f.configFile,...terminal(answers)});
 assert.equal(original.branchState,"unknown");
 run("checkout","--detach",original.ref);await assert.rejects(bind(),/named Git branch/);run("checkout","-q","main");
 fs.writeFileSync(path.join(f.source,"README.md"),"Moved primary evidence.");run("add",".");run("commit","-qm","moved");const moved=run("rev-parse","HEAD");await assert.rejects(bind(),/existing exact approved commit/);
 run("branch","fixture-next",moved);run("reset","--hard",original.ref);
 await assert.rejects(bind(["SCAN primary","NO"]),/cancelled/);assert.deepEqual((await listSources({configFile:f.configFile}))[0],original);
 const before=records(f.runtime),bound=await bind();assert.equal(bound.id,original.id);assert.equal(bound.ref,original.ref);assert.equal(bound.branch,"main");assert.equal(bound.branchState,"branch");assert.deepEqual(records(f.runtime),before);assert.deepEqual(await bind(),bound);
 await f.start();const o=client(f.config.origin);await o.login(PASSWORD);const history=await(await o.post("/auth/chats/get",{id:f.chatId})).json();assert.equal(history.turns.length,1);
 const available=await(await o.post("/local/sources/chats/available")).json();assert.equal(available.sources[0].sourceId,bound.id);assert.equal(available.sources[0].branch,"main");await f.close();
 run("checkout","-qb","other-same-ref");await assert.rejects(f.start(),/Bound primary Git branch/);await assert.rejects(bind(),/different branch/);run("checkout","-q","main");
 run("merge","--ff-only","fixture-next");const manuallyAdvanced={...f.config,source:{...f.config.source,ref:moved}};fs.writeFileSync(f.configFile,JSON.stringify(manuallyAdvanced,null,2)+"\n");await assert.rejects(f.start(manuallyAdvanced),/Bound primary Git identity\/revision changed/);
 fs.writeFileSync(f.configFile,JSON.stringify(f.config,null,2)+"\n");await assert.rejects(f.start(f.config),/Bound primary Git branch/);
 run("reset","--hard",original.ref);const movedRoot=f.source+"-original";fs.renameSync(f.source,movedRoot);fs.mkdirSync(f.source);await assert.rejects(f.start(f.config),/Bound primary Git identity/);fs.rmdirSync(f.source);fs.renameSync(movedRoot,f.source);
 assert.deepEqual(records(f.runtime),before);await f.start();await o.login(PASSWORD);assert.equal((await o.post("/source/read",{path:"primary/README.md",ref:original.ref})).status,200);await f.close();
});

test("primary same-bound Git repin atomically advances config, index and registry; rollback and exact citations/history",options,async t=>{
 const f=await makeFixture(t,"git"),run=(...args)=>git(f.source,...args),old=await bindPrimaryGit({configFile:f.configFile,...terminal()}),before=fs.readFileSync(f.configFile),original=records(f.runtime),repin=(extra={})=>repinPrimaryGit({configFile:f.configFile,...terminal(),...extra});
 fs.writeFileSync(path.join(f.source,"README.md"),"Orchid revised primary evidence.");fs.writeFileSync(path.join(f.source,"new.md"),"Added evidence.");run("add",".");run("commit","-qm","new");
 const nextRef=run("rev-parse","HEAD");run("checkout","-qb","other");
 await assert.rejects(repin(),/branch changed/);run("checkout","-q","main");
 await assert.rejects(repin(terminal(["SCAN","NO"])),/cancelled/);assert.deepEqual(fs.readFileSync(f.configFile),before);
 const db=database(f);try{db.exec("CREATE TRIGGER fixture_primary_git_fail BEFORE UPDATE ON local_source_registry WHEN NEW.state='primary' AND NEW.descriptor_json<>OLD.descriptor_json BEGIN SELECT RAISE(ABORT,'fixture failure'); END;");}finally{db.close();}
 await assert.rejects(repin(),e=>e.code==="LOCAL_FOLDER_REPIN_FAILED");assert.deepEqual(fs.readFileSync(f.configFile),before);assert.deepEqual(records(f.runtime),original);
 const cleanup=database(f);try{cleanup.exec("DROP TRIGGER fixture_primary_git_fail");}finally{cleanup.close();}
 const result=await repin();assert.equal(result.ref,nextRef);assert.deepEqual(result.counts,{added:1,modified:1,removed:0,renamed:0,unchanged:0});
 const current=(await listSources({configFile:f.configFile}))[0];assert.equal(current.id,old.id);assert.equal(current.branch,old.branch);assert.equal(current.ref,nextRef);assert.equal(JSON.parse(fs.readFileSync(f.configFile)).source.ref,nextRef);
 await f.start();const o=client(f.config.origin);await o.login(PASSWORD);const history=await(await o.post("/auth/chats/get",{id:f.chatId})).json();assert.equal(history.turns.length,1);assert.equal((await o.post("/source/read",{path:"primary/README.md",ref:old.ref})).status!==200,true);assert.equal((await o.post("/source/read",{path:"primary/README.md",ref:nextRef})).status,200);await f.close();
});
test("primary Git child crash recovery chooses exact old or new registry/index/config; no source scan",options,async t=>{
 const f=await makeFixture(t,"git"),run=(...args)=>git(f.source,...args),old=await bindPrimaryGit({configFile:f.configFile,...terminal()}),original=fs.readFileSync(f.configFile),journal=path.join(f.runtime,"folder-repin.json");
 fs.writeFileSync(path.join(f.source,"README.md"),"Orchid changed primary evidence.");run("add",".");run("commit","-qm","new");const next=run("rev-parse","HEAD");
 const script="const {repinPrimaryGit}=require("+JSON.stringify(path.join(__dirname,"../standalone/folder-repin.js"))+");repinPrimaryGit({configFile:process.argv[1],ask:async q=>q.match(/Type ([^:]+):/)[1],write:()=>{},onPhase:p=>{if(p===process.argv[2])process.exit(77)}}).catch(()=>process.exit(78));";
 const crash=phase=>{const child=spawnSync(process.execPath,["-e",script,f.configFile,phase],{encoding:"utf8"});assert.equal(child.status,77,child.stderr);assert(fs.existsSync(journal));};
 crash("registry-written");await assert.rejects(f.start(),e=>e.code==="LOCAL_FOLDER_REPIN_PENDING");const pending=JSON.parse(fs.readFileSync(journal));assert.equal(pending.version,2);assert.equal(pending.kind,"git");assert.match(pending.lease,/^[a-f0-9-]{36}$/);
 const lockFile=path.join(f.runtime,".workspace.lock"),lockBytes=fs.readFileSync(lockFile),movedRoot=f.source+"-moved";fs.renameSync(f.source,movedRoot);fs.mkdirSync(f.source);await assert.rejects(recoverFolderRepin({configFile:f.configFile,...terminal()}),/binding changed/);assert.deepEqual(fs.readFileSync(lockFile),lockBytes);assert(fs.existsSync(journal));fs.rmdirSync(f.source);fs.renameSync(movedRoot,f.source);
 // Dirty checkout proves recovery only uses persisted SQLite and config proof,
 // never rereads repository content or silently accepts the moving current ref.
 fs.writeFileSync(path.join(f.source,"README.md"),"Unapproved dirty content.");
 const restored=await recoverFolderRepin({configFile:f.configFile,...terminal()});assert.equal(restored.ref,old.ref);assert.deepEqual(fs.readFileSync(f.configFile),original);assert.equal((await listSources({configFile:f.configFile}))[0].id,old.id);assert(!fs.existsSync(journal));run("restore","README.md");
 crash("index-published");assert.equal(JSON.parse(fs.readFileSync(f.configFile)).source.ref,next);await assert.rejects(f.start(),e=>e.code==="LOCAL_FOLDER_REPIN_PENDING");
 const recovered=await recoverFolderRepin({configFile:f.configFile,...terminal()});assert.equal(recovered.ref,next);const latest=(await listSources({configFile:f.configFile}))[0];assert.equal(latest.id,old.id);assert.equal(latest.ref,next);assert.equal(latest.branch,old.branch);await f.start();await f.close();
});
