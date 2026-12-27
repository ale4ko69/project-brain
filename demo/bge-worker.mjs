import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import configEnv from "./config-env.js";
import { env, pipeline } from "@huggingface/transformers";
// VM-only. Explicit preacquired and reviewed BGE model artifacts. No fetch.
const dir=configEnv.normalizeConfigEnv(process.env).EMBEDDING_MODEL_DIR;
if(!dir||!path.isAbsolute(dir)||!fs.statSync(dir).isDirectory())throw Error("Explicit local model directory required");
env.allowRemoteModels=false;
env.allowLocalModels=true;
// Transformers.js v2 resolves model id beneath localModelPath.
// Require the canonical BGE id layout in approved model directory.
const canonical="Xenova/bge-small-en-v1.5";
env.localModelPath=path.resolve(dir)+path.sep;
if(!fs.existsSync(path.join(dir,canonical,"config.json"))||!fs.existsSync(path.join(dir,canonical,"onnx","model_quantized.onnx")))throw Error("Approved BGE artifact set missing");
const extractor=await pipeline("feature-extraction",canonical,{dtype:"q8",device:"cpu",local_files_only:true});
let busy=false;
const server=http.createServer(async(req,res)=>{
 res.setHeader("Cache-Control","no-store");
 const send=(status,value)=>{res.writeHead(status,{"Content-Type":"application/json"});res.end(JSON.stringify(value));};
 if(req.method==="GET"&&req.url==="/health")return send(200,{ready:true,model:canonical,dims:384});
 if(req.method!=="POST"||req.url!=="/embed")return send(404,{error:"Not found"});
 if(busy)return send(429,{error:"Busy"});
 busy=true;
 try{
  let body="";for await(const chunk of req){body+=chunk;if(Buffer.byteLength(body)>24000){req.destroy();return;}}
  const {texts}=JSON.parse(body);
  if(!Array.isArray(texts)||!texts.length||texts.length>4||texts.some(t=>typeof t!=="string"||!t.trim()||t.length>1500))return send(400,{error:"Invalid batch"});
  const result=await extractor(texts,{pooling:"cls",normalize:true});
  const vectors=result.tolist();
  if(!Array.isArray(vectors)||vectors.length!==texts.length||vectors.some(v=>!Array.isArray(v)||v.length!==384||v.some(n=>!Number.isFinite(n))))return send(503,{error:"Invalid embedding"});
  return send(200,{vectors,dims:384,model:canonical});
 }catch{return send(503,{error:"Embedding unavailable"});}finally{busy=false;}
});
server.requestTimeout=60000;server.headersTimeout=10000;
server.listen(8092,"127.0.0.1",()=>console.log("Private BGE worker ready on loopback 8092"));