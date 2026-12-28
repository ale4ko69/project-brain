"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),{DatabaseSync}=require("node:sqlite"),{createHash}=require("node:crypto");
const {createKnowledge}=require("../runtime/knowledge");
const {createKnowledgeCheckpoint}=require("../shared/knowledge-checkpoint");
const slug="atomic-project",oldRef="a".repeat(40),newRef="b".repeat(40),thirdRef="c".repeat(40);
const file=(relativePath,content)=>({relativePath,content,hash:createHash("sha256").update(content).digest("hex")});
const old=[file("keep.js",'const module=require("./changed"); function orchid(){return module();}'),file("changed.js","module.exports=function oldProcessor(){return 1}"),file("old-name.md","# Unique renamed document"),file("deleted.md","# Removed"),file("unchanged.md","# Unchanged")];
const next=[old[0],file("changed.js","module.exports=function newProcessor(){return 2}"),file("new-name.md",old[2].content),file("added.md","# Added"),old[4]];
const tables=["wiki_search","wiki_page_hashes","demo_graph_nodes","demo_graph_edges","demo_graph_search","demo_graph_search_edges","demo_graph_search_state","local_index_files","local_index_manifest","local_knowledge_checkpoint","local_graph_parse_cache","local_graph_parse_stats","local_graph_symbol_relations","local_graph_symbol_relation_stats","local_graph_ts_relation_stats","local_graph_js_ast_stats"];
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

test("new-ref local FTS writes only changed/add/remove paths and preserves clean-rebuild ranking and source headers",async()=>{
 const db=new DatabaseSync(":memory:"),cleanDb=new DatabaseSync(":memory:");try{
  const knowledge=createKnowledge(db,{atomicLocal:true,vectorDisabled:true}),clean=createKnowledge(cleanDb,{atomicLocal:true,vectorDisabled:true});
  await knowledge.index(slug,old,oldRef);
  const keeps=[slug+"/keep.js",slug+"/unchanged.md"],rows=()=>db.prepare("SELECT rowid,path,content FROM wiki_search WHERE path IN (?,?) ORDER BY path").all(...keeps);
  const before=rows();assert(before.every(r=>!r.content.startsWith("Source ref: ")));
  // The supported FTS update path removes/inserts a changed row and updates
  // its companion hash. Abort any write on the unchanged paths.
  db.exec(`CREATE TRIGGER fixture_no_unchanged_update BEFORE UPDATE ON wiki_page_hashes WHEN OLD.path IN ('${keeps[0]}','${keeps[1]}') BEGIN SELECT RAISE(ABORT,'unchanged hash rewrite'); END;
   CREATE TRIGGER fixture_no_unchanged_delete BEFORE DELETE ON wiki_page_hashes WHEN OLD.path IN ('${keeps[0]}','${keeps[1]}') BEGIN SELECT RAISE(ABORT,'unchanged hash delete'); END;`);
  await knowledge.index(slug,next,newRef);
  assert.deepEqual(rows(),before,"unchanged FTS rowids and bodies are not rewritten");
  const manifest=knowledge.indexManifest(slug);assert.equal(manifest.wikiFormat,2);
  assert.deepEqual(manifest.ftsDelta,{inserted:2,updated:1,unchanged:2,removed:2});
  const unchanged=knowledge.readIndexedFile(slug,slug+"/unchanged.md",newRef);assert.equal(unchanged.text,"Source ref: "+newRef+"\nSHA256: "+old[4].hash+"\n\n"+old[4].content);
  assert.throws(()=>knowledge.readIndexedFile(slug,slug+"/unchanged.md",oldRef),/unavailable/);
  assert.throws(()=>knowledge.readIndexedFile(slug,slug+"/old-name.md",newRef),/unavailable/);
  assert.deepEqual((await knowledge.search(slug,newRef)).retrievalSources.fts,[],"synthetic commit header no longer pollutes local FTS");
  await clean.index(slug,next,newRef);
  for(const question of ["newProcessor","orchid module","Unchanged","Unique renamed document","Added","deleted","missing unknown"]){
   const actual=await knowledge.search(slug,question),baseline=await clean.search(slug,question);
   assert.deepEqual(actual,baseline,"incremental ranking and evidence must equal clean body-only rebuild: "+question);
   assert(actual.citations.every(c=>c.ref===newRef&&c.excerpt.startsWith("Source ref: "+newRef+"\n")));
  }
 }finally{db.close();cleanDb.close();}
});

