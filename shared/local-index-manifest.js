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
 for(const [key,query,value] of queries){digest.update(key+"\0");for(const row of db.prepare(query).iterate(value))digest.update(JSON.stringify(row)+"\n");}
 return digest.digest("hex");
}
function createLocalIndexManifest(db){
 db.exec("CREATE TABLE IF NOT EXISTS local_index_files(slug TEXT NOT NULL,path TEXT NOT NULL,blob_hash TEXT NOT NULL,content_hash TEXT NOT NULL,PRIMARY KEY(slug,path)); CREATE TABLE IF NOT EXISTS local_index_manifest(slug TEXT PRIMARY KEY,ref TEXT NOT NULL,source_digest TEXT NOT NULL,storage_digest TEXT NOT NULL,file_count INTEGER NOT NULL,changes_json TEXT NOT NULL)");
 function current(slug){return db.prepare("SELECT * FROM local_index_manifest WHERE slug=?").get(slug)||null;}
 function files(slug){return db.prepare("SELECT path,blob_hash AS blobHash,content_hash AS contentHash FROM local_index_files WHERE slug=? ORDER BY path").all(slug).sort((a,b)=>order(a.path,b.path));}
 function status(slug){
  const row=current(slug);if(!row)return null;
  const change=JSON.parse(row.changes_json);return {ref:row.ref,fileCount:row.file_count,baselineAvailable:change.baselineAvailable,counts:Object.fromEntries(["added","modified","removed","renamed","unchanged"].map(k=>[k,change[k].length])),changes:change};
 }
 function assertSameRef(slug,ref,manifest){const old=current(slug);if(old?.ref===ref&&old.source_digest!==manifest.digest)throw Error("Approved local source manifest changed under the same ref");}
 function canReuse(slug,ref,manifest){
  const old=current(slug);return Boolean(old&&old.ref===ref&&old.file_count===manifest.entries.length&&old.source_digest===manifest.digest&&
   hash(JSON.stringify(files(slug)))===manifest.digest&&old.storage_digest===storageDigest(db,slug));
 }
 function publish(slug,ref,manifest,previousRef){
  if(!db.isTransaction)throw Error("Local manifest requires publication transaction");
  const old=current(slug),oldFiles=files(slug);
  const baseline=Boolean(old&&old.ref===previousRef&&old.file_count===oldFiles.length&&old.source_digest===hash(JSON.stringify(oldFiles)));
  const change=changes(baseline?oldFiles:[],manifest.entries,baseline);
  db.prepare("DELETE FROM local_index_files WHERE slug=?").run(slug);
  const insert=db.prepare("INSERT INTO local_index_files VALUES(?,?,?,?)");
  for(const entry of manifest.entries)insert.run(slug,entry.path,entry.blobHash,entry.contentHash);
  db.prepare("INSERT INTO local_index_manifest VALUES(?,?,?,?,?,?) ON CONFLICT(slug) DO UPDATE SET ref=excluded.ref,source_digest=excluded.source_digest,storage_digest=excluded.storage_digest,file_count=excluded.file_count,changes_json=excluded.changes_json").run(slug,ref,manifest.digest,storageDigest(db,slug),manifest.entries.length,JSON.stringify(change));
  return status(slug);
 }
 return {status,assertSameRef,canReuse,publish};
}
module.exports={sourceManifest,createLocalIndexManifest};
