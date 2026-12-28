"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const {normalizeSourceOptions,normalizeHostedOptions,hostedScopeHeaders,validHostedResult,sourceLabel,sameSource,validSelectedResult,renderSourceRevision,savedSourceSelection,readChatResponse,savedTurn,displayCitation}=require("../ui/assets/ui-chat");
const {renderChat}=require("../standalone/ui");
const code=fs.readFileSync(path.join(__dirname,"../ui/assets/ui-chat.js"),"utf8");
const sourceUuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/,sourceRef=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const uuid=c=>c.repeat(8)+"-"+c.repeat(4)+"-"+c.repeat(4)+"-"+c.repeat(4)+"-"+c.repeat(12);
const a={sourceId:uuid("a"),slug:"primary",ref:"a".repeat(40),label:"Shared",kind:"git",branch:"main",branchState:"branch",indexMode:"semantic-bge",primary:true},b={sourceId:uuid("b"),slug:"candidate",ref:"b".repeat(40),label:"Shared",kind:"git",branch:"develop",branchState:"branch",indexMode:"fts-only",primary:false};
test("existing Shoelace source ComboBox appears only in local render; exact branch names and source revisions are validated",()=>{
 const html=fs.readFileSync(path.join(__dirname,"../ui/ui-chat.html"),"utf8"),local=renderChat(html,"primary","disabled");
 assert(!html.includes("localSourcePicker"));assert.match(local,/<sl-select id="localSourcePicker"[^>]*disabled/);assert.match(local,/id="localSourcePickerWrap"[^>]*hidden/);assert(!local.includes('<select id="localSourcePicker"'));
 const values=normalizeSourceOptions([a,b]);assert.equal(sourceLabel(values[0]),"Shared (primary) · main");assert.equal(sourceLabel(values[1]),"Shared (candidate) · develop");
 for(const value of [{...a,branch:null,branchState:"unknown"},{...a,branch:null,branchState:"detached"},{...a,kind:"local-folder",branch:null,branchState:"not-applicable"}])assert(sourceLabel(normalizeSourceOptions([value])[0]).length>0);
 assert.throws(()=>normalizeSourceOptions([a,{...b,sourceId:a.sourceId}]));assert.throws(()=>normalizeSourceOptions([b]));assert.throws(()=>normalizeSourceOptions([a,{...b,ref:"not-a-ref"}]));assert.throws(()=>normalizeSourceOptions([a,{...b,branch:null}]));
});
test("selected transport rejects wrong-source stage/section and final, recovery matches exact turn revision",async()=>{
 const reply=frames=>new Response(frames.map(e=>JSON.stringify(e)+"\n").join(""),{headers:{"Content-Type":"application/x-ndjson"}});
 let previews=0;await assert.rejects(readChatResponse(reply([{type:"section",sourceId:a.sourceId,ref:a.ref,text:"Wrong",citations:["primary/README.md"]}]),{source:b,onSection:()=>previews++}),/mismatch/);assert.equal(previews,0);
 await assert.rejects(readChatResponse(reply([{type:"stage",sourceId:b.sourceId,ref:a.ref,stage:"retrieving"}]),{source:b}),/mismatch/);
 await assert.rejects(readChatResponse(reply([{type:"section",sourceId:b.sourceId,ref:b.ref,text:"Wrong",citations:["primary/README.md"]}]),{source:b}),/mismatch/);
 const final={status:"grounded-ai",answer:"Saved",source:b,citations:[{path:"candidate/README.md",ref:b.ref}]};
 assert.equal((await readChatResponse(reply([{type:"section",sourceId:b.sourceId,ref:b.ref,text:"Correct",citations:["candidate/README.md"]},{type:"final",status:200,result:final}]),{source:b})).result.answer,"Saved");
 assert(!validSelectedResult({...final,source:a},b));await assert.rejects(readChatResponse(new Response(JSON.stringify({...final,source:a})),{source:b}),/mismatch/);
 const request={sourceId:b.sourceId,ref:b.ref,chatId:uuid("c"),requestId:uuid("d"),question:"Question",mode:"ai"},turn={requestId:request.requestId,question:request.question,mode:request.mode,sourceRef:b.ref,result:final};
 const saved={source:b,chat:{id:request.chatId,sourceId:b.sourceId},turns:[turn]};assert.equal(savedTurn(saved,request),turn);assert.equal(savedTurn({...saved,source:a},request),null);assert.equal(savedTurn({...saved,turns:[{...turn,sourceRef:a.ref}]},request),null);
});
function element(text=""){return {hidden:true,disabled:false,open:false,value:"",textContent:text,children:[],events:{},replaceChildren(){this.children=[];},append(...nodes){this.children.push(...nodes);},addEventListener(event,fn){this.events[event]=fn;},hide(){this.open=false;},show(){this.open=true;},focus(){},classList:{contains:()=>false}};}
test("actual picker controller: exact initial choice, stale saved pin blocks fallback, rapid source switching discards old history",async()=>{
 const start=code.indexOf(' const sourcePicker=el("localSourcePicker")'),end=code.indexOf(' const viewer=el("sourceViewer")',start);assert(start>=0&&end>start);
 function fixture(saved,identity={email:null},hostedSelected=false){
  const choices=hostedSelected?normalizeHostedOptions([{slug:"ai-agent-fabric",label:"AI Agent Fabric",ref:a.ref,counts:{indexedFiles:291,graphNodes:291,graphEdges:10,vectorCount:1000}},{slug:"project-brain",label:"Project Brain",ref:b.ref,counts:null}]):[a,b];
  const elems=new Map(),el=id=>{if(!elems.has(id))elems.set(id,element());return elems.get(id);};const calls=[],errors=[],clears=[],selected=[];let release,hold=false;
  const ctx={isGroup:()=>false,groupUI:null,groups:[],groupEnabled:false,groupHistoryEnabled:false,groupMode:"retrieval",groupAIAvailable:false,updateProfileMode(){},updateGroupActions(){},el,mobileViewport:{matches:false},setDrawer(){},localWorkspace:!hostedSelected,hostedSelected,csrf:"fixture",selectedMode:false,sourceScope:null,sourceOptions:[],scopeCurrent:s=>!ctx.selectedMode||s!==null&&s===ctx.sourceScope,normalizeSourceOptions,normalizeHostedOptions,sourceLabel,sameSource,renderSourceRevision,sourceRef,sourceUuid,generation:0,selectionGeneration:0,viewerGeneration:0,controller:{abort(){calls.push("abort");}},historyReady:false,selectionBusy:false,busy:false,button:element(),input:element(),activeChatId:null,chats:[],renameTarget:null,deleteTarget:null,latestRequest:null,previousRecovery:null,document:{querySelectorAll:()=>[]},node:(tag,cls,text)=>element(text),renderChatList(){},invalidateHistory(){},clearConversation(){clears.push(ctx.sourceScope?.sourceId);},append:(_kind,text)=>errors.push(text),customElements:{whenDefined:async()=>{}},sessionStorage:{getItem:()=>saved===undefined?null:saved,setItem:(_key,v)=>{saved=v;}},fetch:async(url)=>{calls.push(url);return {ok:true,json:async()=>({sources:choices})};},refreshChats:async scope=>{calls.push(["list",scope?.sourceId]);if(hold&&scope?.sourceId===(hostedSelected?"ai-agent-fabric":a.sourceId))await new Promise(resolve=>release=resolve);if(ctx.scopeCurrent(scope))ctx.chats=[{id:scope?.sourceId??"legacy"}];},selectChat:async(id,scope)=>{selected.push([id,scope?.sourceId]);},window:{AIBrainShell:{ready:Promise.resolve(identity)}}};
  vm.runInNewContext(code.slice(start,end),ctx);
  return {ctx,el,calls,errors,clears,selected,hold:()=>hold=true,release:()=>release?.()};
 }
 const tick=()=>new Promise(resolve=>setImmediate(resolve));
 const first=fixture();await tick();assert.equal(first.ctx.sourceScope.sourceId,a.sourceId);assert.equal(first.el("localSourcePicker").children.length,2);assert.equal(first.el("localSourceRef").children[0].children[1].textContent,a.ref);assert.match(first.el("localSourceRef").children[0].children[0].textContent,/Pinned repository revision: aaaaaaaaaaaa…/);assert.equal(first.ctx.historyReady,true);
 const stale=fixture(JSON.stringify({sourceId:b.sourceId,ref:a.ref}));await tick();assert.equal(stale.ctx.sourceScope,null);assert.equal(stale.ctx.button.disabled,true);assert(stale.el("localSourceRef").textContent.includes("unavailable"));assert(!stale.calls.some(x=>Array.isArray(x)));
 const otp=fixture(undefined,{email:"owner@example.invalid"});await tick();assert.equal(otp.el("localSourcePickerWrap").hidden,true);assert(!otp.calls.includes("/local/sources/chats/available"));
 const rapid=fixture(JSON.stringify({sourceId:b.sourceId,ref:b.ref}));await tick();assert.equal(rapid.ctx.sourceScope.sourceId,b.sourceId);rapid.hold();
 const picker=rapid.el("localSourcePicker");picker.value=a.sourceId;picker.events["sl-change"]();await tick();picker.value=b.sourceId;picker.events["sl-change"]();await tick();rapid.release();await tick();
 assert.equal(rapid.ctx.sourceScope.sourceId,b.sourceId);assert.equal(rapid.ctx.historyReady,true);assert(!rapid.selected.some(e=>e[1]===a.sourceId));assert(rapid.calls.includes("abort"));
 const hosted=fixture(undefined,{email:"guest@example.invalid"},true);await tick();assert.equal(hosted.ctx.sourceScope.slug,"ai-agent-fabric");assert(hosted.calls.includes("/auth/demo/sources/available"));assert.match(hosted.el("localSourceRef").children[0].children[0].textContent,/Pinned repository revision: aaaaaaaaaaaa…/);assert.equal(hosted.el("localSourceRef").children[0].children[1].textContent,a.ref);assert(!hosted.el("localSourceRef").children[0].children[0].textContent.includes("291 files"));assert.equal(savedSourceSelection(hosted.ctx.sourceOptions,JSON.stringify({sourceId:"ai-agent-fabric",ref:a.ref})).slug,"ai-agent-fabric");assert.equal(savedSourceSelection(hosted.ctx.sourceOptions,JSON.stringify({sourceId:"ai-agent-fabric",ref:b.ref})),null);
 const p=hosted.el("localSourcePicker");p.value="project-brain";p.events["sl-change"]();await tick();assert.equal(hosted.ctx.sourceScope.slug,"project-brain");
 hosted.hold();p.value="ai-agent-fabric";p.events["sl-change"]();await tick();p.value="project-brain";p.events["sl-change"]();await tick();hosted.release();await tick();assert.equal(hosted.ctx.sourceScope.slug,"project-brain");assert(hosted.calls.includes("abort"));assert.equal(hosted.selected.filter(e=>e[1]==="ai-agent-fabric").length,1);
 const staleHosted=fixture(JSON.stringify({sourceId:"project-brain",ref:a.ref}),{email:"guest@example.invalid"},true);await tick();assert.equal(staleHosted.ctx.sourceScope,null);assert(staleHosted.ctx.button.disabled);
});
test("actual scoped history and source viewer send explicit UUID/ref and reject stale/mismatched replies",async()=>{
 const start=code.indexOf(" async function historyPost("),end=code.indexOf(" function icon(",start),vstart=code.indexOf(" async function openSource("),vend=code.indexOf(" if(viewer){",vstart),calls=[];let release=null,hold=false;
 const elems=new Map(),el=id=>{if(!elems.has(id))elems.set(id,element());return elems.get(id);};
 const chat={id:uuid("c"),sourceId:b.sourceId,sourceSlug:b.slug},ctx={isGroup:()=>false,invalidateHistory(){},csrf:"fixture",selectedMode:true,hostedSelected:false,sourceScope:b,scopeCurrent:s=>ctx.sourceScope===s,staleSource:()=>Error("stale"),sourceUuid,sourceRef,sameSource,displayCitation,viewer:element(),viewerGeneration:0,el,customElements:{whenDefined:async()=>{}},location:{replace(){throw Error("unexpected redirect");}},fetch:async(url,opts)=>{const body=JSON.parse(opts.body);calls.push({url,body});if(hold)await new Promise(resolve=>release=resolve);return {status:200,ok:true,json:async()=>url.endsWith("/page")?{source:b,result:{path:body.path,ref:b.ref,text:"Candidate file",snapshotLineStart:1,snapshotLineEnd:1}}:{source:b,chat,turns:[]}};}};
 vm.runInNewContext(code.slice(start,end)+code.slice(vstart,vend),ctx);
 assert.equal((await ctx.historyPost("get",{id:chat.id},b)).chat.id,chat.id);assert.deepEqual(calls.at(-1),{url:"/local/sources/chats/get",body:{id:chat.id,sourceId:b.sourceId,ref:b.ref}});
 await ctx.openSource({path:"candidate/README.md",ref:b.ref},b);assert.deepEqual(calls.at(-1),{url:"/local/sources/page",body:{sourceId:b.sourceId,ref:b.ref,path:"candidate/README.md"}});assert.equal(el("sourceViewerText").textContent,"Candidate file");
 const before=calls.length;await ctx.openSource({path:"candidate/README.md",ref:a.ref},b);assert.equal(calls.length,before);assert.match(el("sourceViewerMeta").textContent,/older or different/);
 hold=true;const pending=ctx.historyPost("get",{id:chat.id},b);await new Promise(r=>setImmediate(r));ctx.sourceScope=a;release();await assert.rejects(pending,/stale/);assert.equal(calls.at(-1).url,"/local/sources/chats/get");
});

