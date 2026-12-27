"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),os=require("node:os"),path=require("node:path"),{execFileSync}=require("node:child_process"),{DatabaseSync}=require("node:sqlite");
const {loadApprovedGitSource}=require("../shared/approved-git-source");
const {createKnowledge}=require("../runtime/knowledge");
const {runIndex}=require("../demo");
function git(cwd,...args){return execFileSync("git",args,{cwd,encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim();}
function setup(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),"pb-approved-"));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 function repo(parent,slug,keyword,origin=null){
  const dir=path.join(root,parent,"same-name");fs.mkdirSync(dir,{recursive:true});
  git(dir,"init","-q");git(dir,"config","user.name","Synthetic fixture");git(dir,"config","user.email","fixture@example.invalid");
  fs.writeFileSync(path.join(dir,".gitignore"),"ignored.txt\n");
  fs.writeFileSync(path.join(dir,"README.md"),keyword+" reference");
  fs.writeFileSync(path.join(dir,"one.js"),"const fn=require('./two'); // "+keyword);
  fs.writeFileSync(path.join(dir,"two.js"),"module.exports=function "+keyword+"(){return 1};");
  fs.writeFileSync(path.join(dir,".env"),"fixture only");
  fs.writeFileSync(path.join(dir,"credential.txt"),"sk-"+ "A".repeat(25));
  fs.writeFileSync(path.join(dir,"binary.txt"),Buffer.from([0xff,0xfe]));
  fs.writeFileSync(path.join(dir,"ignored.txt"),"never indexed ignored fixture");
  fs.mkdirSync(path.join(dir,"node_modules"));fs.writeFileSync(path.join(dir,"node_modules","secret.txt"),"dependency");
  if(process.platform!=="win32"){fs.symlinkSync("README.md",path.join(dir,"linked.md"));}
  git(dir,"add",".");git(dir,"commit","-qm","fixture");if(origin!==null)git(dir,"remote","add","origin",origin);
  return {approvedSource:true,slug,sourceRoot:root,checkoutDir:dir,ref:git(dir,"rev-parse","HEAD"),expectedOrigin:origin};
 }
 return {root,repo};
}
test("approved explicit source IDs separate same-named repositories; FTS and graph retrieval and vector adapter paths stay scoped",async t=>{
 const {repo}=setup(t),a=repo("first","alpha-project","orchid"),b=repo("second","beta-project","cedar");
 const one=await loadApprovedGitSource(a),two=await loadApprovedGitSource(b);
 assert.deepEqual(one.files.map(f=>f.relativePath),["README.md","one.js","two.js"]);
 assert.deepEqual(two.files.map(f=>f.relativePath),["README.md","one.js","two.js"]);
 assert.equal(one.ref,a.ref);assert.equal(one.slug,a.slug);
 const vectorWrites=[],vector={replace:async(slug,ref,pages)=>vectorWrites.push({slug,ref,paths:pages.map(p=>p.path)}),search:async()=>["alpha-project/two.js","beta-project/two.js"]};
 const db=new DatabaseSync(":memory:");t.after(()=>db.close());
 const knowledge=createKnowledge(db,{vectorAdapter:vector});
 for(const source of [one,two])assert.equal((await knowledge.index(source.slug,source.files,source.ref)).state,"ready");
 assert.deepEqual(vectorWrites.map(w=>w.paths),[["alpha-project/README.md","alpha-project/one.js","alpha-project/two.js"],["beta-project/README.md","beta-project/one.js","beta-project/two.js"]]);
 const first=await knowledge.search(a.slug,"orchid"),second=await knowledge.search(b.slug,"cedar");
 assert(first.citations.length>0);assert(second.citations.length>0);
 assert(first.citations.every(c=>c.path.startsWith(a.slug+"/")));assert(second.citations.every(c=>c.path.startsWith(b.slug+"/")));
 assert(first.retrievalSources.vector.includes(a.slug+"/two.js"));assert(!first.retrievalSources.vector.includes(b.slug+"/two.js"));
 assert(first.graph.every(e=>e.source.startsWith(a.slug+"/")&&e.target.startsWith(a.slug+"/")));
 assert(first.graph.some(e=>e.source===a.slug+"/one.js"&&e.target===a.slug+"/two.js"));
 assert.throws(()=>knowledge.readIndexedFile(a.slug,b.slug+"/README.md",b.ref));
 assert(knowledge.readIndexedFile(a.slug,a.slug+"/README.md",a.ref).text.includes("orchid"));
});
test("explicit approval, exact origin and pin, root containment and scan budget fail closed",async t=>{
 const {repo,root}=setup(t),a=repo("first","alpha-project","orchid","https://example.invalid/first.git");
 await assert.rejects(()=>loadApprovedGitSource({...a,approvedSource:false}),/Explicit approved/);
 await assert.rejects(()=>loadApprovedGitSource({...a,expectedOrigin:undefined}),/Explicit approved/);
 await assert.rejects(()=>loadApprovedGitSource({...a,slug:"../escape"}),/Explicit approved/);
 await assert.rejects(()=>loadApprovedGitSource({...a,ref:"HEAD"}),/Explicit approved/);
 await assert.rejects(()=>loadApprovedGitSource({...a,ref:"f".repeat(40)}),/mismatch/);
 await assert.rejects(()=>loadApprovedGitSource({...a,expectedOrigin:"https://example.invalid/other.git"}),/origin mismatch/);
 await assert.rejects(()=>loadApprovedGitSource({...a,sourceRoot:path.join(root,"first","same-name","node_modules")}),/outside/);
 await assert.rejects(()=>loadApprovedGitSource(a,{allowed:()=>false}),/disabled/);
 let checks=0;await assert.rejects(()=>loadApprovedGitSource(a,{allowed:()=>++checks<4}),/disabled/);
 await assert.rejects(()=>loadApprovedGitSource(a,{maxFiles:1}),/budget/);
 await assert.rejects(()=>loadApprovedGitSource(a,{maxTotalBytes:2}),/budget/);
 fs.writeFileSync(path.join(a.checkoutDir,"README.md"),"dirty fixture");
 await assert.rejects(()=>loadApprovedGitSource(a),/clean/);
 git(a.checkoutDir,"checkout","--","README.md");
 if(process.platform!=="win32"){
  const marker=path.join(root,"filter-executed");
  git(a.checkoutDir,"config","filter.fixture.clean","touch "+marker);
  await assert.rejects(()=>loadApprovedGitSource(a),/external Git filters/);
  assert.equal(fs.existsSync(marker),false);
 }
});
test("hosted demo adapter still refuses arbitrary origins and publishes exactly pinned Fabric slug, no real network",async t=>{
 const {repo,root}=setup(t),source=repo("first","fixture","orchid","https://example.invalid/repo.git");
 const runtime=path.join(root,"runtime");fs.mkdirSync(runtime);
 const env={SOURCE_CHECKOUT_DIR:source.checkoutDir,SOURCE_PINNED_REF:source.ref};
 const calls=[],knowledge={index:async(...args)=>{calls.push(args);return {state:"ready"};}};
 await assert.rejects(()=>runIndex(env,{actual:runtime},knowledge),/origin mismatch/);
 assert.equal(calls.length,0);assert.equal(fs.existsSync(path.join(runtime,".pinned-scan.lock")),false);
 git(source.checkoutDir,"remote","set-url","origin","https://github.com/ale4ko69/ai-agent-fabric.git");
 const result=await runIndex(env,{actual:runtime},knowledge);
 assert.equal(result.source,"ai-agent-fabric");assert.equal(result.ref,source.ref);assert.equal(calls.length,1);
 assert.equal(calls[0][0],"ai-agent-fabric");assert.equal(calls[0][2],source.ref);
 assert.deepEqual(calls[0][1].map(f=>f.relativePath),["README.md","one.js","two.js"]);
});

