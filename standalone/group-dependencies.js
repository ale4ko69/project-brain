"use strict";
const {createHash}=require("node:crypto"),{containsCredential}=require("../runtime/history"),{validateSelectedPage}=require("./selected-source-http");
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/,REF=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/,SHA=/^[a-f0-9]{64}$/,SLUG=/^[a-z0-9][a-z0-9-]{0,63}$/;
const FORMAT=1,MAX_DECLARATIONS=256,MAX_EDGES=64,MAX_GROUPS=32,MAX_BYTES=128*1024;
const failure=()=>Error("Group dependency evidence unavailable"),hash=s=>createHash("sha256").update(s).digest("hex"),table=(db,n)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(n);
const object=v=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype;
const match=(v,r)=>typeof v==="string"&&r.test(v);
const packageName=v=>typeof v==="string"&&v.length<=214&&/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(v)&&!containsCredential(v);
function version(v){if(typeof v!=="string"||! /^(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})$/.test(v))return null;return v.split(".").map(Number);}
function range(v){if(typeof v!=="string"||v.length>32||containsCredential(v))return null;const type=/^[\^~]/.test(v)?v[0]:"=",base=version(type==="="?v:v.slice(1));return base?{type,base,text:v}:null;}
const compare=(a,b)=>a[0]-b[0]||a[1]-b[1]||a[2]-b[2];
function compatible(r,v){
 if(!r||!v)return false;const b=r.base;if(r.type==="=")return compare(v,b)===0;
 let upper;if(r.type==="~")upper=[b[0],b[1]+1,0];else upper=b[0]>0?[b[0]+1,0,0]:b[1]>0?[0,b[1]+1,0]:[0,0,b[2]+1];
 return compare(v,b)>=0&&compare(v,upper)<0;
}
const DECLARATIONS=["dependencies","devDependencies","peerDependencies","optionalDependencies"];
function parseManifest(raw){
 let doc;try{doc=JSON.parse(raw);}catch{return null;}if(!object(doc))return null;
 const identity=packageName(doc.name)?doc.name:null,packageVersion=version(doc.version)?doc.version:null,declarations=[];let skipped=0;
 for(const kind of DECLARATIONS){const map=doc[kind];if(map===undefined)continue;if(!object(map))return null;
  for(const name of Object.keys(map).sort()){if(declarations.length+skipped>=MAX_DECLARATIONS)return null;
   if(!packageName(name)){skipped++;continue;}const req=range(map[name]);
   declarations.push({kind,name,range:req?.text??null});}
 }
 return {name:identity,version:packageVersion,declarations,skipped};
}
const manifestView=(source,status,extra={})=>({sourceId:source.sourceId,slug:source.slug,ref:source.ref,path:source.slug+"/package.json",status,...extra});
function deriveDependencies(manifests){
 const all=[],counts={unmatchedDeclarations:0,skippedDeclarations:0,totalLocalDeclarations:0};
 for(const m of manifests){
  if(!m.summary)continue;counts.skippedDeclarations+=m.summary.skipped;
  for(const declaration of m.summary.declarations){
   const targets=manifests.filter(n=>n.source.sourceId!==m.source.sourceId&&n.summary?.name===declaration.name);
   if(!targets.length){counts.unmatchedDeclarations++;continue;}
   counts.totalLocalDeclarations++;if(all.length>=MAX_EDGES)continue;
   const endpoint=n=>({sourceId:n.source.sourceId,slug:n.source.slug,ref:n.source.ref,path:n.evidence.path,contentDigest:n.evidence.contentDigest,...(n.summary.version?{packageVersion:n.summary.version}:{packageVersion:null})});
   let status="ambiguous";if(targets.length===1){const req=range(declaration.range),v=version(targets[0].summary.version);status=!req?"unsupported-range":!v?"target-version-unavailable":compatible(req,v)?"version-compatible":"version-mismatch";}
   all.push({kind:"npm-declared-dependency",declarationKind:declaration.kind,packageName:declaration.name,requestedRange:declaration.range,status,from:endpoint(m),targets:targets.map(endpoint),lockEvidence:"not-indexed-by-policy",runtimeCallVerified:false});
  }
 }
 return {dependencies:all,dependencyCoverage:{extractorVersion:FORMAT,manifestScope:"root-package-json-only",lockEvidence:"not-indexed-by-policy",manifests:manifests.map(m=>m.evidence),...counts,returnedDeclarations:all.length,truncated:counts.totalLocalDeclarations>all.length}};
}
// Shared strict projection validator for cached and immutable history
// records. It verifies source references but never grants current access.
function validateDependencyProjection(db,parsed,scope=null){
  const coverage=parsed?.dependencyCoverage,manifests=coverage?.manifests;
  const exact=(v,k)=>object(v)&&Object.keys(v).sort().join(",")===k;
  function endpoint(v){return exact(v,"contentDigest,packageVersion,path,ref,slug,sourceId")&&match(v.sourceId,UUID)&&match(v.slug,SLUG)&&match(v.ref,REF)&&v.path===v.slug+"/package.json"&&match(v.contentDigest,SHA)&&(v.packageVersion===null||version(v.packageVersion))&&!!db.prepare("SELECT 1 FROM local_source_registry WHERE id=? AND slug=?").get(v.sourceId,v.slug);}
  if(!exact(parsed,"dependencies,dependencyCoverage")||!exact(coverage,"extractorVersion,lockEvidence,manifestScope,manifests,returnedDeclarations,skippedDeclarations,totalLocalDeclarations,truncated,unmatchedDeclarations")||coverage.extractorVersion!==FORMAT||coverage.lockEvidence!=="not-indexed-by-policy"||coverage.manifestScope!=="root-package-json-only"||!Array.isArray(manifests)||manifests.length<2||manifests.length>8||!Array.isArray(parsed.dependencies)||parsed.dependencies.length>MAX_EDGES||coverage.returnedDeclarations!==parsed.dependencies.length||![coverage.skippedDeclarations,coverage.totalLocalDeclarations,coverage.unmatchedDeclarations].every(v=>Number.isSafeInteger(v)&&v>=0&&v<=8*MAX_DECLARATIONS)||typeof coverage.truncated!=="boolean"||coverage.totalLocalDeclarations<coverage.returnedDeclarations||coverage.truncated!==(coverage.totalLocalDeclarations>coverage.returnedDeclarations))throw failure();
  const byId=new Map();for(const v of manifests){
   if(!object(v)||!match(v.sourceId,UUID)||!match(v.slug,SLUG)||!match(v.ref,REF)||v.path!==v.slug+"/package.json"||byId.has(v.sourceId)||!db.prepare("SELECT 1 FROM local_source_registry WHERE id=? AND slug=?").get(v.sourceId,v.slug))throw failure();
   if(v.status==="indexed"){if(!exact(v,"contentDigest,packageName,packageVersion,path,ref,slug,sourceId,status")||!match(v.contentDigest,SHA)||v.packageName!==null&&!packageName(v.packageName)||v.packageVersion!==null&&!version(v.packageVersion))throw failure();}
   else if(!["not-indexed","invalid-or-bounded"].includes(v.status)||!exact(v,"path,ref,slug,sourceId,status"))throw failure();byId.set(v.sourceId,v);
  }
  const bound=e=>endpoint(e)&&byId.get(e.sourceId)?.status==="indexed"&&["slug","ref","path","contentDigest","packageVersion"].every(k=>byId.get(e.sourceId)[k]===e[k]);
  for(const d of parsed.dependencies){if(!exact(d,"declarationKind,from,kind,lockEvidence,packageName,requestedRange,runtimeCallVerified,status,targets")||d.kind!=="npm-declared-dependency"||!DECLARATIONS.includes(d.declarationKind)||!packageName(d.packageName)||d.requestedRange!==null&&!range(d.requestedRange)||!["ambiguous","unsupported-range","target-version-unavailable","version-compatible","version-mismatch"].includes(d.status)||d.lockEvidence!=="not-indexed-by-policy"||d.runtimeCallVerified!==false||!bound(d.from)||!Array.isArray(d.targets)||!d.targets.length||d.targets.length>7||d.targets.some(e=>!bound(e)||e.sourceId===d.from.sourceId||byId.get(e.sourceId).packageName!==d.packageName)||new Set(d.targets.map(e=>e.sourceId)).size!==d.targets.length)throw failure();
   const target=d.targets[0],req=range(d.requestedRange),v=version(target.packageVersion),expected=d.targets.length!==1?"ambiguous":!req?"unsupported-range":!v?"target-version-unavailable":compatible(req,v)?"version-compatible":"version-mismatch";
   if(d.status!==expected)throw failure();
  }
  if(scope&&(!Array.isArray(scope.sources)||scope.sources.length!==manifests.length||manifests.some((m,i)=>!["sourceId","slug","ref"].every(k=>m[k]===scope.sources[i][k]))))throw failure();
 return parsed;
}
function verifyDependencyEvidence(db,binding){
 const meta=table(db,"local_group_dependency_meta"),records=table(db,"local_group_dependency_evidence");if(!meta&&!records)return false;if(meta!==records)throw failure();
 const m=db.prepare("SELECT * FROM local_group_dependency_meta").all();if(m.length!==1||m[0].singleton!==1||m[0].format!==FORMAT||m[0].owner_subject!==binding.ownerSubject||m[0].workspace_identity!==binding.workspaceIdentity||!table(db,"local_project_groups"))throw failure();
 const rows=db.prepare("SELECT * FROM local_group_dependency_evidence LIMIT ?").all(MAX_GROUPS+1);if(rows.length>MAX_GROUPS)throw failure();
 for(const r of rows){
  if(!match(r.group_id,UUID)||!db.prepare("SELECT 1 FROM local_project_groups WHERE id=? AND version>=?").get(r.group_id,r.group_version)||!Number.isSafeInteger(r.group_version)||r.group_version<1||r.extractor_version!==FORMAT||!match(r.scope_digest,SHA)||!match(r.evidence_digest,SHA)||typeof r.evidence_json!=="string"||Buffer.byteLength(r.evidence_json)>MAX_BYTES||hash(r.evidence_json)!==r.evidence_digest||!Number.isSafeInteger(r.updated_at)||r.updated_at<0)throw failure();
  validateDependencyProjection(db,JSON.parse(r.evidence_json));
 }
 return true;
}
function createGroupDependencyEvidence(db,{ownerSubject,workspaceIdentity,clock=Date.now}){
 const binding={ownerSubject,workspaceIdentity};
 function initialize(){if(verifyDependencyEvidence(db,binding))return;db.exec("CREATE TABLE local_group_dependency_meta(singleton INTEGER PRIMARY KEY CHECK(singleton=1),format INTEGER NOT NULL,owner_subject TEXT NOT NULL,workspace_identity TEXT NOT NULL); CREATE TABLE local_group_dependency_evidence(group_id TEXT PRIMARY KEY,group_version INTEGER NOT NULL,scope_digest TEXT NOT NULL,extractor_version INTEGER NOT NULL,evidence_json TEXT NOT NULL,evidence_digest TEXT NOT NULL,updated_at INTEGER NOT NULL,FOREIGN KEY(group_id) REFERENCES local_project_groups(id))");db.prepare("INSERT INTO local_group_dependency_meta VALUES(1,?,?,?)").run(FORMAT,ownerSubject,workspaceIdentity);}
 function prepare(scope,readPage,signal){
  const current=()=>!signal?.aborted&&scope.current();if(!current())throw failure();
  const manifests=scope.internal.map(({public:source,access})=>{
   if(!current())throw failure();
   const path=source.slug+"/package.json",row=db.prepare("SELECT blob_hash,content_hash FROM local_index_files WHERE slug=? AND path=?").get(source.slug,path);
   if(!row)return{source,summary:null,evidence:manifestView(source,"not-indexed")};
   if(!match(row.blob_hash,SHA)||!match(row.content_hash,SHA))throw failure();
   const page=validateSelectedPage(readPage(access,path),access,path);
   if(page.truncated)return {source,summary:null,evidence:manifestView(source,"invalid-or-bounded")};
   const header="Source ref: "+source.ref+"\nSHA256: "+row.blob_hash+"\n\n";
   if(!page.text.startsWith(header)||hash(page.text.slice(header.length))!==row.content_hash)throw failure();
   const summary=parseManifest(page.text.slice(header.length));if(!current())throw failure();
   return summary?{source,summary,evidence:manifestView(source,"indexed",{contentDigest:row.content_hash,packageName:summary.name,packageVersion:summary.version})}:{source,summary:null,evidence:manifestView(source,"invalid-or-bounded")};
  });
  const result=deriveDependencies(manifests),json=JSON.stringify(result),evidenceDigest=hash(json);
  if(Buffer.byteLength(json)>MAX_BYTES||!current())throw failure();
  function publish(){if(!current())throw failure();db.exec("BEGIN IMMEDIATE");try{
   initialize();if(!current())throw failure();const previous=db.prepare("SELECT * FROM local_group_dependency_evidence WHERE group_id=?").get(scope.scope.groupId);
   if(!previous||previous.group_version!==scope.scope.groupVersion||previous.scope_digest!==scope.scope.scopeDigest||previous.evidence_digest!==evidenceDigest||previous.evidence_json!==json){
    db.prepare("INSERT INTO local_group_dependency_evidence VALUES(?,?,?,?,?,?,?) ON CONFLICT(group_id) DO UPDATE SET group_version=excluded.group_version,scope_digest=excluded.scope_digest,extractor_version=excluded.extractor_version,evidence_json=excluded.evidence_json,evidence_digest=excluded.evidence_digest,updated_at=excluded.updated_at").run(scope.scope.groupId,scope.scope.groupVersion,scope.scope.scopeDigest,FORMAT,json,evidenceDigest,Math.max(clock(),previous?.updated_at??0));
   }
   verifyDependencyEvidence(db,binding);if(!current())throw failure();db.exec("COMMIT");return result;
  }catch{db.exec("ROLLBACK");throw failure();}}
  return Object.freeze({result,publish});
 }
 return Object.freeze({prepare});
}
function clearRestoredDependencyEvidence(db){if(table(db,"local_group_dependency_evidence"))db.exec("DELETE FROM local_group_dependency_evidence");}
module.exports={createGroupDependencyEvidence,verifyDependencyEvidence,validateDependencyProjection,clearRestoredDependencyEvidence,parseManifest,deriveDependencies,compatible,range,version};