test("hosted selector uses explicit source/ref headers and never accepts foreign current result",async()=>{
 const f={slug:"ai-agent-fabric",label:"AI Agent Fabric",ref:a.ref,counts:null},p={slug:"project-brain",label:"Project Brain",ref:b.ref,counts:null},[fabric,brain]=normalizeHostedOptions([f,p]);
 assert.throws(()=>normalizeHostedOptions([f,{...p,slug:"private"}]));assert.throws(()=>normalizeHostedOptions([f,f]));assert.throws(()=>normalizeHostedOptions([{...f,ref:"bad"}]));
 assert.deepEqual(hostedScopeHeaders(brain),{"X-Project-Brain-Source":"project-brain","X-Project-Brain-Ref":b.ref});assert(!validHostedResult({citations:[{path:"ai-agent-fabric/README.md",ref:b.ref}]},brain));assert(!validHostedResult({citations:[{path:"project-brain/README.md",ref:a.ref}]},brain));
 assert(validHostedResult({citations:[{path:"project-brain/README.md",ref:b.ref}]},brain));
 const start=code.indexOf(" async function historyPost("),end=code.indexOf(" function icon(",start),calls=[];let hold=false,release;
 const ctx={isGroup:()=>false,invalidateHistory(){},csrf:"fixture",selectedMode:true,hostedSelected:true,sourceScope:brain,scopeCurrent:s=>ctx.sourceScope===s,staleSource:()=>Error("stale"),sourceUuid,sourceRef,sameSource,displayCitation,hostedScopeHeaders,validHostedResult,location:{replace(){throw Error("unexpected redirect");}},fetch:async(url,options)=>{calls.push({url,headers:options.headers,body:JSON.parse(options.body)});if(hold)await new Promise(r=>release=r);return {status:200,ok:true,json:async()=>({chat:{id:uuid("c")},turns:[{result:{citations:[{path:"project-brain/README.md",ref:b.ref}]}}]})};}};
 vm.runInNewContext(code.slice(start,end),ctx);
 await ctx.historyPost("get",{id:uuid("c")},brain);assert.equal(calls[0].url,"/auth/chats/get");assert.equal(calls[0].headers["X-Project-Brain-Source"],"project-brain");assert.equal(calls[0].headers["X-Project-Brain-Ref"],b.ref);assert.deepEqual(calls[0].body,{id:uuid("c")});
 hold=true;const pending=ctx.historyPost("get",{id:uuid("c")},brain);await new Promise(r=>setImmediate(r));ctx.sourceScope=fabric;release();await assert.rejects(pending,/stale/);
});