test("legacy headered wiki format migration is atomic, preserves source display and exact vector payload",async()=>{
 const db=new DatabaseSync(":memory:");try{
  // Recreate the prior atomic schema and headered FTS contents using the
  // unchanged hosted writer, then populate its private published manifest.
  const vectorPages=[];const vector={versionedSnapshot:true,mode:"fixture-immutable",replace:async(_slug,_ref,pages)=>vectorPages.push(JSON.stringify(pages)),search:async()=>[]};
  const legacy=createKnowledge(db,{vectorAdapter:vector});
  await legacy.index(slug,old,oldRef);await legacy.search(slug,"oldProcessor");assert((await legacy.search(slug,oldRef)).retrievalSources.fts.length>0,"hosted legacy metadata indexing remains unchanged");
  const {sourceManifest}=require("../shared/local-index-manifest"),manifest=sourceManifest(slug,old);
  db.exec("CREATE TABLE local_index_files(slug TEXT NOT NULL,path TEXT NOT NULL,blob_hash TEXT NOT NULL,content_hash TEXT NOT NULL,PRIMARY KEY(slug,path)); CREATE TABLE local_index_manifest(slug TEXT PRIMARY KEY,ref TEXT NOT NULL,source_digest TEXT NOT NULL,storage_digest TEXT NOT NULL,file_count INTEGER NOT NULL,changes_json TEXT NOT NULL)");
  for(const entry of manifest.entries)db.prepare("INSERT INTO local_index_files VALUES(?,?,?,?)").run(slug,entry.path,entry.blobHash,entry.contentHash);
  db.prepare("INSERT INTO local_index_manifest VALUES(?,?,?,?,?,?)").run(slug,oldRef,manifest.digest,"legacy-storage-digest",manifest.entries.length,JSON.stringify({baselineAvailable:false,added:manifest.entries.map(e=>e.path),modified:[],removed:[],renamed:[],unchanged:[]}));
  const legacyText=legacy.readIndexedFile(slug,slug+"/changed.js",oldRef).text;
  const knowledge=createKnowledge(db,{atomicLocal:true,vectorAdapter:vector});
  assert.equal(knowledge.indexManifest(slug).wikiFormat,1);assert.equal(knowledge.readIndexedFile(slug,slug+"/changed.js",oldRef).text,legacyText);
  const before=snapshot(db);
  db.exec("CREATE TRIGGER migration_abort BEFORE UPDATE ON local_knowledge_checkpoint BEGIN SELECT RAISE(ABORT,'synthetic migration failure'); END");
  await assert.rejects(()=>knowledge.index(slug,old,oldRef),/synthetic migration failure/);
  assert.deepEqual(snapshot(db),before);assert.equal(knowledge.indexManifest(slug).wikiFormat,1);assert.equal(knowledge.readIndexedFile(slug,slug+"/changed.js",oldRef).text,legacyText);
  db.exec("DROP TRIGGER migration_abort");await knowledge.index(slug,old,oldRef);
  const published=knowledge.indexManifest(slug);assert.equal(published.wikiFormat,2);assert.deepEqual(published.ftsDelta,{inserted:0,updated:old.length,unchanged:0,removed:0});
  assert.equal(knowledge.readIndexedFile(slug,slug+"/changed.js",oldRef).text,legacyText);
  assert.equal(db.prepare("SELECT content FROM wiki_search WHERE path=?").get(slug+"/changed.js").content,old[1].content);
  assert(vectorPages.length===3&&vectorPages.every(p=>p===vectorPages[0]),"migration leaves exact headered vector input unchanged");
  const answer=await knowledge.search(slug,"oldProcessor");assert(answer.citations.some(c=>c.path===slug+"/changed.js"&&c.excerpt.startsWith("Source ref: "+oldRef+"\n")));
 }finally{db.close();}
});

