"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),os=require("node:os"),net=require("node:net"),{once}=require("node:events"),{DatabaseSync}=require("node:sqlite");
const {installLocalWorkspace}=require("../standalone/install"),{startLocalWorkspace}=require("../standalone"),{backupWorkspace,restoreWorkspace}=require("../standalone/workspace-backup");
const {repinLocalFolder}=require("../standalone/folder-repin");
const {addSource,indexSource,activateSource}=require("../standalone/source-registry");
const OWNER="synthetic workspace owner password",PASSWORD="synthetic enrolled member password",AP="/local/users/",MP="/local/member/",APPROVE={ask:async q=>q.includes("BACKUP:")?"BACKUP":"RESTORE",write:()=>{}};
async function port(){const s=net.createServer();s.listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(resolve=>s.close(resolve));return p;}
function client(origin){let cookie="",csrf="";async function post(route,body={},extra={}){return fetch(origin+route,{method:"POST",headers:{"Content-Type":"application/json",Origin:origin,Connection:"close",...(cookie?{Cookie:cookie}:{}),...(csrf?{"X-AI-Brain-CSRF":csrf}:{}),...extra},body:JSON.stringify(body)});}async function login(route,input){const r=await post(route,input);assert.equal(r.status,200);csrf=(await r.json()).csrf;cookie=r.headers.get("set-cookie").split(";")[0];return r;}return {post,login,get:route=>fetch(origin+route,{headers:{Cookie:cookie},redirect:"manual"}),get cookie(){return cookie;}};}
async function json(r,status=200){assert.equal(r.status,status);return r.json();}
test("actual member source permissions enforce distinct team, source, revision and restore",{skip:process.platform!=="linux",timeout:30000},async t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),"pb-memberships-")),source=path.join(base,"source"),runtime=path.join(base,"runtime"),backup=path.join(base,"backup"),restored=path.join(base,"restored");let ws;
 t.after(async()=>{try{await ws?.close();}finally{fs.rmSync(base,{recursive:true,force:true});}});
 fs.mkdirSync(source);fs.writeFileSync(path.join(source,"README.md"),"Orchid private fixture");
 const answers=[source,"orchid",runtime,String(await port()),"y","y"],installed=await installLocalWorkspace({sourceKind:"local-folder",ask:async()=>answers.shift(),write:()=>{},verifyAssets:()=>true});const start=async(config=JSON.parse(fs.readFileSync(installed.configFile)))=>ws=await startLocalWorkspace(config,{requireInstallerConfig:true,schedulerEnabled:false,workloadRequest:async()=>assert.fail("No model call")});
 await start();let owner=client(installed.config.origin),a=client(installed.config.origin),b=client(installed.config.origin);
 await owner.login("/auth/local/login",{accessKey:installed.accessKey});assert.equal((await owner.post("/auth/local/password/setup",{password:OWNER})).status,200);await owner.login("/auth/local/password/login",{password:OWNER});
 await ws.close();
 const terminal=answers=>({ask:async q=>answers.length?answers.shift():(/Type ((?:SCAN|REGISTER|INDEX|ACTIVATE) [^:]+|BACKUP|RESTORE):/.exec(q)?.[1]??""),write:()=>{}});
 for(const slug of ["cedar","maple"]){const folder=path.join(base,slug);fs.mkdirSync(folder);fs.writeFileSync(path.join(folder,"README.md"),slug+" fixture private evidence");await addSource({configFile:installed.configFile,...terminal(["local-folder",folder,slug,slug])});await indexSource({configFile:installed.configFile,slug,...terminal([])});await activateSource({configFile:installed.configFile,slug,...terminal([])});}
 await start();await owner.login("/auth/local/password/login",{password:OWNER});
 const team1=(await json(await owner.post("/local/teams/create",{label:"Architecture",description:""}))).team,team2=(await json(await owner.post("/local/teams/create",{label:"Backend",description:""}))).team;
 async function enroll(handle,c){const issued=await json(await owner.post(AP+"invite",{handle,label:handle,ttlMinutes:60})),member=(await json(await c.post(MP+"enroll",{invite:issued.invite,password:PASSWORD}))).member;await c.login(MP+"login",{handle,password:PASSWORD});return member;}
 const alice=await enroll("alice",a),bravo=await enroll("bravo",b);
 const assign=(team,member,version=0)=>({teamId:team.id,teamVersion:team.version,memberId:member.id,memberVersion:member.version,version});
 const membership=(await json(await owner.post(AP+"assign-team",assign(team1,alice)))).membership;await json(await owner.post(AP+"assign-team",assign(team2,bravo)));
 const sources=(await json(await owner.post(AP+"source-permissions"))).sources,c=sources.find(x=>x.slug==="cedar"),m=sources.find(x=>x.slug==="maple");
 const primary=sources.find(x=>x.sourceRole==="primary");assert(c&&m&&primary);assert.equal(primary.indexMode,"fts-only");assert.deepEqual((await json(await a.post(MP+"sources"))).sources,[]);
 const grant=(team,source,version=0)=>({teamId:team.id,teamVersion:team.version,sourceId:source.sourceId,ref:source.ref,version});
 const payload=(source,extra)=>({sourceId:source.sourceId,ref:source.ref,...extra});
 assert.equal((await a.post(AP+"grant-source",grant(team1,c))).status,401);
 assert.equal((await owner.post(AP+"grant-source",{...grant(team1,c),ref:"a".repeat(64)})).status,409);
 const permission=(await json(await owner.post(AP+"grant-source",grant(team1,c)))).permission;assert.equal(permission.state,"active");assert.equal((await owner.post(AP+"grant-source",grant(team1,c))).status,409);
 assert.deepEqual((await json(await a.post(MP+"sources"))).sources.map(x=>x.sourceId),[c.sourceId]);assert.deepEqual((await json(await b.post(MP+"sources"))).sources,[]);
 const read=await json(await a.post(MP+"search",payload(c,{question:"cedar"})));assert.equal(read.result.status,"retrieval-only");assert(read.result.citations.length);assert(read.result.citations.every(x=>x.path.startsWith("cedar/")&&x.ref===c.ref));
 assert.match((await json(await a.post(MP+"page",payload(c,{path:"cedar/README.md"})))).result.text,/cedar fixture/);
 for(const [who,route,body] of [[b,MP+"search",payload(c,{question:"cedar"})],[a,MP+"search",payload(m,{question:"maple"})],[a,MP+"page",payload(c,{path:"maple/README.md"})],[a,MP+"page",payload(c,{path:"cedar/../README.md"})],[a,MP+"search",{...payload(c,{question:"cedar"}),ref:m.ref}],[a,"/local/sources/search",payload(c,{question:"cedar"})],[a,"/auth/chats/list",{}]])assert.notEqual((await who.post(route,body)).status,200);
 assert.notEqual((await a.post(MP+"search",payload(c,{question:"cedar"}),{"X-AI-Brain-CSRF":"bad"})).status,200);
 await json(await owner.post(AP+"revoke-team",{teamId:team1.id,memberId:alice.id,version:membership.version}));assert.deepEqual((await json(await a.post(MP+"sources"))).sources,[]);
 await json(await owner.post(AP+"assign-team",assign(team1,alice,2)));
 const revoked=(await json(await owner.post(AP+"revoke-source",{teamId:team1.id,sourceId:c.sourceId,version:permission.version}))).permission;assert.equal(revoked.state,"revoked");assert.equal((await a.post(MP+"search",payload(c,{question:"cedar"}))).status,403);
 await json(await owner.post(AP+"grant-source",grant(team1,c,revoked.version)));
 await ws.close();await start();await owner.login("/auth/local/password/login",{password:OWNER});await a.login(MP+"login",{handle:"alice",password:PASSWORD});
 assert.equal((await a.post(MP+"search",payload(c,{question:"cedar"}))).status,200);
 assert.notEqual((await owner.post(MP+"sources")).status,200);
 const db=new DatabaseSync(path.join(runtime,"workspace.sqlite"));try{const original=db.prepare("SELECT source_proof FROM local_team_source_permissions WHERE team_id=? AND source_id=?").get(team1.id,c.sourceId).source_proof;db.prepare("UPDATE local_team_source_permissions SET source_proof=? WHERE team_id=? AND source_id=?").run("0".repeat(64),team1.id,c.sourceId);assert.equal((await a.post(MP+"search",payload(c,{question:"cedar"}))).status,403);db.prepare("UPDATE local_team_source_permissions SET source_proof=? WHERE team_id=? AND source_id=?").run(original,team1.id,c.sourceId);}finally{db.close();}
 await json(await owner.post("/local/teams/archive",{id:team1.id,version:team1.version}));assert.equal((await a.post(MP+"search",payload(c,{question:"cedar"}))).status,403);
 await json(await owner.post(AP+"grant-source",grant(team2,m)));
 const primaryGrant=(await json(await owner.post(AP+"grant-source",grant(team2,primary)))).permission;assert.equal(primaryGrant.state,"active");
 await b.login(MP+"login",{handle:"bravo",password:PASSWORD});assert.equal((await b.post(MP+"search",payload(primary,{question:"Orchid"}))).status,200);
 assert.equal((await a.post(MP+"search",payload(primary,{question:"Orchid"}))).status,403);
 assert.equal((await b.post(MP+"page",payload(primary,{path:"maple/README.md"}))).status,403);assert.match((await json(await b.post(MP+"page",payload(primary,{path:"orchid/README.md"})))).result.text,/Orchid/);
 await ws.close();fs.writeFileSync(path.join(source,"README.md"),"New Orchid fixture");
 const repin=await repinLocalFolder({configFile:installed.configFile,ask:async q=>q.includes("Type SCAN")?"SCAN":/Type (REPIN [a-f0-9]{64}):/.exec(q)?.[1]??"",write:()=>{}});assert.notEqual(repin.ref,primary.ref);
 await start();await owner.login("/auth/local/password/login",{password:OWNER});await b.login(MP+"login",{handle:"bravo",password:PASSWORD});
 const scope=await json(await owner.post(AP+"source-permissions")),nextPrimary=scope.sources.find(x=>x.sourceRole==="primary");assert.equal(nextPrimary.sourceId,primary.sourceId);assert.equal(nextPrimary.ref,repin.ref);
 assert(deepRevoked(scope.permissions,team2.id,primary.sourceId));assert.equal((await b.post(MP+"search",payload(nextPrimary,{question:"Orchid"}))).status,403);assert.equal((await b.post(MP+"search",payload(m,{question:"maple"}))).status,200);
 await json(await owner.post(AP+"grant-source",grant(team2,nextPrimary,primaryGrant.version+1)));assert.match((await json(await b.post(MP+"page",payload(nextPrimary,{path:"orchid/README.md"})))).result.text,/New Orchid/);
 function deepRevoked(rows,teamId,sourceId){return rows.some(r=>r.teamId===teamId&&r.sourceId===sourceId&&r.state==="revoked");}

 await ws.close();await backupWorkspace({configFile:installed.configFile,destination:backup,...APPROVE});const result=await restoreWorkspace({backup,destination:restored,port:await port(),...APPROVE}),config=JSON.parse(fs.readFileSync(result.configFile));await start(config);owner=client(config.origin);await owner.login("/auth/local/password/login",{password:OWNER});assert((await json(await owner.post(AP+"source-permissions"))).permissions.every(r=>r.state==="revoked"));
});
