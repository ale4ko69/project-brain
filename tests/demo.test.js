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
test("demo HTTP handler denies wrong token and exposes only retrieval route without opening a port",async()=>{
 const {createHandler}=require("../demo");
 const token="a".repeat(64);let queries=0;
 const handler=createHandler({token,knowledge:{search:async()=>{queries++;return {status:"retrieval-only",answer:null};}}});
 async function request(auth,url="/search"){
  let status,raw;
  const req={method:"POST",url,headers:{authorization:auth,"content-type":"application/json"},async *[Symbol.asyncIterator](){yield '{"question":"fixture"}';}};
  const res={setHeader(){},writeHead(code){status=code;},end(v){raw=v;}};
  await handler(req,res);return {status,body:JSON.parse(raw)};
 }
 assert.equal((await request("Bearer wrong")).status,401);
 assert.equal((await request("Bearer "+token,"/admin")).status,404);
 assert.equal((await request("Bearer "+token)).status,200);
 assert.equal(queries,1);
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
test("retained original chat preview markup and strict static asset allowlist; no legacy scripts",async()=>{
 const {createHandler}=require("../demo");
 const handler=createHandler({token:"a".repeat(64),knowledge:{search:()=>{throw Error("must not query");}}});
 async function request(url){
  let status,raw,headers={};
  await handler({method:"GET",url,headers:{}},{setHeader(key,val){headers[key]=val;},writeHead(code,h){status=code;Object.assign(headers,h);},end(v){raw=v;}});
  return {status,raw,headers};
 }
 const html=await request("/preview");assert.equal(html.status,200);
 assert(html.raw.includes('id="chatComposerForm"'));assert(html.raw.includes('id="dbSidebar"'));assert(html.raw.includes("Private demo preview"));
 assert.equal((html.raw.match(/<script\b/g)||[]).length,1);
 assert(html.raw.includes('src="/preview-assets/preview.js"'));
 assert(!html.raw.includes("assets/chat.js"));assert(!html.raw.includes("shoelace-autoloader"));assert(!html.raw.includes("GitHub OAuth"));
 assert(html.headers["Content-Security-Policy"].includes("script-src 'self'"));
 const script=await request("/preview-assets/preview.js");assert.equal(script.status,200);assert(script.raw.includes('fetch("/search"'));assert(!script.raw.includes("innerHTML"));
 assert.equal((await request("/preview-assets/style.css")).status,200);
 assert.equal((await request("/preview-assets/../index.js")).status,401);
 assert.equal((await request("/dashboard.html")).status,401);
});
test("indexed file viewer returns exact approved path and current ref only, rejects traversal/private/stale",async()=>{
 const db=new DatabaseSync(":memory:");try{
 const vector={replace:async()=>{},search:async()=>[]};
 const knowledge=createKnowledge(db,{vectorAdapter:vector});
 await knowledge.index("alpha",[{relativePath:"README.md",content:"<script>not executable</script>\nfixture",hash:"1"}],"a".repeat(40));
 await knowledge.index("beta",[{relativePath:"secret.txt",content:"private fixture",hash:"2"}],"b".repeat(40));
 const row=knowledge.readIndexedFile("alpha","alpha/README.md","a".repeat(40));
 assert.equal(row.kind,"indexed-snapshot");assert(row.text.includes("<script>not executable</script>"));assert.equal(row.snapshotLineStart,1);
 for(const p of ["alpha/../beta/secret.txt","beta/secret.txt","alpha/missing","/alpha/README.md","alpha\\README.md"])assert.throws(()=>knowledge.readIndexedFile("alpha",p,"a".repeat(40)));
 assert.throws(()=>knowledge.readIndexedFile("alpha","alpha/README.md","c".repeat(40)));
 }finally{db.close();}
});
test("explicit answer mode defaults to retrieval; no AI call unless selected and configured",async()=>{
 const {createHandler}=require("../demo");let reads=0,calls=0;
 const token="a".repeat(64),knowledge={search:async()=>{reads++;return {status:"retrieval-only",answer:null,citations:[]};}};
 const chat={answer:async()=>{calls++;return {status:"grounded-ai",answer:"fixture"};}};
 const make=(withChat=true)=>createHandler({token,knowledge,chat:withChat?chat:null});
 async function request(handler,mode){
  let status,raw;const body={question:"fixture"};if(mode!==undefined)body.mode=mode;
  await handler({method:"POST",url:"/search",headers:{"content-type":"application/json","authorization":"Bearer "+token},async *[Symbol.asyncIterator](){yield JSON.stringify(body);}},{setHeader(){},writeHead(code){status=code;},end(v){raw=v;}});
  return {status,result:JSON.parse(raw)};
 }
 assert.equal((await request(make())).result.status,"retrieval-only");assert.equal(calls,0);
 assert.equal((await request(make(),"retrieval")).result.status,"retrieval-only");assert.equal(calls,0);
 assert.equal((await request(make(false),"ai")).status,503);assert.equal(calls,0);
 assert.equal((await request(make(),"unknown")).status,400);assert.equal(calls,0);
 assert.equal((await request(make(),"ai")).result.status,"grounded-ai");assert.equal(calls,1);assert.equal(reads,2);
});
test("knowledge and semantic vector adapters are neutral runtime modules",()=>{
 const fs=require("node:fs"),path=require("node:path"),root=path.resolve(__dirname,"..");
 assert.equal(typeof require("../runtime/knowledge").createKnowledge,"function");
 assert.equal(typeof require("../runtime/semantic").createBgeEmbedding,"function");
 assert.equal(typeof require("../runtime/vector").createPrivateChroma,"function");
 assert(fs.readFileSync(path.join(root,"runtime/bge-worker.mjs"),"utf8").includes('import semantic from "./semantic.js";'));
 assert(fs.readFileSync(path.join(root,"demo/bge-worker.mjs"),"utf8").includes('from "../runtime/bge-worker.mjs";'));
 for(const name of ["knowledge.js","semantic.js","vector.js"]){
  assert(fs.statSync(path.join(root,"runtime",name)).isFile());
  assert(!fs.existsSync(path.join(root,"demo",name)));
 }
});
