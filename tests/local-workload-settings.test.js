"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {DatabaseSync}=require("node:sqlite");
const {createLocalWorkloadSettings}=require("../shared/local-workload-settings"),{createWorkloadLedger}=require("../shared/workload-ledger");
const owner={verified:true,role:"admin",clientId:"ai-brain",subject:"fixture-owner"},admin=()=>owner.subject;
const env={CHAT_AI_API_KEY:"synthetic-chat-secret",RESEARCHER_AI_API_KEY:"synthetic-research-secret"};
const budget={perDeployment:4,perPrincipal:2,maxInputTokens:24000,maxOutputTokens:256,maxDailyTokens:100000};
const settings=(overrides={})=>({enabled:true,provider:"openai-compatible",model:"fixture",endpoint:"https://provider.example.invalid/v1/chat/completions",allowHttpLoopback:false,credential:"environment",timeoutMs:15000,budget:{...budget},...overrides});
function setup(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),"pb-workload-settings-"));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const filename=path.join(dir,"settings.sqlite"),db=new DatabaseSync(filename);t.after(()=>db.close());return {dir,filename,db};}
test("both workloads disabled by default; authenticated independent versioned settings survive restart without secrets",{skip:false},t=>{
 const {filename,db}=setup(t),svc=createLocalWorkloadSettings(db,{getAdminSubject:admin,env});
 assert.deepEqual(svc.inspect(owner),{chat:{enabled:false,version:0,available:false,credentialConfigured:false},researcher:{enabled:false,version:0,available:false,credentialConfigured:false}});
 assert.throws(()=>svc.prepare("chat"));
 for(const bad of [{...owner,role:"demo"},{...owner,subject:"other"},{...owner,verified:false}])assert.throws(()=>svc.configure(bad,{role:"chat",version:0,settings:settings()}));
 const a=svc.configure(owner,{role:"chat",version:0,settings:settings()});assert.equal(a.chat.available,true);assert.equal(a.researcher.enabled,false);
 assert.throws(()=>svc.configure(owner,{role:"chat",version:0,settings:settings({model:"changed"})}));
 svc.configure(owner,{role:"researcher",version:0,settings:settings({model:"research-model",provider:"openai",endpoint:"https://api.openai.com/v1/chat/completions",budget:{...budget,perDeployment:2,perPrincipal:1}})});
 const db2=new DatabaseSync(filename);t.after(()=>db2.close());const reopened=createLocalWorkloadSettings(db2,{getAdminSubject:admin,env}),safe=reopened.inspect(owner);
 assert.equal(safe.chat.model,"fixture");assert.equal(safe.researcher.model,"research-model");assert.equal(safe.researcher.budget.perDeployment,2);
 for(const secret of Object.values(env)){assert(!JSON.stringify(safe).includes(secret));assert(!JSON.stringify(db.prepare("SELECT * FROM local_workload_settings").all()).includes(secret));}
 reopened.configure(owner,{role:"chat",version:1,settings:{enabled:false}});assert.equal(svc.inspect(owner).chat.available,false);assert.equal(svc.inspect(owner).researcher.available,true);
 assert.throws(()=>svc.prepare("chat"));
});
test("reject unsupported provider, nonapproved HTTP, endpoint credentials, malformed budget, role/missing credentials without overwriting previous settings",t=>{
 const {db}=setup(t),svc=createLocalWorkloadSettings(db,{getAdminSubject:admin,env:{CHAT_AI_API_KEY:env.CHAT_AI_API_KEY}});
 svc.configure(owner,{role:"chat",version:0,settings:settings()});
 for(const invalid of [
  {provider:"magic-cli"}, {model:""}, {endpoint:"http://provider.example.invalid/v1/chat/completions",allowHttpLoopback:true},
  {endpoint:"http://127.1:9000/v1/chat/completions",allowHttpLoopback:true}, {endpoint:"http://127.0.0.1:9000/v1/chat/completions"},
  {endpoint:"https://u:p@provider.example.invalid/v1/chat/completions"}, {endpoint:"https://provider.example.invalid/v1/chat/completions?key=x"},
  {provider:"openai"}, {timeoutMs:10}, {credential:"CHAT_AI_API_KEY"}, {budget:{...budget,perPrincipal:5}}, {apiKey:"cannot-store-raw"}
 ])assert.throws(()=>svc.configure(owner,{role:"chat",version:1,settings:settings(invalid)}));
 assert.throws(()=>svc.configure(owner,{role:"researcher",version:0,settings:settings()}));
 assert.equal(svc.inspect(owner).chat.version,1);assert.equal(svc.inspect(owner).researcher.enabled,false);
 const noKey=createLocalWorkloadSettings(db,{getAdminSubject:admin,env:{RESEARCHER_AI_API_KEY:env.RESEARCHER_AI_API_KEY}});
 assert.equal(noKey.inspect(owner).chat.available,false);assert.throws(()=>noKey.prepare("chat"));
});
test("only explicitly approved loopback HTTP; private-file credentials fixed to role and must be private regular files",{skip:process.platform==="win32"},t=>{
 const {dir,db}=setup(t),svc=createLocalWorkloadSettings(db,{getAdminSubject:admin,credentialDirectory:dir});
 const file=path.join(dir,"chat.credential"),local=settings({credential:"private-file",endpoint:"http://127.0.0.1:9000/v1/chat/completions",allowHttpLoopback:true});
 fs.writeFileSync(file,"synthetic-file-secret\n",{mode:0o600});
 svc.configure(owner,{role:"chat",version:0,settings:local});
 assert.equal(svc.inspect(owner).chat.available,true);
 assert.throws(()=>svc.configure(owner,{role:"researcher",version:0,settings:local}));
 fs.chmodSync(file,0o644);assert.equal(svc.inspect(owner).chat.available,false);assert.throws(()=>svc.prepare("chat"));
 fs.chmodSync(file,0o600);fs.renameSync(file,file+".saved");fs.symlinkSync(file+".saved",file);
 assert.equal(svc.inspect(owner).chat.available,false);assert.throws(()=>svc.prepare("chat"));
});
test("prepare uses existing role-bound ledger limits and dispatch only approved model/credential; stale/disabled/no auth cannot spend",async t=>{
 const {db}=setup(t);let calls=[],leak=false;const svc=createLocalWorkloadSettings(db,{getAdminSubject:admin,env,request:async(url,options)=>{
  calls.push({url,model:JSON.parse(options.body).model,auth:options.headers.Authorization});assert.equal(options.redirect,"error");assert(options.signal instanceof AbortSignal);
  if(leak)throw Error(options.headers.Authorization);
  return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({text:"synthetic",citations:["project/doc"]})}}]}));
 }});
 svc.configure(owner,{role:"chat",version:0,settings:settings()});
 svc.configure(owner,{role:"researcher",version:0,settings:settings({model:"research",endpoint:"https://research.example.invalid/v1/chat/completions"})});
 const chat=svc.prepare("chat"),research=svc.prepare("researcher"),ledger=createWorkloadLedger(db,{limits:{chat:chat.limits,researcher:research.limits}});
 const runner=(p)=>({role:p.role,provider:p.provider,model:p.model,secretRef:p.secretRef,...(p.role==="chat"?{userId:owner.subject}:{})});
 const reserve=(p)=>ledger.reserve({role:p.role,userId:p.role==="chat"?owner.subject:null,runner:runner(p),questionChars:10,evidenceBytes:10,inputTokenBound:12000});
 const input=(p,r)=>({question:"Fixture question",evidence:[{path:"project/doc",content:"Fixture evidence"}],runner:runner(p),reservation:r,authorizeDispatch:()=>true});
 const a=reserve(chat);assert(a.allowed);assert.equal((await chat.answer(input(chat,a))).text,"synthetic");ledger.finalize(a,"complete");
 const b=reserve(research);assert(b.allowed);assert.equal((await research.answer(input(research,b))).text,"synthetic");ledger.finalize(b,"complete");
 assert.deepEqual(calls,[{url:settings().endpoint,model:"fixture",auth:"Bearer "+env.CHAT_AI_API_KEY},{url:"https://research.example.invalid/v1/chat/completions",model:"research",auth:"Bearer "+env.RESEARCHER_AI_API_KEY}]);
 await assert.rejects(()=>chat.answer({...input(chat,a),runner:{...runner(chat),secretRef:research.secretRef}}));
 await assert.rejects(()=>chat.answer({...input(chat,a),authorizeDispatch:()=>false}));
 await assert.rejects(()=>chat.answer({...input(chat,a),reservation:{...a,outputTokenBound:999}}));
 const next=reserve(chat);assert(next.allowed);leak=true;
 await assert.rejects(()=>chat.answer(input(chat,next)),e=>!e.message.includes(env.CHAT_AI_API_KEY));ledger.finalize(next,"failed");
 svc.configure(owner,{role:"chat",version:1,settings:{enabled:false}});await assert.rejects(()=>chat.answer(input(chat,a)));assert.equal(calls.length,3);
 assert.equal(svc.inspect(owner).researcher.available,true);
});
