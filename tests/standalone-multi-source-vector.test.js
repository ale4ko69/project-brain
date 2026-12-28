"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),os=require("node:os"),net=require("node:net"),http=require("node:http"),{once}=require("node:events"),{randomUUID}=require("node:crypto"),{DatabaseSync}=require("node:sqlite");
const {spawn,execFileSync}=require("node:child_process");
const {installLocalWorkspace}=require("../standalone/install"),{startLocalWorkspace}=require("../standalone"),{addSource,indexSource,activateSource,deactivateSource,listSources,repinCandidate,recoverCandidateRepin,verifyPrimaryVector,bindPrimaryGit}=require("../standalone/source-registry"),{createPrivateChroma}=require("../runtime/vector"),{BGE_MODEL,BGE_DIMENSIONS}=require("../runtime/semantic");
const {repinLocalFolder,repinPrimaryGit,recoverFolderRepin}=require("../standalone/folder-repin");
const {backupWorkspace,verifyPrimaryVectorBackup,verifyAllVectorBackup,restoreWorkspace,restorePrimaryVectorWorkspace}=require("../standalone/workspace-backup"),{createHash}=require("node:crypto");
const PASSWORD="synthetic multi-source vector password",PREFIX="/local/sources/",CHROMA="/api/v2/tenants/default_tenant/databases/default_database/collections",artifactDigest="a".repeat(64),options={skip:process.platform!=="linux"&&"Linux source registry required"};
async function listen(handler){const server=http.createServer(async(req,res)=>{try{let raw="";for await(const part of req)raw+=part;const reply=await handler(req,raw?JSON.parse(raw):null);res.writeHead(reply.status??200,{"Content-Type":"application/json"});res.end(JSON.stringify(reply.body??{}));}catch(e){server.failure=e;res.writeHead(500,{"Content-Type":"application/json"});res.end("{}");}});server.listen(0,"127.0.0.1");await once(server,"listening");return{server,url:"http://127.0.0.1:"+server.address().port+"/",close:()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();})};}
async function port(){const s=net.createServer();s.listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(resolve=>s.close(resolve));return p;}
function folder(base,name,text){const dir=path.join(base,name);fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,"README.md"),text);return dir;}
function terminal(answers=[],hook=()=>{}){return {ask:async q=>{if(answers.length)return answers.shift();const m=/Type ((?:SCAN|REGISTER|INDEX|ACTIVATE|DEACTIVATE|REPIN|RECOVER|VERIFY|BIND) [^:]+|SCAN):/.exec(q);hook(q);return m?.[1]??"";},write:()=>{}};}
function client(origin){let cookie="",csrf="";async function post(route,body={},headers={}){return fetch(origin+route,{method:"POST",headers:{"Content-Type":"application/json",Origin:origin,Connection:"close",...(cookie?{Cookie:cookie}:{}),...(csrf?{"X-AI-Brain-CSRF":csrf}:{}),...headers},body:JSON.stringify(body)});}async function login(value=PASSWORD,password=true){const r=await post(password?"/auth/local/password/login":"/auth/local/login",password?{password:value}:{accessKey:value});assert.equal(r.status,200);csrf=(await r.json()).csrf;cookie=r.headers.get("set-cookie").split(";")[0];}return {post,login,async setup(key){await login(key,false);assert.equal((await post("/auth/local/password/setup",{password:PASSWORD})).status,200);await login();}};}
async function body(res,status=200){assert.equal(res.status,status);return res.json();}
const payload=(row,other={})=>({sourceId:row.id,ref:row.ref,...other});
async function services(t){
 const collections=new Map(),writes=[],queries=[],gets=[],embeds=[],deletions=[];let wrongEmbedding=false,afterQuery=null,beforeEmbed=null;
 const unit=i=>Array.from({length:BGE_DIMENSIONS},(_,n)=>n===i?1:0);
 const embedding=await listen(async(req,body)=>{
  if(req.method==="GET"&&req.url==="/health")return {body:{ready:true,model:BGE_MODEL,dims:BGE_DIMENSIONS,artifactDigest}};
  assert.equal(req.method,"POST");assert.equal(req.url,"/embed");embeds.push(body.texts);if(beforeEmbed)await beforeEmbed(body.texts);return {body:{model:wrongEmbedding?"wrong-model":BGE_MODEL,dims:BGE_DIMENSIONS,artifactDigest,vectors:body.texts.map(x=>unit(/cedar/i.test(x)?0:1))}};
 });
 const chroma=await listen((req,body)=>{
  assert(req.url.startsWith(CHROMA));const parts=req.url.slice(CHROMA.length).split("/").filter(Boolean).map(decodeURIComponent);
  if(req.method==="POST"&&parts.length===0){assert(!collections.has(body.name));assert.equal(body.get_or_create,false);assert.equal(body.metadata.state,"building");const col={id:randomUUID(),name:body.name,metadata:body.metadata,dimension:null,rows:new Map()};collections.set(col.name,col);writes.push(["create",col.name]);return {body:publicCol(col)};}
  if(req.method==="GET"&&parts.length===1){const col=collections.get(parts[0]);return col?{body:publicCol(col)}:{status:404};}
  if(req.method==="DELETE"){deletions.push(parts[0]);throw Error("Unexpected deletion");}
  const col=[...collections.values()].find(c=>c.id===parts[0]);assert(col);
  if(req.method==="PUT"&&parts.length===1){assert.equal(col.rows.size,col.metadata.expectedCount);assert.equal(body.new_metadata.state,"complete");col.metadata=body.new_metadata;writes.push(["promote",col.name]);return {body:{}};}
  if(req.method==="GET"&&parts[1]==="count")return {body:col.rows.size};
  if(req.method==="POST"&&parts[1]==="upsert"){assert.equal(col.metadata.state,"building");for(let i=0;i<body.ids.length;i++){assert.equal(body.metadatas[i].ref,col.metadata.ref);assert(body.metadatas[i].path.startsWith(col.metadata.sourceSlug+"/"));col.rows.set(body.ids[i],{meta:body.metadatas[i],vector:body.embeddings[i].map(Math.fround)});}col.dimension=body.embeddings[0].length;writes.push(["upsert",col.name]);return {body:{}};}
  if(req.method==="POST"&&parts[1]==="get"){assert(body.ids.length<=16);assert.deepEqual(body.include,["embeddings","metadatas"]);gets.push(col.name);const rows=[...col.rows.entries()].filter(([id])=>body.ids.includes(id)).reverse();return {body:{ids:rows.map(x=>x[0]),metadatas:rows.map(x=>x[1].meta),embeddings:rows.map(x=>x[1].vector)}};}
  if(req.method==="POST"&&parts[1]==="query"){assert.equal(col.metadata.state,"complete");queries.push(col.metadata.sourceSlug);const rows=[...col.rows.values()].sort((a,b)=>b.vector.reduce((n,v,i)=>n+v*body.query_embeddings[0][i],0)-a.vector.reduce((n,v,i)=>n+v*body.query_embeddings[0][i],0)).slice(0,body.n_results);const foreign=col.metadata.sourceSlug==="primary"?"candidate":"primary";const result={body:{metadatas:[[{path:foreign+"/README.md",ref:col.metadata.ref,chunk:0},...rows.map(r=>r.meta)]]}};if(afterQuery)afterQuery(col);return result;}
  throw Error("Unexpected fixture Chroma operation");
 });
 function publicCol(c){return {id:c.id,name:c.name,metadata:c.metadata,dimension:c.dimension};}
 t.after(async()=>{await embedding.close();await chroma.close();});
 return {collections,writes,queries,gets,embeds,deletions,embedding,chroma,setWrongEmbedding:v=>wrongEmbedding=v,setAfterQuery:v=>afterQuery=v,setBeforeEmbed:v=>beforeEmbed=v};
}
async function fixture(t,mode="semantic-bge",sourceKind="local-folder",tracked=false){
 const servicesFixture=await services(t),base=fs.mkdtempSync(path.join(os.tmpdir(),"pb-multivector-")),source=folder(base,"one/docs","Orchid primary documentation.\n"),candidate=folder(base,"two/docs","Cedar candidate documentation.\n"),runtime=path.join(base,"runtime");let ws;
 t.after(async()=>{try{await ws?.close();}finally{fs.rmSync(base,{recursive:true,force:true});}});
 if(sourceKind==="git"){const git=(...args)=>execFileSync("git",args,{cwd:source,encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim();git("init","-q","-b","main");git("config","user.name","Fixture");git("config","user.email","fixture@example.invalid");git("add",".");git("commit","-qm","old");}
 const answers=[source,"primary",runtime,String(await port()),"y","y"],installed=await installLocalWorkspace({sourceKind,ask:async()=>answers.shift(),write:()=>{},verifyAssets:()=>true});
 const vector=mode==="semantic-bge"?{mode,url:servicesFixture.chroma.url,embeddingUrl:servicesFixture.embedding.url}:{mode,url:servicesFixture.chroma.url},config={...installed.config,vector};
 // Explicit local service provisioning before first workspace binding. Only
 // disposable synthetic loopback HTTP services are used in this suite.
 fs.writeFileSync(installed.configFile,JSON.stringify(config,null,2)+"\n");
 const start=async(next=config,runtimeOptions={})=>{ws=await startLocalWorkspace(next,{requireInstallerConfig:true,schedulerEnabled:false,...runtimeOptions});return ws;};
 await start();const o=client(config.origin);await o.setup(installed.accessKey);const chat=(await body(await o.post("/auth/chats/create"))).chat;await ws.close();
 let row;if(tracked){const git=(...args)=>execFileSync("git",args,{cwd:candidate,encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim();git("init","-q","-b","main");git("config","user.name","Fixture");git("config","user.email","fixture@example.invalid");fs.writeFileSync(path.join(candidate,"stable.md"),"Stable unchanged material.\n");git("add",".");git("commit","-qm","candidate");row=await addSource({configFile:installed.configFile,trackingPolicy:"tracked-branch",...terminal(["git",candidate,"candidate","docs","LOCAL","SCAN candidate","60"])});}else row=await addSource({configFile:installed.configFile,...terminal(["local-folder",candidate,"candidate","docs"])});
 return {...servicesFixture,base,source,candidate,runtime,config,configFile:installed.configFile,row,chatId:chat.id,start,close:async()=>ws.close()};
}
const index=(f,mode,extra={})=>indexSource({configFile:f.configFile,slug:f.row.slug,...terminal([mode]),...extra});
const activate=f=>activateSource({configFile:f.configFile,slug:f.row.slug,...terminal()});
const deactivate=f=>deactivateSource({configFile:f.configFile,slug:f.row.slug,...terminal()});
async function available(o){return (await body(await o.post(PREFIX+"available"))).sources;}
async function search(o,row,question="Cedar"){return o.post(PREFIX+"search",payload(row,{question}));}
function collection(f,slug){return [...f.collections.values()].find(c=>c.metadata.sourceSlug===slug);}
test("two-source semantic workspace: exact FTS-only candidate choice, explicit semantic mode publication, proof-bound selected search and isolated primary",options,async t=>{
 const f=await fixture(t);assert.equal(f.collections.size,1);const initialWrites=f.writes.length;
 const fts=await index(f,"fts-only");assert.equal(fts.indexMode,"fts-only");assert.equal(f.collections.size,1);assert.equal(f.writes.length,initialWrites);
 await activate(f);await f.start();let o=client(f.config.origin);await o.login();assert.equal((await available(o))[0].indexMode,"fts-only");const before=f.queries.length,result=await body(await search(o,fts));assert.equal(result.result.retrievalStatus.vector,"unavailable");assert(result.result.citations.every(c=>c.path.startsWith("candidate/")&&c.ref===fts.ref));assert.equal(f.queries.length,before);
 const primary=await body(await o.post("/search",{question:"Orchid",mode:"retrieval",chatId:f.chatId,requestId:randomUUID()}));assert.equal(primary.retrievalStatus.vector,"ready");assert(primary.citations.every(c=>c.path.startsWith("primary/")));await f.close();
 await assert.rejects(()=>index(f,"semantic-bge"),/Deactivate/);await deactivate(f);
 const semantic=await index(f,"semantic-bge");assert.equal(semantic.indexMode,"semantic-bge");assert.equal(semantic.indexStatus,"ready");assert.equal(f.collections.size,2);const primaryCollection=collection(f,"primary"),candidate=collection(f,"candidate");assert.notEqual(primaryCollection.name,candidate.name);assert.notEqual(primaryCollection.id,candidate.id);assert.equal(candidate.metadata.ref,semantic.ref);assert.equal(candidate.metadata.state,"complete");assert(candidate.rows.size>0);
 const db=new DatabaseSync(path.join(f.runtime,"workspace.sqlite"),{readOnly:true});try{const record=db.prepare("SELECT * FROM local_source_index_modes WHERE source_id=?").get(semantic.id),proof=JSON.parse(record.vector_proof_json);assert.equal(proof.slug,"candidate");assert.equal(proof.ref,semantic.ref);assert.equal(proof.snapshotDigest,candidate.metadata.snapshotDigest);assert.equal(proof.artifactDigest,artifactDigest);assert.equal(proof.count,candidate.rows.size);assert(!JSON.stringify(proof).includes(f.chroma.url));}finally{db.close();}
 const writes=f.writes.length,embeds=f.embeds.length;
 const corrupt=[...candidate.rows.values()][0],originalHash=corrupt.meta.chunkHash;corrupt.meta.chunkHash="d".repeat(64);await assert.rejects(()=>activate(f));assert.equal(f.writes.length,writes);corrupt.meta.chunkHash=originalHash;
 await activate(f);assert.equal(f.writes.length,writes);assert.equal(f.embeds.length,embeds);
 await f.start();o=client(f.config.origin);await o.login();assert.equal(f.writes.length,writes);assert.equal(f.embeds.length,embeds);assert.equal((await available(o))[0].indexMode,"semantic-bge");
 const hybrid=await body(await search(o,semantic));assert.equal(hybrid.result.retrievalStatus.vector,"ready");assert.equal(hybrid.result.vectorMode,"semantic-bge-small-en-v1.5");assert(hybrid.result.citations.some(c=>c.channels.includes("vector")));assert(hybrid.result.citations.every(c=>c.path.startsWith("candidate/")&&c.ref===semantic.ref));assert.equal(f.queries.at(-1),"candidate");
 const selectedChat=(await body(await o.post(PREFIX+"chats/create",payload(semantic)))).chat;
 const chatRequest=()=>payload(semantic,{chatId:selectedChat.id,requestId:randomUUID(),question:"Cedar",mode:"retrieval"});
 const chatResult=await body(await o.post(PREFIX+"chat",chatRequest()));assert.equal(chatResult.source.sourceId,semantic.id);assert.equal(chatResult.retrievalStatus.vector,"ready");assert(chatResult.citations.some(c=>c.channels.includes("vector")));assert(chatResult.citations.every(c=>c.path.startsWith("candidate/")&&c.ref===semantic.ref));
 const page=await body(await o.post(PREFIX+"page",payload(semantic,{path:"candidate/README.md"})));assert.match(page.result.text,/Cedar/);
 const digest=candidate.metadata.snapshotDigest;candidate.metadata.snapshotDigest="b".repeat(64);const queryCount=f.queries.length;assert.equal((await search(o,semantic)).status,503);assert.equal(f.queries.length,queryCount);assert.equal((await o.post(PREFIX+"chat",chatRequest())).status,503);assert.equal(f.queries.length,queryCount);assert.equal((await body(await o.post(PREFIX+"chats/get",payload(semantic,{id:selectedChat.id})))).turns.length,1);
 const p=await body(await o.post("/search",{question:"Orchid",mode:"retrieval",chatId:f.chatId,requestId:randomUUID()}));assert.equal(p.retrievalStatus.vector,"ready");assert(p.citations.every(c=>c.path.startsWith("primary/")));
 candidate.metadata.snapshotDigest=digest;f.setAfterQuery(col=>{if(col===candidate)col.metadata.snapshotDigest="c".repeat(64);});assert.equal((await search(o,semantic)).status,503);f.setAfterQuery(null);candidate.metadata.snapshotDigest=digest;
 assert.equal((await search(o,semantic)).status,200);await f.close();await deactivate(f);
 const downgraded=await index(f,"fts-only");assert.equal(downgraded.indexMode,"fts-only");assert.equal(f.collections.size,2);assert.deepEqual(f.deletions,[]);await activate(f);
 await f.start();o=client(f.config.origin);await o.login();const count=f.queries.length;assert.equal((await body(await search(o,downgraded))).result.retrievalStatus.vector,"unavailable");assert.equal(f.queries.length,count);await f.close();
 assert.equal(f.embedding.server.failure,undefined);assert.equal(f.chroma.server.failure,undefined);
});
test("interrupted vector mode publication is non-activatable until explicit exact proof retry; failed partial vector preserves FTS mode",options,async t=>{
 const f=await fixture(t);
 await assert.rejects(()=>index(f,"semantic-bge",{onPhase:name=>{if(name==="index-published")throw Error("fixture interrupted before proof");}}));
 let row=(await listSources({configFile:f.configFile})).find(x=>x.slug==="candidate");assert.equal(row.indexStatus,"ready");assert.equal(row.indexMode,"unverified");assert.equal(f.collections.size,2);await assert.rejects(()=>activate(f),/mode proof required/);
 const writes=f.writes.length,embeds=f.embeds.length;row=await index(f,"semantic-bge");assert.equal(row.indexMode,"semantic-bge");assert.equal(f.writes.length,writes);assert.equal(f.embeds.length,embeds);
 await activate(f);await f.start();const o=client(f.config.origin);await o.login();assert.equal((await search(o,row)).status,200);await f.close();
 // A second disposable workspace with the same two sources tests a failed
 // candidate vector build without destroying any complete collection.
 const g=await fixture(t);const fts=await index(g,"fts-only");g.setWrongEmbedding(true);await assert.rejects(()=>index(g,"semantic-bge"));g.setWrongEmbedding(false);
 const retained=(await listSources({configFile:g.configFile})).find(x=>x.slug==="candidate");assert.equal(retained.indexMode,fts.indexMode);assert.equal(retained.indexStatus,"ready");const partial=collection(g,"candidate");assert.equal(partial.metadata.state,"building");const before=g.writes.length;await assert.rejects(()=>index(g,"semantic-bge"));assert.equal(g.writes.length,before);assert.deepEqual(g.deletions,[]);
 await activate(g);await g.start();const local=client(g.config.origin);await local.login();assert.equal((await body(await search(local,retained))).result.retrievalStatus.vector,"unavailable");await g.close();
});
test("read-only lexical proof validates source-derived vector bytes and same-ref distinct slugs; missing/foreign/tampered proofs never create",options,async t=>{
 const f=await services(t),adapter=createPrivateChroma(f.chroma.url,{namespace:"pb-local-aaaaaaaaaaaaaaaa"}),ref="a".repeat(40),a=[{path:"one/README.md",content:"Same text"}],b=[{path:"two/README.md",content:"Same text"}];
 await assert.rejects(()=>adapter.verifySnapshot("one",ref,a));assert.equal(f.collections.size,0);
 await adapter.replace("one",ref,a);await adapter.replace("two",ref,b);const writes=f.writes.length,pa=await adapter.verifySnapshot("one",ref,a),pb=await adapter.verifySnapshot("two",ref,b);assert.notEqual(pa.collectionIdentityHash,pb.collectionIdentityHash);assert.notEqual(pa.snapshotDigest,pb.snapshotDigest);assert.equal(pa.ref,pb.ref);assert.equal(f.writes.length,writes);
 await assert.rejects(()=>adapter.verifyProof("one",ref,pb));await assert.rejects(()=>adapter.verifySnapshot("one",ref,[{...a[0],content:"different"}]));assert.equal(f.writes.length,writes);
 const result=await adapter.search("one","Same",ref,{proof:pa});assert.deepEqual(result,["one/README.md"]);
 const col=collection(f,"one"),row=[...col.rows.values()][0],original=row.vector;row.vector=Array(256).fill(0);row.vector[0]=1;await assert.rejects(()=>adapter.verifySnapshot("one",ref,a),/lexical vector integrity/);row.vector=original;
 const identity=col.id;col.id=randomUUID();await assert.rejects(()=>adapter.verifyProof("one",ref,pa));col.id=identity;assert.deepEqual(await adapter.verifyProof("one",ref,pa),pa);assert.deepEqual(f.deletions,[]);assert.equal(f.writes.length,writes);
});

test("configured lexical Chroma candidate serves proof-bound diagnostic vectors, never labeled semantic",options,async t=>{
 const f=await fixture(t,"lexical-chroma"),row=await index(f,"lexical-chroma");assert.equal(row.indexMode,"lexical-chroma");assert.equal(f.collections.size,2);assert.equal(f.embeds.length,0);
 await activate(f);await f.start();const o=client(f.config.origin);await o.login();assert.equal((await available(o))[0].indexMode,"lexical-chroma");const response=await body(await search(o,row));assert.equal(response.result.vectorMode,"lexical-hash (not semantic AI)");assert.equal(response.result.retrievalStatus.vector,"ready");assert(response.result.citations.some(c=>c.channels.includes("vector")));assert(response.result.citations.every(c=>c.path.startsWith("candidate/")&&c.ref===row.ref));assert.equal(f.queries.at(-1),"candidate");assert.equal(f.embeds.length,0);await f.close();
});

const repin=(f,extra={})=>repinCandidate({configFile:f.configFile,slug:f.row.slug,...terminal(),...extra});
function modeRecord(f,id){const db=new DatabaseSync(path.join(f.runtime,"workspace.sqlite"),{readOnly:true});try{return db.prepare("SELECT * FROM local_source_index_modes WHERE source_id=?").get(id);}finally{db.close();}}
test("same-mode semantic candidate refresh reuses verified prior chunks; tamper/failure retain previous exact proof and collection",options,async t=>{
 const f=await fixture(t),old=await index(f,"semantic-bge");await activate(f);await f.start();let o=client(f.config.origin);await o.login();const chat=(await body(await o.post(PREFIX+"chats/create",payload(old)))).chat;await body(await o.post(PREFIX+"chat",payload(old,{chatId:chat.id,requestId:randomUUID(),question:"Cedar",mode:"retrieval"})));await f.close();await deactivate(f);
 const oldCol=collection(f,"candidate"),oldProof=modeRecord(f,old.id),oldView=(await listSources({configFile:f.configFile})).find(x=>x.id===old.id);
 fs.writeFileSync(path.join(f.candidate,"new.md"),"New maple documentation.");
 const corrupt=oldCol.id;oldCol.id=randomUUID();const writes=f.writes.length;await assert.rejects(repin(f),/previous ready index/i);assert.equal(f.writes.length,writes);oldCol.id=corrupt;
 const beforeEmbeds=f.embeds.flat().length;
 // Real child process stops after committing the new vector proof journal, not
 // the SQLite publication. Parent keeps synthetic loopback services alive.
 const script="const {repinCandidate}=require("+JSON.stringify(path.join(__dirname,"../standalone/source-registry.js"))+");repinCandidate({configFile:process.argv[1],slug:'candidate',ask:async q=>q.match(/Type ([^:]+):/)[1],write:()=>{},onPhase:p=>{if(p==='vector-verified')process.exit(77)}}).catch(()=>process.exit(78));";
 const child=spawn(process.execPath,["-e",script,f.configFile],{stdio:"ignore"});assert.equal((await once(child,"exit"))[0],77);
 const oldWrites=f.writes.length,oldGets=f.gets.length;const recovered=await recoverCandidateRepin({configFile:f.configFile,...terminal()});assert.equal(recovered.ref,old.ref);assert.equal(f.writes.length,oldWrites);assert.equal(f.gets.length,oldGets);
 const newCol=[...f.collections.values()].find(x=>x.metadata.sourceSlug==="candidate"&&x.metadata.ref!==old.ref);assert(newCol);assert.equal(newCol.metadata.state,"complete");assert.equal(newCol.metadata.reusedCount,1);assert.equal(newCol.metadata.embeddedCount,1);assert.equal(f.embeds.flat().length-beforeEmbeds,1);assert.equal(oldCol.metadata.state,"complete");
 const newId=newCol.id;await assert.rejects(repin(f,{onPhase:p=>{if(p==="vector-verified")newCol.id=randomUUID();}}),/previous ready index/i);newCol.id=newId;
 await assert.rejects(repin(f,{onPhase:p=>{if(p==="registry-written")throw Error("synthetic rollback");}}),/previous ready index/i);
 assert.deepEqual(modeRecord(f,old.id),oldProof);assert.deepEqual((await listSources({configFile:f.configFile})).find(x=>x.id===old.id),oldView);
 const writesBefore=f.writes.length,embedsBefore=f.embeds.length,result=await repin(f);assert.equal(result.ref,newCol.metadata.ref);assert.equal(result.source.indexMode,"semantic-bge");assert.equal(result.source.id,old.id);assert.equal(result.source.selectedAccess,"deactivated");assert.equal(f.writes.length,writesBefore);assert.equal(f.embeds.length,embedsBefore);assert.deepEqual(f.deletions,[]);
 const newProof=modeRecord(f,old.id);assert.equal(newProof.source_ref,result.ref);assert.notEqual(newProof.source_proof,oldProof.source_proof);
 await activate(f);await f.start();o=client(f.config.origin);await o.login();assert.equal((await search(o,old)).status,403);const newView=await body(await search(o,result.source));assert.equal(newView.result.retrievalStatus.vector,"ready");assert(newView.result.citations.every(c=>c.ref===result.ref&&c.path.startsWith("candidate/")));const stored=(await body(await o.post(PREFIX+"chats/get",payload(result.source,{id:chat.id})))).turns;assert.equal(stored.length,1);assert.equal(stored[0].sourceRef,old.ref);await f.close();
 await deactivate(f);fs.writeFileSync(path.join(f.candidate,"new.md"),"Another changed maple chunk.");f.setWrongEmbedding(true);await assert.rejects(repin(f),/previous ready index/i);f.setWrongEmbedding(false);
 const retained=(await listSources({configFile:f.configFile})).find(x=>x.id===old.id);assert.equal(retained.ref,result.ref);assert.equal(retained.indexStatus,"ready");assert.deepEqual(modeRecord(f,old.id),newProof);
 const partial=[...f.collections.values()].find(x=>x.metadata.sourceSlug==="candidate"&&x.metadata.state==="building");assert(partial);const partialWrites=f.writes.length;await assert.rejects(repin(f),/previous ready index/i);assert.equal(f.writes.length,partialWrites);assert.deepEqual(f.deletions,[]);
});
test("FTS-only candidate refresh in configured semantic workspace does not contact vectors; lexical refresh keeps diagnostic proof",options,async t=>{
 const f=await fixture(t),old=await index(f,"fts-only"),count=f.collections.size;fs.writeFileSync(path.join(f.candidate,"README.md"),"Revised Cedar.");
 const r=await repin(f,{vectorRequest:async()=>assert.fail("FTS-only Chroma request"),embeddingRequest:async()=>assert.fail("FTS-only embedding request")});assert.equal(r.source.indexMode,"fts-only");assert.equal(r.source.id,old.id);assert.equal(f.collections.size,count);assert.equal(modeRecord(f,old.id).source_ref,r.ref);assert.equal(modeRecord(f,old.id).vector_proof_json,null);
 const g=await fixture(t,"lexical-chroma"),lex=await index(g,"lexical-chroma");fs.writeFileSync(path.join(g.candidate,"README.md"),"Revised Cedar lexical.");const updated=await repin(g);assert.equal(updated.source.indexMode,"lexical-chroma");assert.equal(updated.source.id,lex.id);assert.equal(g.collections.size,3);assert.equal(g.embeds.length,0);assert.deepEqual(g.deletions,[]);await activate(g);await g.start();const o=client(g.config.origin);await o.login();assert.equal((await body(await search(o,updated.source))).result.retrievalStatus.vector,"ready");await g.close();
});

test("explicit primary semantic proof adoption is read-only, guarded startup and primary searches refuse missing or changed proof",options,async t=>{
 const f=await fixture(t),primary=collection(f,"primary"),before=f.writes.length,embedded=f.embeds.length,verify=(answers=[])=>verifyPrimaryVector({configFile:f.configFile,...terminal(answers)});
 await assert.rejects(verify(["SCAN primary","NO"]),/cancelled/);assert.equal(f.writes.length,before);
 const corrupt=[...primary.rows.values()][0],oldChunkHash=corrupt.meta.chunkHash;corrupt.meta.chunkHash="c".repeat(64);await assert.rejects(verify());corrupt.meta.chunkHash=oldChunkHash;
 const initialId=primary.id;await assert.rejects(verifyPrimaryVector({configFile:f.configFile,...terminal([],q=>{if(q.includes("Type VERIFY"))primary.id=randomUUID();})}));primary.id=initialId;assert.equal(f.writes.length,before);
 const bound=await verify();assert.equal(bound.vectorProofStatus,"verified");assert.equal(bound.indexMode,"semantic-bge");assert.equal(bound.ref,f.config.source.ref);assert.equal(f.writes.length,before);assert.equal(f.embeds.length,embedded);const record=modeRecord(f,bound.id),oldId=primary.id;
 assert.deepEqual(await verify(),bound);assert.equal(f.writes.length,before);assert.deepEqual(modeRecord(f,bound.id),record);
 const candidate=await index(f,"fts-only");await activate(f);await f.start();let o=client(f.config.origin);await o.login();const view=await body(await o.post("/local/source-management/status"));assert.equal(view.sources.find(x=>x.id===bound.id).vectorProofStatus,"verified");
 const searchPrimary=()=>o.post("/search",{question:"Orchid",mode:"retrieval",chatId:f.chatId,requestId:randomUUID()});
 const result=await body(await searchPrimary());assert.equal(result.retrievalStatus.vector,"ready");assert(result.citations.every(c=>c.ref===bound.ref&&c.path.startsWith("primary/")));
 const selected=(await body(await o.post(PREFIX+"chats/create",payload(bound)))).chat,selectedSearch=()=>o.post(PREFIX+"chat",payload(bound,{chatId:selected.id,requestId:randomUUID(),question:"Orchid",mode:"retrieval"}));assert.equal((await body(await selectedSearch())).retrievalStatus.vector,"ready");
 primary.id=randomUUID();const beforeQueries=f.queries.length;assert.equal((await searchPrimary()).status,503);assert.equal((await selectedSearch()).status,503);assert.equal((await body(await o.post(PREFIX+"chats/get",payload(bound,{id:selected.id})))).turns.length,1);assert.equal(f.queries.length,beforeQueries);assert.equal((await body(await search(o,candidate))).result.retrievalStatus.vector,"unavailable");primary.id=oldId;
 assert.equal((await searchPrimary()).status,200);await f.close();
 f.collections.delete(primary.name);const beforeStart=f.writes.length;await assert.rejects(f.start());assert.equal(f.writes.length,beforeStart);f.collections.set(primary.name,primary);
 primary.id=randomUUID();await assert.rejects(f.start());assert.equal(f.writes.length,beforeStart);primary.id=oldId;
 const db=new DatabaseSync(path.join(f.runtime,"workspace.sqlite"));try{db.prepare("DELETE FROM local_source_index_modes WHERE source_id=?").run(bound.id);}finally{db.close();}
 await assert.rejects(f.start(),/proof binding/);assert.equal(f.writes.length,beforeStart);
 const restore=new DatabaseSync(path.join(f.runtime,"workspace.sqlite"));try{restore.prepare("INSERT INTO local_source_index_modes(source_id,source_slug,source_ref,source_proof,config_proof,mode,vector_proof_json,updated_at) VALUES(?,?,?,?,?,?,?,?)").run(record.source_id,record.source_slug,record.source_ref,record.source_proof,record.config_proof,record.mode,record.vector_proof_json,record.updated_at);}finally{restore.close();}
 const oldConfig=fs.readFileSync(f.configFile),oldSource=fs.readFileSync(path.join(f.source,"README.md"));fs.writeFileSync(path.join(f.source,"README.md"),"Orchid unapproved new revision.\n");
 const advanced=await require("../shared/approved-folder-source").loadApprovedFolderSource(f.config.source),changed={...f.config,source:{...f.config.source,ref:advanced.ref}};fs.writeFileSync(f.configFile,JSON.stringify(changed,null,2)+"\n");
 await assert.rejects(startLocalWorkspace(changed,{requireInstallerConfig:true,schedulerEnabled:false}),/Bound primary vector source identity or revision changed/);assert.equal(f.writes.length,beforeStart);fs.writeFileSync(f.configFile,oldConfig);fs.writeFileSync(path.join(f.source,"README.md"),oldSource);
 await f.start();o=client(f.config.origin);await o.login();assert.equal((await searchPrimary()).status,200);await f.close();assert.deepEqual(f.deletions,[]);
});
test("explicit primary lexical proof retains diagnostic mode and never recreates unverified collection",options,async t=>{
 const f=await fixture(t,"lexical-chroma"),primary=collection(f,"primary"),old=f.writes.length;
 const bound=await verifyPrimaryVector({configFile:f.configFile,...terminal()});assert.equal(bound.indexMode,"lexical-chroma");assert.equal(bound.vectorProofStatus,"verified");assert.equal(f.writes.length,old);assert.equal(f.embeds.length,0);
 const row=[...primary.rows.values()][0],original=row.vector;row.vector=Array(256).fill(0);row.vector[0]=1;await assert.rejects(f.start(),/lexical vector integrity/);assert.equal(f.writes.length,old);row.vector=original;
 await f.start();const o=client(f.config.origin);await o.login();const result=await body(await o.post("/search",{question:"Orchid",mode:"retrieval",chatId:f.chatId,requestId:randomUUID()}));assert.equal(result.vectorMode,"lexical-hash (not semantic AI)");assert.equal(result.retrievalStatus.vector,"ready");await f.close();assert.deepEqual(f.deletions,[]);
});

test("candidate vector machine grants use exact semantic or lexical proof, deny tamper and no fallback",options,async t=>{
 for(const mode of ["semantic-bge","lexical-chroma"]){
  const f=await fixture(t,mode),row=await index(f,mode);await activate(f);await f.start();const o=client(f.config.origin);await o.login();
  const grantPath="/auth/local/api-grants/",status=(await body(await o.post(grantPath+"status"))).result;assert.equal(status.candidateSources[0].indexMode,mode);
  const {credential,grant}=(await body(await o.post(grantPath+"issue",{clientKind:"sdk-cli",extensionOrigin:null,ttlMinutes:60,...payload(row)}))).result;assert.equal(grant.indexMode,mode);
  const call=(op,input)=>fetch(f.config.origin+"/api/knowledge/v1/"+op,{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+credential},body:JSON.stringify(input)}),q={source:row.slug,query:"Cedar"};
  const response=(await body(await call("search",q))).result;assert.equal(response.revision,row.ref);assert(response.matches.some(c=>c.channels.includes("vector")));assert(response.matches.every(c=>c.path.startsWith(row.slug+"/")));assert.equal(f.queries.at(-1),row.slug);
  const page={source:row.slug,path:row.slug+"/README.md",revision:row.ref};assert.match((await body(await call("page",page))).result.text,/Cedar/);
  assert.notEqual((await call("search",{source:"primary",query:"Orchid"})).status,200);
  const col=collection(f,row.slug),digest=col.metadata.snapshotDigest,count=f.queries.length;col.metadata.snapshotDigest="b".repeat(64);assert.notEqual((await call("search",q)).status,200);assert.notEqual((await call("page",page)).status,200);assert.equal(f.queries.length,count);col.metadata.snapshotDigest=digest;
  f.setAfterQuery(c=>{if(c===col)c.metadata.snapshotDigest="c".repeat(64);});assert.notEqual((await call("search",q)).status,200);f.setAfterQuery(null);col.metadata.snapshotDigest=digest;
  f.setAfterQuery(c=>{if(c===col){const db=new DatabaseSync(path.join(f.runtime,"workspace.sqlite"));try{db.prepare("UPDATE local_source_activation SET enabled=0,version=version+1 WHERE source_id=?").run(row.id);}finally{db.close();}}});assert.notEqual((await call("search",q)).status,200);f.setAfterQuery(null);assert.notEqual((await call("page",page)).status,200);await f.close();
 }
});

function childPrimaryRepin(f,kind,phase){
 const script="const {repinLocalFolder,repinPrimaryGit}=require("+JSON.stringify(path.join(__dirname,"../standalone/folder-repin.js"))+");(process.argv[2]==='git'?repinPrimaryGit:repinLocalFolder)({configFile:process.argv[1],ask:async q=>q.match(/Type ([^:]+):/)[1],write:()=>{},onPhase:p=>{if(p===process.argv[3])process.exit(77)}}).catch(()=>process.exit(78));";
 const child=spawn(process.execPath,["-e",script,f.configFile,kind,phase],{stdio:"ignore"});return once(child,"exit").then(([code])=>assert.equal(code,77));
}
test("primary semantic folder repin preserves old proof, reuses chunks and recovers vector-stage crash",options,async t=>{
 const f=await fixture(t),repin=(extra={})=>repinLocalFolder({configFile:f.configFile,...terminal(),...extra}),oldConfig=fs.readFileSync(f.configFile),oldCol=collection(f,"primary");
 await assert.rejects(repin(),/verify and bind/);const old=await verifyPrimaryVector({configFile:f.configFile,...terminal()}),oldMode=modeRecord(f,old.id);
 fs.writeFileSync(path.join(f.source,"added.md"),"New primary maple chunk.");const oldEmbeds=f.embeds.flat().length,oldWrites=f.writes.length;
 const oldId=oldCol.id;oldCol.id=randomUUID();await assert.rejects(repin(),e=>e.code==="LOCAL_FOLDER_REPIN_FAILED");oldCol.id=oldId;assert.equal(f.writes.length,oldWrites);assert.deepEqual(fs.readFileSync(f.configFile),oldConfig);
 await childPrimaryRepin(f,"local-folder","vector-verified");const journal=JSON.parse(fs.readFileSync(path.join(f.runtime,"folder-repin.json")));assert.equal(journal.version,3);assert.equal(journal.newVectorProof.ref,journal.newRef);assert.match(journal.lease,/^[a-f0-9-]{36}$/);
 const newCol=[...f.collections.values()].find(c=>c.metadata.sourceSlug==="primary"&&c.metadata.ref!==old.ref);assert.equal(newCol.metadata.reusedCount,1);assert.equal(newCol.metadata.embeddedCount,1);assert.equal(f.embeds.flat().length-oldEmbeds,1);
 const beforeRecovery=[f.writes.length,f.gets.length,f.embeds.length];assert.equal((await recoverFolderRepin({configFile:f.configFile,...terminal()})).ref,old.ref);assert.deepEqual([f.writes.length,f.gets.length,f.embeds.length],beforeRecovery);assert.deepEqual(fs.readFileSync(f.configFile),oldConfig);assert.deepEqual(modeRecord(f,old.id),oldMode);
 const id=newCol.id;await assert.rejects(repin({onPhase:p=>{if(p==="vector-verified")newCol.id=randomUUID();}}),e=>e.code==="LOCAL_FOLDER_REPIN_FAILED");newCol.id=id;
 await assert.rejects(repin({onPhase:p=>{if(p==="registry-written")throw Error("synthetic rollback");}}),e=>e.code==="LOCAL_FOLDER_REPIN_FAILED");assert.deepEqual(modeRecord(f,old.id),oldMode);assert.deepEqual(fs.readFileSync(f.configFile),oldConfig);
 const writes=f.writes.length,embeds=f.embeds.length,result=await repin();assert.equal(result.ref,newCol.metadata.ref);assert.equal(f.writes.length,writes);assert.equal(f.embeds.length,embeds);assert.deepEqual(f.deletions,[]);assert.equal(oldCol.metadata.state,"complete");
 const config=JSON.parse(fs.readFileSync(f.configFile));assert.equal(modeRecord(f,old.id).source_ref,result.ref);await f.start(config);const o=client(f.config.origin);await o.login();assert.notEqual((await o.post("/source/read",{path:"primary/README.md",ref:old.ref})).status,200);const fresh=await body(await o.post("/search",{question:"Orchid",mode:"retrieval",chatId:f.chatId,requestId:randomUUID()}));assert.equal(fresh.retrievalStatus.vector,"ready");assert(fresh.citations.every(c=>c.ref===result.ref));await f.close();
});
test("primary lexical Git repin stays on bound branch and recovers exact committed new proof",options,async t=>{
 const f=await fixture(t,"lexical-chroma","git"),git=(...args)=>execFileSync("git",args,{cwd:f.source,encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim();await bindPrimaryGit({configFile:f.configFile,...terminal()});const old=await verifyPrimaryVector({configFile:f.configFile,...terminal()}),oldCol=collection(f,"primary");
 fs.writeFileSync(path.join(f.source,"README.md"),"Revised Orchid lexical.");git("add",".");git("commit","-qm","new");const next=git("rev-parse","HEAD");git("checkout","-qb","other");
 await assert.rejects(repinPrimaryGit({configFile:f.configFile,...terminal()}),/branch changed/);git("checkout","-q","main");await childPrimaryRepin(f,"git","index-published");const journal=JSON.parse(fs.readFileSync(path.join(f.runtime,"folder-repin.json")));assert.equal(journal.version,3);assert.equal(journal.newVectorProof.ref,next);assert.equal(modeRecord(f,old.id).source_ref,next);
 const before=[f.writes.length,f.gets.length,f.embeds.length];assert.equal((await recoverFolderRepin({configFile:f.configFile,...terminal()})).ref,next);assert.deepEqual([f.writes.length,f.gets.length,f.embeds.length],before);assert.equal(f.embeds.length,0);assert.deepEqual(f.deletions,[]);assert.equal(oldCol.metadata.state,"complete");
 await f.start(JSON.parse(fs.readFileSync(f.configFile)));const o=client(f.config.origin);await o.login();const result=await body(await o.post("/search",{question:"Orchid",mode:"retrieval",chatId:f.chatId,requestId:randomUUID()}));assert.equal(result.retrievalStatus.vector,"ready");assert(result.citations.every(c=>c.ref===next));await f.close();
});

test("primary vector v2 backup exports only verified current rows, checksum-bound private bundle, no writes and refuses unsupported candidates",options,async t=>{
 const f=await fixture(t),target=path.join(f.base,"vector-backup"),options={configFile:f.configFile,destination:target,vectorExport:true,ask:async()=>"BACKUP VECTOR",write:()=>{}};
 await assert.rejects(backupWorkspace(options));assert(!fs.existsSync(target));const primary=await verifyPrimaryVector({configFile:f.configFile,...terminal()});const candidate=await index(f,"fts-only");await activate(f);
 const writes=f.writes.length,embeds=f.embeds.length,result=await backupWorkspace(options);assert.equal(result.vectorExport,true);assert.equal(f.writes.length,writes);assert.equal(f.embeds.length,embeds);assert.deepEqual(f.deletions,[]);
 const file=path.join(target,"primary-vectors.json"),manifestFile=path.join(target,"backup-manifest.json"),original=fs.readFileSync(file),manifest=fs.readFileSync(manifestFile),bundle=JSON.parse(original);assert.equal(bundle.binding.sourceId,primary.id);assert.equal(bundle.binding.ref,primary.ref);assert.equal(bundle.rows.length,collection(f,"primary").rows.size);assert(bundle.rows.every(r=>r.path.startsWith("primary/")&&r.vector.length===BGE_DIMENSIONS));assert(!original.includes(f.base));assert(!original.includes(f.chroma.url));assert(!original.includes("Orchid primary documentation"));assert.equal(fs.statSync(file).mode&0o077,0);
 const verified=verifyPrimaryVectorBackup(target);assert.equal(verified.vectorCount,bundle.rows.length);assert.equal(verified.restoreSupported,true);
 const changed=Buffer.from(JSON.stringify({...bundle,rows:bundle.rows.map((r,i)=>i===0?{...r,vectorDigest:"a".repeat(64)}:r)})+"\n");fs.writeFileSync(file,changed);assert.throws(()=>verifyPrimaryVectorBackup(target));
 const edited=JSON.parse(manifest),entry=edited.files.find(x=>x.name==="primary-vectors.json");entry.sha256=createHash("sha256").update(changed).digest("hex");entry.size=changed.length;fs.writeFileSync(manifestFile,JSON.stringify(edited));assert.throws(()=>verifyPrimaryVectorBackup(target),/row integrity/);
 fs.writeFileSync(file,original);fs.writeFileSync(manifestFile,manifest);assert.equal(verifyPrimaryVectorBackup(target).status,"verified");await assert.rejects(restoreWorkspace({backup:target,destination:path.join(f.base,"restore"),port:await port(),ask:async()=>"RESTORE",write:()=>{}}));assert(!fs.existsSync(path.join(f.base,"restore")));
 await deactivate(f);await index(f,"semantic-bge");await assert.rejects(backupWorkspace({...options,destination:path.join(f.base,"unsupported")}));assert(!fs.existsSync(path.join(f.base,"unsupported")));
});

test("primary vector restore imports exact numeric rows into a fresh namespace, revokes copied candidate authority and preserves original on failure",options,async t=>{
 const f=await fixture(t),old=await verifyPrimaryVector({configFile:f.configFile,...terminal()}),oldCol=collection(f,"primary"),candidate=await index(f,"fts-only");await activate(f);
 await f.start();const o=client(f.config.origin);await o.login();const saved=await body(await o.post("/search",{question:"Orchid",mode:"retrieval",chatId:f.chatId,requestId:randomUUID()}));assert.equal(saved.retrievalStatus.vector,"ready");await f.close();
 const backup=path.join(f.base,"backup"),target=path.join(f.base,"restore"),failed=path.join(f.base,"failed-restore"),canceled=path.join(f.base,"cancelled-restore");
 await backupWorkspace({configFile:f.configFile,destination:backup,vectorExport:true,ask:async()=>"BACKUP VECTOR",write:()=>{}});
 const oldRecord=modeRecord(f,old.id),originalConfig=fs.readFileSync(f.configFile),oldRows=JSON.stringify([...oldCol.rows]),oldId=oldCol.id,oldNamespace=oldCol.metadata.namespace,embeds=f.embeds.length,restore=(destination,extra={})=>restorePrimaryVectorWorkspace({backup,destination,port:extra.port,ask:async()=>"RESTORE VECTOR",write:()=>{},...extra});
 await assert.rejects(restore(canceled,{port:await port(),ask:async()=>"NO"}));assert(!fs.existsSync(canceled));
 await assert.rejects(restore(failed,{port:await port(),vectorRequest:async(url,init)=>String(url).endsWith("/upsert")?new Response("{}",{status:500}):fetch(url,init)}));assert(fs.existsSync(path.join(failed,".workspace.lock")));assert.deepEqual(fs.readFileSync(f.configFile),originalConfig);assert.equal(JSON.stringify([...oldCol.rows]),oldRows);assert.deepEqual(modeRecord(f,old.id),oldRecord);assert.equal(f.embeds.length,embeds);
 const result=await restore(target,{port:await port()});assert.equal(result.status,"restored");assert.equal(f.embeds.length,embeds);assert(!fs.existsSync(path.join(target,".workspace.lock")));assert.deepEqual(f.deletions,[]);
 const config=JSON.parse(fs.readFileSync(result.configFile)),workspace=JSON.parse(fs.readFileSync(path.join(target,"workspace.json"))),newCol=[...f.collections.values()].find(c=>c.metadata.namespace===workspace.namespace&&c.metadata.sourceSlug==="primary");
 assert(newCol);assert.notEqual(workspace.namespace,oldNamespace);assert.notEqual(newCol.id,oldId);assert.equal(newCol.metadata.snapshotDigest,oldCol.metadata.snapshotDigest);assert.equal(newCol.metadata.embeddedCount,0);assert.deepEqual([...newCol.rows].sort(),[...oldCol.rows].sort());assert.equal(JSON.stringify([...oldCol.rows]),oldRows);assert.deepEqual(modeRecord(f,old.id),oldRecord);assert.deepEqual(fs.readFileSync(f.configFile),originalConfig);
 const restoredRecord=modeRecord({...f,runtime:target},old.id);assert.equal(restoredRecord.source_ref,old.ref);assert.equal(restoredRecord.source_proof,oldRecord.source_proof);assert.notEqual(restoredRecord.config_proof,oldRecord.config_proof);
 const restoredRows=await listSources({configFile:result.configFile});assert.equal(restoredRows.find(x=>x.id===candidate.id).selectedAccess,"deactivated");
 await f.start(config);const c=client(config.origin);await c.login();const history=await body(await c.post("/auth/chats/get",{id:f.chatId}));assert.equal(history.turns.length,1);assert.deepEqual((await body(await c.post(PREFIX+"available"))).sources,[]);
 const fresh=await body(await c.post("/search",{question:"Orchid",mode:"retrieval",chatId:f.chatId,requestId:randomUUID()}));assert.equal(fresh.retrievalStatus.vector,"ready");assert(fresh.citations.every(x=>x.ref===old.ref));await f.close();
});

test("all-current-vector v3 backup and fresh restore preserve exact multi-source collections and FTS scopes",options,async t=>{
 const f=await fixture(t),primary=await verifyPrimaryVector({configFile:f.configFile,...terminal()}),candidate=await index(f,"semantic-bge");await activate(f);
 const thirdDir=folder(f.base,"three/docs","Maple FTS candidate.");const third=await addSource({configFile:f.configFile,...terminal(["local-folder",thirdDir,"third","Third"])});await indexSource({configFile:f.configFile,slug:third.slug,...terminal(["fts-only"])});await activateSource({configFile:f.configFile,slug:third.slug,...terminal()});
 const backup=path.join(f.base,"all-backup"),options={configFile:f.configFile,destination:backup,vectorExport:"all",ask:async()=>"BACKUP VECTOR",write:()=>{}},writes=f.writes.length,embeds=f.embeds.length;
 await backupWorkspace(options);assert.equal(f.writes.length,writes);assert.equal(f.embeds.length,embeds);const verified=verifyAllVectorBackup(backup);assert.equal(verified.vectorSources,2);assert.throws(()=>verifyPrimaryVectorBackup(backup));
 const file=path.join(backup,"vectors.json"),manifestFile=path.join(backup,"backup-manifest.json"),original=fs.readFileSync(file),originalManifest=fs.readFileSync(manifestFile),bundle=JSON.parse(original);assert.deepEqual(bundle.sources.map(x=>x.binding.sourceId),[primary.id,candidate.id]);assert(!original.includes(f.base));assert(!original.includes(f.chroma.url));assert(bundle.sources.every(x=>x.rows.every(r=>r.path.startsWith(x.binding.slug+"/"))));
 const omitted=Buffer.from(JSON.stringify({...bundle,sources:bundle.sources.slice(0,1)})+"\n"),manifest=JSON.parse(originalManifest),entry=manifest.files.find(x=>x.name==="vectors.json");entry.sha256=createHash("sha256").update(omitted).digest("hex");entry.size=omitted.length;fs.writeFileSync(file,omitted);fs.writeFileSync(manifestFile,JSON.stringify(manifest));assert.throws(()=>verifyAllVectorBackup(backup),/complete vector source list/);fs.writeFileSync(file,original);fs.writeFileSync(manifestFile,originalManifest);
 const originalCollections=[...f.collections.values()].map(c=>({id:c.id,rows:JSON.stringify([...c.rows]),meta:JSON.stringify(c.metadata)}));const target=path.join(f.base,"all-restored"),failed=path.join(f.base,"all-partial"),restore=(destination,extra={})=>restorePrimaryVectorWorkspace({backup,destination,allVectors:true,ask:async()=>"RESTORE VECTOR",write:()=>{},...extra});
 // Candidate filesystem is not used for backed-up vector restoration.
 const relocated=f.candidate+"-offline";fs.renameSync(f.candidate,relocated);
 await assert.rejects(restore(failed,{port:await port(),vectorRequest:async(url,init)=>String(url).endsWith("/upsert")&&String(init.body).includes('"path":"candidate/')?new Response("{}",{status:500}):fetch(url,init)}));assert(fs.existsSync(path.join(failed,".workspace.lock")));assert.equal(f.embeds.length,embeds);
 const result=await restore(target,{port:await port()});assert.equal(result.vectorSources,2);assert.equal(f.embeds.length,embeds);assert.deepEqual(f.deletions,[]);for(const old of originalCollections){const c=[...f.collections.values()].find(x=>x.id===old.id);assert.equal(JSON.stringify([...c.rows]),old.rows);assert.equal(JSON.stringify(c.metadata),old.meta);}
 const config=JSON.parse(fs.readFileSync(result.configFile)),workspace=JSON.parse(fs.readFileSync(path.join(target,"workspace.json"))),newCols=[...f.collections.values()].filter(c=>c.metadata.namespace===workspace.namespace);assert.deepEqual(newCols.map(c=>c.metadata.sourceSlug).sort(),["candidate","primary"]);assert(newCols.every(c=>c.metadata.embeddedCount===0));
 const rows=await listSources({configFile:result.configFile});assert.equal(rows.find(r=>r.id===candidate.id).selectedAccess,"deactivated");assert.equal(rows.find(r=>r.id===third.id).selectedAccess,"deactivated");assert.equal(rows.find(r=>r.id===third.id).indexMode,"fts-only");
 fs.renameSync(relocated,f.candidate);await activateSource({configFile:result.configFile,slug:candidate.slug,...terminal()});await f.start(config);const o=client(config.origin);await o.login();const answer=await body(await search(o,candidate));assert.equal(answer.result.retrievalStatus.vector,"ready");assert(answer.result.citations.every(c=>c.path.startsWith("candidate/")&&c.ref===candidate.ref));await f.close();
});

test("candidate vector member permissions use exact semantic or lexical proof and recheck membership after retrieval",options,async t=>{
 for(const mode of ["semantic-bge","lexical-chroma"]){
  const f=await fixture(t,mode),row=await index(f,mode);await activate(f);await f.start();
  const o=client(f.config.origin);await o.login();
  const ADMIN="/local/users/",MEMBER="/local/member/",team=(await body(await o.post("/local/teams/create",{label:"Read team",description:""}))).team;
  const invite=await body(await o.post(ADMIN+"invite",{handle:"fixture",label:"Fixture member",ttlMinutes:60}));
  const memberPassword="synthetic isolated member password";let cookie="",csrf="";
  const post=(route,input={},extra={})=>fetch(f.config.origin+route,{method:"POST",headers:{"Content-Type":"application/json",Origin:f.config.origin,Connection:"close",...(cookie?{Cookie:cookie}:{}),...(csrf?{"X-AI-Brain-CSRF":csrf}:{}),...extra},body:JSON.stringify(input)});
  const member=(await body(await post(MEMBER+"enroll",{invite:invite.invite,password:memberPassword}))).member,login=await post(MEMBER+"login",{handle:"fixture",password:memberPassword});assert.equal(login.status,200);cookie=login.headers.get("set-cookie").split(";")[0];csrf=(await login.json()).csrf;
  const membership=(await body(await o.post(ADMIN+"assign-team",{teamId:team.id,teamVersion:team.version,memberId:member.id,memberVersion:member.version,version:0}))).membership;
  const listed=await body(await o.post(ADMIN+"source-permissions"));assert.equal(listed.sources[0].indexMode,mode);
  const scope={teamId:team.id,teamVersion:team.version,...payload(row),version:0};
  assert.deepEqual((await body(await post(MEMBER+"sources"))).sources,[]);assert.notEqual((await post(ADMIN+"grant-source",scope)).status,200);
  const grant=(await body(await o.post(ADMIN+"grant-source",scope))).permission;assert.equal(grant.indexMode,mode);
  const available=(await body(await post(MEMBER+"sources"))).sources;assert.deepEqual(available.map(s=>[s.sourceId,s.ref,s.indexMode]),[[row.id,row.ref,mode]]);assert(!JSON.stringify(available).includes("vectorProof"));
  const search=()=>post(MEMBER+"search",payload(row,{question:"Cedar"})),read=()=>post(MEMBER+"page",payload(row,{path:"candidate/README.md"})),r=await body(await search());
  assert.equal(r.result.retrievalStatus.vector,"ready");assert.equal(r.result.vectorMode,mode==="semantic-bge"?"semantic-bge-small-en-v1.5":"lexical-hash (not semantic AI)");assert(r.result.citations.some(c=>c.channels.includes("vector")));assert(r.result.citations.every(c=>c.path.startsWith("candidate/")&&c.ref===row.ref));assert.match((await body(await read())).result.text,/Cedar/);
  assert.notEqual((await post(MEMBER+"page",payload(row,{path:"primary/README.md"}))).status,200);assert.notEqual((await post(PREFIX+"search",payload(row,{question:"Cedar"}))).status,200);
  const candidate=collection(f,"candidate"),old=candidate.metadata.snapshotDigest;candidate.metadata.snapshotDigest="b".repeat(64);const queries=f.queries.length;assert.equal((await search()).status,403);assert.equal((await read()).status,403);assert.equal(f.queries.length,queries);candidate.metadata.snapshotDigest=old;
  f.setAfterQuery(col=>{if(col===candidate)col.metadata.snapshotDigest="c".repeat(64);});const tamper=await search();assert.equal(tamper.status,403);assert(!JSON.stringify(await tamper.json()).includes("Cedar"));f.setAfterQuery(null);candidate.metadata.snapshotDigest=old;
  const db=new DatabaseSync(path.join(f.runtime,"workspace.sqlite"));try{f.setAfterQuery(()=>db.prepare("UPDATE local_team_memberships SET state='revoked',version=version+1 WHERE team_id=? AND member_id=?").run(team.id,member.id));const revoked=await search();assert.equal(revoked.status,403);assert(!JSON.stringify(await revoked.json()).includes("Cedar"));}finally{f.setAfterQuery(null);db.close();}
  assert.deepEqual((await body(await post(MEMBER+"sources"))).sources,[]);assert.equal((await read()).status,403);
  await body(await o.post(ADMIN+"assign-team",{teamId:team.id,teamVersion:team.version,memberId:member.id,memberVersion:member.version,version:membership.version+1}));assert.equal((await search()).status,200);
  await body(await o.post(ADMIN+"revoke-source",{teamId:team.id,sourceId:row.id,version:grant.version}));assert.equal((await search()).status,403);assert.equal((await read()).status,403);
  assert.equal(f.embedding.server.failure,undefined);assert.equal(f.chroma.server.failure,undefined);if(mode==="lexical-chroma")assert.equal(f.embeds.length,0);await f.close();
 }
});

test("proof-bound primary team permission only, legacy vector denied and candidate isolation",options,async t=>{
 for(const mode of ["semantic-bge","lexical-chroma"]){
  const f=await fixture(t,mode),candidate=await index(f,mode);await activate(f);await f.start();
  const o=client(f.config.origin);await o.login();const ADMIN="/local/users/",MEMBER="/local/member/";
  assert(!(await body(await o.post(ADMIN+"source-permissions"))).sources.some(s=>s.sourceRole==="primary"));
  const primaryOwner=(await body(await o.post(PREFIX+"chats/available"))).sources.find(s=>s.slug==="primary");
  const team=(await body(await o.post("/local/teams/create",{label:"Primary readers",description:""}))).team;
  assert.equal((await o.post(ADMIN+"grant-source",{teamId:team.id,teamVersion:team.version,sourceId:primaryOwner.sourceId,ref:primaryOwner.ref,version:0})).status,409);
  await f.close();const bound=await verifyPrimaryVector({configFile:f.configFile,...terminal()});await f.start();await o.login();
  const primary=(await body(await o.post(ADMIN+"source-permissions"))).sources.find(s=>s.sourceRole==="primary");assert.equal(primary.sourceId,bound.id);assert.equal(primary.indexMode,mode);
  const invite=await body(await o.post(ADMIN+"invite",{handle:"primary-reader",label:"Primary reader",ttlMinutes:60})),password="synthetic independent primary member";let cookie="",csrf="";
  const post=(route,input={})=>fetch(f.config.origin+route,{method:"POST",headers:{"Content-Type":"application/json",Origin:f.config.origin,Connection:"close",...(cookie?{Cookie:cookie}:{}),...(csrf?{"X-AI-Brain-CSRF":csrf}:{})},body:JSON.stringify(input)});
  const member=(await body(await post(MEMBER+"enroll",{invite:invite.invite,password}))).member,login=await post(MEMBER+"login",{handle:"primary-reader",password});assert.equal(login.status,200);cookie=login.headers.get("set-cookie").split(";")[0];csrf=(await login.json()).csrf;
  await body(await o.post(ADMIN+"assign-team",{teamId:team.id,teamVersion:team.version,memberId:member.id,memberVersion:member.version,version:0}));
  const grant=(await body(await o.post(ADMIN+"grant-source",{teamId:team.id,teamVersion:team.version,sourceId:primary.sourceId,ref:primary.ref,version:0}))).permission;
  const scopes=(await body(await post(MEMBER+"sources"))).sources;assert.deepEqual(scopes.map(s=>s.sourceId),[primary.sourceId]);assert.equal(scopes[0].sourceRole,"primary");
  const search=()=>post(MEMBER+"search",{sourceId:primary.sourceId,ref:primary.ref,question:"Orchid"}),read=()=>post(MEMBER+"page",{sourceId:primary.sourceId,ref:primary.ref,path:"primary/README.md"}),r=await body(await search());assert.equal(r.result.retrievalStatus.vector,"ready");assert(r.result.citations.some(x=>x.channels.includes("vector")));assert(r.result.citations.every(x=>x.path.startsWith("primary/")&&x.ref===primary.ref));assert.match((await body(await read())).result.text,/Orchid/);
  assert.equal((await post(MEMBER+"search",payload(candidate,{question:"Cedar"}))).status,403);assert.notEqual((await post("/search",{chatId:f.chatId,question:"Orchid"})).status,200);
  const col=collection(f,"primary"),digest=col.metadata.snapshotDigest;col.metadata.snapshotDigest="b".repeat(64);const before=f.queries.length;assert.equal((await search()).status,403);assert.equal((await read()).status,403);assert.equal(f.queries.length,before);col.metadata.snapshotDigest=digest;
  f.setAfterQuery(c=>{if(c===col)c.metadata.snapshotDigest="c".repeat(64);});assert.equal((await search()).status,403);f.setAfterQuery(null);col.metadata.snapshotDigest=digest;
  await body(await o.post(ADMIN+"revoke-source",{teamId:team.id,sourceId:primary.sourceId,version:grant.version}));assert.equal((await read()).status,403);await f.close();
 }
});

test("group retrieval uses independent primary proof and candidate vector/FTS mode, verifies whole scope and cancels on group change",options,async t=>{
 for(const mode of ["semantic-bge","lexical-chroma"]){
  const f=await fixture(t,mode),candidate=await index(f,mode);await activate(f);await verifyPrimaryVector({configFile:f.configFile,...terminal()});
  const folder=path.join(f.base,"fts");fs.mkdirSync(folder);fs.writeFileSync(path.join(folder,"README.md"),"Orchid Cedar shared package fixture.");
  await addSource({configFile:f.configFile,...terminal(["local-folder",folder,"shared-package","Shared package"])});await indexSource({configFile:f.configFile,slug:"shared-package",...terminal(["fts-only"])});await activateSource({configFile:f.configFile,slug:"shared-package",...terminal()});
  await f.start();const o=client(f.config.origin);await o.login();const PREFIX_GROUP="/local/project-groups/",sources=(await body(await o.post(PREFIX_GROUP+"list"))).sources,id=slug=>sources.find(s=>s.slug===slug).sourceId;
  const data={label:"Product",mainSourceId:id("primary"),sourceIds:[id("primary"),candidate.id,id("shared-package")]},group=(await body(await o.post(PREFIX_GROUP+"create",data))).group;
  const request=()=>o.post(PREFIX_GROUP+"search",{groupId:group.id,version:group.version,question:"Orchid Cedar"}),result=await body(await request());
  assert.equal(result.answer,null);assert.deepEqual(result.scope.sources.map(s=>s.indexMode),[mode,mode,"fts-only"]);assert.equal(result.coverage.sourcesSearched,3);assert(result.citations.some(c=>c.slug==="primary"));assert(result.citations.some(c=>c.slug==="candidate"));assert(result.citations.some(c=>c.slug==="shared-package"));assert(result.citations.some(c=>c.slug==="candidate"&&c.channels.includes("vector")));assert(result.citations.filter(c=>c.slug==="shared-package").every(c=>!c.channels.includes("vector")));assert(!f.queries.includes("shared-package"));
  const candidateCol=collection(f,"candidate"),old=candidateCol.metadata.snapshotDigest;
  const scopedPage={groupId:group.id,version:group.version,scopeDigest:result.scope.scopeDigest,sourceId:id("primary"),ref:sources.find(s=>s.slug==="primary").ref,path:"primary/README.md"};
  assert.match((await body(await o.post(PREFIX_GROUP+"page",scopedPage))).result.text,/Orchid/);
  candidateCol.metadata.snapshotDigest="b".repeat(64);assert.equal((await request()).status,403);assert.equal((await o.post(PREFIX_GROUP+"page",scopedPage)).status,403);candidateCol.metadata.snapshotDigest=old;
  f.setAfterQuery(col=>{if(col===candidateCol)col.metadata.snapshotDigest="c".repeat(64);});const tamper=await request();assert.equal(tamper.status,403);assert(!JSON.stringify(await tamper.json()).includes("Orchid"));f.setAfterQuery(null);candidateCol.metadata.snapshotDigest=old;
  const db=new DatabaseSync(path.join(f.runtime,"workspace.sqlite"));try{
   const p="candidate/README.md",original=db.prepare("SELECT content FROM wiki_search WHERE path=?").get(p).content;
   f.setAfterQuery(()=>db.prepare("UPDATE wiki_search SET content=? WHERE path=?").run(original+" unapproved raw change",p));
   const changedBody=await request();assert.equal(changedBody.status,403);assert(!JSON.stringify(await changedBody.json()).includes("unapproved raw change"));f.setAfterQuery(null);db.prepare("UPDATE wiki_search SET content=? WHERE path=?").run(original,p);
   f.setAfterQuery(()=>db.prepare("UPDATE local_project_groups SET version=version+1 WHERE id=?").run(group.id));const stale=await request();assert.equal(stale.status,403);assert(!JSON.stringify(await stale.json()).includes("Orchid"));}finally{f.setAfterQuery(null);db.close();}
  assert.equal((await o.post(PREFIX_GROUP+"page",scopedPage)).status,403);assert.equal(f.embedding.server.failure,undefined);assert.equal(f.chroma.server.failure,undefined);if(mode==="lexical-chroma")assert.equal(f.embeds.length,0);await f.close();
 }
});

test("group retrieval Chat exact replay makes no new vector query and scope revocation withholds completed turn",options,async t=>{
 const f=await fixture(t,"semantic-bge"),candidate=await index(f,"semantic-bge");await activate(f);await verifyPrimaryVector({configFile:f.configFile,...terminal()});await f.start();
 const o=client(f.config.origin);await o.login();const GROUP="/local/project-groups/",CHATS=GROUP+"chats/",sources=(await body(await o.post(GROUP+"list"))).sources,primary=sources.find(s=>s.slug==="primary");
 const g=(await body(await o.post(GROUP+"create",{label:"Group Chat vector fixture",mainSourceId:primary.sourceId,sourceIds:[primary.sourceId,candidate.id]}))).group;
 const opened=await body(await o.post(CHATS+"open",{groupId:g.id,version:g.version})),base={groupId:g.id,version:g.version,scopeDigest:opened.scope.scopeDigest},chat=(await body(await o.post(CHATS+"create",base))).chat;
 const query={...base,chatId:chat.id,requestId:randomUUID(),mode:"retrieval",question:"Orchid Cedar"},answer=await body(await o.post(GROUP+"chat",query)),count=f.queries.length;
 assert(answer.citations.some(c=>c.channels.includes("vector")));assert.deepEqual(await body(await o.post(GROUP+"chat",query)),answer);assert.equal(f.queries.length,count);
 const db=new DatabaseSync(path.join(f.runtime,"workspace.sqlite"));try{
  const pending={...query,requestId:randomUUID()};f.setAfterQuery(()=>db.prepare("UPDATE local_project_groups SET version=version+1 WHERE id=?").run(g.id));const response=await o.post(GROUP+"chat",pending);assert.equal(response.status,403);assert(!JSON.stringify(await response.json()).includes("Orchid"));assert.equal(db.prepare("SELECT count(*) n FROM local_group_chat_turns WHERE chat_id=?").get(chat.id).n,1);
 }finally{f.setAfterQuery(null);db.close();}
 assert.equal((await o.post(CHATS+"get",{...base,id:chat.id})).status,403);assert.equal(f.embedding.server.failure,undefined);assert.equal(f.chroma.server.failure,undefined);await f.close();
});

test("explicit group machine grant mixed proof, shared caps, old token isolation, no cache writes and restore revocation",options,async t=>{
 const f=await fixture(t,"semantic-bge"),candidate=await index(f,"fts-only");await activate(f);await verifyPrimaryVector({configFile:f.configFile,...terminal()});await f.start();
 const o=client(f.config.origin);await o.login();const G="/local/project-groups/",CHATS=G+"chats/",MANAGE="/auth/local/group-api-grants/",OLD="/auth/local/api-grants/",sources=(await body(await o.post(G+"list"))).sources,primary=sources.find(s=>s.slug==="primary");
 const group=(await body(await o.post(G+"create",{label:"Machine group",mainSourceId:primary.sourceId,sourceIds:[primary.sourceId,candidate.id]}))).group,scope=(await body(await o.post(CHATS+"open",{groupId:group.id,version:group.version}))).scope;
 let binding={groupId:group.id,version:group.version,scopeDigest:scope.scopeDigest};const issue=async()=> (await body(await o.post(MANAGE+"issue",{...binding,ttlMinutes:60}))).result;
 const single=(await body(await o.post(OLD+"issue",{clientKind:"sdk-cli",extensionOrigin:null,ttlMinutes:60}))).result;
 const token=await issue(),call=(credential,op,input={},extra={},prefix="/api/knowledge/v1/group/")=>fetch(f.config.origin+prefix+op,{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+credential,...extra},body:JSON.stringify(input)});
 assert(!JSON.stringify(token.grant).includes(token.credential));assert.deepEqual((await body(await call(token.credential,"capabilities"))).result.scope,scope);
 assert.notEqual((await call(single.credential,"capabilities")).status,200);assert.notEqual((await call(token.credential,"capabilities",{},{}, "/api/knowledge/v1/")).status,200);
 assert.equal((await call(token.credential,"capabilities",{},{Cookie:"test=invalid"})).status,401);assert.equal((await call(token.credential,"capabilities",{},{Origin:f.config.origin})).status,401);assert.equal((await call(token.credential,"capabilities",{},{ "X-Forwarded-For":"127.0.0.1"})).status,401);
 const query={...binding,question:"Orchid Cedar"},result=(await body(await call(token.credential,"search",query))).result;
 assert.equal(result.status,"retrieval-only");assert(result.citations.some(c=>c.sourceId===candidate.id&&c.channels.includes("fts")));assert(result.citations.some(c=>c.sourceId===primary.sourceId&&c.channels.includes("vector")));assert(!f.queries.includes(candidate.slug));
 for(const c of result.citations){const page=(await body(await call(token.credential,"page",{...binding,sourceId:c.sourceId,ref:c.ref,path:c.path}))).result;assert.equal(page.source.sourceId,c.sourceId);assert.equal(page.result.path,c.path);}
 assert.equal((await call(token.credential,"search",{...query,scopeDigest:"f".repeat(64)})).status,403);assert.equal((await call(token.credential,"page",{...binding,sourceId:candidate.id,ref:candidate.ref,path:"primary/README.md"})).status,403);
 const another=(await body(await o.post(G+"create",{label:"Separate group",mainSourceId:primary.sourceId,sourceIds:[primary.sourceId,candidate.id]}))).group;assert.equal((await call(token.credential,"search",{...query,groupId:another.id})).status,403);
 const db=new DatabaseSync(path.join(f.runtime,"workspace.sqlite"));try{
  assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name='local_group_dependency_evidence'").get(),undefined);assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name='local_group_chat_turns'").get(),undefined);
  const raw=db.prepare("SELECT * FROM local_group_api_grants WHERE id=?").get(token.grant.id);assert.notEqual(raw.token_hash,token.credential);assert(!JSON.stringify(raw).includes(token.credential));const pins=JSON.parse(raw.members_json);pins[1].proof="0".repeat(64);db.prepare("UPDATE local_group_api_grants SET members_json=? WHERE id=?").run(JSON.stringify(pins),raw.id);assert.equal((await call(token.credential,"capabilities")).status,401);db.prepare("UPDATE local_group_api_grants SET members_json=? WHERE id=?").run(raw.members_json,raw.id);
  // Revocation during actual vector I/O invalidates the entire response.
  f.setAfterQuery(()=>db.prepare("UPDATE local_group_api_grants SET revoked_at=? WHERE id=?").run(Date.now(),raw.id));assert.equal((await call(token.credential,"search",query)).status,403);f.setAfterQuery(null);assert.equal((await call(token.credential,"capabilities")).status,401);
  const fresh=await issue();const expiry=Date.now()-360000;db.prepare("UPDATE local_group_api_grants SET created_at=?,expires_at=? WHERE id=?").run(expiry,expiry+300000,fresh.grant.id);assert.equal((await call(fresh.credential,"capabilities")).status,401);
  const staleSource=await issue(),activation=db.prepare("SELECT enabled,version,updated_at FROM local_source_activation WHERE source_id=?").get(candidate.id);
  f.setAfterQuery(()=>db.prepare("UPDATE local_source_activation SET enabled=0,version=version+1 WHERE source_id=?").run(candidate.id));assert.equal((await call(staleSource.credential,"search",query)).status,403);f.setAfterQuery(null);assert.equal((await call(staleSource.credential,"capabilities")).status,401);
  db.prepare("UPDATE local_source_activation SET enabled=?,version=?,updated_at=? WHERE source_id=?").run(activation.enabled,activation.version,activation.updated_at,candidate.id);await body(await o.post(MANAGE+"revoke",{id:staleSource.grant.id}));
  const active=await issue();assert.equal((await body(await o.post(MANAGE+"list"))).result.grants.find(g=>g.id===active.grant.id).status,"active");
  // Six additional grants fill the shared cap with one source + one group.
  const otherTokens=[];for(let i=0;i<6;i++)otherTokens.push((await body(await o.post(OLD+"issue",{clientKind:"sdk-cli",extensionOrigin:null,ttlMinutes:60}))).result);
  assert.equal((await o.post(MANAGE+"issue",{...binding,ttlMinutes:60})).status,403);assert.equal((await o.post(OLD+"issue",{clientKind:"sdk-cli",extensionOrigin:null,ttlMinutes:60})).status,403);
  await body(await o.post(MANAGE+"revoke",{id:active.grant.id}));assert.equal((await call(active.credential,"capabilities")).status,401);
  const staleGroup=await issue();assert.equal((await call(staleGroup.credential,"capabilities")).status,200);
  const changed=(await body(await o.post(G+"update",{id:group.id,version:group.version,label:"Renamed machine group",mainSourceId:primary.sourceId,sourceIds:[primary.sourceId,candidate.id]}))).group;assert.equal((await call(staleGroup.credential,"capabilities")).status,401);await body(await o.post(MANAGE+"revoke",{id:staleGroup.grant.id}));
  const current=(await body(await o.post(CHATS+"open",{groupId:changed.id,version:changed.version}))).scope;binding={groupId:changed.id,version:changed.version,scopeDigest:current.scopeDigest};const last=await issue();assert.equal((await call(last.credential,"capabilities")).status,200);
  const nextPassword="synthetic group machine replacement password";await body(await o.post("/auth/local/password/change",{currentPassword:PASSWORD,password:nextPassword}));assert.equal((await call(last.credential,"capabilities")).status,401);
  await o.login(nextPassword);assert.equal((await body(await o.post(MANAGE+"list"))).result.grants.find(g=>g.id===last.grant.id).status,"invalidated");
 }finally{db.close();f.setAfterQuery(null);}
 await f.close();const backup=path.join(f.base,"group-machine-backup"),restored=path.join(f.base,"group-machine-restored");
 await backupWorkspace({configFile:f.configFile,destination:backup,vectorExport:"all",ask:async()=>"BACKUP VECTOR",write:()=>{}});
 await restorePrimaryVectorWorkspace({backup,destination:restored,allVectors:true,port:await port(),ask:async()=>"RESTORE VECTOR",write:()=>{}});
 const copy=new DatabaseSync(path.join(restored,"workspace.sqlite"),{readOnly:true});try{assert.equal(copy.prepare("SELECT count(*) n FROM local_group_api_grants WHERE revoked_at IS NULL").get().n,0);assert.equal(copy.prepare("SELECT count(*) n FROM local_api_grants WHERE revoked_at IS NULL").get().n,0);}finally{copy.close();}
 assert.equal(f.embedding.server.failure,undefined);assert.equal(f.chroma.server.failure,undefined);
});

test("shared grant history retention prunes only explicitly retired records across stores",()=>{
 const {pruneRetired}=require("../standalone/group-api-grants"),db=new DatabaseSync(":memory:"),owner={subject:"owner",generationProof:"current"},now=1000;
 try{
  for(const name of ["local_api_grants","local_group_api_grants"]){
   db.exec("CREATE TABLE "+name+"(id TEXT PRIMARY KEY,owner_subject TEXT,owner_generation TEXT,created_at INTEGER,expires_at INTEGER,revoked_at INTEGER)");
   const insert=db.prepare("INSERT INTO "+name+" VALUES(?,?,?,?,?,?)");
   insert.run("active","owner","current",1,2000,null);insert.run("expired","owner","current",2,900,null);insert.run("revoked","owner","current",3,2000,500);insert.run("old","owner","old",4,2000,null);insert.run("foreign","other","old",5,2000,null);
  }
  db.exec("CREATE TABLE local_api_candidate_scopes(grant_id TEXT PRIMARY KEY); INSERT INTO local_api_candidate_scopes VALUES('expired'),('active')");
  for(const name of ["local_api_grants","local_group_api_grants"]){assert.equal(pruneRetired(db,name,owner,now,10),3);assert.deepEqual(db.prepare("SELECT id FROM "+name+" ORDER BY id").all().map(r=>r.id),["active","foreign"]);}
  assert.deepEqual(db.prepare("SELECT grant_id FROM local_api_candidate_scopes").all().map(r=>r.grant_id),["active"]);
 }finally{db.close();}
});

test("approved initial semantic queue uses existing one worker, publishes immutable vector proof before selected retrieval without service restart",options,async t=>{
 const f=await fixture(t);let callback=null;const schedulerTimers={pollMs:1000,setTimer(fn){assert.equal(callback,null);callback=fn;return 1;},clearTimer(){callback=null;}};
 assert.equal(f.collections.size,1);await f.start(f.config,{schedulerTimers,workloadRequest:async()=>assert.fail("No paid provider")});const o=client(f.config.origin);await o.login();assert.equal((await available(o)).length,0);assert(callback);const fire=callback;callback=null;await fire();
 const catalog=await available(o);assert.equal(catalog.length,1);assert.equal(catalog[0].sourceId,f.row.id);assert.equal(catalog[0].indexMode,"semantic-bge");assert.equal(f.collections.size,2);assert.notEqual(collection(f,"candidate").id,collection(f,"primary").id);const result=await body(await search(o,f.row));assert.equal(result.result.retrievalStatus.vector,"ready");assert(result.result.citations.every(c=>c.path.startsWith("candidate/")&&c.ref===f.row.ref));assert(result.result.citations.some(c=>c.channels.includes("vector")));assert.equal(callback,null);assert.deepEqual(f.deletions,[]);await f.close();
});

test("tracked semantic update retains old live retrieval during immutable vector stage and reuses unchanged data; failed publish preserves prior proof",options,async t=>{
 const f=await fixture(t,"semantic-bge","local-folder",true);let callback=null,time=Date.now();const schedulerTimers={pollMs:1000,setTimer(fn){assert.equal(callback,null);callback=fn;return 1;},clearTimer(){callback=null;}};
 await f.start(f.config,{schedulerTimers,schedulerClock:()=>new Date(time),workloadRequest:async()=>assert.fail("No paid provider")});const o=client(f.config.origin);await o.login();async function tick(){assert(callback);const fire=callback;callback=null;await fire();}
 await tick();const old=(await available(o))[0];assert.equal(old.ref,f.row.ref);const oldCol=collection(f,"candidate"),db=new DatabaseSync(path.join(f.runtime,"workspace.sqlite"));t.after(()=>db.close());const q=()=>db.prepare("SELECT * FROM local_source_index_queue WHERE slug='candidate'").get();
 fs.writeFileSync(path.join(f.candidate,"README.md"),"New cedar changed documentation.\n");const git=(...args)=>execFileSync("git",args,{cwd:f.candidate,encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim();git("add",".");git("commit","-qm","update");const next=git("rev-parse","HEAD");
 let entered,release,held=false;const gate=new Promise(r=>entered=r);f.setBeforeEmbed(async texts=>{if(!held&&texts.some(x=>x.includes("New cedar"))){held=true;entered();await new Promise(r=>release=r);}});
 db.exec("CREATE TRIGGER tracked_semantic_fail BEFORE INSERT ON wiki_page_hashes WHEN NEW.path LIKE 'candidate/%' BEGIN SELECT RAISE(ABORT,'fixture failed publish'); END");time=q().next_due;const updating=tick();await gate;
 assert.equal(q().state,"update_due");assert(q().build_lease);assert.equal((await available(o))[0].ref,old.ref);const oldResult=await body(await search(o,{...f.row,ref:old.ref}));assert.equal(oldResult.result.retrievalStatus.vector,"ready");assert(oldResult.result.citations.every(c=>c.ref===old.ref&&c.path.startsWith("candidate/")));
 release();await updating;f.setBeforeEmbed(null);assert.equal(q().reason,"TRACKED_UPDATE_FAILED");assert.equal((await available(o))[0].ref,old.ref);assert.equal(oldCol.metadata.state,"complete");assert.equal(f.collections.size,3);
 const writes=f.writes.length,embeds=f.embeds.length;db.exec("DROP TRIGGER tracked_semantic_fail");time=q().next_due;await tick();assert.equal(q().state,"ready");assert.equal(q().ref,next);assert.equal(q().blob_reads,1);assert.equal(q().blob_reused,1);assert.equal(f.writes.length,writes);assert.equal(f.embeds.length,embeds);assert.deepEqual(f.deletions,[]);const fresh=(await available(o))[0];assert.equal(fresh.ref,next);assert.equal((await search(o,{...f.row,ref:old.ref})).status,403);const result=await body(await search(o,{...f.row,ref:next}));assert(result.result.citations.every(c=>c.ref===next&&c.path.startsWith("candidate/")));await f.close();
});
test("live approved registration: routine A completes, C enters once in two groups and precedes B, safe initial retry backs off, then incremental C",options,async t=>{
 const f=await fixture(t,"semantic-bge","local-folder",true);let callback=null,time=Date.now();const timers={pollMs:1000,setTimer(fn){assert.equal(callback,null);callback=fn;return 1;},clearTimer(){callback=null;}};
 await f.start(f.config,{schedulerTimers:timers,schedulerClock:()=>new Date(time),workloadRequest:async()=>assert.fail("No paid model")});const o=client(f.config.origin);await o.login();
 async function tick(){assert(callback);const fire=callback;callback=null;await fire();}
 const db=new DatabaseSync(path.join(f.runtime,"workspace.sqlite"));t.after(()=>db.close());const q=slug=>db.prepare("SELECT * FROM local_source_index_queue WHERE slug=?").get(slug),cp=slug=>db.prepare("SELECT ref,state FROM local_knowledge_checkpoint WHERE slug=?").get(slug);
 const makeRepo=(name,content)=>{const dir=folder(f.base,name,content),git=(...args)=>execFileSync("git",args,{cwd:dir,encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim();git("init","-q","-b","main");git("config","user.name","Fixture");git("config","user.email","fixture@example.invalid");fs.writeFileSync(path.join(dir,"stable.md"),"Stable unchanged material.\n");git("add",".");git("commit","-qm","initial");return {dir,git};};
 const register=async(repo,slug)=>{const raw={approved:true,kind:"git",location:repo.dir,slug,label:slug,origin:null,policy:"tracked-branch",intervalMinutes:60};
  const bad=await o.post("/local/source-management/register-preview",{...raw,approved:false});assert.notEqual(bad.status,200);
  const preview=await body(await o.post("/local/source-management/register-preview",raw));assert.equal(preview.ref,repo.git("rev-parse","HEAD"));assert(!JSON.stringify(preview).includes(repo.dir));assert.equal(q(slug),undefined);
  assert.notEqual((await o.post("/local/source-management/register-confirm",{token:preview.token,ref:"f".repeat(40),approved:true})).status,201);
  const added=await body(await o.post("/local/source-management/register-confirm",{token:preview.token,ref:preview.ref,approved:true}),201);assert.equal(added.queue.state,"initial_required");assert.equal(cp(slug),undefined);
  assert.notEqual((await o.post("/local/source-management/register-confirm",{token:preview.token,ref:preview.ref,approved:true})).status,201);return added.source;};
 await tick();const A=(await available(o))[0];assert.equal(A.slug,"candidate");const B=makeRepo("routine-b","Routine B old material.");await register(B,"routine-b");await tick();assert.equal(q("routine-b").state,"ready");
 const aGit=(...args)=>execFileSync("git",args,{cwd:f.candidate,encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim();fs.writeFileSync(path.join(f.candidate,"README.md"),"Routine A changed material.");aGit("add",".");aGit("commit","-qm","update A");const aNext=aGit("rev-parse","HEAD");
 fs.writeFileSync(path.join(B.dir,"README.md"),"Routine B changed material.");B.git("add",".");B.git("commit","-qm","update B");const bNext=B.git("rev-parse","HEAD");time=Math.max(q("candidate").next_due,q("routine-b").next_due);
 let entered,release,held=false;const gate=new Promise(r=>entered=r);f.setBeforeEmbed(async texts=>{if(!held&&texts.some(v=>v.includes("Routine A changed"))){held=true;entered();await new Promise(r=>release=r);}});const running=tick();await gate;
 assert.equal(q("candidate").state,"update_due");assert(q("candidate").lease);assert.equal(cp("candidate").ref,A.ref);assert.notEqual(cp("routine-b").ref,bNext);assert.equal(callback,null);
 const C=makeRepo("new-c","New C initial content."),c=await register(C,"new-c");assert.equal(callback,null);assert.equal(q("new-c").attempts,0);
 const G="/local/project-groups/",all=(await body(await o.post(G+"list"))).sources,primary=all.find(x=>x.slug==="primary");
 const g1=(await body(await o.post(G+"create",{label:"C group one",mainSourceId:primary.sourceId,sourceIds:[primary.sourceId,c.id]}))).group;
 const g2=(await body(await o.post(G+"create",{label:"C group two",mainSourceId:A.sourceId,sourceIds:[A.sourceId,c.id]}))).group;assert(g1.sourceIds.includes(c.id)&&g2.sourceIds.includes(c.id));assert.equal(db.prepare("SELECT count(*) n FROM local_source_index_queue WHERE source_id=?").get(c.id).n,1);
 db.exec("CREATE TRIGGER failed_c BEFORE INSERT ON wiki_page_hashes WHEN NEW.path LIKE 'new-c/%' BEGIN SELECT RAISE(ABORT,'fixture fail first C publish'); END");
 release();await running;f.setBeforeEmbed(null);assert.equal(cp("candidate").ref,aNext);assert.equal(q("new-c").attempts,0);
 await tick();assert.equal(q("new-c").attempts,1);assert.equal(q("new-c").state,"initial_required");assert.equal(q("new-c").reason,"INITIAL_INDEX_RETRY");assert.equal(cp("new-c"),undefined);assert.notEqual(cp("routine-b").ref,bNext);
 await tick();assert.equal(cp("routine-b").ref,bNext);assert.equal(q("new-c").attempts,1);
 db.exec("DROP TRIGGER failed_c");const cWrites=f.writes.length;time=q("new-c").next_due;await tick();assert.equal(q("new-c").state,"ready");assert.equal(q("new-c").attempts,2);assert.equal(cp("new-c").ref,c.ref);assert.equal(f.writes.length,cWrites);assert.equal((await available(o)).find(x=>x.slug==="new-c").ref,c.ref);assert.equal([...f.collections.values()].filter(x=>x.metadata.sourceSlug==="new-c").length,1);
 let cDue=q("new-c").next_due;time=cDue;while(q("new-c").next_due===cDue)await tick();assert.equal(q("new-c").reason,"UNCHANGED");assert.equal(q("new-c").blob_reads,0);
 fs.writeFileSync(path.join(C.dir,"README.md"),"New C modified content.");C.git("add",".");C.git("commit","-qm","update C");const cNext=C.git("rev-parse","HEAD");cDue=q("new-c").next_due;time=cDue;while(q("new-c").next_due===cDue)await tick();assert.equal(cp("new-c").ref,cNext);assert.equal(q("new-c").blob_reads,1);assert.equal(q("new-c").blob_reused,1);assert.deepEqual(f.deletions,[]);await f.close();
});