test("approved arbitrary Git source flows through scoped history and display; foreign scope cannot be replayed",async t=>{
 const {repo}=setup(t),a=repo("first","alpha-project","orchid"),b=repo("second","beta-project","cedar");
 const db=new DatabaseSync(":memory:"),historyDb=new DatabaseSync(":memory:");t.after(()=>{db.close();historyDb.close();});
 const knowledge=createKnowledge(db,{vectorAdapter:{replace:async()=>{},search:async()=>["alpha-project/one.js","beta-project/one.js"]}});
 for(const src of [a,b]){const scan=await loadApprovedGitSource(src);await knowledge.index(scan.slug,scan.files,scan.ref);}
 const first=await knowledge.search(a.slug,"orchid"),second=await knowledge.search(b.slug,"cedar");
 const {createDemoHistory}=require("../runtime/history"),{displayCitation}=require("../ui/assets/ui-chat"),{randomUUID}=require("node:crypto");
 const owner={verified:true,role:"admin",clientId:"ai-brain",subject:randomUUID()},other={...owner,subject:randomUUID()};
 const scoped=createDemoHistory(historyDb,{sourceSlug:a.slug}),chat=scoped.create(owner),req=randomUUID();
 const mixed={...first,citations:[...first.citations,...second.citations],graph:[...first.graph,...second.graph,{source:first.citations[0].path,target:second.citations[0].path}],retrievalSources:{fts:[...first.retrievalSources.fts,...second.retrievalSources.fts],vector:[...first.retrievalSources.vector,...second.retrievalSources.vector],graph:[...first.retrievalSources.graph,...second.retrievalSources.graph]}};
 const stored=scoped.append(owner,chat.id,req,"Orchid?","retrieval",mixed);
 assert(stored.citations.length>0);assert(stored.citations.every(c=>displayCitation(c)&&c.path.startsWith(a.slug+"/")));
 assert(stored.graph.every(e=>e.source.startsWith(a.slug+"/")&&e.target.startsWith(a.slug+"/")));
 for(const paths of Object.values(stored.retrievalSources))assert(paths.every(p=>p.startsWith(a.slug+"/")));
 assert(!JSON.stringify(stored).includes(b.slug));
 assert.throws(()=>scoped.read(other,chat.id),/unavailable/);
 assert.throws(()=>scoped.append(owner,chat.id,randomUUID(),"Mixed?","ai",{...mixed,status:"grounded-ai",answer:"potential foreign content"}),/scope mismatch/);
 const grounded=scoped.append(owner,chat.id,randomUUID(),"Orchid detail?","ai",{...first,status:"grounded-ai",answer:"Orchid details"});
 assert(grounded.citations.length>0);
 assert.equal(scoped.context(owner,chat.id,a.ref).length,1);
 assert.equal(scoped.context(owner,chat.id,b.ref).length,0);
 assert.throws(()=>createDemoHistory(historyDb,{sourceSlug:b.slug}),/scope mismatch/);
 assert.throws(()=>createDemoHistory(historyDb),/Invalid history source scope/);
 assert.equal(createDemoHistory(historyDb,{sourceSlug:a.slug}).read(owner,chat.id).turns.length,2);
 for(const bad of ["../secret","alpha-project/../secret","alpha-project//secret","https://example.invalid","alpha-project/a\\b","/alpha-project/readme"])assert(!displayCitation({path:bad,ref:a.ref}));
 assert(!displayCitation({path:a.slug+"/README.md",ref:"HEAD"}));
});
