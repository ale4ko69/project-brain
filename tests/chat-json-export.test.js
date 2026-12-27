"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm"),{DatabaseSync}=require("node:sqlite"),{randomUUID}=require("node:crypto");
const {chatJson,chatMarkdown}=require("../ui/assets/ui-chat"),{parseChatImport}=require("../runtime/chat-import"),{createDemoHistory}=require("../runtime/history");
const owner={verified:true,role:"admin",clientId:"ai-brain",subject:randomUUID()},other={...owner,subject:randomUUID()};
test("JSON transcript exports only bounded redacted text and reimports without authority or verified evidence",()=>{
 const db=new DatabaseSync(":memory:");try{
  const history=createDemoHistory(db,{sourceSlug:"fixture-project"}),chat=history.create(owner),foreign=history.create(other),ref="a".repeat(40);
  history.append(owner,chat.id,randomUUID(),"Question password=fixture-secret","ai",{status:"grounded-ai",answer:"**Answer** https://example.invalid/private <!-- hidden -->",provider:"secret-provider-name",model:"secret-model-name",citations:[{path:"fixture-project/README.md",ref,title:"Hidden title",excerpt:"Hidden excerpt"}],graph:[]});
  history.append(owner,chat.id,randomUUID(),"Find it","retrieval",{status:"retrieval-only",citations:[{path:"fixture-project/README.md",ref,excerpt:"Hidden retrieval excerpt"}]});
  history.append(other,foreign.id,randomUUID(),"Other owner text","retrieval",{status:"no-evidence",citations:[]});
  const value=history.read(owner,chat.id),output=chatJson({...value,source:{id:"source-private"},secret:"hidden"});
  const obj=JSON.parse(output);assert.deepEqual(Object.keys(obj),["format","version","title","messages"]);assert.equal(obj.version,1);assert.equal(obj.format,"project-brain-transcript");assert(obj.messages.every(m=>Object.keys(m).join(",")==="role,content"));
  for(const secret of [chat.id,owner.subject,ref,"fixture-secret","secret-provider-name","secret-model-name","source-private","Hidden excerpt","Hidden retrieval excerpt","Other owner text","https://example.invalid","<!--","fixture-project/README.md"])assert(!output.includes(secret));
  const parsed=parseChatImport(output,"json");assert.equal(parsed.turns.length,2);assert.match(parsed.turns[0].question,/redacted/);assert.match(parsed.turns[0].answer,/\*\*Answer\*\* \[link omitted\]/);assert.match(parsed.turns[1].answer,/Knowledge retrieval/);
  const imported=history.importTranscript(owner,{format:"json",text:output});assert.notEqual(imported.id,chat.id);
  const turns=history.read(owner,imported.id).turns;assert(turns.every(t=>t.result.status==="imported-transcript"&&t.result.citations.length===0));assert.throws(()=>history.read(other,imported.id));assert.deepEqual(history.context(owner,imported.id,ref),[]);
 }finally{db.close();}
});
test("JSON export refuses incomplete or oversize transcripts without silent truncation",()=>{
 const valid={question:"Q",result:{status:"grounded-ai",answer:"A"}},check=turns=>assert.throws(()=>chatJson({chat:{title:"Test"},turns}),e=>e.code==="TRANSCRIPT_BOUNDS");
 check([]);check(Array(51).fill(valid));check([{...valid,result:{status:"partial",answer:"A"}}]);check([{...valid,question:"x".repeat(1001)}]);check(Array(5).fill({...valid,result:{status:"grounded-ai",answer:"ї".repeat(15000)}}));
 assert.equal(JSON.parse(chatJson({chat:{title:"Test"},turns:[{question:"Q",result:{status:"no-evidence"}}]})).messages[1].content,"No matching evidence found.");
});
test("actual export controller uses loaded local scoped chat, rejects stale async response and keeps fresh hosted ACL read",async()=>{
 const code=fs.readFileSync(require.resolve("../ui/assets/ui-chat"),"utf8"),functionSlice=(start,end)=>code.slice(code.indexOf(start),code.indexOf(end,code.indexOf(start)));
 const scope={sourceId:"candidate",ref:"b".repeat(40)},chat={id:"selected",title:"Current"},value={chat,turns:[{question:"Visible question",result:{status:"grounded-ai",answer:"Visible answer"}}]};
 const calls=[],downloads=[],errors=[];let pending,hold=false,denied=false;
 const ctx={localWorkspace:true,sourceScope:scope,activeChatId:chat.id,generation:1,historyVersion:0,loadedHistory:null,csrf:"valid",historyReady:true,busy:false,selectionBusy:false,scopeCurrent:s=>ctx.sourceScope===s,chatJson,chatMarkdown,showScopedError:(_scope,text)=>errors.push(text),Blob,URL:{createObjectURL(blob){downloads.push({blob});return "blob:fixture";},revokeObjectURL(){}},node:()=>({click(){downloads.at(-1).filename=this.download;},remove(){}}),document:{body:{append(){}}},setTimeout:()=>{},historyPost:async(path,body,s)=>{calls.push([path,body,s]);if(hold)await new Promise(resolve=>pending=resolve);if(denied)throw Error("Denied");return value;}};
 vm.runInNewContext(functionSlice(" function invalidateHistory()"," async function historyPost(")+functionSlice(" async function exportChat("," if(menu){const selectItem="),ctx);
 ctx.rememberHistory(value,scope);await ctx.exportChat("json");assert.equal(calls.length,0);assert.equal(downloads[0].filename,"project-brain-chat.json");assert.equal(JSON.parse(await downloads[0].blob.text()).messages[1].content,"Visible answer");
 ctx.invalidateHistory();await ctx.exportChat("json");assert.equal(JSON.stringify(calls.at(-1)),JSON.stringify(["get",{id:chat.id},scope]));assert.equal(downloads.length,2);
 await ctx.exportChat("json");assert.equal(calls.length,1);
 ctx.invalidateHistory();hold=true;const stale=ctx.exportChat("json");await new Promise(r=>setImmediate(r));ctx.sourceScope={...scope,ref:"c".repeat(40)};ctx.generation++;ctx.invalidateHistory();pending();await stale;assert.equal(downloads.length,3);
 hold=false;ctx.localWorkspace=false;ctx.sourceScope=null;ctx.activeChatId=chat.id;denied=true;await ctx.exportChat("json");assert.equal(downloads.length,3);assert(errors.at(-1).includes("Unable to download"));
 denied=false;await ctx.exportChat("markdown");assert.equal(downloads.at(-1).filename,"project-brain-chat.md");
});
