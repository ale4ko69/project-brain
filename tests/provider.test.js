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
test("provider and instruction policy are neutral runtime modules",()=>{
 const fs=require("node:fs"),path=require("node:path"),root=path.resolve(__dirname,"..");
 assert.equal(typeof require("../runtime/ai-provider").createChatProvider,"function");
 assert.equal(typeof require("../runtime/instructions-policy").validateInstructions,"function");
 for(const name of ["ai-provider.js","instructions-policy.js"]){
  assert(fs.statSync(path.join(root,"runtime",name)).isFile());
  assert(!fs.existsSync(path.join(root,"demo",name)));
 }
});
