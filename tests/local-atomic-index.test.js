"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),{DatabaseSync}=require("node:sqlite"),{createHash}=require("node:crypto");
const {createKnowledge}=require("../demo/knowledge");
const {createKnowledgeCheckpoint}=require("../shared/knowledge-checkpoint");
const slug="atomic-project",oldRef="a".repeat(40),newRef="b".repeat(40),thirdRef="c".repeat(40);
const file=(relativePath,content)=>({relativePath,content,hash:createHash("sha256").update(content).digest("hex")});
const old=[file("keep.js",'const module=require("./changed"); function orchid(){return module();}'),file("changed.js","module.exports=function oldProcessor(){return 1}"),file("old-name.md","# Unique renamed document"),file("deleted.md","# Removed"),file("unchanged.md","# Unchanged")];
const next=[old[0],file("changed.js","module.exports=function newProcessor(){return 2}"),file("new-name.md",old[2].content),file("added.md","# Added"),old[4]];
const tables=["wiki_search","wiki_page_hashes","demo_graph_nodes","demo_graph_edges","demo_graph_search","demo_graph_search_edges","demo_graph_search_state","local_index_files","local_index_manifest","local_knowledge_checkpoint"];
function snapshot(db){return Object.fromEntries(tables.map(table=>[table,db.prepare("SELECT * FROM "+table).all()]));}
test("atomic local SQLite publication preserves every prior store on real transaction failure; successful update records manifest and eagerly rebuilds graph",async()=>{
 const db=new DatabaseSync(":memory:");try{
  const knowledge=createKnowledge(db,{atomicLocal:true,vectorDisabled:true});
  await knowledge.index(slug,old,oldRef);const before=snapshot(db),manifest=knowledge.indexManifest(slug);
  assert.equal(manifest.baselineAvailable,false);assert.equal(manifest.counts.added,old.length);assert.equal(db.prepare("SELECT ref FROM demo_graph_search_state WHERE slug=?").get(slug).ref,oldRef);
  // Fail at the final checkpoint publication, after the wiki, graph and
  // manifest writes have run in the same transaction.
  db.exec(`CREATE TRIGGER fixture_abort_publish BEFORE UPDATE ON local_knowledge_checkpoint WHEN NEW.ref='${newRef}' BEGIN SELECT RAISE(ABORT,'synthetic publication failure'); END`);
  await assert.rejects(()=>knowledge.index(slug,next,newRef),/synthetic publication failure/);
  assert.deepEqual(snapshot(db),before);assert.deepEqual({...knowledge.checkpoint.get(slug)},{slug,ref:oldRef,state:"ready"});assert.equal(db.prepare("SELECT state FROM local_knowledge_builds WHERE slug=?").get(slug).state,"failed");
  assert(knowledge.readIndexedFile(slug,slug+"/changed.js",oldRef).text.includes("oldProcessor"));assert.throws(()=>knowledge.readIndexedFile(slug,slug+"/changed.js",newRef),/unavailable/);
  const stillOld=await knowledge.search(slug,"oldProcessor");assert.equal(stillOld.retrievalStatus.graph,"ready");assert(stillOld.citations.every(c=>c.ref===oldRef));
  db.exec("DROP TRIGGER fixture_abort_publish");await knowledge.index(slug,next,newRef);
  assert.deepEqual({...knowledge.checkpoint.get(slug)},{slug,ref:newRef,state:"ready"});assert.equal(db.prepare("SELECT ref FROM demo_graph_search_state WHERE slug=?").get(slug).ref,newRef);
  const changed=knowledge.indexManifest(slug);assert.equal(changed.baselineAvailable,true);assert.deepEqual(changed.counts,{added:1,modified:1,removed:1,renamed:1,unchanged:2});assert.deepEqual(changed.changes.renamed,[{from:slug+"/old-name.md",to:slug+"/new-name.md"}]);
  assert(knowledge.readIndexedFile(slug,slug+"/changed.js",newRef).text.includes("newProcessor"));assert.throws(()=>knowledge.readIndexedFile(slug,slug+"/changed.js",oldRef),/unavailable/);assert.throws(()=>knowledge.readIndexedFile(slug,slug+"/deleted.md",newRef),/unavailable/);
  const rebuilt=await knowledge.search(slug,"newProcessor");assert.equal(rebuilt.retrievalStatus.graph,"ready");assert(rebuilt.citations.some(c=>c.path===slug+"/changed.js"&&c.ref===newRef));
 }finally{db.close();}
});

