"use strict";
// Durable source readiness barrier. Each store adapter must reconcile a complete
// authorized snapshot and return its exact ref only after its mutation succeeds.
// Pending/failed sources must be excluded by the shared retrieval policy before
// reading any FTS, graph, Chroma, cache or passing evidence to a provider.
const {randomUUID}=require("node:crypto");
function createKnowledgeCheckpoint(db){
 db.exec("CREATE TABLE IF NOT EXISTS local_knowledge_checkpoint (slug TEXT PRIMARY KEY,ref TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('pending','ready','failed')),lease TEXT NOT NULL)");
 const slugValid=s=>typeof s==="string"&&/^[a-z0-9][a-z0-9-]{0,63}$/.test(s);
 function get(slug){if(!slugValid(slug))throw new Error("Invalid source slug");return db.prepare("SELECT slug,ref,state FROM local_knowledge_checkpoint WHERE slug=?").get(slug)||null;}
 function readySources(sources){return sources.map(src=>({...src,enabled:src.enabled===true&&get(src.slug)?.state==="ready"}));}
 async function reconcile({slug,ref,snapshot,stores,vectorDisabled=false}){
  const required=vectorDisabled===true?["wiki","graph"]:["wiki","graph","vector"];
  if(!slugValid(slug)||typeof ref!=="string"||!(/^[a-f0-9]{40,64}$/).test(ref)||!Array.isArray(snapshot)||!stores||typeof vectorDisabled!=="boolean"||required.some(k=>typeof stores[k]!=="function")||vectorDisabled&&stores.vector!==undefined)
   throw new Error("Explicit full source snapshot and required store adapters required");
  const lease=randomUUID();
  db.exec("BEGIN IMMEDIATE");
  try{
   if(get(slug)?.state==="pending")throw new Error("Source update already running or requires explicit recovery");
   db.prepare("INSERT INTO local_knowledge_checkpoint VALUES(?,?,?,?) ON CONFLICT(slug) DO UPDATE SET ref=excluded.ref,state=excluded.state,lease=excluded.lease").run(slug,ref,"pending",lease);
   db.exec("COMMIT");
  }catch(e){db.exec("ROLLBACK");throw e;}
  const mark=state=>db.prepare("UPDATE local_knowledge_checkpoint SET state=? WHERE slug=? AND lease=? AND state='pending'").run(state,slug,lease);
  try{
   for(const key of required){
    const result=await stores[key]({slug,ref,snapshot});
    if(!result||result.ref!==ref||result.complete!==true)throw new Error("Incomplete "+key+" checkpoint");
   }
   const changed=mark("ready").changes;if(changed!==1&&changed!==1n)throw new Error("Lost update lease");
   return get(slug);
  }catch(e){mark("failed");throw e;}
 }
 // Local immutable-vector staging path. Keep the previously published
 // checkpoint readable while the candidate is staged. Only one synchronous
 // SQLite transaction may publish the wiki, graph, manifest and ready revision.
 // A failed/stopped candidate has a separate durable lease; it never changes
 // the old published checkpoint. Do not auto-release ambiguous pending leases.
 async function publishLocal({slug,ref,stage,publish,onLease}={}){
  if(!slugValid(slug)||typeof ref!=="string"||!(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/).test(ref)||typeof stage!=="function"||typeof publish!=="function")throw Error("Explicit local snapshot publication required");
  db.exec("CREATE TABLE IF NOT EXISTS local_knowledge_builds(slug TEXT PRIMARY KEY,ref TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('pending','ready','failed')),lease TEXT NOT NULL)");
  const readPublished=()=>db.prepare("SELECT slug,ref,state,lease FROM local_knowledge_checkpoint WHERE slug=?").get(slug)||null;
  const readBuild=()=>db.prepare("SELECT slug,ref,state,lease FROM local_knowledge_builds WHERE slug=?").get(slug)||null;
  const lease=randomUUID();let previous;
  db.exec("BEGIN IMMEDIATE");
  try{
   previous=readPublished();
   if(previous?.state==="pending"||readBuild()?.state==="pending")throw Error("Local source build already running or requires explicit recovery");
   db.prepare("INSERT INTO local_knowledge_builds VALUES(?,?,?,?) ON CONFLICT(slug) DO UPDATE SET ref=excluded.ref,state=excluded.state,lease=excluded.lease").run(slug,ref,"pending",lease);
   if(onLease){const result=onLease({slug,ref,lease});if(result?.then||!db.isTransaction)throw Error("Invalid local build lease binding");}
   db.exec("COMMIT");
  }catch(e){db.exec("ROLLBACK");throw e;}
  const mark=state=>db.prepare("UPDATE local_knowledge_builds SET state=? WHERE slug=? AND ref=? AND lease=? AND state='pending'").run(state,slug,ref,lease);
  try{
   const staged=await stage({slug,ref,previous:previous?.state==="ready"?{slug,ref:previous.ref,state:"ready"}:null});
   if(staged?.ref!==ref||staged.complete!==true)throw Error("Incomplete local vector stage");
   db.exec("BEGIN IMMEDIATE");try{
    const pending=readBuild();
    if(pending?.ref!==ref||pending?.state!=="pending"||pending?.lease!==lease||JSON.stringify(readPublished())!==JSON.stringify(previous))throw Error("Lost local snapshot publication lease");
    // No asynchronous work in this transaction. The caller owns every SQLite
    // mutation and must not start/commit another transaction.
    const result=publish({slug,ref,previous:previous?.state==="ready"?{slug,ref:previous.ref,state:"ready"}:null});
    if(result?.ref!==ref||result.complete!==true||typeof result.then==="function"||!db.isTransaction)throw Error("Incomplete local SQLite snapshot");
    db.prepare("INSERT INTO local_knowledge_checkpoint VALUES(?,?,?,?) ON CONFLICT(slug) DO UPDATE SET ref=excluded.ref,state=excluded.state,lease=excluded.lease").run(slug,ref,"ready",lease);
    const changed=mark("ready").changes;if(changed!==1&&changed!==1n)throw Error("Lost local snapshot publication lease");
    db.exec("COMMIT");return get(slug);
   }catch(e){if(db.isTransaction)db.exec("ROLLBACK");throw e;}
  }catch(e){mark("failed");throw e;}
 }
 return {get,readySources,reconcile,publishLocal};
}
module.exports={createKnowledgeCheckpoint};