"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path"),{DatabaseSync}=require("node:sqlite");
const {createUserCredentialStore}=require("../demo/user-credential-store"),{createDemoChat}=require("../demo/chat"),{createDemoResearcher}=require("../demo/researcher"),{createProviderSettings}=require("../demo/provider-settings");
const owner={verified:true,role:"admin",clientId:"ai-brain",subject:"11111111-1111-4111-8111-111111111111",dailyLimit:10},guest={verified:true,role:"demo",clientId:"ai-brain",subject:"22222222-2222-4222-8222-222222222222",dailyLimit:3},other={...guest,subject:"33333333-3333-4333-8333-333333333333"};
function fixture(fn){const db=new DatabaseSync(":memory:"),parent=fs.mkdtempSync(path.join(os.tmpdir(),"pb-r10-fixture-")),dir=path.join(parent,"ai-brain-user-credentials");fs.mkdirSync(dir,{mode:0o700});fs.chmodSync(dir,0o700);let time=Date.parse("2026-01-01");const store=createUserCredentialStore({directory:dir,encryptionKey:Buffer.alloc(32,7).toString("base64"),profileId:"fixture",clock:()=>time});return Promise.resolve().then(()=>fn({db,dir,store,clock:()=>new Date(time),advance:ms=>time+=ms})).finally(()=>{db.close();for(const name of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,name));fs.rmdirSync(dir);fs.rmdirSync(parent);});}
const env={DEMO_AI_ENABLED:"true",DEMO_AI_POLICY_ACK:"public-fabric-only",DEMO_AI_DAILY_REQUESTS:"10",DEMO_AI_PROVIDER:"fixture",DEMO_AI_MODEL:"chat-a",DEMO_AI_ALLOWED_MODELS_JSON:'["chat-a","chat-b"]',DEMO_AI_ENDPOINT:"https://example.invalid/v1/chat/completions",DEMO_AI_API_KEY:"organization-fixture",DEMO_AI_IDENTITY_MODE:"choice",DEMO_RESEARCHER_ENABLED:"true",DEMO_RESEARCHER_POLICY_ACK:"public-fabric-only",DEMO_RESEARCHER_DAILY_REQUESTS:"5",DEMO_RESEARCHER_PROVIDER:"fixture",DEMO_RESEARCHER_MODEL:"research-a",DEMO_RESEARCHER_ALLOWED_MODELS_JSON:'["research-a","research-b"]',DEMO_RESEARCHER_ENDPOINT:"https://research.example.invalid/v1/chat/completions",DEMO_RESEARCHER_API_KEY:"research-fixture"};
const knowledge={checkpoint:{get:()=>({state:"ready",ref:"a".repeat(40)})},search:async()=>({status:"retrieval-only",citations:[{path:"ai-agent-fabric/a",excerpt:"public evidence"}]})};
test("AES-GCM per-subject credential scope, at rest encrypted, expiry, tamper/rotation/disconnect",()=>fixture(({dir,store,advance})=>{
 const result=store.connect(guest,{secret:"personal-fixture-key",ttlDays:1});assert.equal(result.connected,true);assert(!JSON.stringify(result).includes("personal-fixture"));
 const file=path.join(dir,guest.subject+".json");assert(!fs.readFileSync(file,"utf8").includes("personal-fixture-key"));if(process.platform!=="win32")assert.equal(fs.statSync(file).mode&0o077,0);
 const status=store.status(guest);assert.equal(store.resolve(guest,status.version),"personal-fixture-key");assert.equal(store.status(other).connected,false);
 assert.throws(()=>store.resolve(other,status.version));assert.throws(()=>store.connect({...guest,verified:false},{secret:"personal-fixture-key"}));
 fs.copyFileSync(file,path.join(dir,other.subject+".json"));assert.throws(()=>store.resolve(other,status.version));fs.unlinkSync(path.join(dir,other.subject+".json"));
 advance(86400001);assert.equal(store.status(guest).connected,false);assert.throws(()=>store.resolve(guest,status.version));
 store.connect(guest,{secret:"replacement-fixture",ttlDays:1});assert.throws(()=>store.resolve(guest,status.version));store.disconnect(guest);assert.equal(store.status(guest).connected,false);
}));
test("choice mode explicit own credential or organization; no borrowing, independent role models and budgets",()=>fixture(async({db,store,clock})=>{
 const calls=[];const settings=createProviderSettings(db,{env,getAdminSubject:()=>owner.subject});
 const request=async(url,opts)=>{const v=JSON.parse(opts.body);calls.push({host:new URL(url).hostname,model:v.model,authorization:opts.headers.Authorization});return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({text:"grounded",citations:["ai-agent-fabric/a"]})}}]}));};
 const chat=createDemoChat({db,knowledge,env,request,clock,credentialStore:store,providerSettings:settings});
 assert.equal(chat.capability(guest).available,false);await assert.rejects(()=>chat.answer("q",{identity:guest,authorized:()=>true}));assert.equal(calls.length,0);
 chat.connect(guest,{secret:"personal-fixture-key",ttlDays:1});chat.choose(guest,{mode:"user-managed"});chat.choose(other,{mode:"user-managed"});assert.equal(chat.capability(other).available,false);
 await assert.rejects(()=>chat.answer("q",{identity:other,authorized:()=>true}));assert.equal(calls.length,0);
 await chat.answer("q",{identity:guest,authorized:()=>true});assert.equal(calls[0].authorization,"Bearer personal-fixture-key");assert.equal(calls[0].model,"chat-a");
 chat.choose(owner,{mode:"organization-managed"});await chat.answer("q",{identity:owner,authorized:()=>true});assert.equal(calls[1].authorization,"Bearer organization-fixture");
 assert.throws(()=>settings.select(guest,{role:"chat",model:"chat-b",version:0}));assert.throws(()=>settings.select(owner,{role:"chat",model:"research-b",version:0}));
 settings.select(owner,{role:"chat",model:"chat-b",version:0});assert.equal(settings.inspect(owner).researcher.model,"research-a");
 const researcher=createDemoResearcher({db,knowledge,env,request,clock,providerSettings:settings});await researcher.analyze("q",{operatorApproved:true});assert.equal(calls[2].authorization,"Bearer research-fixture");assert.equal(calls[2].model,"research-a");
 await chat.answer("q",{identity:guest,authorized:()=>true});assert.equal(calls[3].model,"chat-b");
 chat.disconnect(guest);await assert.rejects(()=>chat.answer("q",{identity:guest,authorized:()=>true}));assert.equal(calls.length,4);
 assert(!JSON.stringify(settings.inspect(owner)).includes("fixture-key"));assert(!JSON.stringify(chat.capability(owner)).includes("organization-fixture"));
 const rows=db.prepare("SELECT role,principal FROM local_workload_ledger ORDER BY role,principal").all();assert.equal(rows.filter(r=>r.role==="researcher"&&r.principal==="system").length,1);
}));
test("credential revocation or model version change before provider dispatch prevents request",()=>fixture(async({db,store,clock})=>{
 const settings=createProviderSettings(db,{env,getAdminSubject:()=>owner.subject});let calls=0;
 let chat;const gatedKnowledge={...knowledge,search:async()=>{chat.disconnect(guest);return knowledge.search();}};
 chat=createDemoChat({db,knowledge:gatedKnowledge,env,clock,credentialStore:store,providerSettings:settings,request:async()=>{calls++;throw Error("unexpected call")}});
 chat.connect(guest,{secret:"personal-fixture-key"});chat.choose(guest,{mode:"user-managed"});
 await assert.rejects(()=>chat.answer("q",{identity:guest,authorized:()=>true}));assert.equal(calls,0);
 const otherChat=createDemoChat({db,knowledge:{...knowledge,search:async()=>{settings.select(owner,{role:"chat",model:"chat-b",version:0});return knowledge.search();}},env,clock,credentialStore:store,providerSettings:settings,request:async()=>{calls++;throw Error("unexpected call")}});
 otherChat.choose(owner,{mode:"organization-managed"});await assert.rejects(()=>otherChat.answer("q",{identity:owner,authorized:()=>true}));assert.equal(calls,0);
}));
test("authenticated personal provider HTTP routes never reveal credentials or mutate another account",()=>fixture(async({db,store,clock})=>{
 const {createHandler}=require("../demo/index");
 const settings=createProviderSettings(db,{env,getAdminSubject:()=>owner.subject});
 const chat=createDemoChat({db,knowledge,env,clock,credentialStore:store,providerSettings:settings,request:async()=>{throw Error("Unexpected provider call");}});
 let identity=guest,active=true;
 const auth={authenticate:async()=>{if(!active)throw Error("expired");return identity;}};
 const handler=createHandler({auth,knowledge,chat,providerSettings:settings,adminApi:{}});
 async function post(url,body){let status,raw;await handler({method:"POST",url,headers:{"content-type":"application/json"},async *[Symbol.asyncIterator](){yield JSON.stringify(body);}},{setHeader(){},writeHead(code){status=code;},end(data){raw=data;}});return {status,raw,body:JSON.parse(raw)};}
 const r=await post("/auth/provider/connect",{secret:"guest-secret-fixture",ttlDays:1});assert.equal(r.status,200);assert(!r.raw.includes("guest-secret-fixture"));assert(!r.raw.includes("secretRef"));assert(!r.raw.includes("version"));
 assert.equal((await post("/auth/provider/choose",{mode:"user-managed"})).body.provider.available,true);
 assert.equal((await post("/auth/admin/models/select",{role:"chat",model:"chat-b",version:0})).status,403);
 identity=other;assert.equal((await post("/auth/provider/status",{})).body.provider.personalConnected,false);
 identity=owner;const models=await post("/auth/admin/models/list",{});assert.equal(models.status,200);assert(!models.raw.includes("organization-fixture"));assert(!models.raw.includes("research-fixture"));
 assert.equal((await post("/auth/admin/models/select",{role:"chat",model:"chat-b",version:0})).body.chat.model,"chat-b");
 identity=guest;active=false;assert.equal((await post("/auth/provider/disconnect",{})).status,401);assert.equal(store.status(guest).connected,true);
}));
