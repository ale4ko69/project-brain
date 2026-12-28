"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path"),{createHash}=require("node:crypto"),{DatabaseSync}=require("node:sqlite");
const {stageSnapshot,stagePublicProjectBrain}=require("../tools/stage-public-project-brain"),{sourceManifest}=require("../shared/local-index-manifest"),{BGE_MODEL}=require("../runtime/semantic");
const hash=x=>createHash("sha256").update(x).digest("hex"),artifactDigest="a".repeat(64);
function fixture(t){
 const parent=fs.mkdtempSync(path.join(os.tmpdir(),"pb-reviewed-stage-"));t.after(()=>fs.rmSync(parent,{recursive:true,force:true}));const files=[{relativePath:"README.md",content:"Orchid documentation.",hash:hash("Orchid documentation.")}],slug="project-brain",ref="c".repeat(40),origin="https://example.invalid/source.git",snapshot={slug,ref,files},expected={slug,ref,origin,files:1,bodyChunks:1,combinedManifest:sourceManifest(slug,files).digest};
 const headers={"Content-Type":"application/json"},response=(value,status=200)=>new Response(JSON.stringify(value),{status,headers});let collection=null,embeds=0,broken=false;const calls=[];
 const request=async(url,opts)=>{const {method}=opts,pathname=new URL(url).pathname,parts=pathname.split("/collections")[1].split("/").filter(Boolean),body=opts.body?JSON.parse(opts.body):null;calls.push(method);assert.equal(new URL(url).origin,"http://127.0.0.1:8000");assert.notEqual(method,"DELETE");
  if(method==="GET"&&parts.length===1)return collection&&parts[0]===collection.name?response(collection):response({},404);
  if(method==="POST"&&!parts.length){assert(!collection);assert.equal(body.get_or_create,false);collection={name:body.name,id:"synthetic-new-collection",metadata:body.metadata,dimension:null,rows:[]};return response(collection);}
  assert.equal(parts[0],collection.id);
  if(method==="GET"&&parts[1]==="count")return response(collection.rows.length);
  if(method==="POST"&&parts[1]==="upsert"){body.ids.forEach((id,i)=>collection.rows.push({id,meta:body.metadatas[i],vector:body.embeddings[i]}));collection.dimension=384;return response({});}
  if(method==="POST"&&parts[1]==="get"){const rows=collection.rows.filter(r=>body.ids.includes(r.id));return response({ids:rows.map(r=>r.id),metadatas:rows.map(r=>broken?{...r.meta,chunkHash:"f".repeat(64)}:r.meta),embeddings:rows.map(r=>r.vector)});}
  if(method==="PUT"){collection.metadata=body.new_metadata;return response({});}throw Error("unexpected");
 };
 const embeddingRequest=async(url,opts)=>{assert.equal(new URL(url).origin,"http://127.0.0.1:8001");if(opts.method==="GET")return response({ready:true,model:BGE_MODEL,dims:384,artifactDigest});embeds++;return response({model:BGE_MODEL,dims:384,artifactDigest,vectors:JSON.parse(opts.body).texts.map(()=>[1,...Array(383).fill(0)])});};
 const outputDir=path.join(parent,"stage"),args={snapshot,origin,expected,outputDir,vector:{mode:"semantic-bge",url:"http://127.0.0.1:8000/",embeddingUrl:"http://127.0.0.1:8001/"},request,embeddingRequest};
 return {parent,outputDir,args,calls,embeds:()=>embeds,collection:()=>collection,break:()=>broken=true};
}
test("strict private stage publishes checksummed exact SQLite and immutable vector proof; never overwrites",async t=>{
 const f=fixture(t),{proof,proofSha256}=await stageSnapshot(f.args),raw=fs.readFileSync(path.join(f.outputDir,"source-proof.json")),file=path.join(f.outputDir,"knowledge.sqlite");
 assert.equal(hash(raw),proofSha256);assert.deepEqual(JSON.parse(raw),proof);assert.equal(proof.db.sha256,hash(fs.readFileSync(file)));assert.equal(proof.vectorProof.count,1);assert.equal(proof.vectorProof.namespace,proof.namespace);assert.equal(f.collection().metadata.state,"complete");assert.equal(f.embeds(),1);
 assert.equal(fs.statSync(f.outputDir).mode&0o777,0o700);assert.equal(fs.statSync(file).mode&0o777,0o600);
 const db=new DatabaseSync(file,{readOnly:true});try{assert.equal(db.prepare("SELECT content FROM wiki_search").get().content,"Orchid documentation.");assert.equal(db.prepare("SELECT state FROM local_knowledge_checkpoint").get().state,"ready");assert.equal(db.prepare("SELECT count(*) n FROM sqlite_master WHERE name LIKE '%history%'").get().n,0);}finally{db.close();}
 const calls=f.calls.length;await assert.rejects(()=>stageSnapshot(f.args));assert.equal(f.calls.length,calls);assert.equal(hash(fs.readFileSync(file)),proof.db.sha256);
});
test("bad source, foreign service, and tampered vector rows cannot publish readiness",async t=>{
 const f=fixture(t);await assert.rejects(()=>stageSnapshot({...f.args,expected:{...f.args.expected,combinedManifest:"f".repeat(64)}}));await assert.rejects(()=>stageSnapshot({...f.args,vector:{...f.args.vector,url:"https://example.invalid/"}}));assert.equal(fs.existsSync(f.outputDir),false);assert.equal(f.calls.length,0);
 f.break();await assert.rejects(()=>stageSnapshot(f.args));assert.equal(fs.existsSync(path.join(f.outputDir,"source-proof.json")),false);assert.equal(f.collection().metadata.state,"building");assert(!f.calls.includes("DELETE"));
 await assert.rejects(()=>stagePublicProjectBrain({checkoutDir:f.parent,outputDir:path.join(f.parent,"foreign"),chromaUrl:"http://127.0.0.1:8000/",bgeUrl:"http://127.0.0.1:8001/"}));assert.equal(fs.existsSync(path.join(f.parent,"foreign")),false);
});