test("published manifest and raw FTS body must match before evidence or source display can be released",async()=>{
 const db=new DatabaseSync(":memory:");try{
  const knowledge=createKnowledge(db,{atomicLocal:true,vectorDisabled:true});await knowledge.index(slug,old,oldRef);
  db.prepare("UPDATE wiki_search SET content=? WHERE path=?").run("forged private content",slug+"/changed.js");
  assert.throws(()=>knowledge.readIndexedFile(slug,slug+"/changed.js",oldRef),/unavailable/);
  const bad=await knowledge.search(slug,"forged private content");assert(!bad.citations.some(c=>c.path===slug+"/changed.js"));assert(!JSON.stringify(bad).includes("forged private content"));
  db.prepare("UPDATE local_index_files SET blob_hash=? WHERE path=?").run("f".repeat(64),slug+"/keep.js");
  assert.equal((await knowledge.search(slug,"orchid")).status,"unavailable");assert.throws(()=>knowledge.readIndexedFile(slug,slug+"/keep.js",oldRef),/unavailable/);
  await knowledge.index(slug,old,oldRef);assert(knowledge.readIndexedFile(slug,slug+"/changed.js",oldRef).text.includes("oldProcessor"));assert(knowledge.readIndexedFile(slug,slug+"/keep.js",oldRef).text.includes(old[0].hash));
 }finally{db.close();}
});


test("local graph cache reuses exact moved and unchanged syntax; resolves JS/Python imports against current paths; clean parity",async()=>{
 const db=new DatabaseSync(":memory:"),cleanDb=new DatabaseSync(":memory:");try{
  const knowledge=createKnowledge(db,{atomicLocal:true,vectorDisabled:true}),clean=createKnowledge(cleanDb,{atomicLocal:true,vectorDisabled:true});
  const jsWorker='import "./dep";\nexport function orchidWorker(){return 1;}';
  const pyWorker='from .dep import iris\ndef irisWorker():\n    return 1\n';
  const caller=file("src/caller.js",'import "./worker";\nexport function caller(){return 2;}');
  const dep=file("src/dep.js","export function oldDependency(){return 3;}");
  const pyDep=file("pkg/dep.py","def iris():\n    return 3\n");
  const pyCaller=file("pkg/caller.py","from .worker import irisWorker\ndef caller():\n    return 2\n");
  const beforeFiles=[caller,dep,pyDep,pyCaller,file("src/worker.js",jsWorker),file("pkg/worker.py",pyWorker)];
  const afterFiles=[caller,pyCaller,file("lib/worker.js",jsWorker),file("lib/dep.js","export function newDependency(){return 4;}"),file("newpkg/worker.py",pyWorker),file("newpkg/dep.py","def iris():\n    return 4\n")];
  await knowledge.index(slug,beforeFiles,oldRef);assert.deepEqual({...knowledge.indexManifest(slug).graphParse},{parsed:6,reused:0,skipped:0});
  const oldRows=snapshot(db),hashes=[caller,pyCaller,file("src/worker.js",jsWorker),file("pkg/worker.py",pyWorker)].map(f=>f.hash);
  // No insertion/update of unchanged or exact moved descriptors. An explicit
  // parser count plus unchanged cache payloads must agree on actual reuse.
  db.exec(`CREATE TRIGGER cache_reuse_insert BEFORE INSERT ON local_graph_parse_cache WHEN NEW.body_hash IN (${hashes.map(x=>"'"+x+"'").join(",")}) BEGIN SELECT RAISE(ABORT,'cache rewrite'); END;`);
  db.exec(`CREATE TRIGGER graph_cache_abort BEFORE UPDATE ON local_knowledge_checkpoint WHEN NEW.ref='${newRef}' BEGIN SELECT RAISE(ABORT,'synthetic graph publication failure'); END;`);
  await assert.rejects(()=>knowledge.index(slug,afterFiles,newRef),/synthetic graph publication failure/);assert.deepEqual(snapshot(db),oldRows);
  db.exec("DROP TRIGGER graph_cache_abort");await knowledge.index(slug,afterFiles,newRef);
  assert.deepEqual({...knowledge.indexManifest(slug).graphParse},{parsed:2,reused:4,skipped:0});
  const relations=db.prepare("SELECT source,target,kind FROM demo_graph_search_edges WHERE slug=? AND ref=? ORDER BY source,target,kind").all(slug,newRef);
  assert.deepEqual(relations.map(x=>({...x})),[
   {source:slug+"/lib/worker.js",target:slug+"/lib/dep.js",kind:"relative-js-import"},
   {source:slug+"/newpkg/worker.py",target:slug+"/newpkg/dep.py",kind:"python-import"}
  ]);
  assert(!relations.some(e=>e.source.endsWith("/caller.js")||e.source.endsWith("/caller.py")));
  assert.equal(db.prepare("SELECT count(*) n FROM local_graph_parse_cache WHERE slug=?").get(slug).n,6);
  await clean.index(slug,afterFiles,newRef);
  for(const q of ["orchidWorker","irisWorker","newDependency","caller","iris"]){assert.deepEqual(await knowledge.search(slug,q),await clean.search(slug,q),"exact clean graph parity: "+q);}
 }finally{db.close();cleanDb.close();}
});

