"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),path=require("node:path"),{spawnSync}=require("node:child_process");
const root=path.resolve(__dirname,"..");
const scripts=require("../package.json").scripts;
test("demo profile exposes explicit hosted commands, with separate local aliases and no bare startup",()=>{
 assert.equal(scripts.start,undefined);
 assert.equal(scripts.index,undefined);
 assert.equal(scripts["start:demo"],"node demo/index.js serve");
 assert.equal(scripts["index:demo"],"node demo/index.js index");
 assert.equal(scripts["start:local"],"node standalone/index.js serve");
 assert.equal(scripts["setup:local"],"node standalone/index.js setup");
 assert.equal(scripts["setup:folder"],"node standalone/index.js setup-folder");
 assert.equal(scripts["repin:folder"],"node standalone/index.js repin-folder");
 assert.equal(scripts["recover:folder"],"node standalone/index.js recover-folder");
 assert.equal(scripts["repin:git"],"node standalone/index.js repin-git");
 assert.equal(scripts["recover:git"],"node standalone/index.js recover-git");
 assert.equal(scripts["recover:local"],"node standalone/index.js recover");
 assert.equal(scripts["embedding"],"node runtime/bge-worker.mjs");
 assert.equal(scripts["embedding:demo"],"node demo/bge-worker.mjs");
 assert.equal(scripts["backup:local"],"node standalone/workspace-backup.js backup");
 assert.equal(scripts["backup:primary-vector"],"node standalone/workspace-backup.js backup-primary-vector");
 assert.equal(scripts["verify:primary-vector-backup"],"node standalone/workspace-backup.js verify-primary-vector");
 assert.equal(scripts["restore:local"],"node standalone/workspace-backup.js restore");
 for(const command of ["list","add","index","activate","deactivate","disable","rename","repin","recover","bind-primary-git","verify-primary-vector"]){
  assert.equal(scripts["sources:"+command],"node standalone/source-registry.js "+command);
 }
 assert.equal(scripts["publish:demo"],"node tools/release/publish-demo.mjs");
});
test("standalone explicit command without an explicit config fails closed",()=>{
 const result=spawnSync(process.execPath,["standalone/index.js","serve"],{cwd:root,encoding:"utf8",timeout:10000,env:{PATH:process.env.PATH}});
 assert.equal(result.status,1);
 assert.match(result.stderr,/Standalone setup\/startup refused/);
 assert.doesNotMatch(result.stdout,/listening|workspace:/i);
});
