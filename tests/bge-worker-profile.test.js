"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const {normalizeConfigEnv}=require("../demo/config-env");

test("local BGE launcher uses only canonical environment; hosted wrapper retains explicit alias compatibility", async()=>{
 const {workerOptions,createBgeWorker}=await import("../runtime/bge-worker.mjs");
 assert.deepEqual(workerOptions({DEMO_BGE_MODEL_DIR:"/legacy"}),{modelDir:undefined,localArtifactIdentity:false});
 assert.deepEqual(workerOptions(normalizeConfigEnv({DEMO_BGE_MODEL_DIR:"/legacy"})),{modelDir:"/legacy",localArtifactIdentity:false});
 assert.deepEqual(workerOptions(normalizeConfigEnv({DEMO_BGE_MODEL_DIR:"/legacy",EMBEDDING_MODEL_DIR:"",PB_LOCAL_BGE_ARTIFACT_IDENTITY:"1"})),{modelDir:"",localArtifactIdentity:true});
 assert.equal(require("../package.json").scripts.embedding,"node runtime/bge-worker.mjs");
 let called=false;
 await assert.rejects(createBgeWorker(workerOptions({DEMO_BGE_MODEL_DIR:"/legacy"}),async()=>{called=true;}),/Explicit local model directory required/);
 assert.equal(called,false);
 const source=fs.readFileSync(path.join(__dirname,"../runtime/bge-worker.mjs"),"utf8");
 assert(!source.includes("config-env"));
 assert(!source.includes("DEMO_BGE_"));
 const wrapper=fs.readFileSync(path.join(__dirname,"../demo/bge-worker.mjs"),"utf8");
 assert.match(wrapper,/startBgeWorker\(workerOptions\(configEnv.normalizeConfigEnv\(process.env\)\)\)/);
});

test("neutral BGE worker retains bounded offline inference contract via fake transformer",async(t)=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"pb-bge-test-"));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const model="Xenova/bge-small-en-v1.5";
 const root=path.join(dir,model);
 fs.mkdirSync(path.join(root,"onnx"),{recursive:true});
 fs.writeFileSync(path.join(root,"config.json"),"{}");
 fs.writeFileSync(path.join(root,"onnx/model_quantized.onnx"),"synthetic");
 const environment={};
 let calls=0;
 const {createBgeWorker}=await import("../runtime/bge-worker.mjs");
 const server=await createBgeWorker({modelDir:dir},async()=>({env:environment,pipeline:async(kind,id,options)=>{
  assert.equal(kind,"feature-extraction");assert.equal(id,model);
  assert.deepEqual(options,{dtype:"q8",device:"cpu",local_files_only:true});
  assert.equal(environment.allowRemoteModels,false);assert.equal(environment.allowLocalModels,true);
  assert.equal(environment.localModelPath,dir+path.sep);
  return async(texts,options)=>{calls++;assert.deepEqual(options,{pooling:"cls",normalize:true});return {tolist:()=>texts.map(()=>Array(384).fill(0.5))};};
 }}));
 assert.equal(server.listening,false);
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const url="http://127.0.0.1:"+server.address().port;
 assert.deepEqual(await (await fetch(url+"/health")).json(),{ready:true,model,dims:384});
 const post=texts=>fetch(url+"/embed",{method:"POST",body:JSON.stringify({texts})});
 assert.equal((await post(["x".repeat(1501)])).status,400);
 assert.equal(calls,0);
 const answer=await (await post(["approved fixture"])).json();
 assert.equal(answer.vectors[0].length,384);assert.equal(answer.model,model);assert.equal(answer.dims,384);assert.equal(calls,1);
 assert.equal((await fetch(url+"/unknown")).status,404);
});
