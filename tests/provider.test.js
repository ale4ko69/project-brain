"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {createChatProvider}=require("../runtime/ai-provider");
test("single provider adapter validates role, reservation and citations before/after injected call",async()=>{
 let calls=0;
 const answer=createChatProvider({endpoint:"https://example.invalid/v1/chat/completions",model:"fixture",resolveSecret:()=>"fixture-secret",request:async(url,opts)=>{calls++;assert(opts.redirect==="error");assert.equal(JSON.parse(opts.body).model,"fixture");return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({text:"fixture",citations:["alpha/a"]})}}]}));}});
 const q={question:"fixture",evidence:[{path:"alpha/a",content:"fixture"}],runner:{role:"chat",userId:"a",model:"fixture",secretRef:"secret://fixture"},reservation:{allowed:true,role:"chat",principal:"a"}};
 await assert.rejects(()=>answer({...q,reservation:{allowed:false}}),/reservation/);assert.equal(calls,0);
 assert.deepEqual(await answer(q),{text:"fixture",citations:["alpha/a"]});assert.equal(calls,1);
});
test("demo Chat opt-in, one approved source, ledger, citation attribution and no fallback",async()=>{
 const {createDemoChat}=require("../demo/chat");
 const {DatabaseSync}=require("node:sqlite");
 const db=new DatabaseSync(":memory:");try{
  let calls=0,revision="a".repeat(40),ready=true;
  const knowledge={checkpoint:{get:()=>({state:ready?"ready":"failed",ref:revision})},search:async()=>({status:"retrieval-only",answer:null,citations:[{path:"ai-agent-fabric/src.js",title:"fixture",excerpt:"public fixture"},{path:"other/private",title:"other",excerpt:"private marker"}],graph:[]})};
  const env={DEMO_AI_ENABLED:"true",DEMO_AI_POLICY_ACK:"public-fabric-only",DEMO_AI_DAILY_REQUESTS:"1",DEMO_AI_PROVIDER:"fixture",DEMO_AI_MODEL:"fixture",DEMO_AI_ENDPOINT:"https://example.invalid/v1/chat/completions",DEMO_AI_API_KEY:"fixture-secret"};
  const request=async(url,opts)=>{calls++;assert(!opts.body.includes("private marker"));assert.equal(opts.headers.Authorization,"Bearer fixture-secret");return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({text:"grounded",citations:["ai-agent-fabric/src.js"]})}}]}));};
  assert.equal(createDemoChat({db,knowledge,env:{},request}),null);
  assert.throws(()=>createDemoChat({db,knowledge,env:{...env,DEMO_AI_POLICY_ACK:""},request}),/policy/);
  const chat=createDemoChat({db,knowledge,env,request});
  await assert.rejects(()=>chat.answer("fixture",{authorized:()=>false}),e=>e.code==="UNAUTHORIZED");assert.equal(calls,0);
  ready=false;await assert.rejects(()=>chat.answer("fixture",{authorized:()=>true}),e=>e.code==="SOURCE_UNAVAILABLE");assert.equal(calls,0);ready=true;
  const result=await chat.answer("fixture",{authorized:()=>true});
  assert.equal(result.status,"grounded-ai");assert.equal(result.answer,"grounded");assert.equal(result.citations.length,1);assert.equal(calls,1);
  await assert.rejects(()=>chat.answer("fixture",{authorized:()=>true}),e=>e.code==="QUOTA_EXCEEDED");assert.equal(calls,1);
 }finally{db.close();}
});
test("provider failure is charged and never retried; revoked dispatch result withheld",async()=>{
 const {createDemoChat}=require("../demo/chat"),{DatabaseSync}=require("node:sqlite");
 const db=new DatabaseSync(":memory:");try{
  let calls=0,active=true,change=false;
  const knowledge={checkpoint:{get:()=>({state:"ready",ref:"a".repeat(40)})},search:async()=>({status:"retrieval-only",answer:null,citations:[{path:"ai-agent-fabric/a",excerpt:"fixture"}]})};
  const env={DEMO_AI_ENABLED:"true",DEMO_AI_POLICY_ACK:"public-fabric-only",DEMO_AI_DAILY_REQUESTS:"2",DEMO_AI_PROVIDER:"fixture",DEMO_AI_MODEL:"fixture",DEMO_AI_ENDPOINT:"https://example.invalid/v1/chat/completions",DEMO_AI_API_KEY:"fixture"};
  const chat=createDemoChat({db,knowledge,env,request:async()=>{calls++;if(!change)return new Response("",{status:503});active=false;return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({text:"withhold",citations:["ai-agent-fabric/a"]})}}]}));}});
  await assert.rejects(()=>chat.answer("fixture",{authorized:()=>active}),/unavailable/);assert.equal(calls,1);
  change=true;await assert.rejects(()=>chat.answer("fixture",{authorized:()=>active}),e=>e.code==="SOURCE_UNAVAILABLE");assert.equal(calls,2);
  active=true;await assert.rejects(()=>chat.answer("fixture",{authorized:()=>active}),e=>e.code==="QUOTA_EXCEEDED");assert.equal(calls,2);
  assert.equal(db.prepare("SELECT count(*) AS n FROM local_workload_ledger WHERE status='failed'").get().n,2);
 }finally{db.close();}
});
test("independent Researcher opt-in and budget, no Chat credentials or index mutation",async()=>{
 const {createDemoResearcher}=require("../demo/researcher"),{DatabaseSync}=require("node:sqlite");
 const db=new DatabaseSync(":memory:");try{
 const knowledge={checkpoint:{get:()=>({state:"ready",ref:"a".repeat(40)})},search:async()=>({status:"retrieval-only",citations:[{path:"ai-agent-fabric/doc",excerpt:"fixture"}]})};
 const env={DEMO_AI_API_KEY:"chat-fixture",DEMO_RESEARCHER_ENABLED:"true",DEMO_RESEARCHER_POLICY_ACK:"public-fabric-only",DEMO_RESEARCHER_DAILY_REQUESTS:"1",DEMO_RESEARCHER_PROVIDER:"research-fixture",DEMO_RESEARCHER_MODEL:"research-fixture",DEMO_RESEARCHER_ENDPOINT:"https://example.invalid/v1/chat/completions",DEMO_RESEARCHER_API_KEY:"research-only"};
 let calls=0;
 const request=async(url,opts)=>{calls++;assert.equal(opts.headers.Authorization,"Bearer research-only");assert(!opts.body.includes("chat-fixture"));return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({text:"report",citations:["ai-agent-fabric/doc"]})}}]}));};
 assert.equal(createDemoResearcher({db,knowledge,env:{DEMO_AI_API_KEY:"chat-fixture"},request}),null);
 assert.throws(()=>createDemoResearcher({db,knowledge,env:{...env,DEMO_RESEARCHER_API_KEY:""},request}),/independent/);
 const researcher=createDemoResearcher({db,knowledge,env,request});
 await assert.rejects(()=>researcher.analyze("fixture"),/manual/);assert.equal(calls,0);
 const result=await researcher.analyze("fixture",{operatorApproved:true});assert.equal(result.role,"researcher");assert.equal(result.analysis,"report");assert.equal(result.citations[0],"ai-agent-fabric/doc");assert.equal(calls,1);
 await assert.rejects(()=>researcher.analyze("fixture",{operatorApproved:true}),/budget/);assert.equal(calls,1);
 assert.equal(db.prepare("SELECT role,principal FROM local_workload_ledger").get().role,"researcher");assert.equal(db.prepare("SELECT principal FROM local_workload_ledger").get().principal,"system");
 }finally{db.close();}
});
test("OTP user identity and invite cap bind provider reservations independently",async()=>{
 const {createDemoChat}=require("../demo/chat"),{DatabaseSync}=require("node:sqlite");
 const db=new DatabaseSync(":memory:");try{
  let calls=0;const knowledge={checkpoint:{get:()=>({state:"ready",ref:"a".repeat(40)})},search:async()=>({status:"retrieval-only",citations:[{path:"ai-agent-fabric/a",excerpt:"fixture"}]})};
  const env={DEMO_AI_ENABLED:"true",DEMO_AI_POLICY_ACK:"public-fabric-only",DEMO_AI_DAILY_REQUESTS:"3",DEMO_AI_PROVIDER:"fixture",DEMO_AI_MODEL:"fixture",DEMO_AI_ENDPOINT:"https://example.invalid/v1/chat/completions",DEMO_AI_API_KEY:"fixture"};
  const chat=createDemoChat({db,knowledge,env,request:async()=>{calls++;return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({text:"fixture",citations:["ai-agent-fabric/a"]})}}]}));}});
  const guest={verified:true,role:"demo",subject:"guest-id",dailyLimit:1};
  await chat.answer("fixture",{authorized:async()=>true,identity:guest});
  await assert.rejects(()=>chat.answer("fixture",{authorized:async()=>true,identity:guest}),e=>e.code==="QUOTA_EXCEEDED");
  await chat.answer("fixture",{authorized:async()=>true,identity:{...guest,subject:"other-id"}});
  assert.equal(calls,2);
  assert.deepEqual(db.prepare("SELECT principal FROM local_workload_ledger ORDER BY principal").all().map(x=>x.principal),["guest-id","other-id"]);
 }finally{db.close();}
});
test("provider and instruction policy are neutral runtime modules",()=>{
 const fs=require("node:fs"),path=require("node:path"),root=path.resolve(__dirname,"..");
 assert.equal(typeof require("../runtime/ai-provider").createChatProvider,"function");
 assert.equal(typeof require("../runtime/instructions-policy").validateInstructions,"function");
 for(const name of ["ai-provider.js","instructions-policy.js"]){
  assert(fs.statSync(path.join(root,"runtime",name)).isFile());
  assert(!fs.existsSync(path.join(root,"demo",name)));
 }
});
