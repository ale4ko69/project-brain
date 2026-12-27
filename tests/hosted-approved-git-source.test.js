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

