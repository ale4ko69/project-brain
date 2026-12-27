"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
test("profile and Help dialogs do not fabricate editable identity or append help into conversation",()=>{
 const fs=require("node:fs"),path=require("node:path"),read=n=>fs.readFileSync(path.join(__dirname,n==="ui-chat.html"?"../ui":"../ui/assets",n),"utf8");
 const html=read("ui-chat.html"),js=read("ui-chat.js");
 assert(html.includes('id="profileDialog"'));assert(html.includes('id="profileAnswerMode"'));assert(html.includes("AI answer (not configured)"));
 assert(html.includes('id="helpDialog"'));assert(js.includes('async function showHelp(){const dialog=el("helpDialog");if(dialog){await customElements.whenDefined("sl-dialog");if(!dialog.open)dialog.show();}}'));
 assert(html.includes('id="sourceViewer"'));assert(js.includes('text.textContent=String(result.text||"")'));
});
test("AI answer defaults when available; explicit retrieval choice remains and fallback is labeled",()=>{
 const js=require("node:fs").readFileSync(require("node:path").join(__dirname,"../ui/assets/ui-chat.js"),"utf8");
 const match=js.match(/try\{const saved=sessionStorage\.getItem\("ai-brain\.answer-mode"\);answerMode=aiAvailable&&\(localWorkspace\?saved==="ai":saved!=="retrieval"\)\?"ai":"retrieval";\}catch\{answerMode=aiAvailable&&!localWorkspace\?"ai":"retrieval";\}/);
 assert(match);const choose=(aiAvailable,saved,localWorkspace=false)=>{let answerMode="retrieval";const sessionStorage={getItem:()=>saved};eval(match[0]);return answerMode;};
 assert.equal(choose(true,null),"ai");assert.equal(choose(true,"retrieval"),"retrieval");assert.equal(choose(false,"ai"),"retrieval");assert.equal(choose(true,null,true),"retrieval");assert.equal(choose(true,"ai",true),"ai");assert.equal(choose(true,"retrieval",true),"retrieval");assert.equal(choose(false,"ai",true),"retrieval");assert(js.includes("AI provider unavailable. Showing knowledge retrieval instead."));assert(js.includes("AI allowance exhausted. Showing knowledge retrieval instead."));
});
test("current-chat Markdown download preserves raw safe answer and citation paths",()=>{const {chatMarkdown}=require("../ui/assets/ui-chat");const markdown=chatMarkdown({chat:{title:"Fixture"},turns:[{question:"How?",result:{answer:"**Grounded**",citations:[{path:"ai-agent-fabric/README.md"}]}}]});assert.match(markdown,/## Question\n\nHow\?/);assert(markdown.includes("**Grounded**"));assert(markdown.includes("- ai-agent-fabric/README.md"));});

test("static Python Sources panel renders distinct typed labels, coverage and only exact citation-scoped source viewer actions",()=>{
 const {renderSymbolRelations}=require("../ui/assets/ui-chat"),ref="a".repeat(40),a="fixture/src/a.py",b="fixture/src/b.py",citations=[{path:a,ref},{path:b,ref},{path:"fixture/src/stale.py",ref:"b".repeat(40)}];
 const fact={source:a,sourceSymbol:"caller",sourceLine:1,line:2,column:4,target:b,targetSymbol:"target",targetLine:1,kind:"python-static-call",ref};
 const inheritance={...fact,sourceSymbol:"Child",targetSymbol:"Parent",kind:"python-static-inheritance",line:6};
 const makeNode=(tag,cls,text)=>({tag,cls,text,children:[],append(...items){this.children.push(...items);},addEventListener(type,fn){assert.equal(type,"click");this.click=fn;}}),opened=[];
 const result={symbolRelations:[fact,inheritance,{...fact,target:"other/private.py"},{...fact,target:"fixture/src/stale.py"},{...fact,kind:"python-import"},{...fact,sourceSymbol:"<script>bad</script>"}],symbolRelationCoverage:{calls:3,inheritance:1,resolved:2,unresolved:1,dynamic:1}};
 const panel=renderSymbolRelations(result,citations,makeNode,c=>opened.push(c));
 const nodes=n=>[n,...n.children.flatMap(nodes)],all=nodes(panel),text=all.map(n=>n.text||"").join("\n");
 assert.match(text,/Static Python symbol relationships \(2\)/);assert.match(text,/Static call: caller → target/);assert.match(text,/Static inheritance: Child → Parent/);assert.match(text,/2 resolved, 1 unresolved, 1 dynamic/);
 assert(!text.includes("other/private")&&!text.includes("stale.py")&&!text.includes("<script>"));assert(!text.includes("Indexed import relationships"));
 const buttons=all.filter(n=>n.tag==="button");assert.equal(buttons.length,4);buttons[0].click();buttons[1].click();assert.deepEqual(opened,[{path:a,ref,codeLine:2},{path:b,ref,codeLine:1}]);
 const noFacts=renderSymbolRelations({...result,symbolRelations:[]},citations,makeNode,()=>{});assert(nodes(noFacts).some(n=>/No resolved static Python relationship/.test(n.text||"")));
 assert.equal(renderSymbolRelations({graph:[{source:a,target:b,kind:"python-import"}]},citations,makeNode,()=>{}),null);
});

test("TypeScript implements UI labels declaration not type-check proof, rejects foreign or stale relation",()=>{
 const {renderSymbolRelations}=require("../ui/assets/ui-chat"),ref="a".repeat(40),source="fixture/src/contract.ts",other="fixture/src/other.ts",fact={source,target:source,sourceSymbol:"Service",sourceLine:2,line:2,column:25,targetSymbol:"Contract",targetLine:1,kind:"typescript-declared-implements",ref};
 const makeNode=(tag,cls,text)=>({tag,cls,text,children:[],append(...items){this.children.push(...items);},addEventListener(type,fn){this.click=fn;}}),opened=[];
 const panel=renderSymbolRelations({symbolRelations:[fact,{...fact,target:other},{...fact,ref:"b".repeat(40)}],tsRelationCoverage:{eligible:1,skipped:2,observed:1,unresolved:0,resolved:1}},[{path:source,ref},{path:other,ref}],makeNode,c=>opened.push(c));
 const nodes=n=>[n,...n.children.flatMap(nodes)],all=nodes(panel),text=all.map(n=>n.text||"").join("\n");
 assert.match(text,/Declared implements: Service → Contract/);assert.match(text,/Not a compiler type check/);
 const buttons=all.filter(n=>n.tag==="button");assert.equal(buttons.length,2);buttons[0].click();buttons[1].click();assert.deepEqual(opened,[{path:source,ref,codeLine:2},{path:source,ref,codeLine:1}]);
});