test("local graph cache digest corruption or parser version mismatch reparses, never reuses across sources",async()=>{
 const db=new DatabaseSync(":memory:");try{
  const knowledge=createKnowledge(db,{atomicLocal:true,vectorDisabled:true});
  const files=[file("one.js","export function apple(){}"),file("two.py","def pear():\n    pass\n")];
  await knowledge.index(slug,files,oldRef);
  db.prepare("UPDATE local_graph_parse_cache SET payload='{}' WHERE slug=? AND body_hash=?").run(slug,files[0].hash);
  db.prepare("UPDATE local_graph_parse_cache SET parser='old-parser-version' WHERE slug=? AND body_hash=?").run(slug,files[1].hash);
  await knowledge.index(slug,files,newRef);assert.deepEqual({...knowledge.indexManifest(slug).graphParse},{parsed:2,reused:0,skipped:0});
  await knowledge.index("another-source",files,oldRef);assert.deepEqual({...knowledge.indexManifest("another-source").graphParse},{parsed:2,reused:0,skipped:0});
  assert((await knowledge.search("another-source","apple")).citations.every(c=>c.path.startsWith("another-source/")));
 }finally{db.close();}
});


test("local Python static call and inheritance evidence resolves same-module and explicit relative alias only; coverage and ACL",async()=>{
 const db=new DatabaseSync(":memory:");try{
  const k=createKnowledge(db,{atomicLocal:true,vectorDisabled:true});
  const core=file("pkg/core.py",[
   "from .helpers import remote as alias",
   "from .helpers import Parent as ImportedParent",
   "from .helpers import ambiguous",
   "def localTarget():",
   "    pass",
   "def mainCaller():",
   "    localTarget(); localTarget()",
   "    alias()",
   "    ambiguous()",
   "    obj.anything()",
   "def shadowed(localTarget):",
   "    localTarget()",
   "def shadowImport():",
   "    alias = lambda: None",
   "    alias()",
   "def closure():",
   "    localTarget = lambda: None",
   "    def nested():",
   "        localTarget()",
   "class LocalParent:",
   "    pass",
   "class Child(LocalParent, ImportedParent):",
   "    pass",
   "class DynamicChild(make_base()):",
   "    pass"
  ].join("\n"));
  const helpers=file("pkg/helpers.py","def remote():\n    pass\nclass Parent:\n    pass\ndef ambiguous():\n    pass\ndef ambiguous():\n    pass\n");
  const files=[core,helpers];
  await k.index(slug,files,oldRef);
  const result=await k.search(slug,"mainCaller Child localTarget remote Parent");
  const edges=result.symbolRelations;
  assert.equal(edges.length,5);assert(edges.every(e=>result.citations.some(c=>c.path===e.source&&c.ref===oldRef)&&result.citations.some(c=>c.path===e.target&&c.ref===oldRef)));
  assert.deepEqual(edges.filter(e=>e.kind==="python-static-call").map(e=>[e.sourceSymbol,e.targetSymbol,e.line,e.column]),[["mainCaller","localTarget",7,4],["mainCaller","localTarget",7,19],["mainCaller","remote",8,4]]);
  assert.deepEqual(edges.filter(e=>e.kind==="python-static-inheritance").map(e=>[e.sourceSymbol,e.targetSymbol,e.targetLine]),[["Child","LocalParent",20],["Child","Parent",3]]);
  assert.deepEqual({...result.symbolRelationCoverage},{calls:8,inheritance:3,dynamic:2,unresolved:4,resolved:5});
  assert(result.graph.every(e=>["python-import","relative-js-import"].includes(e.kind)));
  assert(!result.graphContext.symbolRelations,"static relation evidence is not yet provider input");
  const denied=await k.search(slug,"mainCaller",{authorized:()=>false});assert.equal(denied.status,"unavailable");assert(!denied.symbolRelations?.length);
  assert.equal((await k.search("other-source","mainCaller")).status,"unavailable");
  // Hosted continues to expose only its original import/symbol evidence.
  const hostedDb=new DatabaseSync(":memory:");try{const hosted=createKnowledge(hostedDb,{vectorDisabled:true});await hosted.index(slug,files,oldRef);const h=await hosted.search(slug,"mainCaller Child");assert.equal(h.symbolRelations,undefined);assert(!hostedDb.prepare("SELECT name FROM sqlite_master WHERE name='local_graph_symbol_relations'").get());}finally{hostedDb.close();}
 }finally{db.close();}
});

