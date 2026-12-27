"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),path=require("node:path"),{spawnSync}=require("node:child_process");
const root=path.resolve(__dirname,"..");
test("standalone imports the neutral handler without loading hosted startup and policy adapters",()=>{
 const child=spawnSync(process.execPath,["-e",`require("./standalone");console.log(JSON.stringify(Object.keys(require.cache).filter(p=>p.startsWith(process.cwd()+require("node:path").sep)).map(p=>require("node:path").relative(process.cwd(),p).split(require("node:path").sep).join("/"))));`],{cwd:root,encoding:"utf8",timeout:15000});
 assert.equal(child.status,0,child.stderr);
 const loaded=JSON.parse(child.stdout);
 assert(loaded.includes("runtime/http-handler.js"));
 for(const hosted of ["demo/index.js","demo/config-env.js","demo/auth-adapter.js","demo/invitations.js","demo/source-policy.js","demo/scanner.js","demo/guest-observability.js","demo/admin-observability.js","demo/notifications.js","demo/provider-settings.js","demo/chat.js","demo/researcher.js","demo/researcher-enrichment.js"]){
  assert(!loaded.includes(hosted),"Unexpected hosted dependency: "+hosted);
 }
});
test("hosted legacy entrypoint re-exports the exact shared handler",()=>{
 assert.strictEqual(require("../demo").createHandler,require("../runtime/http-handler").createHandler);
});
