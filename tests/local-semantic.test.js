"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path"),http=require("node:http"),net=require("node:net"),{execFileSync}=require("node:child_process"),{randomUUID,createHash}=require("node:crypto");
const {startLocalWorkspace,initializeRuntime}=require("../standalone");
const {validateLocalVector}=require("../standalone/vector-runtime");
const {BGE_MODEL,BGE_DIMENSIONS,bgeArtifactIdentity}=require("../runtime/semantic");
const password="synthetic local semantic fixture password";
async function listen(handler){
 const server=http.createServer(async(req,res)=>{try{let raw="";for await(const part of req)raw+=part;const answer=await handler(req,raw?JSON.parse(raw):null);res.writeHead(answer.status||200,{"Content-Type":"application/json"});res.end(JSON.stringify(answer.body??{}));}catch(error){res.writeHead(500,{"Content-Type":"application/json"});res.end(JSON.stringify({error:"Synthetic protocol assertion failed"}));server.failure=error;}});
 await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
 return {server,url:"http://127.0.0.1:"+server.address().port+"/",close:()=>new Promise(resolve=>server.close(resolve))};
}
async function port(){const server=net.createServer();await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));const value=server.address().port;await new Promise(resolve=>server.close(resolve));return value;}
const artifactDigest="a".repeat(64),hash=value=>createHash("sha256").update(value).digest("hex");
const unit=index=>Array.from({length:BGE_DIMENSIONS},(_,i)=>i===index?1:0);
async function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),"pb-local-semantic-")),checkout=path.join(root,"source"),runtimeDir=path.join(root,"runtime");fs.mkdirSync(checkout);
 const git=(...args)=>execFileSync("git",args,{cwd:checkout,encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim();
 git("init","-q");git("config","user.name","Fixture");git("config","user.email","fixture@example.invalid");
 fs.writeFileSync(path.join(checkout,"processor.js"),'const {helper}=require("./helper");\nfunction orchidProcessor(){return helper()}\nmodule.exports={orchidProcessor};');
 fs.writeFileSync(path.join(checkout,"helper.js"),'function helper(){return "fixture"};module.exports={helper};');
 fs.writeFileSync(path.join(checkout,"botanical.md"),"# Petal morphology\n"+("petal structure and stem. ".repeat(95)));
 git("add",".");git("commit","-qm","fixture");
 const accessKey=initializeRuntime(runtimeDir).accessKey;
 const embeds=[],collections=new Map(),deletions=[],queries=[],promotions=[],upserts=[],gets=[];
 let wrongHealth=false,wrongEmbedding=false,wrongDimension=false,includeStale=true,failAt=null,workerArtifact=artifactDigest,badGet=false;
 const embedding=await listen((req,body)=>{
  if(req.method==="GET"&&req.url==="/health")return {body:{ready:true,model:wrongHealth?"wrong-model":BGE_MODEL,dims:BGE_DIMENSIONS,artifactDigest:workerArtifact}};
  assert.equal(req.method,"POST");assert.equal(req.url,"/embed");assert(Array.isArray(body.texts)&&body.texts.length>0&&body.texts.length<=4);assert(body.texts.every(text=>text.length<=1500));embeds.push(body.texts);
  return {body:{model:wrongEmbedding||embeds.length===failAt?"wrong-model":BGE_MODEL,dims:BGE_DIMENSIONS,artifactDigest:workerArtifact,vectors:body.texts.map(text=>{const v=unit(/petal|flower/i.test(text)?0:1);return wrongDimension?v.slice(0,256):v;})}};
 });
 const prefix="/api/v2/tenants/default_tenant/databases/default_database/collections";
 const chroma=await listen((req,body)=>{
  const url=req.url;assert(url.startsWith(prefix));const parts=url.slice(prefix.length).split("/").filter(Boolean).map(decodeURIComponent);
  if(req.method==="POST"&&parts.length===0){
   assert.match(body.name,/^pb-local-[a-f0-9]{16}-v-[a-f0-9]{32}$/);assert.equal(body.get_or_create,false);
   const meta=body.metadata;assert.equal(meta.model,BGE_MODEL);assert.equal(meta.dimensions,384);assert.equal(meta.chunkSize,1200);assert.equal(meta.chunkStride,1000);assert.equal(meta.bodyContract,"semantic-body-v2");assert.equal(meta.artifactDigest,workerArtifact);assert.equal(meta.embeddedCount+meta.reusedCount,meta.expectedCount);assert.equal(meta.sourceSlug,"orchid-project");assert.match(meta.namespace,/^pb-local-[a-f0-9]{16}$/);assert(body.name.startsWith(meta.namespace+"-v-"));assert.equal(meta.state,"building");assert.match(meta.snapshotDigest,/^[a-f0-9]{64}$/);assert(Number.isSafeInteger(meta.expectedCount));assert(!collections.has(body.name));
   const col={id:randomUUID(),name:body.name,metadata:meta,dimension:null,rows:[]};collections.set(body.name,col);return {body:{id:col.id,name:col.name,metadata:col.metadata,dimension:col.dimension}};
  }
  if(req.method==="GET"&&parts.length===1){const col=collections.get(parts[0]);return col?{body:{id:col.id,name:col.name,metadata:col.metadata,dimension:col.dimension}}:{status:404};}
  if(req.method==="DELETE"&&parts.length===1){assert(collections.has(parts[0]));deletions.push(parts[0]);collections.delete(parts[0]);return {body:{}};}
  const col=[...collections.values()].find(c=>c.id===parts[0]);assert(col);
  if(req.method==="PUT"&&parts.length===1){
   assert.equal(col.metadata.state,"building");assert.equal(col.rows.length,col.metadata.expectedCount);assert.equal(col.dimension,384);
   assert.deepEqual(body.new_metadata,{...col.metadata,state:"complete"});col.metadata=body.new_metadata;promotions.push(col.name);return {body:{}};
  }
  if(req.method==="POST"&&parts[1]==="upsert"){
   assert.equal(col.metadata.state,"building");upserts.push(col.name);assert(body.ids.length<=4);assert(body.embeddings.every(v=>v.length===384&&Math.abs(Math.hypot(...v)-1)<0.01));assert(body.ids.every(id=>/^[a-f0-9]{64}$/.test(id)));
   for(let i=0;i<body.ids.length;i++){const meta=body.metadatas[i];assert(meta.path.startsWith("orchid-project/"));assert.equal(meta.ref,col.metadata.ref);assert(Number.isSafeInteger(meta.chunk));assert.match(meta.chunkHash,/^[a-f0-9]{64}$/);assert.equal(meta.vectorDigest,hash(JSON.stringify(body.embeddings[i].map(Math.fround))));col.rows.push({id:body.ids[i],meta,vector:body.embeddings[i]});}col.dimension=384;return {body:{}};
  }
  if(req.method==="POST"&&parts[1]==="get"){
   assert(body.ids.length<=16);assert.deepEqual(body.include,["embeddings","metadatas"]);gets.push({name:col.name,state:col.metadata.state,ids:body.ids});
   const ordered=col.rows.filter(row=>body.ids.includes(row.id)).reverse();
   return {body:{ids:ordered.map(r=>r.id),embeddings:ordered.map(r=>r.vector),metadatas:ordered.map((r,i)=>badGet&&i===0?{...r.meta,chunkHash:"e".repeat(64)}:r.meta)}};
  }
  if(req.method==="GET"&&parts[1]==="count")return {body:col.rows.length};
  if(req.method==="POST"&&parts[1]==="query"){
   assert.equal(col.metadata.state,"complete");assert.equal(body.query_embeddings[0].length,384);queries.push(body);const vector=body.query_embeddings[0];
   const rank=col.rows.map(row=>({score:row.vector.reduce((n,v,i)=>n+v*vector[i],0),meta:row.meta})).sort((a,b)=>b.score-a.score).slice(0,body.n_results).map(row=>row.meta);
   return {body:{metadatas:[[...(includeStale?[{path:"private/secret.md",ref:col.metadata.ref,chunk:0},{path:"orchid-project/stale.md",ref:"f".repeat(40),chunk:0}]:[]),...rank]]}};
  }
  throw Error("Unexpected Chroma request");
 });
 const config={runtimeDir,origin:"http://127.0.0.1:"+await port(),source:{approvedSource:true,slug:"orchid-project",sourceRoot:checkout,checkoutDir:checkout,ref:git("rev-parse","HEAD"),expectedOrigin:null},vector:{mode:"semantic-bge",url:chroma.url,embeddingUrl:embedding.url}};
 t.after(async()=>{await embedding.close();await chroma.close();fs.rmSync(root,{recursive:true,force:true});});
 return {config,accessKey,root,checkout,git,embeds,queries,collections,deletions,promotions,upserts,gets,embedding,chroma,setArtifact:v=>workerArtifact=v,setBadGet:v=>badGet=v,setFailAt:v=>failAt=v,setWrongHealth:v=>wrongHealth=v,setWrongEmbedding:v=>wrongEmbedding=v,setWrongDimension:v=>wrongDimension=v,setIncludeStale:v=>includeStale=v};
}
function requests(origin){
 let cookie="",csrf="";
 async function get(route){return fetch(origin+route,{redirect:"manual",headers:cookie?{Cookie:cookie}:{}});}
 async function post(route,body={}){return fetch(origin+route,{method:"POST",redirect:"manual",headers:{"Content-Type":"application/json",Origin:origin,...(cookie?{Cookie:cookie}:{}),...(csrf?{"X-AI-Brain-CSRF":csrf}:{})},body:JSON.stringify(body)});}
 async function signin(value,isPassword){const response=await post(isPassword?"/auth/local/password/login":"/auth/local/login",isPassword?{password:value}:{accessKey:value});assert.equal(response.status,200);csrf=(await response.json()).csrf;cookie=response.headers.get("set-cookie").split(";")[0];}
 async function setup(key){await signin(key,false);assert.equal((await post("/auth/local/password/setup",{password})).status,200);await signin(password,true);}
 return {get,post,signin,setup};
}

test("standalone BGE semantic configuration uses actual loopback HTTP protocols, scoped chunks, hybrid citations, health and revision isolation",async t=>{
 const f=await fixture(t);let workspace=await startLocalWorkspace(f.config);const client=requests(f.config.origin);
 try{
  await client.setup(f.accessKey);const chat=(await (await client.post("/auth/chats/create")).json()).chat;
  assert.equal(f.collections.size,1);const first=[...f.collections.values()][0],name=first.name;
  assert.equal(first.metadata.state,"complete");assert.equal(first.rows.length,first.metadata.expectedCount);assert(first.rows.filter(r=>r.meta.path.endsWith("botanical.md")).length>=3);assert(f.embeds.flat().every(text=>!text.startsWith("Source ref: ")));assert(f.embeds.every(batch=>batch.every(text=>text.length<=1200)));
  const settings=await (await client.post("/local/settings/get")).json();assert.equal(settings.source.vectorHealth.status,"ready");assert.equal(settings.source.vectorHealth.model,BGE_MODEL);assert.equal(settings.source.vectorHealth.dimensions,384);assert.equal(settings.source.vectorHealth.count,first.rows.length);assert(!JSON.stringify(settings).includes(f.embedding.url));
  const query={question:"orchidProcessor flower",chatId:chat.id,requestId:randomUUID()};
  const response=await client.post("/search",query);assert.equal(response.status,200);const result=await response.json();
  assert.equal(result.vectorMode,"semantic-bge-small-en-v1.5");assert.equal(result.retrievalStatus.fts,"ready");assert.equal(result.retrievalStatus.graph,"ready");assert.equal(result.retrievalStatus.vector,"ready");
  assert(result.retrievalSources.fts.includes("orchid-project/processor.js"));assert(result.retrievalSources.graph.includes("orchid-project/processor.js"));assert(result.retrievalSources.vector.includes("orchid-project/botanical.md"));assert(result.citations.some(c=>c.path==="orchid-project/botanical.md"&&c.channels.includes("vector")));assert(result.citations.every(c=>c.path.startsWith("orchid-project/")&&c.ref===f.config.source.ref));assert(!JSON.stringify(result).includes("private/secret.md"));assert(!JSON.stringify(result).includes("stale.md"));
  assert(f.embeds.at(-1)[0].startsWith("Represent this sentence for searching relevant passages: "));assert.equal(f.queries.length,1);
  f.setWrongEmbedding(true);const bad=await (await client.post("/search",{...query,requestId:randomUUID()})).json();assert.equal(bad.retrievalStatus.vector,"unavailable");assert.equal(bad.retrievalSources.vector.length,0);assert.equal(f.queries.length,1);f.setWrongEmbedding(false);
  f.setWrongDimension(true);const dim=await (await client.post("/search",{...query,requestId:randomUUID()})).json();assert.equal(dim.retrievalStatus.vector,"unavailable");assert.equal(f.queries.length,1);f.setWrongDimension(false);
  f.setWrongHealth(true);assert.equal((await (await client.post("/local/settings/get")).json()).source.vectorHealth.status,"unavailable");f.setWrongHealth(false);
  first.metadata.ref="e".repeat(40);assert.equal((await (await client.post("/local/settings/get")).json()).source.vectorHealth.status,"unavailable");
  const stale=await (await client.post("/search",{...query,requestId:randomUUID()})).json();assert.equal(stale.retrievalStatus.vector,"unavailable");assert.equal(f.queries.length,1);first.metadata.ref=f.config.source.ref;
  await workspace.close();const embedCount=f.embeds.length,writeCount=f.upserts.length,promotionCount=f.promotions.length;
  workspace=await startLocalWorkspace(f.config);await client.signin(password,true);
  assert.equal(f.embeds.length,embedCount);assert.equal(f.upserts.length,writeCount);assert.equal(f.promotions.length,promotionCount);assert.equal(f.collections.get(name).id,first.id);
  const otherDir=path.join(f.root,"other-runtime");initializeRuntime(otherDir);
  const other=await startLocalWorkspace({...f.config,runtimeDir:otherDir,origin:"http://127.0.0.1:"+await port()});await other.close();
  assert.equal(f.collections.size,2);const otherName=[...f.collections.keys()].find(c=>c!==name);assert(otherName);
  await workspace.close();
  fs.appendFileSync(path.join(f.checkout,"processor.js"),"\n// second revision");fs.renameSync(path.join(f.checkout,"botanical.md"),path.join(f.checkout,"moved-botanical.md"));f.git("add",".");f.git("commit","-qm","updated");const ref=f.git("rev-parse","HEAD"),next={...f.config,source:{...f.config.source,ref}};
  const newEmbedStart=f.embeds.length;workspace=await startLocalWorkspace(next);await client.signin(password,true);
  assert.equal(f.embeds.slice(newEmbedStart).flat().length,1);assert(f.embeds.at(-1)[0].includes("second revision"));
  assert.deepEqual(f.deletions,[]);assert.equal(f.collections.size,3);assert.equal(f.collections.get(name).metadata.ref,f.config.source.ref);assert.equal(f.collections.get(name).metadata.state,"complete");assert.equal(f.collections.get(otherName).metadata.ref,f.config.source.ref);const nextCollection=[...f.collections.values()].find(c=>c.metadata.ref===ref);assert(nextCollection&&nextCollection.name!==name);assert.equal(nextCollection.metadata.state,"complete");assert.equal(nextCollection.metadata.embeddedCount,1);assert.equal(nextCollection.metadata.reusedCount,nextCollection.rows.length-1);assert(f.gets.some(g=>g.name===name&&g.state==="complete"));assert.deepEqual((await (await client.post("/local/settings/get")).json()).source.vectorHealth.indexChanges,{embedded:1,reused:nextCollection.rows.length-1});
  assert.notEqual((await client.post("/source/read",{path:"orchid-project/processor.js",ref:f.config.source.ref})).status,200);
  const current=await (await client.post("/search",{...query,requestId:randomUUID()})).json();assert.equal(current.retrievalStatus.vector,"ready");assert(current.citations.every(c=>c.ref===ref));assert(current.retrievalSources.vector.includes("orchid-project/moved-botanical.md"));assert(!current.retrievalSources.vector.includes("orchid-project/botanical.md"));
  const moved=nextCollection.rows.filter(r=>r.meta.path.endsWith("moved-botanical.md")),oldMoved=first.rows.filter(r=>r.meta.path.endsWith("/botanical.md"));assert.deepEqual(moved.map(r=>[r.meta.chunkHash,r.vector]),oldMoved.map(r=>[r.meta.chunkHash,r.vector]));assert(moved.every(r=>r.meta.ref===ref&&oldMoved.every(o=>o.id!==r.id)));
  const cleanDir=path.join(f.root,"clean-runtime");initializeRuntime(cleanDir);const cleanEmbeds=f.embeds.length;
  const clean=await startLocalWorkspace({...next,runtimeDir:cleanDir,origin:"http://127.0.0.1:"+await port()});await clean.close();
  const cleanCollection=[...f.collections.values()].find(c=>c.metadata.ref===ref&&c.id!==nextCollection.id);
  assert(cleanCollection);assert.equal(cleanCollection.metadata.reusedCount,0);assert.equal(f.embeds.slice(cleanEmbeds).flat().length,cleanCollection.rows.length);
  assert.deepEqual(nextCollection.rows,cleanCollection.rows,"incremental rows and vectors equal clean body-only rebuild");
  assert.equal(f.embedding.server.failure,undefined);assert.equal(f.chroma.server.failure,undefined);
 }finally{await workspace.close();}
});

test("semantic startup fails closed for invalid service contracts, foreign collection metadata and changed endpoint scope",async t=>{
 const f=await fixture(t);
 f.setWrongHealth(true);await assert.rejects(()=>startLocalWorkspace(f.config),/Invalid BGE worker model/);assert.equal(f.collections.size,0);f.setWrongHealth(false);
 let workspace=await startLocalWorkspace(f.config);await workspace.close();
 const collection=[...f.collections.values()][0],row=collection.rows.pop(),writes=f.upserts.length;
 await assert.rejects(()=>startLocalWorkspace(f.config),/collection incomplete; explicit recovery required/);assert.equal(f.upserts.length,writes);assert.deepEqual(f.deletions,[]);collection.rows.push(row);collection.metadata.namespace="pb-local-bbbbbbbbbbbbbbbb";
 await assert.rejects(()=>startLocalWorkspace(f.config),/foreign or incompatible/);assert.equal(f.deletions.length,0);
 await assert.rejects(()=>startLocalWorkspace({...f.config,vector:{...f.config.vector,embeddingUrl:"http://127.0.0.1:8092/"}}),/Runtime already belongs/);
 for(const vector of [{mode:"semantic-bge",url:"http://example.invalid:8000/",embeddingUrl:f.embedding.url},{mode:"semantic-bge",url:f.chroma.url,embeddingUrl:f.chroma.url},{mode:"semantic-bge",url:f.chroma.url,embeddingUrl:f.config.origin+"/"},{mode:"semantic-bge",url:f.chroma.url,embeddingUrl:"http://localhost:8092/"},{mode:"semantic-bge",url:f.chroma.url,embeddingUrl:f.embedding.url,model:"arbitrary"}])assert.throws(()=>validateLocalVector(vector,f.config.origin),/Explicit disabled vector/);
});

test("failed new semantic revision preserves previous complete collection; partial same ref stays untouched until explicit recovery",async t=>{
 const f=await fixture(t);let workspace=await startLocalWorkspace(f.config);
 const original=[...f.collections.values()][0],originalId=original.id,originalMetadata=JSON.stringify(original.metadata),originalRows=JSON.stringify(original.rows);
 await workspace.close();
 fs.appendFileSync(path.join(f.checkout,"processor.js"),"\n// candidate revision");f.git("add",".");f.git("commit","-qm","candidate");
 const ref=f.git("rev-parse","HEAD"),next={...f.config,source:{...f.config.source,ref}};
 // More than one new embedding batch, so partial candidate exists on failure.
 fs.writeFileSync(path.join(f.checkout,"added-long.md"),Array.from({length:9},(_,i)=>((i+" unique new material ").repeat(55))).join("\n"));
 f.git("add",".");f.git("commit","-qm","long candidate");
 next.source.ref=f.git("rev-parse","HEAD");const candidateRef=next.source.ref;
 f.setFailAt(f.embeds.length+2);
 await assert.rejects(()=>startLocalWorkspace(next),/Invalid BGE vectors\/model/);
 const {DatabaseSync}=require("node:sqlite"),priorDb=new DatabaseSync(path.join(f.config.runtimeDir,"workspace.sqlite"),{readOnly:true});
 try{
  assert.equal(priorDb.prepare("SELECT ref FROM local_knowledge_checkpoint WHERE slug=?").get(f.config.source.slug).ref,f.config.source.ref);
  assert.equal(priorDb.prepare("SELECT state FROM local_knowledge_checkpoint WHERE slug=?").get(f.config.source.slug).state,"ready");
  assert.equal(priorDb.prepare("SELECT ref FROM demo_graph_search_state WHERE slug=?").get(f.config.source.slug).ref,f.config.source.ref);
  assert.equal(priorDb.prepare("SELECT ref FROM local_index_manifest WHERE slug=?").get(f.config.source.slug).ref,f.config.source.ref);
  const persisted=priorDb.prepare("SELECT content FROM wiki_search WHERE path=?").get(f.config.source.slug+"/processor.js").content;assert(!persisted.startsWith("Source ref: "));assert(persisted.includes("orchidProcessor"));
 }finally{priorDb.close();}
 assert.equal(f.collections.size,2);assert.equal(original.id,originalId);assert.equal(JSON.stringify(original.metadata),originalMetadata);assert.equal(JSON.stringify(original.rows),originalRows);assert.equal(original.metadata.state,"complete");
 const candidate=[...f.collections.values()].find(c=>c.metadata.ref===candidateRef);assert(candidate);assert.equal(candidate.metadata.state,"building");assert(candidate.rows.length>0&&candidate.rows.length<candidate.metadata.expectedCount);
 const partialRows=JSON.stringify(candidate.rows),writes=f.upserts.length,promotions=f.promotions.length,embedCount=f.embeds.length;
 f.setFailAt(null);await assert.rejects(()=>startLocalWorkspace(next),/collection incomplete; explicit recovery required/);
 assert.equal(JSON.stringify(candidate.rows),partialRows);assert.equal(f.upserts.length,writes);assert.equal(f.promotions.length,promotions);assert.equal(f.embeds.length,embedCount);assert.deepEqual(f.deletions,[]);
 // Previously published SQLite state is preserved. Restart only with the explicitly reapproved old checkout,
 // which must be pinned to the actual previous commit before it can be served.
 f.git("checkout","--detach",f.config.source.ref);
 workspace=await startLocalWorkspace(f.config);const client=requests(f.config.origin);
 try{
  assert.equal(f.embeds.length,embedCount);assert.equal(f.upserts.length,writes);assert.equal(f.promotions.length,promotions);assert.equal(JSON.stringify(original.rows),originalRows);
  await client.setup(f.accessKey);const chat=(await (await client.post("/auth/chats/create")).json()).chat;
  const result=await (await client.post("/search",{question:"orchidProcessor flower",chatId:chat.id,requestId:randomUUID()})).json();assert.equal(result.retrievalStatus.vector,"ready");assert(result.citations.every(c=>c.ref===f.config.source.ref));
  assert.notEqual((await client.post("/source/read",{path:"orchid-project/processor.js",ref:candidateRef})).status,200);assert.deepEqual(f.deletions,[]);
 }finally{await workspace.close();}
});


test("legacy local semantic collection stays untouched during same-ref body contract migration; different artifact rebuilds, missing identity fails",async t=>{
 const f=await fixture(t);f.setArtifact(null);await assert.rejects(()=>startLocalWorkspace(f.config),/artifact identity/);assert.equal(f.collections.size,0);f.setArtifact(artifactDigest);
 let workspace=await startLocalWorkspace(f.config);await workspace.close();
 const first=[...f.collections.values()][0],legacyName=first.metadata.namespace+"-v-"+hash(f.config.source.slug+"\0"+f.config.source.ref).slice(0,32);
 // Fixture-only reconstruction of old contract. The real application must
 // never DELETE/rename the old collection; new name belongs to body-v2.
 f.collections.delete(first.name);first.name=legacyName;for(const k of ["artifactDigest","bodyContract","embeddedCount","reusedCount"])delete first.metadata[k];f.collections.set(legacyName,first);
 const legacy=JSON.stringify(first),start=f.embeds.length;
 workspace=await startLocalWorkspace(f.config);await workspace.close();
 assert.equal(f.collections.size,2);assert.equal(JSON.stringify(f.collections.get(legacyName)),legacy);
 const current=[...f.collections.values()].find(c=>c.name!==legacyName);assert.equal(current.metadata.reusedCount,0);assert.equal(f.embeds.slice(start).flat().length,current.rows.length);
 const verified=JSON.stringify(current),nextArtifact="b".repeat(64);f.setArtifact(nextArtifact);const changedStart=f.embeds.length;
 workspace=await startLocalWorkspace(f.config);await workspace.close();
 const next=[...f.collections.values()].find(c=>c.metadata.artifactDigest===nextArtifact);assert(next&&next.name!==current.name);assert.equal(next.metadata.reusedCount,0);assert.equal(f.embeds.slice(changedStart).flat().length,next.rows.length);assert.equal(JSON.stringify(current),verified);assert.equal(JSON.stringify(first),legacy);assert.deepEqual(f.deletions,[]);
});

test("prior chunk integrity mismatch fails before candidate creation, retaining prior source checkpoint and collection",async t=>{
 const f=await fixture(t);const workspace=await startLocalWorkspace(f.config);await workspace.close();
 const prior=[...f.collections.values()][0],saved=JSON.stringify(prior);
 fs.appendFileSync(path.join(f.checkout,"processor.js"),"\n// candidate");f.git("add",".");f.git("commit","-qm","candidate");
 const next={...f.config,source:{...f.config.source,ref:f.git("rev-parse","HEAD")}};
 f.setBadGet(true);await assert.rejects(()=>startLocalWorkspace(next),/chunk integrity mismatch/);
 assert.equal(f.collections.size,1);assert.equal(JSON.stringify(prior),saved);assert.deepEqual(f.deletions,[]);
 const {DatabaseSync}=require("node:sqlite"),db=new DatabaseSync(path.join(f.config.runtimeDir,"workspace.sqlite"),{readOnly:true});
 try{assert.equal(db.prepare("SELECT ref FROM local_knowledge_checkpoint WHERE slug=?").get(f.config.source.slug).ref,f.config.source.ref);}finally{db.close();}
 f.setBadGet(false);const retried=await startLocalWorkspace(next);await retried.close();assert.equal(f.collections.size,2);
});


test("local BGE artifact identity uses exact sorted bytes and approved dependency contract, rejects symlinks",t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),"pb-bge-fingerprint-"));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.mkdirSync(path.join(root,"onnx"));fs.writeFileSync(path.join(root,"onnx/model_quantized.onnx"),"synthetic model bytes");fs.writeFileSync(path.join(root,"config.json"),"synthetic config");
 const first=bgeArtifactIdentity(root,"3.8.1");assert.match(first,/^[a-f0-9]{64}$/);assert.equal(first,bgeArtifactIdentity(root,"3.8.1"));
 fs.writeFileSync(path.join(root,"onnx/model_quantized.onnx"),"synthetic model edit!");assert.notEqual(first,bgeArtifactIdentity(root,"3.8.1"));
 assert.throws(()=>bgeArtifactIdentity(root,"unknown"),/approved transformers/i);
 fs.symlinkSync(path.join(root,"config.json"),path.join(root,"alias"));assert.throws(()=>bgeArtifactIdentity(root,"3.8.1"),/invalid artifact/i);
});
