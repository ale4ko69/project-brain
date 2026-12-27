"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{DatabaseSync}=require("node:sqlite");
const {createKnowledge,lexicalVector}=require("../runtime/knowledge");
const {createPrivateChroma}=require("../runtime/vector");
const fs=require("node:fs");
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
test("hosted embedding wrapper imports the neutral runtime",()=>{const path=require("node:path"),root=path.resolve(__dirname,"..");
 assert(fs.readFileSync(path.join(root,"demo/bge-worker.mjs"),"utf8").includes('from "../runtime/bge-worker.mjs";'));
});