test("local Python relation cache re-resolves exact moved modules, atomically rolls back and repairs tampered relation digest",async()=>{
 const db=new DatabaseSync(":memory:"),cleanDb=new DatabaseSync(":memory:");try{
  const k=createKnowledge(db,{atomicLocal:true,vectorDisabled:true}),clean=createKnowledge(cleanDb,{atomicLocal:true,vectorDisabled:true});
  const caller=file("pkg/caller.py","from .dep import helper\ndef rootCaller():\n    helper()\n");
  const dep=file("pkg/dep.py","def helper():\n    pass\n"),next=[caller,file("moved/dep.py",dep.content)];
  await k.index(slug,[caller,dep],oldRef);const first=await k.search(slug,"rootCaller helper");assert.equal(first.symbolRelations.length,1);
  const before=snapshot(db);db.exec(`CREATE TRIGGER relation_abort BEFORE UPDATE ON local_knowledge_checkpoint WHEN NEW.ref='${newRef}' BEGIN SELECT RAISE(ABORT,'synthetic relation failure'); END`);
  await assert.rejects(()=>k.index(slug,next,newRef),/synthetic relation failure/);assert.deepEqual(snapshot(db),before);assert.deepEqual(await k.search(slug,"rootCaller helper"),first);
  db.exec("DROP TRIGGER relation_abort");await k.index(slug,next,newRef);assert.deepEqual({...k.indexManifest(slug).graphParse},{parsed:0,reused:2,skipped:0});
  const moved=await k.search(slug,"rootCaller helper");assert.equal(moved.symbolRelations.length,0);assert.equal(moved.symbolRelationCoverage.unresolved,1);
  await clean.index(slug,next,newRef);assert.deepEqual(moved,await clean.search(slug,"rootCaller helper"));
  // A valid repin of both exact bodies to the same package restores the edge.
  const relocated=[file("moved/caller.py",caller.content),next[1]];await k.index(slug,relocated,thirdRef);
  const repaired=await k.search(slug,"rootCaller helper");assert.equal(repaired.symbolRelations[0].target,slug+"/moved/dep.py");
  db.prepare("UPDATE local_graph_symbol_relations SET target_symbol='forged' WHERE slug=?").run(slug);
  await k.index(slug,relocated,thirdRef);assert.deepEqual(await k.search(slug,"rootCaller helper"),repaired);
 }finally{db.close();cleanDb.close();}
});

test("new empty relation tables do not invalidate verified legacy digest on failed schema migration",async()=>{
 const db=new DatabaseSync(":memory:");try{
  const {storageDigest}=require("../shared/local-index-manifest"),files=[file("pkg/core.py","def target():\n    pass\ndef caller():\n    target()\n")];
  const original=createKnowledge(db,{atomicLocal:true,vectorDisabled:true});await original.index(slug,files,oldRef);
  db.exec("DROP TABLE local_graph_symbol_relations; DROP TABLE local_graph_symbol_relation_stats");
  const legacy=storageDigest(db,slug);db.prepare("UPDATE local_index_manifest SET storage_digest=? WHERE slug=?").run(legacy,slug);
  const next=createKnowledge(db,{atomicLocal:true,vectorDisabled:true});assert.equal(storageDigest(db,slug),legacy);
  db.exec("CREATE TRIGGER relation_migration_abort BEFORE UPDATE ON local_knowledge_checkpoint BEGIN SELECT RAISE(ABORT,'synthetic relation migration failure'); END");
  await assert.rejects(()=>next.index(slug,files,oldRef),/synthetic relation migration failure/);
  assert.equal(storageDigest(db,slug),legacy);assert.equal(db.prepare("SELECT storage_digest FROM local_index_manifest WHERE slug=?").get(slug).storage_digest,legacy);
  assert.equal(db.prepare("SELECT count(*) n FROM local_graph_symbol_relations").get().n,0);
  db.exec("DROP TRIGGER relation_migration_abort");await next.index(slug,files,oldRef);
  assert.notEqual(storageDigest(db,slug),legacy);assert.equal((await next.search(slug,"caller target")).symbolRelations.length,1);
 }finally{db.close();}
});

