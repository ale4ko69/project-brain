"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path"),{createHash}=require("node:crypto"),{execFileSync}=require("node:child_process"),{DatabaseSync}=require("node:sqlite");
const {createApprovedGitHubSync}=require("../standalone/approved-github-sync");
const {stageSnapshot,stageFixedCandidate,stageObservedFabricCandidate,readFabricPrior}=require("../tools/stage-public-project-brain"),{sourceManifest}=require("../shared/local-index-manifest"),{loadApprovedGitSource}=require("../shared/approved-git-source"),{BGE_MODEL,splitEmbeddingChunks}=require("../runtime/semantic");
const F="ai-agent-fabric",B="project-brain",ORIGIN="https://github.com/ale4ko69/ai-agent-fabric.git",BRAIN_ORIGIN="https://github.com/ale4ko69/project-brain.git",hash=x=>createHash("sha256").update(x).digest("hex"),artifactDigest="a".repeat(64);
const response=(v,status=200)=>new Response(JSON.stringify(v),{status,headers:{"Content-Type":"application/json"}});
function fixture(t){
 const parent=fs.mkdtempSync(path.join(os.tmpdir(),"pb-hosted-stage-"));t.after(()=>fs.rmSync(parent,{recursive:true,force:true}));const checkout=path.join(parent,"repo");fs.mkdirSync(checkout);
 const git=(...args)=>execFileSync("/usr/bin/git",args,{cwd:checkout,encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim();
 git("init","-q");git("config","user.name","fixture");git("config","user.email","fixture@example.invalid");git("remote","add","origin",ORIGIN);
 fs.writeFileSync(path.join(checkout,"README.md"),"Orchid initial source.");fs.writeFileSync(path.join(checkout,"architecture.md"),"Stable module evidence.");git("add",".");git("commit","-qm","initial");
 const ref=()=>git("rev-parse","HEAD"),snapshot=()=>loadApprovedGitSource({approvedSource:true,slug:F,sourceRoot:checkout,checkoutDir:checkout,ref:ref(),expectedOrigin:ORIGIN}),expected=s=>({slug:s.slug,origin:ORIGIN,ref:s.ref,combinedManifest:sourceManifest(s.slug,s.files).digest,files:s.files.length,bodyChunks:s.files.reduce((n,f)=>n+splitEmbeddingChunks(f.content).length,0)});
 const collections=new Map(),byId=new Map(),embedded=[],writes=[];let beforeUpsert=null;
 const request=async(url,opts)=>{assert.equal(new URL(url).origin,"http://127.0.0.1:8000");const parts=new URL(url).pathname.split("/collections")[1].split("/").filter(Boolean),method=opts.method,body=opts.body?JSON.parse(opts.body):null;assert.notEqual(method,"DELETE");
  if(method==="GET"&&parts.length===1){const c=collections.get(parts[0]);return c?response(c):response({},404);}
  if(method==="POST"&&!parts.length){assert(!collections.has(body.name));assert.equal(body.get_or_create,false);const c={name:body.name,id:"collection-"+collections.size,metadata:body.metadata,dimension:null,rows:[]};collections.set(c.name,c);byId.set(c.id,c);writes.push(["create",c.name]);return response(c);}
  const c=byId.get(parts[0]);assert(c);
  if(method==="GET"&&parts[1]==="count")return response(c.rows.length);
  if(method==="POST"&&parts[1]==="upsert"){if(beforeUpsert)await beforeUpsert(c);body.ids.forEach((id,i)=>c.rows.push({id,meta:body.metadatas[i],vector:body.embeddings[i]}));c.dimension=384;writes.push(["upsert",c.name]);return response({});}
  if(method==="POST"&&parts[1]==="get"){const rows=c.rows.filter(r=>body.ids.includes(r.id));return response({ids:rows.map(r=>r.id),metadatas:rows.map(r=>r.meta),embeddings:rows.map(r=>r.vector)});}
  if(method==="PUT"){c.metadata=body.new_metadata;writes.push(["complete",c.name]);return response({});}
  throw Error("Unexpected synthetic Chroma operation");
 };
 const embeddingRequest=async(url,opts)=>{assert.equal(new URL(url).origin,"http://127.0.0.1:8001");if(opts.method==="GET")return response({ready:true,model:BGE_MODEL,dims:384,artifactDigest});const texts=JSON.parse(opts.body).texts;embedded.push(...texts);return response({model:BGE_MODEL,dims:384,artifactDigest,vectors:texts.map(()=>[1,...Array(383).fill(0)])});};
 const vector={mode:"semantic-bge",url:"http://127.0.0.1:8000/",embeddingUrl:"http://127.0.0.1:8001/"};
 return {parent,checkout,git,snapshot,expected,vector,request,embeddingRequest,embedded,writes,collections,upsertHook:f=>beforeUpsert=f};
}
test("explicit same-pin candidate and changed Fabric immutable stage retain prior serving source and reuse unchanged BGE bodies",{skip:process.platform!=="linux",timeout:15000},async t=>{
 const f=fixture(t),first=await f.snapshot(),approved=f.expected(first),dir=path.join(f.parent,"first"),args={vector:f.vector,request:f.request,embeddingRequest:f.embeddingRequest};
 const old=await stageFixedCandidate({...args,expected:approved,checkoutDir:f.checkout,outputDir:dir,authorize:()=>true});
 const oldBytes=fs.readFileSync(path.join(dir,"knowledge.sqlite")),oldProof=fs.readFileSync(path.join(dir,"source-proof.json")),prior={directory:dir,expected:approved,proofSha256:old.proofSha256};
 assert.equal(f.embedded.length,2);assert.equal(readFabricPrior(prior,{...approved,ref:"e".repeat(40)}).files.length,2);
 // Existing serving knowledge and private chat data are separate, never copied.
 const serving=new DatabaseSync(path.join(dir,"knowledge.sqlite"),{readOnly:true}),control=new DatabaseSync(":memory:");t.after(()=>{serving.close();control.close();});control.exec("CREATE TABLE demo_invitations(subject TEXT);INSERT INTO demo_invitations VALUES('private synthetic owner');CREATE TABLE demo_chats(title TEXT);INSERT INTO demo_chats VALUES('private chat')");
 assert.equal(serving.prepare("SELECT ref FROM local_knowledge_checkpoint").get().ref,first.ref);
 await assert.rejects(()=>stageSnapshot({...args,snapshot:first,origin:ORIGIN,expected:approved,outputDir:path.join(f.parent,"no-op"),previous:prior}));assert.equal(fs.existsSync(path.join(f.parent,"no-op")),false);assert.equal(f.embedded.length,2);
 const bare=path.join(f.parent,"synthetic-origin.git"),managed=path.join(f.parent,"managed");fs.mkdirSync(managed,{mode:0o700});
 execFileSync("/usr/bin/git",["clone","-q","--bare",f.checkout,bare]);const updateRemote=()=>execFileSync("/usr/bin/git",["--git-dir="+bare,"fetch","-q",f.checkout,"+HEAD:refs/heads/main"]);updateRemote();
 const calls=[],gitAt=(cwd,args)=>execFileSync("/usr/bin/git",args,{cwd,encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim();
 const originSync=createApprovedGitHubSync({runtimeDir:managed,execute:async({directory,args,authorize})=>{assert(authorize());calls.push(args[0]);if(args[0]==="init")return gitAt(directory,args);if(args[0]==="ls-remote"){assert.deepEqual(args,["ls-remote","--exit-code","--refs",ORIGIN,"refs/heads/main"]);return gitAt(bare,["rev-parse","refs/heads/main"])+"\trefs/heads/main";}assert.equal(args[0],"fetch");assert.equal(args.at(-2),ORIGIN);return gitAt(directory,[...args.slice(0,-2),"file://"+bare,args.at(-1)]);}});
 const policy={sourceId:"ce762f36-7c48-474d-a15e-cac2aa01ec02",origin:ORIGIN,branch:"main",mode:"explicit-tracked-candidate"},observedArgs={...args,policy,previous:prior,checkoutDir:f.checkout,originSync,authorize:()=>true};
 const unchanged=await stageObservedFabricCandidate({...observedArgs,expected:approved,outputDir:path.join(f.parent,"remote-unchanged")});assert.deepEqual(unchanged,{state:"unchanged",ref:first.ref,blobReads:{read:0,reused:0}});assert.deepEqual(calls,["init","ls-remote"]);assert.equal(fs.existsSync(path.join(f.parent,"remote-unchanged")),false);assert.equal(f.embedded.length,2);
 fs.writeFileSync(path.join(f.checkout,"README.md"),"Orchid updated source.");f.git("add",".");f.git("commit","-qm","update");updateRemote();const second=await f.snapshot(),next=f.expected(second),nextDir=path.join(f.parent,"candidate");
 let entered,release;const started=new Promise(r=>entered=r);f.upsertHook(async()=>{entered();await new Promise(r=>release=r);});
 const building=stageObservedFabricCandidate({...observedArgs,expected:next,outputDir:nextDir});await started;
 assert.equal(serving.prepare("SELECT ref FROM local_knowledge_checkpoint").get().ref,first.ref);assert.equal(serving.prepare("SELECT content FROM wiki_search WHERE path=?").get(F+"/README.md").content,"Orchid initial source.");assert.equal(fs.existsSync(path.join(nextDir,"source-proof.json")),false);assert.equal([...f.collections.values()][0].metadata.state,"complete");
 release();const staged=await building;f.upsertHook(null);assert.equal(staged.proof.namespace,old.proof.namespace);assert.notEqual(staged.proof.vectorProof.collectionIdentityHash,old.proof.vectorProof.collectionIdentityHash);assert.equal(f.embedded.length,3,"only changed body embedded");assert.equal(staged.proof.ref,second.ref);assert.equal(staged.state,"staged");assert.deepEqual(staged.blobReads,{read:1,reused:1});assert.deepEqual(calls,["init","ls-remote","ls-remote","fetch"]);
 assert.deepEqual(fs.readFileSync(path.join(dir,"knowledge.sqlite")),oldBytes);assert.deepEqual(fs.readFileSync(path.join(dir,"source-proof.json")),oldProof);assert.equal(control.prepare("SELECT title FROM demo_chats").get().title,"private chat");
 const nextDb=new DatabaseSync(path.join(nextDir,"knowledge.sqlite"),{readOnly:true});try{assert.equal(nextDb.prepare("SELECT content FROM wiki_search WHERE path=?").get(F+"/README.md").content,"Orchid updated source.");assert.equal(nextDb.prepare("SELECT count(*) n FROM sqlite_master WHERE name IN ('demo_chats','demo_invitations')").get().n,0);}finally{nextDb.close();}
 const nextPrior={directory:nextDir,expected:next,proofSha256:staged.proofSha256};
 // A failed candidate cannot activate or delete the old verified collection.
 fs.writeFileSync(path.join(f.checkout,"README.md"),"Orchid third source.");f.git("add",".");f.git("commit","-qm","third");const third=await f.snapshot(),thirdExpected=f.expected(third);let authorized=true;
 f.upsertHook(()=>{authorized=false;});await assert.rejects(()=>stageSnapshot({...args,snapshot:third,origin:ORIGIN,expected:thirdExpected,outputDir:path.join(f.parent,"held"),previous:nextPrior,authorize:()=>authorized}));assert.equal(fs.existsSync(path.join(f.parent,"held","source-proof.json")),false);assert.deepEqual(fs.readFileSync(path.join(dir,"knowledge.sqlite")),oldBytes);assert.equal([...f.collections.values()][0].metadata.state,"complete");assert.equal([...f.collections.values()][1].metadata.state,"complete");
 const wrong={...approved,slug:B,origin:BRAIN_ORIGIN};await assert.rejects(()=>stageFixedCandidate({...args,expected:wrong,checkoutDir:f.checkout,outputDir:path.join(f.parent,"unreviewed-brain"),authorize:()=>true}));assert.equal(fs.existsSync(path.join(f.parent,"unreviewed-brain")),false);
});
test("explicit same-pin repair uses a new namespace; forged private tables and path aliases cannot seed increment",{skip:process.platform!=="linux"},async t=>{
 const f=fixture(t),snapshot=await f.snapshot(),expected=f.expected(snapshot),args={vector:f.vector,request:f.request,embeddingRequest:f.embeddingRequest,expected,checkoutDir:f.checkout,authorize:()=>true},original=path.join(f.parent,"original"),repair=path.join(f.parent,"repair");
 const a=await stageFixedCandidate({...args,outputDir:original}),old=fs.readFileSync(path.join(original,"knowledge.sqlite")),oldName=[...f.collections.keys()][0],oldWrites=f.writes.filter(x=>x[1]===oldName).length;
 const b=await stageFixedCandidate({...args,outputDir:repair});assert.equal(b.proof.ref,a.proof.ref);assert.notEqual(a.proof.namespace,b.proof.namespace);assert.notEqual(a.proof.vectorProof.collectionIdentityHash,b.proof.vectorProof.collectionIdentityHash);assert.equal(f.writes.filter(x=>x[1]===oldName).length,oldWrites);assert.deepEqual(fs.readFileSync(path.join(original,"knowledge.sqlite")),old);assert.equal(f.collections.get(oldName).metadata.state,"complete");
 const forged=path.join(f.parent,"forged");fs.mkdirSync(forged,{mode:0o700});const file=path.join(forged,"knowledge.sqlite");fs.copyFileSync(path.join(original,"knowledge.sqlite"),file);fs.chmodSync(file,0o600);
 const db=new DatabaseSync(file);db.exec("CREATE TABLE private_owner_history(secret TEXT);INSERT INTO private_owner_history VALUES('forged private data')");db.close();
 const bytes=fs.readFileSync(file),proof={...a.proof,db:{...a.proof.db,sha256:hash(bytes),bytes:bytes.length}},raw=Buffer.from(JSON.stringify(proof));fs.writeFileSync(path.join(forged,"source-proof.json"),raw,{mode:0o600});
 assert.throws(()=>readFabricPrior({directory:forged,expected,proofSha256:hash(raw)},{...expected,ref:"e".repeat(40)}),/pure knowledge/);
 const alias=path.join(f.parent,"alias");fs.symlinkSync(original,alias);assert.throws(()=>readFabricPrior({directory:alias,expected,proofSha256:a.proofSha256},{...expected,ref:"e".repeat(40)}));
});
