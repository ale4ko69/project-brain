"use strict";
const {createHash}=require("node:crypto");
const {canonicalSourcePath}=require("./source-access-policy");
const hash=value=>createHash("sha256").update(value).digest("hex");
const order=(a,b)=>a<b?-1:a>b?1:0;
function sourceManifest(slug,files){
 if(!Array.isArray(files)||!files.length||files.length>1000)throw Error("Complete local source manifest required");
 const seen=new Set(),entries=files.map(f=>{
  const path=slug+"/"+f?.relativePath;
  if(canonicalSourcePath(path)!==slug||typeof f?.relativePath!=="string"||typeof f?.content!=="string"||typeof f?.hash!=="string"||!/^[a-f0-9]{64}$/.test(f.hash)||seen.has(path))throw Error("Invalid approved local source manifest");
  seen.add(path);return {path,blobHash:f.hash,contentHash:hash(f.content)};
 }).sort((a,b)=>order(a.path,b.path));
 return {entries,digest:hash(JSON.stringify(entries))};
}
const same=(a,b)=>Boolean(a&&b&&a.blobHash===b.blobHash&&a.contentHash===b.contentHash);
function changes(previous,next,baseline){
 const old=new Map(previous.map(x=>[x.path,x])),cur=new Map(next.map(x=>[x.path,x]));
 const added=[],modified=[],removed=[],unchanged=[],renamed=[];
 for(const entry of next){if(!old.has(entry.path))added.push(entry.path);else if(same(old.get(entry.path),entry))unchanged.push(entry.path);else modified.push(entry.path);}
 for(const entry of previous)if(!cur.has(entry.path))removed.push(entry.path);
 // Only a unique exact content/blob match is a rename. Duplicate file content
 // is ambiguous and remains ordinary added/removed, never guessed as a move.
 const key=e=>e.blobHash+":"+e.contentHash,groups=(paths,map)=>{const groups=new Map();for(const path of paths){const hash=key(map.get(path));groups.set(hash,[...(groups.get(hash)||[]),path]);}return groups;};
 const from=groups(removed,old),to=groups(added,cur),movedFrom=new Set(),movedTo=new Set();
 for(const [k,paths] of from){const targets=to.get(k);if(paths.length===1&&targets?.length===1){renamed.push({from:paths[0],to:targets[0]});movedFrom.add(paths[0]);movedTo.add(targets[0]);}}
 return {baselineAvailable:baseline,added:added.filter(p=>!movedTo.has(p)),modified,removed:removed.filter(p=>!movedFrom.has(p)),renamed,unchanged};
}
function storageDigest(db,slug){
 const digest=createHash("sha256");
 const queries=[
  ["wiki", "SELECT path,title,category,content,teams FROM wiki_search WHERE path LIKE ? ORDER BY path,title,category,content,teams",slug+"/%"],
  ["hash", "SELECT path,hash FROM wiki_page_hashes WHERE path LIKE ? ORDER BY path",slug+"/%"],
  ["nodes","SELECT id,slug,file_path FROM demo_graph_nodes WHERE slug=? ORDER BY id",slug],
  ["edges","SELECT slug,source,target FROM demo_graph_edges WHERE slug=? ORDER BY source,target",slug],
  ["symbols","SELECT slug,ref,file_path,name,kind,signature,terms,line,end_line FROM demo_graph_search WHERE slug=? ORDER BY ref,file_path,name,kind,signature,terms,line,end_line",slug],
  ["relations","SELECT slug,ref,source,target,kind FROM demo_graph_search_edges WHERE slug=? ORDER BY ref,source,target,kind",slug],
  ["graph-state","SELECT * FROM demo_graph_search_state WHERE slug=?",slug]
 ];
 // Older local databases lack these tables. Preserve their exact storage
 // digest until the new runtime creates and atomically populates them.
 if(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='local_graph_symbol_relations'").get()&&(db.prepare("SELECT 1 FROM local_graph_symbol_relation_stats WHERE slug=?").get(slug)||db.prepare("SELECT 1 FROM local_graph_symbol_relations WHERE slug=? LIMIT 1").get(slug)))queries.push(
  ["symbol-relations","SELECT * FROM local_graph_symbol_relations WHERE slug=? ORDER BY ref,source,source_symbol,source_line,line,column_no,target,target_symbol,target_line,kind",slug],
  ["symbol-relation-stats","SELECT * FROM local_graph_symbol_relation_stats WHERE slug=?",slug]);
 if(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='local_graph_ts_relation_stats'").get()&&db.prepare("SELECT 1 FROM local_graph_ts_relation_stats WHERE slug=?").get(slug))queries.push(["ts-relation-stats","SELECT * FROM local_graph_ts_relation_stats WHERE slug=?",slug]);
 if(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='local_graph_js_ast_stats'").get()&&db.prepare("SELECT 1 FROM local_graph_js_ast_stats WHERE slug=?").get(slug))queries.push(["js-ast-stats","SELECT * FROM local_graph_js_ast_stats WHERE slug=?",slug]);
 for(const [key,query,value] of queries){digest.update(key+"\0");for(const row of db.prepare(query).iterate(value))digest.update(JSON.stringify(row)+"\n");}
 return digest.digest("hex");
}
// Local FTS format 2 stores only approved file bytes as decoded text. The
// published manifest binds each path and body digest to the exact current ref;
// synthetic source metadata is materialized only for evidence/display.
function materializer(slug,ref,entries,format=2){
 if(typeof ref!=="string"||! /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(ref)||![1,2].includes(format)||!Array.isArray(entries)||entries.length<1||entries.length>1000)throw Error("Invalid local wiki materializer");
 const byPath=new Map();
 for(const entry of entries){
  if(canonicalSourcePath(entry.path)!==slug||byPath.has(entry.path)||! /^[a-f0-9]{64}$/.test(entry.blobHash)||! /^[a-f0-9]{64}$/.test(entry.contentHash))throw Error("Invalid local wiki manifest entry");
  byPath.set(entry.path,entry);
 }
 return row=>{
  const entry=byPath.get(row?.path);
  if(!entry||typeof row.content!=="string"||row.title!==row.path.slice(slug.length+1)||row.teams!==",demo,"||row.category!==undefined&&row.category!==slug)return null;
  const header="Source ref: "+ref+"\nSHA256: "+entry.blobHash+"\n\n";
  let raw=row.content;
  if(format===1){if(!raw.startsWith(header))return null;raw=raw.slice(header.length);}
  if(hash(raw)!==entry.contentHash)return null;
  return {...row,content:header+raw};
 };
}
function createLocalIndexManifest(db){
 db.exec("CREATE TABLE IF NOT EXISTS local_index_files(slug TEXT NOT NULL,path TEXT NOT NULL,blob_hash TEXT NOT NULL,content_hash TEXT NOT NULL,PRIMARY KEY(slug,path)); CREATE TABLE IF NOT EXISTS local_index_manifest(slug TEXT PRIMARY KEY,ref TEXT NOT NULL,source_digest TEXT NOT NULL,storage_digest TEXT NOT NULL,file_count INTEGER NOT NULL,changes_json TEXT NOT NULL,wiki_format INTEGER NOT NULL DEFAULT 1,fts_delta_json TEXT NOT NULL DEFAULT '{}')");
 const columns=db.prepare("PRAGMA table_info(local_index_manifest)").all().map(c=>c.name);
 if(!columns.includes("wiki_format"))db.exec("ALTER TABLE local_index_manifest ADD COLUMN wiki_format INTEGER NOT NULL DEFAULT 1");
 if(!columns.includes("fts_delta_json"))db.exec("ALTER TABLE local_index_manifest ADD COLUMN fts_delta_json TEXT NOT NULL DEFAULT '{}'");
 function current(slug){return db.prepare("SELECT * FROM local_index_manifest WHERE slug=?").get(slug)||null;}
 function files(slug){return db.prepare("SELECT path,blob_hash AS blobHash,content_hash AS contentHash FROM local_index_files WHERE slug=? ORDER BY path").all(slug).sort((a,b)=>order(a.path,b.path));}
 function status(slug){
  const row=current(slug);if(!row)return null;
  const change=JSON.parse(row.changes_json),delta=JSON.parse(row.fts_delta_json);return {ref:row.ref,fileCount:row.file_count,wikiFormat:row.wiki_format,ftsDelta:row.wiki_format===2?delta:null,baselineAvailable:change.baselineAvailable,counts:Object.fromEntries(["added","modified","removed","renamed","unchanged"].map(k=>[k,change[k].length])),changes:change};
 }
 function assertSameRef(slug,ref,manifest){const old=current(slug);if(old?.ref===ref&&old.source_digest!==manifest.digest)throw Error("Approved local source manifest changed under the same ref");}
 function canReuse(slug,ref,manifest){
  const old=current(slug);return Boolean(old&&old.wiki_format===2&&old.ref===ref&&old.file_count===manifest.entries.length&&old.source_digest===manifest.digest&&
   hash(JSON.stringify(files(slug)))===manifest.digest&&old.storage_digest===storageDigest(db,slug));
 }
 function publishedMaterializer(slug,ref){
  const old=current(slug);
  if(!old||old.ref!==ref||![1,2].includes(old.wiki_format)||!Number.isSafeInteger(old.file_count)||old.file_count<1||old.file_count>1000)return null;
  const entries=files(slug);
  if(entries.length!==old.file_count||hash(JSON.stringify(entries))!==old.source_digest)return null;
  try{return materializer(slug,ref,entries,old.wiki_format);}catch{return null;}
 }
 function publish(slug,ref,manifest,previousRef,ftsDelta){
  if(!db.isTransaction||!ftsDelta||["inserted","updated","unchanged","removed"].some(k=>!Number.isSafeInteger(ftsDelta[k])||ftsDelta[k]<0))throw Error("Local manifest requires publication transaction and actual FTS delta");
  const old=current(slug),oldFiles=files(slug);
  const baseline=Boolean(old&&old.ref===previousRef&&old.file_count===oldFiles.length&&old.source_digest===hash(JSON.stringify(oldFiles)));
  const change=changes(baseline?oldFiles:[],manifest.entries,baseline);
  db.prepare("DELETE FROM local_index_files WHERE slug=?").run(slug);
  const insert=db.prepare("INSERT INTO local_index_files VALUES(?,?,?,?)");
  for(const entry of manifest.entries)insert.run(slug,entry.path,entry.blobHash,entry.contentHash);
  db.prepare("INSERT INTO local_index_manifest(slug,ref,source_digest,storage_digest,file_count,changes_json,wiki_format,fts_delta_json) VALUES(?,?,?,?,?,?,2,?) ON CONFLICT(slug) DO UPDATE SET ref=excluded.ref,source_digest=excluded.source_digest,storage_digest=excluded.storage_digest,file_count=excluded.file_count,changes_json=excluded.changes_json,wiki_format=excluded.wiki_format,fts_delta_json=excluded.fts_delta_json").run(slug,ref,manifest.digest,storageDigest(db,slug),manifest.entries.length,JSON.stringify(change),JSON.stringify(ftsDelta));
  return status(slug);
 }
 return {status,assertSameRef,canReuse,publish,publishedMaterializer};
}
module.exports={sourceManifest,createLocalIndexManifest,materializer,changes,storageDigest};
