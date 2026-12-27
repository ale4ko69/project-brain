"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),path=require("node:path"),{spawnSync}=require("node:child_process");
const root=path.resolve(__dirname,"..");
const scripts=require("../package.json").scripts;
test("main default start is standalone; hosted start/index aliases are absent",()=>{
 assert.equal(scripts.start,"node standalone/index.js serve");
 assert.equal(scripts["start:local"],scripts.start);
 assert.equal(scripts["setup:local"],"node standalone/index.js setup");
 assert.equal(scripts.index,undefined);
 assert(!Object.values(scripts).some(script=>/^node demo\/index\.js /.test(script)));
});
test("standalone default command without an explicit config fails closed",()=>{
 const result=spawnSync(process.execPath,["standalone/index.js","serve"],{cwd:root,encoding:"utf8",timeout:10000,env:{PATH:process.env.PATH}});
 assert.equal(result.status,1);
 assert.match(result.stderr,/Standalone setup\/startup refused/);
 assert.doesNotMatch(result.stdout,/listening|workspace:/i);
});
