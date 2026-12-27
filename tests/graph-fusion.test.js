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
test("independent AST symbol search finds graph-only path and authorized import neighbor, preserves FTS and vector, exact revision and channel provenance",()=>setup(async(db,k)=>{
 const r=await k.search(slug,query);assert.equal(r.retrievalStatus.graph,"ready");
 const core=slug+"/src/core.py",helper=slug+"/src/helper.py";
 assert(r.retrievalSources.fts.includes(slug+"/docs/lexical.md"));assert(r.retrievalSources.vector.includes(slug+"/docs/semantic.md"));assert(r.retrievalSources.graph.includes(core));
 assert(!r.retrievalSources.fts.includes(core));assert(!r.retrievalSources.vector.includes(core));
 const c=r.citations.find(x=>x.path===core);assert(c);assert.deepEqual(c.channels,["graph"]);assert.equal(c.symbol.name,"durableStateKeeper");assert(c.excerpt.includes("def durableStateKeeper"));assert.equal(c.ref,ref);
 assert(r.citations.some(x=>x.path===helper));assert(r.graphContext.relations.some(e=>e.source===core&&e.target===helper&&e.kind==="python-import"));assert(r.graphContext.symbols.some(s=>s.path===core&&s.name==="durableStateKeeper"));
 assert(!r.citations.some(x=>x.path.startsWith("private/")));
 const fallback=await k.search(slug,"coordinator");assert.equal(fallback.retrievalStatus.graph,"ready");assert.equal(fallback.retrievalSources.graph.length,0);assert(fallback.citations.some(x=>x.path.endsWith("lexical.md")));
 assert.throws(()=>k.readIndexedFile(slug,slug+"/../private",ref));
}));
test("graph stale source, authorization interruption and different source are excluded, no arbitrary path",()=>setup(async(db,k)=>{
 await k.search(slug,query);
 db.prepare("UPDATE wiki_search SET content=? WHERE path=?").run("Source ref: "+"b".repeat(40)+"\nSHA256: bad\n\nprivate marker",slug+"/src/core.py");
 const r=await k.search(slug,query);assert(!r.citations.some(c=>c.path===slug+"/src/core.py"));assert(!JSON.stringify(r).includes("private marker"));
 let checks=0;const revoked=await k.search(slug,query,{authorized:()=>++checks===1});assert.equal(revoked.status,"unavailable");assert.deepEqual(revoked.citations,[]);
 assert.throws(()=>k.readIndexedFile(slug,slug+"/src/core.py",ref));
}));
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

test("FTS and graph parser are shared runtime modules, with their exact Python parser beside graph search",()=>{
 const fs=require("node:fs"),path=require("node:path"),root=path.resolve(__dirname,"..");
 assert.equal(typeof require("../runtime/fts").retrieveAuthorizedWiki,"function");
 assert.equal(typeof require("../runtime/graph-search").createGraphSearch,"function");
 for(const filename of ["fts.js","graph-search.js","graph-symbols.py"]){
  assert(fs.statSync(path.join(root,"runtime",filename)).isFile());
  assert(!fs.existsSync(path.join(root,"demo",filename)));
 }
});


test("typed Python relation prompt validates exact ref, endpoints, kind, name and bounds before any transport",async()=>{
 const {estimateInputTokens}=require("../runtime/ai-provider"),a="fixture/src/core.py",b="fixture/src/dep.py",réf="a".repeat(40);
 const evidence=[{path:a,ref:réf,content:"fixture source"},{path:b,ref:réf,content:"fixture target"}],fact={source:a,sourceSymbol:"caller",sourceLine:1,line:2,column:4,target:b,targetSymbol:"helper",targetLine:1,kind:"python-static-call",ref:réf};
 let calls=0;
 const provider=createChatProvider({endpoint:"https://example.invalid/v1/chat/completions",model:"fixture",resolveSecret:()=>"fixture",request:async(_,opts)=>{
  calls++;const messages=JSON.parse(opts.body).messages,prompt=JSON.parse(messages[1].content);
  assert.deepEqual(prompt.graphContext.symbolRelations,[fact]);assert.deepEqual(prompt.graphContext.relations,[]);
  assert.match(messages[0].content,/not verified runtime dispatch/);assert.match(messages[0].content,/Cite both provided endpoint files/);
  return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({text:"A static reference.",citations:[a,b]})}}]}));
 }});
 const input={question:"fixture",evidence,graphContext:{symbols:[],relations:[],symbolRelations:[fact]},runner:{role:"chat",userId:"fixture",model:"fixture",secretRef:"s"},reservation:{allowed:true,role:"chat",principal:"fixture"}};
 assert(estimateInputTokens(input)>estimateInputTokens({...input,graphContext:null}));
 for(const invalid of [{...fact,ref:"b".repeat(40)},{...fact,target:"private/hidden.py"},{...fact,kind:"python-import"},{...fact,sourceSymbol:"<script>bad</script>"},{...fact,column:-1},{...fact,targetLine:0},{...fact,targetSymbol:"ghp_abcdefghijklmnopqrstuvwxyz"}]){
  await assert.rejects(()=>provider({...input,graphContext:{symbolRelations:[invalid]}}),/static symbol relation evidence/);
 }
 await assert.rejects(()=>provider({...input,evidence:[evidence[0],{...evidence[1],ref:"b".repeat(40)}]}),/static symbol relation evidence/);
 await assert.rejects(()=>provider({...input,evidence:[evidence[0],{...evidence[1],path:"another/dep.py"}],graphContext:{symbolRelations:[{...fact,target:"another/dep.py"}]}}),/static symbol relation evidence/);
 await assert.rejects(()=>provider({...input,graphContext:{symbolRelations:Array(9).fill(fact)}}),/graph context bounds/);
 assert.equal(calls,0);assert.deepEqual((await provider(input)).citations,[a,b]);assert.equal(calls,1);
});