test("TypeScript declared implements is a bounded same-file syntax relation; unsupported syntax is never guessed",async()=>{
 const db=new DatabaseSync(":memory:"),cleanDb=new DatabaseSync(":memory:");try{
  const k=createKnowledge(db,{atomicLocal:true,vectorDisabled:true}),clean=createKnowledge(cleanDb,{atomicLocal:true,vectorDisabled:true});
  const core=file("src/contracts.ts", "interface Contract {}\ninterface Other {}\n// class Lie implements Contract {}\nexport class Service implements Contract, Other, Missing { text = 'class Lie implements Contract {}'; }");
  const files=[core,file("src/duplicate.ts","interface Duplicate {}\ninterface Duplicate {}\nclass Fake implements Duplicate {}"),file("src/namespace.ts","namespace Outer { interface Inner {} class Fake implements Inner {} }"),file("src/qualified.ts","class Fake implements Other.Contract {}"),file("src/generic.ts","interface Contract<T> {}\nclass Fake implements Contract<string> {}"),file("src/template.ts","interface Contract {}\nclass Fake implements Contract { x = `fake`; }"),file("src/regex.ts","interface Contract {}\nclass Fake implements Contract { x = /fake/; }"),file("src/view.tsx","interface Contract {}\nclass Fake implements Contract {}"),file("src/js.js","interface Contract {}\nclass Fake implements Contract {}")];
  await k.index(slug,files,oldRef);const r=await k.search(slug,"Service Contract Other");
  const facts=r.symbolRelations.filter(e=>e.kind==="typescript-declared-implements");
  assert.deepEqual(facts.map(e=>[e.sourceSymbol,e.targetSymbol,e.line,e.targetLine]),[["Service","Contract",4,1],["Service","Other",4,2]]);
  assert(facts.every(e=>e.source===e.target&&e.source===slug+"/src/contracts.ts"&&e.ref===oldRef&&r.citations.some(c=>c.path===e.source&&c.ref===oldRef)));
  assert.deepEqual({...r.tsRelationCoverage},{eligible:1,skipped:7,observed:3,unresolved:1,resolved:2});
  assert.equal((await k.search(slug,"Service",{authorized:()=>false})).status,"unavailable");
  const moved=[file("src/moved.ts",core.content),...files.slice(1)];
  const before=snapshot(db);db.exec(`CREATE TRIGGER ts_abort BEFORE UPDATE ON local_knowledge_checkpoint WHEN NEW.ref='${newRef}' BEGIN SELECT RAISE(ABORT,'synthetic TS failure'); END`);
  await assert.rejects(()=>k.index(slug,moved,newRef),/synthetic TS failure/);assert.deepEqual(snapshot(db),before);assert.deepEqual(await k.search(slug,"Service Contract Other"),r);
  db.exec("DROP TRIGGER ts_abort");await k.index(slug,moved,newRef);assert.equal(k.indexManifest(slug).graphParse.parsed,0);
  await clean.index(slug,moved,newRef);const updated=await k.search(slug,"Service Contract Other");assert.deepEqual(updated,await clean.search(slug,"Service Contract Other"));assert(updated.symbolRelations.every(e=>e.source===slug+"/src/moved.ts"));
  // Old snapshots still readable before an explicit atomic same-ref rebuild.
  db.exec("DELETE FROM local_graph_symbol_relations WHERE kind='typescript-declared-implements'; DELETE FROM local_graph_ts_relation_stats;");
  const {storageDigest}=require("../shared/local-index-manifest");db.prepare("UPDATE local_index_manifest SET storage_digest=? WHERE slug=?").run(storageDigest(db,slug),slug);
  const old=await k.search(slug,"Service Contract Other");assert.equal(old.retrievalStatus.graph,"ready");assert.equal(old.tsRelationCoverage,null);assert.equal(old.symbolRelations.length,0);
  await k.index(slug,moved,newRef);assert.deepEqual(await k.search(slug,"Service Contract Other"),updated);
  const hostedDb=new DatabaseSync(":memory:");try{const hosted=createKnowledge(hostedDb,{vectorDisabled:true});await hosted.index(slug,[core],oldRef);const h=await hosted.search(slug,"Service Contract");assert.equal(h.tsRelationCoverage,undefined);assert.equal(h.symbolRelations,undefined);}finally{hostedDb.close();}
 }finally{db.close();cleanDb.close();}
});

