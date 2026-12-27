"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const {normalizeConfigEnv}=require("../demo/config-env");

test("hosted BGE wrapper retains explicit alias compatibility",async()=>{
 const {workerOptions}=await import("../runtime/bge-worker.mjs");
 assert.deepEqual(workerOptions(normalizeConfigEnv({DEMO_BGE_MODEL_DIR:"/legacy"})),{modelDir:"/legacy",localArtifactIdentity:false});
 assert.deepEqual(workerOptions(normalizeConfigEnv({DEMO_BGE_MODEL_DIR:"/legacy",EMBEDDING_MODEL_DIR:"",PB_LOCAL_BGE_ARTIFACT_IDENTITY:"1"})),{modelDir:"",localArtifactIdentity:true});
 const wrapper=fs.readFileSync(path.join(__dirname,"../demo/bge-worker.mjs"),"utf8");
 assert.match(wrapper,/startBgeWorker\(workerOptions\(configEnv.normalizeConfigEnv\(process.env\)\)\)/);
});
