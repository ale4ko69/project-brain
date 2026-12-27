"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),path=require("node:path"),{spawnSync}=require("node:child_process");
const root=path.resolve(__dirname,"..");
test("standalone imports the neutral handler without loading hosted startup and policy adapters",()=>{
 const child=spawnSync(process.execPath,["-e",`require("./standalone");console.log(JSON.stringify(Object.keys(require.cache).filter(p=>p.startsWith(process.cwd()+require("node:path").sep)).map(p=>require("node:path").relative(process.cwd(),p).split(require("node:path").sep).join("/"))));`],{cwd:root,encoding:"utf8",timeout:15000});
 assert.equal(child.status,0,child.stderr);
 const loaded=JSON.parse(child.stdout);
 assert(loaded.includes("runtime/http-handler.js"));
 assert(loaded.includes("runtime/auth-http.js"));
 assert(loaded.includes("runtime/shoelace-assets.json"));
 assert.deepEqual(loaded.filter(name=>name.startsWith("demo/")),[],"Standalone startup must not load hosted source modules");
 const fs=require("node:fs");
 for(const name of ["auth-http.js","shoelace-assets.json"]){
  assert(fs.statSync(path.join(root,"runtime",name)).isFile());
  assert(!fs.existsSync(path.join(root,"demo",name)));
 }
 for(const hosted of ["demo/index.js","demo/retrieval-admission.js","demo/config-env.js","demo/auth-adapter.js","demo/invitations.js","demo/source-policy.js","demo/scanner.js","demo/guest-observability.js","demo/admin-observability.js","demo/notifications.js","demo/provider-settings.js","demo/chat.js","demo/researcher.js","demo/researcher-enrichment.js"]){
  assert(!loaded.includes(hosted),"Unexpected hosted dependency: "+hosted);
 }
});
test("neutral handler requires an explicit safe source and profile-specific admission",()=>{
 const {createHandler}=require("../runtime/http-handler"),auth={method:"email-otp"};
 assert.throws(()=>createHandler({auth,knowledge:{}}),/profile and approved source/);
 assert.throws(()=>createHandler({profile:"hosted",sourceSlug:"../outside",retrievalAdmission:{},auth,knowledge:{}}),/profile and approved source/);
 assert.throws(()=>createHandler({profile:"hosted",sourceSlug:"example",retrievalAdmission:null,auth,knowledge:{}}),/profile-specific admission/);
 assert.throws(()=>createHandler({profile:"local",sourceSlug:"example",retrievalAdmission:{admit:()=>true,retryAfterSeconds:()=>1},auth,knowledge:{}}),/profile-specific admission/);
 const fs=require("node:fs");
 assert(!fs.readFileSync(path.join(root,"runtime/http-handler.js"),"utf8").includes("ai-agent-fabric"));
});
test("history import and replay authorization bind the explicit server-approved source, never a fallback",async()=>{
 const {createAuthHttp}=require("../runtime/auth-http");
 const identity={subject:"owner",role:"admin"},adapter={authenticate:async()=>identity};
 const proofCalls=[];let allow=true,denySecond=false,reads=0,imports=0;
 const sourcePolicy={proof(_identity,slug){assert.equal(slug,"approved-fixture");proofCalls.push(slug);return allow&&!(denySecond&&proofCalls.length===2)?1:null;}};
 const history={read(){reads++;return {chat:{id:"fixture"}};},importTranscript(){imports++;return {id:"fixture"};}};
 for(const sourceSlug of [undefined,"../outside","two/slugs"])assert.throws(()=>createAuthHttp({adapter,sourcePolicy,sourceSlug}),/approved source scope/);
 const transport=createAuthHttp({adapter,sourcePolicy,sourceSlug:"approved-fixture",history});
 const post=async(url,body)=>{let status;await transport.handle({method:"POST",url,headers:{"content-type":"application/json"},async *[Symbol.asyncIterator](){yield JSON.stringify(body);}},{writeHead(code){status=code;},end(){}});return status;};
 assert.equal(await post("/auth/chats/get",{id:"fixture"}),200);assert.equal(reads,1);
 assert.equal(await post("/auth/chats/import",{format:"markdown",text:"fixture"}),200);assert.equal(imports,1);
 allow=false;assert.equal(await post("/auth/chats/get",{id:"fixture"}),403);assert.equal(await post("/auth/chats/import",{format:"markdown",text:"fixture"}),403);assert.equal(reads,1);assert.equal(imports,1);
 allow=true;denySecond=true;proofCalls.length=0;assert.equal(await post("/auth/chats/import",{format:"markdown",text:"fixture"}),401);assert.equal(imports,1);
});
