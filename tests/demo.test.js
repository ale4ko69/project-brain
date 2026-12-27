"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{DatabaseSync}=require("node:sqlite");
const {createKnowledge,lexicalVector}=require("../runtime/knowledge");
const {createPrivateChroma}=require("../runtime/vector");
const fs=require("node:fs");
test("SQLite FTS and actual source graph reconciled through demo adapter; vector injected",async()=>{
 const db=new DatabaseSync(":memory:");
 const vector={replace:async()=>{},search:async()=>["alpha/one.js","beta/private.js"]};
 try{
  const knowledge=createKnowledge(db,{vectorAdapter:vector});
  await knowledge.index("alpha",[{relativePath:"one.js",content:"const beta=require('./two');\nsynthetic useful",hash:"1"},{relativePath:"two.js",content:"module.exports={}; synthetic useful",hash:"2"}],"a".repeat(40));
  const result=await knowledge.search("alpha","synthetic useful");
  assert.equal(result.status,"retrieval-only");assert.equal(result.answer,null);
  assert.equal(result.graph[0].target,"alpha/two.js");assert(result.citations.every(c=>c.path.startsWith("alpha/")));
  await knowledge.index("alpha",[{relativePath:"one.js",content:"synthetic changed",hash:"3"}],"b".repeat(40));
  const next=await knowledge.search("alpha","synthetic changed");
  assert.equal(next.graph.length,0);assert(next.citations.every(c=>c.path!=="alpha/two.js"));
 }finally{db.close();}
});
test("Chroma URL refuses non-loopback and lexical vector deterministic",()=>{
 assert.throws(()=>createPrivateChroma("https://example.invalid/"),/loopback/);
 assert.deepEqual(lexicalVector("abc test"),lexicalVector("abc test"));assert.equal(lexicalVector("abc test").length,256);
});
test("private Chroma HTTP adapter builds scoped requests and confirms count using injected transport",async()=>{
 let collection=null,stored=[],calls=[];
 const transport=async(url,opts)=>{
  const route=new URL(url).pathname;
  assert.equal(new URL(url).hostname,"127.0.0.1");
  assert.equal(opts.redirect,"error");
  const body=opts.body?JSON.parse(opts.body):null;
  calls.push([opts.method,route]);
  function response(status,data){return new Response(JSON.stringify(data),{status});}
  if(opts.method==="GET"&&route.endsWith("/ai-brain-demo-alpha"))return collection?response(200,collection):response(404,{});
  if(opts.method==="POST"&&route.endsWith("/collections")){
   assert.equal(body.name,"ai-brain-demo-alpha");collection={id:"fixture-id"};return response(200,collection);
  }
  if(route.endsWith("/upsert")){assert.equal(body.embeddings[0].length,256);assert.equal(body.metadatas[0].path,"alpha/one");stored=body.metadatas;return response(200,{});}
  if(route.endsWith("/count"))return response(200,stored.length);
  if(route.endsWith("/query"))return response(200,{metadatas:[stored]});
  throw Error("Unexpected request");
 };
 const vector=createPrivateChroma("http://127.0.0.1:8000",{request:transport});
 await vector.replace("alpha","a".repeat(40),[{path:"alpha/one",content:"fixture"}]);
 assert.deepEqual(await vector.search("alpha","fixture"),["alpha/one"]);
 assert.equal(calls.length,7);
});
test("BGE adapter rejects wrong model, restricts loopback and validates dimensions without network",async()=>{
 const {createBgeEmbedding,splitEmbeddingChunks}=require("../runtime/semantic");
 assert.throws(()=>createBgeEmbedding("http://example.invalid/"),/loopback/);
 const normalized=Array(384).fill(0);normalized[0]=1;
 const request=async(url,opts)=>{assert.equal(url,"http://127.0.0.1:8092/embed");assert.equal(opts.redirect,"error");return new Response(JSON.stringify({vectors:[normalized],dims:384,model:"Xenova/bge-small-en-v1.5"}));};
 const embed=createBgeEmbedding("http://127.0.0.1:8092",{request});
 assert.deepEqual(await embed.embed(["question"],{query:true}),[normalized]);
 await assert.rejects(()=>embed.embed(["x".repeat(1401)]),/Invalid/);
 assert.equal(splitEmbeddingChunks("x".repeat(3000)).length,3);
 const bad=createBgeEmbedding("http://127.0.0.1:8092",{request:async()=>new Response(JSON.stringify({vectors:[normalized],dims:384,model:"wrong"}))});
 await assert.rejects(()=>bad.embed(["test"]),/Invalid BGE/);
});
test("full measured Fabric BGE chunk count fits explicit cap; lexical unchanged",()=>{
 const {assertVectorBudget}=require("../runtime/vector");
 assert.doesNotThrow(()=>assertVectorBudget(2411,true));
 assert.doesNotThrow(()=>assertVectorBudget(2600,true));
 assert.throws(()=>assertVectorBudget(2601,true),/budget/);
 assert.doesNotThrow(()=>assertVectorBudget(2000,false));
 assert.throws(()=>assertVectorBudget(2001,false),/budget/);
});
test("knowledge and semantic vector adapters are neutral runtime modules",()=>{
 const fs=require("node:fs"),path=require("node:path"),root=path.resolve(__dirname,"..");
 assert.equal(typeof require("../runtime/knowledge").createKnowledge,"function");
 assert.equal(typeof require("../runtime/semantic").createBgeEmbedding,"function");
 assert.equal(typeof require("../runtime/vector").createPrivateChroma,"function");
 assert(fs.readFileSync(path.join(root,"runtime/bge-worker.mjs"),"utf8").includes('import semantic from "./semantic.js";'));
 for(const name of ["knowledge.js","semantic.js","vector.js"]){
  assert(fs.statSync(path.join(root,"runtime",name)).isFile());
  assert(!fs.existsSync(path.join(root,"demo",name)));
 }
});
