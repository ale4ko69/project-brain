import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import semantic from "./semantic.js";

// Only the launcher reads environment; no hosted fallback belongs here.
export function workerOptions(input={}) {
 return {modelDir:input.EMBEDDING_MODEL_DIR,localArtifactIdentity:input.PB_LOCAL_BGE_ARTIFACT_IDENTITY==="1"};
}
// Explicit preacquired and reviewed BGE model artifacts. No fetch.
// Importing this module never imports Transformers, starts a listener or loads a model.
export async function createBgeWorker({modelDir:dir,localArtifactIdentity=false},loadTransformers=()=>import("@huggingface/transformers")){

if(!dir||!path.isAbsolute(dir)||!fs.statSync(dir).isDirectory())throw Error("Explicit local model directory required");
const {env,pipeline}=await loadTransformers();
env.allowRemoteModels=false;
env.allowLocalModels=true;
// Transformers.js v2 resolves model id beneath localModelPath.
// Require the canonical BGE id layout in approved model directory.
const canonical="Xenova/bge-small-en-v1.5";
env.localModelPath=path.resolve(dir)+path.sep;
if(!fs.existsSync(path.join(dir,canonical,"config.json"))||!fs.existsSync(path.join(dir,canonical,"onnx","model_quantized.onnx")))throw Error("Approved BGE artifact set missing");
// A local cache must not confuse artifacts with the same public model ID.
// Digest only the canonical approved directory. Failure disables the local
// identity contract without altering the existing hosted inference contract.
function artifactIdentity(){
 try{
  const root=path.join(dir,canonical);
  // Resolve the actual installed Transformers package's version, not a
  // potentially stale declared dependency or an unknown fallback.
  let packageDir=path.dirname(fileURLToPath(import.meta.resolve("@huggingface/transformers"))),runtimeVersion=null;
  for(let i=0;i<8;i++){const manifest=path.join(packageDir,"package.json");
   if(fs.existsSync(manifest)){const info=JSON.parse(fs.readFileSync(manifest,"utf8"));if(info.name==="@huggingface/transformers"){runtimeVersion=info.version;break;}}
   const parent=path.dirname(packageDir);if(parent===packageDir)break;packageDir=parent;
  }
  return semantic.bgeArtifactIdentity(root,runtimeVersion);
 }catch{return null;}
}
const beforeArtifacts=localArtifactIdentity?artifactIdentity():null;
const extractor=await pipeline("feature-extraction",canonical,{dtype:"q8",device:"cpu",local_files_only:true});
const afterArtifacts=localArtifactIdentity?artifactIdentity():null,artifactDigest=beforeArtifacts&&beforeArtifacts===afterArtifacts?beforeArtifacts:null;
let busy=false;
const server=http.createServer(async(req,res)=>{
 res.setHeader("Cache-Control","no-store");
 const send=(status,value)=>{res.writeHead(status,{"Content-Type":"application/json"});res.end(JSON.stringify(value));};
 if(req.method==="GET"&&req.url==="/health")return send(200,{ready:true,model:canonical,dims:384,...(localArtifactIdentity?{artifactDigest}:{})});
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
  return send(200,{vectors,dims:384,model:canonical,...(localArtifactIdentity?{artifactDigest}:{})});
 }catch{return send(503,{error:"Embedding unavailable"});}finally{busy=false;}
});
server.requestTimeout=60000;server.headersTimeout=10000;
return server;
}

export async function startBgeWorker(options) {
 const server=await createBgeWorker(options);
 server.listen(8092,"127.0.0.1",()=>console.log("Private BGE worker ready on loopback 8092"));
 return server;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 await startBgeWorker(workerOptions(process.env));
}
