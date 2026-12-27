"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),{DatabaseSync}=require("node:sqlite");
const {createKnowledge}=require("../runtime/knowledge"),{createDemoChat}=require("../demo/chat"),{createChatProvider}=require("../runtime/ai-provider");
const slug="ai-agent-fabric",ref="a".repeat(40),query="durable state keeper";
const fixture=[
 {relativePath:"docs/lexical.md",content:"durable state is protected by a coordinator",hash:"lex"},
 {relativePath:"docs/semantic.md",content:"A scheduler maintains lifecycle ownership.",hash:"sem"},
 {relativePath:"src/core.py",content:"from .helper import commit\n\ndef durableStateKeeper(record):\n    return commit(record)\n",hash:"core"},
 {relativePath:"src/helper.py",content:"def commit(record):\n    return record\n",hash:"helper"},
 {relativePath:"docs/unrelated.md",content:"readable entirely unrelated notes",hash:"other"}
];
async function setup(fn){
 const db=new DatabaseSync(":memory:");try{const k=createKnowledge(db,{vectorAdapter:{mode:"fixture",replace:async()=>{},search:async()=>[slug+"/docs/semantic.md","private/hidden"]}});await k.index(slug,fixture,ref);return await fn(db,k);}finally{db.close();}
}
test("actual fusion passes independent graph-only excerpt and import facts in one mocked model call; foreign relation rejected",()=>setup(async(db,k)=>{
 let calls=0;
 const env={CHAT_AI_ENABLED:"true",CHAT_AI_PROVIDER:"fixture",CHAT_AI_MODEL:"fixture",CHAT_AI_ENDPOINT:"https://example.invalid/v1/chat/completions",CHAT_AI_API_KEY:"fixture-key",DEMO_AI_POLICY_ACK:"public-fabric-only",CHAT_AI_DAILY_REQUESTS:"2"};
 const chat=createDemoChat({db,knowledge:k,env,request:async(_,opts)=>{calls++;const payload=JSON.parse(opts.body);const prompt=JSON.parse(payload.messages[1].content);
 const core=slug+"/src/core.py",helper=slug+"/src/helper.py";
 assert(prompt.evidence.some(e=>e.channels.includes("fts")));assert(prompt.evidence.some(e=>e.channels.includes("vector")));assert(prompt.evidence.some(e=>e.path===core&&e.channels.includes("graph")&&e.content.includes("durableStateKeeper")));
 assert(prompt.graphContext.relations.some(e=>e.source===core&&e.target===helper));assert(prompt.graphContext.symbols.some(m=>m.path===core));
 return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({text:"The indexed function calls commit.",citations:[core,helper],relatedQuestions:["How is the record committed?"]})}}]}));}});
 const answer=await chat.answer(query,{authorized:()=>true});assert.equal(calls,1);assert.equal(answer.status,"grounded-ai");assert.equal(answer.citations.length,2);assert(answer.citations.every(c=>c.channels.includes("graph")));
 const provider=createChatProvider({endpoint:"https://example.invalid/v1/chat/completions",model:"fixture",resolveSecret:()=>"fixture",request:async()=>{throw Error("must not call");}});
 await assert.rejects(()=>provider({question:"fixture",evidence:[{path:slug+"/src/core.py",content:"fixture"}],graphContext:{symbols:[],relations:[{source:slug+"/src/core.py",target:"private/hidden",kind:"python-import"}]},runner:{role:"chat",userId:"fixture",model:"fixture",secretRef:"s"},reservation:{allowed:true,role:"chat",principal:"fixture"}}),/graph relation/);
}));