test("mobile drawer controller closes and restores focus, keeps desktop collapse separate, search is explicit",()=>{
 const start=code.indexOf(' const collapseKey="ai-brain.sidebar-collapsed"'),end=code.indexOf(' el("logoutForm")',start);assert(start>=0&&end>start);
 const elements=new Map(),main=element(),classes=new Set(),events={},stored=new Map([["ai-brain.sidebar-collapsed","true"]]);
 const el=id=>{if(!elements.has(id)){const e=element();e.attrs={};e.setAttribute=(k,v)=>e.attrs[k]=v;e.removeAttribute=k=>delete e.attrs[k];e.focus=()=>{e.focused=true;};elements.set(id,e);}return elements.get(id);};
 const layout=el("chatLayout");layout.classList={toggle(k,v){if(v)classes.add(k);else classes.delete(k);},contains:k=>classes.has(k),remove(...keys){keys.forEach(k=>classes.delete(k));}};layout.querySelector=()=>main;
 const media={matches:true,addEventListener(_,fn){this.change=fn;}},input={placeholder:"Original desktop placeholder"};
 const ctx={el,input,window:{matchMedia:()=>media},document:{addEventListener:(name,fn)=>events[name]=fn,querySelector:()=>null},sessionStorage:{getItem:k=>stored.get(k),setItem:(k,v)=>stored.set(k,v)}};
 vm.runInNewContext(code.slice(start,end),ctx);
 assert.equal(input.placeholder,"Ask a question...");assert.equal(el("dbSidebar").inert,true);assert.equal(main.inert,false);assert.equal(el("sidebarToggle").attrs["aria-expanded"],"false");assert(!classes.has("is-collapsed"));
 el("sidebarToggle").events.click();assert(classes.has("mobile-drawer-open"));assert.equal(el("dbSidebar").inert,false);assert.equal(main.inert,true);assert.equal(el("mobileSidebarBackdrop").hidden,false);
 el("mobileSidebarBackdrop").events.click();assert(!classes.has("mobile-drawer-open"));assert(el("sidebarToggle").focused);
 el("mobileChatSearch").events.click();assert(classes.has("mobile-search-open"));assert(el("chatSearchInput").focused);
 events.keydown({key:"Escape",defaultPrevented:false,composedPath:()=>[]});assert(!classes.has("mobile-search-open"));
 media.matches=false;media.change();assert.equal(input.placeholder,"Original desktop placeholder");assert(classes.has("is-collapsed"));assert.equal(el("dbSidebar").inert,false);assert.equal(main.inert,false);assert.equal(stored.get("ai-brain.sidebar-collapsed"),"true");
 el("sidebarToggle").events.click();assert(!classes.has("is-collapsed"));assert.equal(stored.get("ai-brain.sidebar-collapsed"),"false");
 media.matches=true;media.change();assert(!classes.has("mobile-drawer-open"));assert.equal(el("dbSidebar").inert,true);
 const css=fs.readFileSync(path.join(__dirname,"../ui/assets/ui-auth.css"),"utf8"),html=fs.readFileSync(path.join(__dirname,"../ui/ui-chat.html"),"utf8");
 assert.match(css,/#chatLayout,#chatLayout\.is-collapsed\{grid-template-columns:minmax\(0,1fr\)/);assert.match(css,/transform:translateX\(-100%\);visibility:hidden/);assert.match(css,/#chatLayout\.mobile-drawer-open \.db-sidebar\{transform:translateX\(0\)/);
 assert.match(html,/id="mobileSidebarBackdrop".*aria-label="Close navigation"/);assert.match(html,/id="mobileChatSearch".*aria-label="Find in chat"/);
});


test("scroll-to-top is bound once, shown only beyond the threshold, responds to source/viewport changes and respects reduced motion",()=>{
 const {bindChatScrollTop}=require("../ui/assets/ui-chat");
 const make=()=>({handlers:new Map(),addEventListener(name,fn){assert(!this.handlers.has(name));this.handlers.set(name,fn);},removeEventListener(name,fn){assert.equal(this.handlers.get(name),fn);this.handlers.delete(name);}});
 const messages={...make(),clientHeight:600,scrollHeight:600,scrollTop:0,focus(opts){this.focusOptions=opts},scrollTo(opts){this.scrollOptions=opts;this.scrollTop=0;this.handlers.get("scroll")();}},button={...make(),hidden:true};
 const observers=[];class Observer{constructor(cb){this.cb=cb;observers.push(this);}observe(target,opts){assert.equal(target,messages);this.options=opts;}disconnect(){this.disconnected=true;}}
 const view={...make(),ResizeObserver:Observer,MutationObserver:Observer,reduced:false,matchMedia(){return {matches:this.reduced}}};
 const dispose=bindChatScrollTop(messages,button,view);assert(button.hidden);assert.equal(observers.length,2);
 messages.scrollHeight=2500;observers[1].cb();assert(button.hidden);messages.scrollTop=100;messages.handlers.get("scroll")();assert(button.hidden);
 messages.scrollTop=400;messages.handlers.get("scroll")();assert(!button.hidden);button.handlers.get("click")();assert.deepEqual(messages.scrollOptions,{top:0,behavior:"smooth"});assert.deepEqual(messages.focusOptions,{preventScroll:true});assert(button.hidden);
 messages.scrollTop=400;messages.handlers.get("scroll")();view.reduced=true;button.handlers.get("click")();assert.equal(messages.scrollOptions.behavior,"instant");
 messages.scrollTop=400;messages.handlers.get("scroll")();assert(!button.hidden);messages.scrollHeight=600;messages.scrollTop=0;observers[1].cb();assert(button.hidden);
 messages.scrollHeight=1100;messages.scrollTop=200;observers[0].cb();assert(button.hidden);messages.clientHeight=400;view.handlers.get("resize")();assert(!button.hidden);
 dispose();assert(observers.every(o=>o.disconnected));assert.equal(messages.handlers.size,0);assert.equal(button.handlers.size,0);assert.equal(view.handlers.size,0);
 const html=fs.readFileSync(path.join(__dirname,"../ui/ui-chat.html"),"utf8");assert.match(html,/<button type="button" id="chatScrollTop"[^>]*aria-label="Scroll chat to top"[^>]*hidden/);
});
