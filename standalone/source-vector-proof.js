"use strict";
const {createHash}=require("node:crypto"),{prepareSnapshot}=require("../runtime/knowledge");
const {BGE_MODEL,BGE_DIMENSIONS,CHUNK_SIZE,CHUNK_STRIDE,DEFAULT_VECTOR_CHUNKS,semanticChunkLimit}=require("../runtime/semantic");
const TABLE="local_source_index_modes",SHA=/^[a-f0-9]{64}$/,NS=/^pb-local-[a-f0-9]{16}$/;
const hash=v=>createHash("sha256").update(v).digest("hex");
const keys=(v,k)=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).sort().join(",")===k.split(",").sort().join(",");
const failure=()=>Error("Invalid or unverified per-source vector mode proof");
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function modeLabel(mode){return mode==="disabled"?"fts-only":mode;}
function configProof(vector,namespace){if(!NS.test(namespace??""))throw failure();return hash(JSON.stringify([namespace,vector.mode,vector.url??null,vector.embeddingUrl??null]));}
function proofValid(proof,{slug,ref,mode,namespace,brainMaxChunks=DEFAULT_VECTOR_CHUNKS}){
 let limit;try{limit=semanticChunkLimit(slug,brainMaxChunks);}catch{return false;}
 if(!keys(proof,"version,namespace,slug,ref,mode,model,dimensions,chunkSize,chunkStride,count,snapshotDigest,collectionIdentityHash,bodyContract,artifactDigest")||proof.version!==1||proof.namespace!==namespace||proof.slug!==slug||proof.ref!==ref||!SHA.test(proof.snapshotDigest??"")||!SHA.test(proof.collectionIdentityHash??"")||!Number.isSafeInteger(proof.count)||proof.count<1)return false;
 if(mode==="semantic-bge")return proof.mode==="semantic-bge-small-en-v1.5"&&proof.model===BGE_MODEL&&proof.dimensions===BGE_DIMENSIONS&&proof.chunkSize===CHUNK_SIZE&&proof.chunkStride===CHUNK_STRIDE&&proof.count<=limit&&proof.bodyContract==="semantic-body-v2"&&SHA.test(proof.artifactDigest??"");
 return mode==="lexical-chroma"&&proof.mode==="lexical-hash-v1"&&proof.model==="lexical-hash-v1"&&proof.dimensions===256&&proof.chunkSize===0&&proof.chunkStride===0&&proof.count<=2000&&proof.bodyContract===null&&proof.artifactDigest===null;
}
function hasTable(db){return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(TABLE));}
function verifyNoExternalVectorModes(db){if(hasTable(db)&&db.prepare("SELECT count(*) n FROM local_source_index_modes").get().n!==0)throw failure();}
function readMode(db,row,vector,namespace,sourceProof){
 const stored=hasTable(db)?db.prepare("SELECT * FROM local_source_index_modes WHERE source_id=?").get(row.id):null;
 // Compatibility: pre-vector-registry candidates were explicitly indexed
 // only in disabled workspaces. Never infer vector readiness from SQLite.
 if(!stored)return vector.mode==="disabled"?Object.freeze({mode:"disabled",vectorProof:null,scope:sourceProof,explicit:false}):null;
 if(vector.mode==="disabled"||stored.source_slug!==row.slug||stored.source_ref!==row.source.ref||stored.source_proof!==sourceProof||stored.config_proof!==configProof(vector,namespace)||!["disabled",vector.mode].includes(stored.mode)||!Number.isSafeInteger(stored.updated_at))throw failure();
 let vectorProof=null;
 if(stored.mode==="disabled"){if(stored.vector_proof_json!==null)throw failure();}
 else{if(typeof stored.vector_proof_json!=="string"||stored.vector_proof_json.length>4096)throw failure();vectorProof=JSON.parse(stored.vector_proof_json);if(!proofValid(vectorProof,{slug:row.slug,ref:row.source.ref,mode:stored.mode,namespace}))throw failure();}
 return Object.freeze({mode:stored.mode,vectorProof,scope:hash(JSON.stringify([sourceProof,stored.mode,stored.config_proof,vectorProof])),explicit:true});
}
function storeMode(db,row,vector,namespace,sourceProof,mode,proof){
 if(vector.mode==="disabled"){if(mode!=="disabled"||proof!==null)throw failure();return readMode(db,row,vector,namespace,sourceProof);}
 if(!db.isTransaction||!["disabled",vector.mode].includes(mode)||mode==="disabled"&&proof!==null||mode!=="disabled"&&!proofValid(proof,{slug:row.slug,ref:row.source.ref,mode,namespace}))throw failure();
 db.exec("CREATE TABLE IF NOT EXISTS local_source_index_modes (source_id TEXT PRIMARY KEY,source_slug TEXT NOT NULL,source_ref TEXT NOT NULL,source_proof TEXT NOT NULL,config_proof TEXT NOT NULL,mode TEXT NOT NULL CHECK(mode IN ('disabled','lexical-chroma','semantic-bge')),vector_proof_json TEXT,updated_at INTEGER NOT NULL,FOREIGN KEY(source_id) REFERENCES local_source_registry(id))");
 db.prepare("INSERT INTO local_source_index_modes VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(source_id) DO UPDATE SET source_slug=excluded.source_slug,source_ref=excluded.source_ref,source_proof=excluded.source_proof,config_proof=excluded.config_proof,mode=excluded.mode,vector_proof_json=excluded.vector_proof_json,updated_at=excluded.updated_at").run(row.id,row.slug,row.source.ref,sourceProof,configProof(vector,namespace),mode,proof===null?null:JSON.stringify(proof),Date.now());
 return readMode(db,row,vector,namespace,sourceProof);
}
function snapshotPages(adapter,row,snapshot){
 if(adapter.bodyOnlySemantic===true)return snapshot.files.map(f=>({path:row.slug+"/"+f.relativePath,content:f.content}));
 return prepareSnapshot(row.slug,snapshot.files,row.source.ref,{skipEdges:true}).pages;
}
async function verifySnapshot(adapter,row,snapshot,mode,namespace,{expected=null,signal=null}={}){
 if(!adapter||typeof adapter.verifySnapshot!=="function"||!["lexical-chroma","semantic-bge"].includes(mode))throw failure();
 const proof=await adapter.verifySnapshot(row.slug,row.source.ref,snapshotPages(adapter,row,snapshot),{signal});
 if(!proofValid(proof,{slug:row.slug,ref:row.source.ref,mode,namespace})||expected!==null&&!equal(proof,expected))throw failure();return proof;
}
module.exports={modeLabel,readMode,storeMode,verifySnapshot,verifyNoExternalVectorModes,proofValid};
