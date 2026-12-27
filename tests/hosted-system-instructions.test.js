"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),{DatabaseSync}=require("node:sqlite"),{randomUUID}=require("node:crypto");
const {createDemoProfiles}=require("../runtime/profiles"),{createDemoHistory}=require("../runtime/history"),{createHandler}=require("../demo/index"),{createChatProvider,estimateInputTokens}=require("../runtime/ai-provider");
const a={verified:true,role:"admin",clientId:"ai-brain",subject:"11111111-1111-4111-8111-111111111111",email:"admin@example.invalid"};
const b={verified:true,role:"demo",clientId:"ai-brain",subject:"22222222-2222-4222-8222-222222222222",email:"guest@example.invalid"};
test("private instructions HTTP routes deny other-subject mutation, read own only; retrieve-only no model and AI receives current preference across chats",async()=>{
 const db=new DatabaseSync(":memory:");try{let current=b,active=true,aiCalls=0,lexCalls=0;
 const profiles=createDemoProfiles(db),history=createDemoHistory(db,{sourceSlug:"ai-agent-fabric"}),chat1=history.create(b),chat2=history.create(b);
 const auth={authenticate:async()=>{if(!active)throw Error("expired");return current;}};
 const ref="a".repeat(40),citation={path:"ai-agent-fabric/README.md",ref,excerpt:"fixture"};
 const knowledge={checkpoint:{get:()=>({state:"ready",ref})},search:async()=>{lexCalls++;return {status:"retrieval-only",citations:[citation]};}};
 const chat={answer:async(q,opts)=>{aiCalls++;assert.equal(opts.personalInstructions,"Always answer in Russian");return {status:"grounded-ai",answer:"fixture",citations:[citation]};}};
 const handler=createHandler({auth,knowledge,history,profiles,chat});
 async function post(url,body){let status,raw;await handler({method:"POST",url,headers:{"content-type":"application/json"},async *[Symbol.asyncIterator](){yield JSON.stringify(body);}},{setHeader(){},writeHead(code){status=code;},end(data){raw=data;}});return {status,body:JSON.parse(raw)};}
 assert.equal((await post("/auth/profile/instructions/save",{instructions:"Always answer in Russian"})).status,200);
 assert.equal((await post("/auth/profile/instructions/get",{})).body.instructions,"Always answer in Russian");assert.equal(aiCalls,0);
 assert.notEqual((await post("/auth/profile/instructions/save",{instructions:"try",subject:a.subject})).status,200);
 current=a;assert.equal((await post("/auth/profile/instructions/get",{})).body.instructions,"");current=b;
 assert.equal((await post("/search",{question:"fixture",mode:"retrieval",chatId:chat1.id,requestId:randomUUID()})).status,200);assert.equal(aiCalls,0);assert.equal(lexCalls,1);
 for(const c of [chat1,chat2])assert.equal((await post("/search",{question:"fixture",mode:"ai",chatId:c.id,requestId:randomUUID(),personalInstructions:"client override ignored"})).status,200);
 assert.equal(aiCalls,2);active=false;assert.equal((await post("/auth/profile/instructions/get",{})).status,401);
 }finally{db.close();}
});