test("same-ref complete local snapshot skips wiki/graph/manifest writes; corrupted stored FTS row repaired and conflicting source rejected",async()=>{
 const db=new DatabaseSync(":memory:");try{
  const knowledge=createKnowledge(db,{atomicLocal:true,vectorDisabled:true});await knowledge.index(slug,old,oldRef);const prior=knowledge.indexManifest(slug);
  db.exec("CREATE TRIGGER fixture_no_graph_write BEFORE INSERT ON demo_graph_nodes BEGIN SELECT RAISE(ABORT,'graph rewrite'); END; CREATE TRIGGER fixture_no_manifest_write BEFORE DELETE ON local_index_files BEGIN SELECT RAISE(ABORT,'manifest rewrite'); END");
  await knowledge.index(slug,old,oldRef);assert.deepEqual(knowledge.indexManifest(slug),prior);
  await assert.rejects(()=>knowledge.index(slug,[...old.slice(0,-1),file("different.md","changed under same commit")],oldRef),/manifest changed under the same ref/);
  db.exec("DROP TRIGGER fixture_no_graph_write; DROP TRIGGER fixture_no_manifest_write");
  db.prepare("UPDATE wiki_search SET content=? WHERE path=?").run("corrupt row",slug+"/changed.js");
  await knowledge.index(slug,old,oldRef);assert(knowledge.readIndexedFile(slug,slug+"/changed.js",oldRef).text.includes("oldProcessor"));
  assert.equal(knowledge.indexManifest(slug).counts.unchanged,old.length);
 }finally{db.close();}
});

test("failed vector stage and concurrent builds cannot modify prior local SQLite; legacy destructive vector adapters refused",async()=>{
 const db=new DatabaseSync(":memory:");try{
  assert.throws(()=>createKnowledge(db,{atomicLocal:true,vectorAdapter:{replace:async()=>{}}}),/immutable versioned/);
  let rejectStage,started;const startedStage=new Promise(resolve=>started=resolve);let block=false;
  const vector={versionedSnapshot:true,mode:"fixture-immutable",replace:async()=>{if(block){started();await new Promise((_resolve,reject)=>rejectStage=reject);}},search:async()=>[]};
  const knowledge=createKnowledge(db,{atomicLocal:true,vectorAdapter:vector});await knowledge.index(slug,old,oldRef);const before=snapshot(db);
  block=true;const attempt=knowledge.index(slug,next,newRef);await startedStage;
  assert.deepEqual(snapshot(db),before);assert.equal(knowledge.checkpoint.get(slug).ref,oldRef);assert(knowledge.readIndexedFile(slug,slug+"/changed.js",oldRef).text.includes("oldProcessor"));assert((await knowledge.search(slug,"oldProcessor")).citations.every(c=>c.ref===oldRef));
  await assert.rejects(()=>knowledge.index(slug,next,thirdRef),/build already running/);
  rejectStage(Error("synthetic vector failure"));await assert.rejects(()=>attempt,/synthetic vector failure/);
  assert.deepEqual(snapshot(db),before);assert.equal(db.prepare("SELECT ref,state FROM local_knowledge_builds WHERE slug=?").get(slug).state,"failed");
 }finally{db.close();}
});

test("local checkpoint refuses ambiguous pending legacy or new build leases and preserves prior state",async()=>{
 const db=new DatabaseSync(":memory:");try{
  const checkpoint=createKnowledgeCheckpoint(db);await checkpoint.publishLocal({slug,ref:oldRef,stage:async()=>({ref:oldRef,complete:true}),publish:()=>({ref:oldRef,complete:true})});
  db.prepare("UPDATE local_knowledge_builds SET state='pending' WHERE slug=?").run(slug);
  await assert.rejects(()=>checkpoint.publishLocal({slug,ref:newRef,stage:async()=>({ref:newRef,complete:true}),publish:()=>({ref:newRef,complete:true})}),/requires explicit recovery/);
  assert.equal(checkpoint.get(slug).ref,oldRef);
 }finally{db.close();}
});

test("ambiguous identical-content file moves remain added/removed rather than guessed renames",async()=>{
 const db=new DatabaseSync(":memory:");try{
  const knowledge=createKnowledge(db,{atomicLocal:true,vectorDisabled:true});
  await knowledge.index(slug,[file("a.md","duplicate"),file("b.md","duplicate")],oldRef);
  await knowledge.index(slug,[file("c.md","duplicate"),file("d.md","duplicate")],newRef);
  const changed=knowledge.indexManifest(slug);assert.equal(changed.counts.renamed,0);assert.equal(changed.counts.added,2);assert.equal(changed.counts.removed,2);
 }finally{db.close();}
});