test("optional real Babel JS/TS AST resolves bounded named calls with exact citations and cache rollback",async t=>{
 try{require.resolve("../shared/graph-runtime/node_modules/@babel/parser");}catch{t.skip("Explicit optional parser not installed");return;}
 const original=process.env.PROJECT_BRAIN_JS_AST_ENABLED,db=new DatabaseSync(":memory:"),cleanDb=new DatabaseSync(":memory:");try{
  delete process.env.PROJECT_BRAIN_JS_AST_ENABLED;
  const core=file("src/core.ts","import { helper as alias } from './dep';\nfunction localTarget(){return 1;}\nexport function mainCaller(){return alias()+localTarget();}\nfunction shadow(alias:number){return alias();}\nfunction dynamicCaller(){return obj.anything();}");
  const dep=file("src/dep.ts","export function helper(){return 1;}"),negative=file("src/negative.js","function fake(){return 'helper()';}\nfunction helper(){return 1;}\nfunction shadow(){const helper=()=>2;return helper();}"),files=[core,dep,negative];
  const legacy=createKnowledge(db,{atomicLocal:true,vectorDisabled:true});await legacy.index(slug,files,oldRef);assert.equal((await legacy.search(slug,"mainCaller helper")).jsAstCoverage,null);
  process.env.PROJECT_BRAIN_JS_AST_ENABLED="true";
  const k=createKnowledge(db,{atomicLocal:true,vectorDisabled:true}),clean=createKnowledge(cleanDb,{atomicLocal:true,vectorDisabled:true});
  assert.equal((await k.search(slug,"mainCaller helper")).jsAstCoverage,null);
  await k.index(slug,files,oldRef);
  const result=await k.search(slug,"mainCaller helper localTarget"),calls=result.symbolRelations.filter(e=>e.kind==="js-static-named-call");
  assert.equal(calls.length,2);assert.deepEqual(calls.map(e=>[e.sourceSymbol,e.targetSymbol]).sort((a,b)=>a[1].localeCompare(b[1])),[["mainCaller","helper"],["mainCaller","localTarget"]]);assert(calls.every(e=>e.ref===oldRef&&result.citations.some(c=>c.path===e.source&&c.ref===oldRef)&&result.citations.some(c=>c.path===e.target&&c.ref===oldRef)));
  assert.equal(result.jsAstCoverage.resolved,2);assert(result.jsAstCoverage.unresolved>=2);assert(result.jsAstCoverage.dynamic>=1);
  assert.equal((await k.search(slug,"mainCaller",{authorized:()=>false})).status,"unavailable");
  const moved=[core,file("moved/dep.ts",dep.content),negative];const before=snapshot(db);
  db.exec(`CREATE TRIGGER ast_abort BEFORE UPDATE ON local_knowledge_checkpoint WHEN NEW.ref='${newRef}' BEGIN SELECT RAISE(ABORT,'synthetic ast failure'); END`);
  await assert.rejects(()=>k.index(slug,moved,newRef),/synthetic ast failure/);assert.deepEqual(snapshot(db),before);assert.deepEqual(await k.search(slug,"mainCaller helper localTarget"),result);
  db.exec("DROP TRIGGER ast_abort");await k.index(slug,moved,newRef);assert.equal(k.indexManifest(slug).graphParse.parsed,0);
  await clean.index(slug,moved,newRef);const next=await k.search(slug,"mainCaller helper localTarget");assert.deepEqual(next,await clean.search(slug,"mainCaller helper localTarget"));assert.equal(next.symbolRelations.filter(e=>e.kind==="js-static-named-call").length,1);
 }finally{if(original===undefined)delete process.env.PROJECT_BRAIN_JS_AST_ENABLED;else process.env.PROJECT_BRAIN_JS_AST_ENABLED=original;db.close();cleanDb.close();}
});
