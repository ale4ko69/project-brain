"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),os=require("node:os"),net=require("node:net"),{once}=require("node:events"),{DatabaseSync}=require("node:sqlite");
const {installLocalWorkspace}=require("../standalone/install"),{startLocalWorkspace}=require("../standalone"),{addSource,indexSource,activateSource}=require("../standalone/source-registry"),{backupWorkspace,restoreWorkspace}=require("../standalone/workspace-backup"),{parseManifest,compatible,range,version}=require("../standalone/group-dependencies");
const PASSWORD="synthetic package evidence owner password",PREFIX="/local/project-groups/",APPROVE={ask:async q=>q.includes("BACKUP:")?"BACKUP":"RESTORE",write:()=>{}};
async function port(){const s=net.createServer();s.listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(resolve=>s.close(resolve));return p;}
function client(origin){let cookie="",csrf="";async function post(route,body={}){return fetch(origin+route,{method:"POST",headers:{"Content-Type":"application/json",Origin:origin,Connection:"close",...(cookie?{Cookie:cookie}:{}),...(csrf?{"X-AI-Brain-CSRF":csrf}:{})},body:JSON.stringify(body)});}async function login(route,input){const r=await post(route,input);assert.equal(r.status,200);csrf=(await r.json()).csrf;cookie=r.headers.get("set-cookie").split(";")[0];}return{post,login};}
async function json(r,status=200){assert.equal(r.status,status);return r.json();}
const terminal=(answers=[])=>({ask:async q=>answers.length?answers.shift():(/Type ((?:SCAN|REGISTER|INDEX|ACTIVATE) [^:]+):/.exec(q)?.[1]??""),write:()=>{}});
test("actual approved npm root manifest evidence: shared package, cycle, ambiguity, mismatch and unindexed lock, no source index mutation",{skip:process.platform!=="linux",timeout:30000},async t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),"pb-dependencies-")),source=path.join(base,"app"),runtime=path.join(base,"runtime");let ws;
 t.after(async()=>{try{await ws?.close();}finally{fs.rmSync(base,{recursive:true,force:true});}});
 function folder(slug,manifest){const d=path.join(base,slug);fs.mkdirSync(d);fs.writeFileSync(path.join(d,"README.md"),"Orchid package fixture "+slug);if(manifest)fs.writeFileSync(path.join(d,"package.json"),JSON.stringify(manifest));return d;}
 folder("app",{name:"orchid-app",version:"1.0.0",dependencies:{"@orchid/shared":"^1.2.0","@orchid/duplicate":"1.0.0","@orchid/mismatch":"~1.0.0"},devDependencies:{"@orchid/shared":"file:../shared"},scripts:{postinstall:"DO NOT EXECUTE"}});
 // By source policy this lock is not indexed, must not be read or inferred.
 fs.writeFileSync(path.join(source,"package-lock.json"),JSON.stringify({packages:{"node_modules/@orchid/shared":{version:"1.9.9",resolved:"private-lock-value"}}}));
 const answers=[source,"app",runtime,String(await port()),"y","y"],installed=await installLocalWorkspace({sourceKind:"local-folder",ask:async()=>answers.shift(),write:()=>{},verifyAssets:()=>true}),start=async(config=installed.config)=>ws=await startLocalWorkspace(config,{requireInstallerConfig:true,schedulerEnabled:false,workloadRequest:async()=>assert.fail("No AI call"),vectorRequest:async()=>assert.fail("No vector call")});
 await start();let o=client(installed.config.origin);await o.login("/auth/local/login",{accessKey:installed.accessKey});assert.equal((await o.post("/auth/local/password/setup",{password:PASSWORD})).status,200);await o.login("/auth/local/password/login",{password:PASSWORD});await json(await o.post(PREFIX+"list"));await ws.close();
 const manifests={"shared-package":{name:"@orchid/shared",version:"1.3.1",dependencies:{"orchid-app":"1.0.0"}},"duplicate-a":{name:"@orchid/duplicate",version:"1.0.0"},"duplicate-b":{name:"@orchid/duplicate",version:"2.0.0"},"mismatch":{name:"@orchid/mismatch",version:"2.0.0"},"missing":null};
 for(const [slug,manifest] of Object.entries(manifests)){await addSource({configFile:installed.configFile,...terminal(["local-folder",folder(slug,manifest),slug,slug])});await indexSource({configFile:installed.configFile,slug,...terminal()});await activateSource({configFile:installed.configFile,slug,...terminal()});}
 await start();await o.login("/auth/local/password/login",{password:PASSWORD});const sources=(await json(await o.post(PREFIX+"list"))).sources,id=slug=>sources.find(x=>x.slug===slug).sourceId,ids=["app",...Object.keys(manifests)].map(id);
 const group=(await json(await o.post(PREFIX+"create",{label:"Six linked projects",mainSourceId:id("app"),sourceIds:ids}))).group;
 const second=(await json(await o.post(PREFIX+"create",{label:"Shared workspace",mainSourceId:id("shared-package"),sourceIds:[id("shared-package"),id("app")]}))).group;
 const db=new DatabaseSync(path.join(runtime,"workspace.sqlite"));try{
  const tables=["local_source_registry","local_knowledge_checkpoint","local_index_manifest","local_index_files","local_source_activation"];
  const before=Object.fromEntries(tables.map(n=>[n,db.prepare("SELECT * FROM "+n+" ORDER BY 1").all()]));
  for(const n of tables)for(const op of ["INSERT","UPDATE","DELETE"])db.exec("CREATE TRIGGER dependency_guard_"+n+"_"+op+" BEFORE "+op+" ON "+n+" BEGIN SELECT RAISE(ABORT,'unexpected index write'); END");
  // Remove approved synthetic package checkout from its original location
  // after startup. Evidence still comes from the approved stored snapshot.
  fs.renameSync(path.join(base,"shared-package"),path.join(base,"package-offline"));
  const query=(g=group)=>o.post(PREFIX+"search",{groupId:g.id,version:g.version,question:"Orchid"}),result=await json(await query()),deps=result.dependencies,coverage=result.coverage.dependencyEvidence;
  assert.equal(coverage.manifestScope,"root-package-json-only");assert.equal(coverage.lockEvidence,"not-indexed-by-policy");assert.equal(coverage.manifests.length,6);assert.equal(coverage.manifests.find(x=>x.slug==="missing").status,"not-indexed");
  const dep=(name,kind="dependencies")=>deps.find(d=>d.packageName===name&&d.declarationKind===kind);
  assert.equal(dep("@orchid/shared").status,"version-compatible");assert.equal(dep("@orchid/shared").targets[0].sourceId,id("shared-package"));assert.equal(dep("@orchid/duplicate").status,"ambiguous");assert.equal(dep("@orchid/duplicate").targets.length,2);assert.equal(dep("@orchid/mismatch").status,"version-mismatch");assert.equal(dep("@orchid/shared","devDependencies").status,"unsupported-range");assert.equal(dep("@orchid/shared","devDependencies").requestedRange,null);
  assert.equal(dep("orchid-app").status,"version-compatible");assert.equal(dep("orchid-app").from.sourceId,id("shared-package"));assert(deps.every(d=>d.runtimeCallVerified===false&&d.lockEvidence==="not-indexed-by-policy"&&d.from.path===d.from.slug+"/package.json"&&d.targets.every(t=>t.ref===sources.find(s=>s.sourceId===t.sourceId).ref)));
  assert(!JSON.stringify(result.dependencies).includes("private-lock-value"));assert(!JSON.stringify(result.dependencies).includes("DO NOT EXECUTE"));
  const cached=db.prepare("SELECT * FROM local_group_dependency_evidence WHERE group_id=?").get(group.id);assert.equal(cached.scope_digest,result.scope.scopeDigest);await json(await query());assert.deepEqual(db.prepare("SELECT * FROM local_group_dependency_evidence WHERE group_id=?").get(group.id),cached);
  const next=await json(await query(second));assert(next.dependencies.some(d=>d.packageName==="@orchid/shared"));assert(next.dependencies.every(d=>d.targets.every(t=>[id("app"),id("shared-package")].includes(t.sourceId))));assert.equal(db.prepare("SELECT count(*) n FROM local_group_dependency_evidence").get().n,2);
  assert.deepEqual(Object.fromEntries(tables.map(n=>[n,db.prepare("SELECT * FROM "+n+" ORDER BY 1").all()])),before);
  for(const n of tables)for(const op of ["INSERT","UPDATE","DELETE"])db.exec("DROP TRIGGER dependency_guard_"+n+"_"+op);
  fs.renameSync(path.join(base,"package-offline"),path.join(base,"shared-package"));
  db.prepare("UPDATE local_source_activation SET enabled=0,version=version+1 WHERE source_id=?").run(id("shared-package"));assert.equal((await query()).status,403);assert.equal((await query(second)).status,403);
 }finally{db.close();}
 await ws.close();const backup=path.join(base,"backup"),restored=path.join(base,"restored");await backupWorkspace({configFile:installed.configFile,destination:backup,...APPROVE});const copy=await restoreWorkspace({backup,destination:restored,port:await port(),...APPROVE});const copyDb=new DatabaseSync(path.join(restored,"workspace.sqlite"));try{assert.equal(copyDb.prepare("SELECT count(*) n FROM local_group_dependency_evidence").get().n,0);assert.equal(copyDb.prepare("SELECT count(*) n FROM local_project_groups").get().n,2);}finally{copyDb.close();}
});
test("conservative stable semver support and bounded manifest parser",()=>{
 for(const [r,v,expected] of [["^1.2.3","1.9.0",true],["^1.2.3","2.0.0",false],["^0.2.3","0.2.9",true],["^0.2.3","0.3.0",false],["^0.0.3","0.0.4",false],["~1.2.3","1.2.9",true],["~1.2.3","1.3.0",false],["1.2.3","1.2.3",true]])assert.equal(compatible(range(r),version(v)),expected);
 for(const r of ["workspace:*","latest",">=1.0.0","https://example.invalid","1.0.0-beta.1"])assert.equal(range(r),null);
 assert.equal(parseManifest("invalid"),null);assert.equal(parseManifest(JSON.stringify({dependencies:Object.fromEntries(Array.from({length:257},(_,i)=>["package-"+i,"1.0.0"]))})),null);
});
