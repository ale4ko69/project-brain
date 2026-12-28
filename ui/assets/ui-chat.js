"use strict";
function deriveInitials(value){
 const raw=typeof value==="string"?value.trim():"";
 if(!raw)return "";
 const label=raw.includes("@")?raw.split("@")[0]:raw;
 const parts=label.match(/[\p{L}\p{N}]+/gu)||[];
 if(!parts.length)return "";
 const chars=parts.length>1?[...parts[0]].slice(0,1).concat([...parts[parts.length-1]].slice(0,1)):[...parts[0]].slice(0,2);
 return chars.join("").toLocaleUpperCase();
}
function chatMarkdown(value){const output=["# "+value.chat.title];for(const turn of value.turns||[]){output.push("## Question",turn.question,"## Answer",turn.result.answer||"Knowledge retrieval");if(turn.result.citations?.length)output.push("### Sources",...turn.result.citations.map(c=>"- "+c.path));}return output.join("\n\n");}
// Portable transcript only. Do not serialize the history response itself: it
// contains source bindings, citations, internal IDs and provider metadata.
function chatJson(value){
 const fail=()=>{throw Object.assign(Error("Transcript exceeds the portable import bounds"),{code:"TRANSCRIPT_BOUNDS"});};
 const clean=text=>typeof text==="string"?text.replace(/<!--[\s\S]*?-->/g,"").replace(/\bhttps?:\/\/[^\s<>"')]+/gi,"[link omitted]").trim():"";
 if(!Array.isArray(value?.turns)||value.turns.length<1||value.turns.length>50)fail();
 const messages=[];for(const turn of value.turns){
  const result=turn?.result,question=clean(turn?.question);
  if(!["grounded-ai","imported-transcript","retrieval-only","no-evidence"].includes(result?.status))fail();
  const answer=clean(result.status==="retrieval-only"?"Knowledge retrieval (source citations omitted from portable transcript).":result.status==="no-evidence"?"No matching evidence found.":result.answer);
  if(!question||question.length>1000||!answer||answer.length>16000)fail();
  messages.push({role:"user",content:question},{role:"assistant",content:answer});
 }
 const output=JSON.stringify({format:"project-brain-transcript",version:1,title:clean(value.chat?.title).slice(0,80)||"Imported chat",messages},null,2);
 if(new TextEncoder().encode(output).length>65536)fail();return output;
}

// The authenticated server decides source access. The browser only validates
// citation shape for display, never grants access or derives an external URL.
function displayCitation(c){const value=c?.path;if(typeof value!=="string"||!value||value.length>512||value.includes("\\")||value.includes("\0")||value.startsWith("/")||!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(c.ref||""))return false;const parts=value.split("/");return parts.length>=2&&/^[a-z0-9][a-z0-9-]{0,63}$/.test(parts[0])&&parts.every(p=>p&&p!=="."&&p!==".."&&!p.includes(":"));}
// Static symbol relationships are distinct from file imports and are only
// displayable when both endpoints match the exact citations in this result.
function renderSymbolRelations(result,citations,makeNode,open){
 const byRef=new Map((Array.isArray(citations)?citations:[]).filter(displayCitation).map(c=>[c.path+"\0"+c.ref,c]));
 const validName=v=>typeof v==="string"&&v.length>0&&v.length<=180&&/^[\p{L}\p{N}\p{M}_.]+$/u.test(v);
 const line=v=>Number.isSafeInteger(v)&&v>=1&&v<=8*1024*1024;
 const facts=[];
 for(const fact of (Array.isArray(result?.symbolRelations)?result.symbolRelations:[]).slice(0,30)){
  if(!fact||!((["python-static-call","python-static-inheritance"].includes(fact.kind)||fact.kind==="js-static-named-call"&&/\.[cm]?[jt]sx?$/.test(fact.source)&&/\.[cm]?[jt]sx?$/.test(fact.target))||fact.kind==="typescript-declared-implements"&&fact.source===fact.target&&/\.[cm]?ts$/.test(fact.source))||!validName(fact.sourceSymbol)||!validName(fact.targetSymbol)||!line(fact.sourceLine)||!line(fact.line)||!line(fact.targetLine)||!Number.isSafeInteger(fact.column)||fact.column<0||fact.column>8*1024*1024)continue;
  const source=byRef.get(fact.source+"\0"+fact.ref),target=byRef.get(fact.target+"\0"+fact.ref);
  if(!source||!target||source.path.split("/")[0]!==target.path.split("/")[0])continue;
  facts.push({fact,source,target});
 }
 const c=result?.symbolRelationCoverage,coverage=c&&["calls","inheritance","dynamic","unresolved","resolved"].every(k=>Number.isSafeInteger(c[k])&&c[k]>=0&&c[k]<=8*1024*1024)&&c.calls+c.inheritance===c.dynamic+c.unresolved+c.resolved?c:null;
 const t=result?.tsRelationCoverage,tsCoverage=t&&["eligible","skipped","observed","unresolved","resolved"].every(k=>Number.isSafeInteger(t[k])&&t[k]>=0&&t[k]<=8*1024*1024)&&t.observed===t.unresolved+t.resolved&&(t.eligible||t.skipped)?t:null;
 const a=result?.jsAstCoverage,astCoverage=a&&["parsed","skipped","observed","dynamic","unresolved","resolved"].every(k=>Number.isSafeInteger(a[k])&&a[k]>=0&&a[k]<=8*1024*1024)&&a.observed===a.dynamic+a.unresolved+a.resolved?a:null;
 const astFacts=facts.filter(({fact})=>fact.kind==="js-static-named-call");
 const tsFacts=facts.filter(({fact})=>fact.kind==="typescript-declared-implements"),pyFacts=facts.length-tsFacts.length-astFacts.length;
 if(!facts.length&&!coverage&&!tsCoverage&&!astCoverage)return null;
 const group=makeNode("details","preview-citation");
 group.append(makeNode("summary",null,(tsCoverage||tsFacts.length||astCoverage||astFacts.length?"Static symbol relationships ("+facts.length+")":"Static Python symbol relationships ("+pyFacts+")")));
 group.append(makeNode("div","preview-meta","Indexed syntax references, not verified runtime calls. JavaScript/TypeScript runtime dispatch is not inferred."));
 if(coverage)group.append(makeNode("div","preview-meta","Indexed Python coverage: "+coverage.calls+" call expressions, "+coverage.inheritance+" class-base expressions; "+coverage.resolved+" resolved, "+coverage.unresolved+" unresolved, "+coverage.dynamic+" dynamic (not inferred)."));
 if(tsCoverage)group.append(makeNode("div","preview-meta","TypeScript declaration subset: "+tsCoverage.eligible+" eligible files, "+tsCoverage.skipped+" skipped; "+tsCoverage.resolved+" declared interfaces resolved, "+tsCoverage.unresolved+" unresolved. Not a compiler type check."));
 if(astCoverage)group.append(makeNode("div","preview-meta","JS/TS AST subset: "+astCoverage.parsed+" parsed files, "+astCoverage.skipped+" skipped; "+astCoverage.resolved+" static named calls resolved, "+astCoverage.unresolved+" unresolved, "+astCoverage.dynamic+" dynamic (not inferred)."));
 if(!facts.length&&!tsCoverage&&!astCoverage)group.append(makeNode("div","preview-meta","No resolved static Python relationship between the selected citations."));
 for(const {fact,source,target} of facts){
  const row=makeNode("div","preview-meta"),isCall=fact.kind==="python-static-call",isTs=fact.kind==="typescript-declared-implements",isJs=fact.kind==="js-static-named-call";
  row.append(makeNode("div",null,(isTs?"Declared implements: ":isJs?"Static named call: ":isCall?"Static call: ":"Static inheritance: ")+fact.sourceSymbol+" → "+fact.targetSymbol));
  for(const [label,citation,codeLine] of [[isTs?"Implements declaration":isCall||isJs?"Call location":"Class base location",source,fact.line],["Target declaration",target,fact.targetLine]]){
   const button=makeNode("button","db-btn source-list-link",label+": "+citation.path+":"+codeLine);button.type="button";
   button.addEventListener("click",()=>open({...citation,codeLine}));row.append(button);
  }
  group.append(row);
 }
 return group;
}
// The transport never sends another model request. Only complete frames are
// consumed; previews are disposable until a terminal final frame is received.
const chatStages=Object.freeze({retrieving:"Retrieving indexed evidence",generating:"Generating grounded answer",validating:"Validating answer",saving:"Saving completed answer"});
function elapsedLabel(ms){const seconds=Math.max(0,Math.floor(ms/1000));return Math.floor(seconds/60)+":"+String(seconds%60).padStart(2,"0");}
function previewText(raw){
 // Suppress Mermaid source even if Markdown rendering is unavailable or a
 // grounded section ends before the closing fence. Final rendering is unchanged.
 // Withhold the entire diagram-containing section (including quoted,
 // indented or unterminated fences). Do not try to parse diagram source
 // before the completed answer passes the server's final checks.
 return /[`~]{3,}[^\S\r\n]*(?:mermaid|mmd)\b/i.test(String(raw))?"Diagram available after the answer is validated.":String(raw);
}
// A manifest points to exact UTF-16 offsets in the saved redacted answer.
async function verifiedArtifactCode(raw,manifest,rendered){
 if(typeof raw!=="string"||raw.length>16000||manifest?.version!==1||!Array.isArray(manifest.items)||manifest.items.length>8||!globalThis.crypto?.subtle)return null;
 const normalize=text=>text.replace(/\r\n?/g,"\n").trimEnd();
 for(const [ordinal,item] of manifest.items.entries()){
  if(item?.kind!=="mermaid"||item.ordinal!==ordinal||!Number.isSafeInteger(item.start)||!Number.isSafeInteger(item.end)||item.start<0||item.end<=item.start||item.end>raw.length||item.end-item.start>8000||!/^[a-f0-9]{64}$/.test(item.sha256||""))return null;
  const code=raw.slice(item.start,item.end);if(normalize(code)!==normalize(rendered))continue;
  const digest=Array.from(new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256",new TextEncoder().encode(code))),x=>x.toString(16).padStart(2,"0")).join("");
  if(digest===item.sha256)return code;return null;
 }
 return null;
}
function responseCopyText(raw){
 // Preserve ordinary response Markdown while removing complete diagram fences.
 // Suspicious residual (quoted, malformed or unterminated) fences fail closed.
 const note="[Mermaid diagram: open its Source panel to copy diagram source.]";
 const text=String(raw).replace(/^ {0,3}(`{3,}|~{3,})[ \t]*(?:mermaid|mmd)[ \t]*\r?\n[\s\S]*?^ {0,3}\1[ \t]*(?:\r?\n|$)/gim,note+"\n");
 return /[`~]{3,}[^\S\r\n]*(?:mermaid|mmd)\b/i.test(text)?note:text;
}
const sourceUuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const sourceRef=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
function normalizeSourceOptions(values){
 if(!Array.isArray(values)||!values.length||values.length>50)throw Error("Source list unavailable");
 const seen=new Set(),out=values.map(v=>{
  if(!v||typeof v.sourceId!=="string"||!sourceUuid.test(v.sourceId)||seen.has(v.sourceId)||typeof v.slug!=="string"||!/^[a-z0-9][a-z0-9-]{0,63}$/.test(v.slug)||typeof v.ref!=="string"||!sourceRef.test(v.ref)||typeof v.label!=="string"||!v.label.trim()||v.label.length>80||!["git","local-folder"].includes(v.kind)||typeof v.primary!=="boolean"||!["fts-only","lexical-chroma","semantic-bge"].includes(v.indexMode)||!["branch","unknown","detached","not-applicable"].includes(v.branchState)||v.kind==="local-folder"&&v.branchState!=="not-applicable"||v.kind==="git"&&v.branchState==="not-applicable"||v.branchState==="branch"&&(typeof v.branch!=="string"||!v.branch||v.branch.length>128)||v.branchState!=="branch"&&v.branch!==null)throw Error("Invalid source metadata");
  seen.add(v.sourceId);return Object.freeze({sourceId:v.sourceId,slug:v.slug,ref:v.ref,label:v.label,kind:v.kind,primary:v.primary,indexMode:v.indexMode,branch:v.branch,branchState:v.branchState});
 });
 if(out.filter(s=>s.primary).length!==1)throw Error("Primary source unavailable");return out;
}
function normalizeHostedTracking(v){if(v==null)return null;const reviewChanges=v.reviewChanges??[],vectorBudget=v.vectorBudget??null,requiredVectorChunks=v.requiredVectorChunks??null;if(vectorBudget!==null&&(!Number.isSafeInteger(vectorBudget)||vectorBudget<2600||vectorBudget>3500)||requiredVectorChunks!==null&&(!Number.isSafeInteger(requiredVectorChunks)||requiredVectorChunks<1||requiredVectorChunks>100000))throw Error("Invalid tracking budget");if(!Array.isArray(reviewChanges)||reviewChanges.length>512||reviewChanges.some(c=>!c||!["new","changed","removed"].includes(c.kind)||typeof c.path!=="string"||!/^runtime\/(?:README\.md|[a-z][a-z0-9-]*\.(?:js|mjs|py))$/.test(c.path)))throw Error("Invalid reviewed tracking status");if(v.enabled!==true||!["approved-public-main","approved-reviewed-main"].includes(v.policy)||!["waiting","running","held"].includes(v.state)||typeof v.activeRef!=="string"||!sourceRef.test(v.activeRef)||![v.observedRef,v.candidateRef].every(r=>r===null||typeof r==="string"&&sourceRef.test(r))||![v.nextDue,v.lastCheckedAt,v.lastSuccessAt,v.filesChanged,v.blobReads,v.blobReused,v.vectorsEmbedded,v.vectorsReused].every(n=>n===null||Number.isSafeInteger(n)&&n>=0)||![null,"unchanged","published"].includes(v.lastOutcome)||v.reason!==null&&typeof v.reason!=="string")throw Error("Invalid tracking status");return Object.freeze({enabled:true,policy:v.policy,state:v.state,activeRef:v.activeRef,observedRef:v.observedRef,candidateRef:v.candidateRef,reason:v.reason,nextDue:v.nextDue,lastCheckedAt:v.lastCheckedAt,lastSuccessAt:v.lastSuccessAt,lastOutcome:v.lastOutcome,filesChanged:v.filesChanged,blobReads:v.blobReads,blobReused:v.blobReused,vectorsEmbedded:v.vectorsEmbedded,vectorsReused:v.vectorsReused,vectorBudget,requiredVectorChunks,reviewChanges:reviewChanges.map(c=>Object.freeze({path:c.path,kind:c.kind}))});}
function normalizeHostedScheduler(v){if(v==null)return null;if(v.enabled!==true||v.policy!=="fixed-pin"||!["waiting","queued","running","held"].includes(v.state)||![v.nextDue,v.lastCheckedAt,v.lastSuccessAt,v.filesChecked,v.filesChanged,v.vectorWrites].every(n=>n===null||Number.isSafeInteger(n)&&n>=0)||![null,"legacy-pinned-integrity","immutable-publication-proof"].includes(v.proofLevel)||typeof v.reason!=="string"&&v.reason!==null)throw Error("Invalid fixed-pin scheduler status");return Object.freeze({enabled:true,policy:v.policy,state:v.state,nextDue:v.nextDue,lastCheckedAt:v.lastCheckedAt,lastSuccessAt:v.lastSuccessAt,filesChecked:v.filesChecked,filesChanged:v.filesChanged,vectorWrites:v.vectorWrites,proofLevel:v.proofLevel,reason:v.reason,tracking:normalizeHostedTracking(v.tracking)});}
function normalizeHostedOptions(values){
 if(!Array.isArray(values)||!values.length||values.length>2)throw Error("Source list unavailable");
 const labels={"ai-agent-fabric":"AI Agent Fabric","project-brain":"Project Brain"},seen=new Set();
 return values.map(v=>{
  if(!v||!Object.hasOwn(labels,v.slug)||seen.has(v.slug)||v.label!==labels[v.slug]||typeof v.ref!=="string"||!sourceRef.test(v.ref))throw Error("Invalid hosted source metadata");
  let counts=null;if(v.counts!==null&&v.counts!==undefined){if(!["indexedFiles","graphNodes","graphEdges","vectorCount"].every(k=>v.counts[k]===null||Number.isSafeInteger(v.counts[k])&&v.counts[k]>=0))throw Error("Invalid source counts");counts=Object.freeze({...v.counts});}
  seen.add(v.slug);return Object.freeze({sourceId:v.slug,slug:v.slug,label:v.label,ref:v.ref,primary:v.slug==="ai-agent-fabric",indexMode:"Read-only demo",branchState:"unknown",branch:null,kind:"git",counts,scheduler:normalizeHostedScheduler(v.scheduler)});
 });
}
function hostedScopeHeaders(scope){return scope?{"X-Project-Brain-Source":scope.slug,"X-Project-Brain-Ref":scope.ref}:{};}
function validHostedResult(result,scope,{historical=false}={}){
 return Boolean(scope&&result&&Array.isArray(result.citations)&&result.citations.every(c=>displayCitation(c)&&c.path.startsWith(scope.slug+"/")&&(historical&&scope.primary||c.ref===scope.ref)));
}
function sourceLabel(s){const branch=s.branchState==="branch"?s.branch:s.branchState==="detached"?"Detached HEAD":s.branchState==="not-applicable"?"Folder snapshot":"Branch not recorded";return s.label+(s.label===s.slug?"":" ("+s.slug+")")+" · "+branch;}
// Application version is rendered separately. This disclosure only names the selected source pin.
function renderSourceRevision(host,source,node,note=""){
 if(!host)return;host.replaceChildren();
 const label=source?.kind==="local-folder"?"Pinned folder revision":"Pinned repository revision";
 if(!source||!sourceRef.test(source.ref??"")){host.textContent=label+" unavailable";return;}
 host.textContent="";const details=node("details","source-pin"),summary=node("summary",null,label+": "+source.ref.slice(0,12)+"…"),code=node("code","source-pin-full",source.ref);
 details.append(summary,code);host.append(details);if(note)host.append(node("p","source-pin-note",note));
}
function savedSourceSelection(options,raw){
 if(!raw)return null;try{const saved=JSON.parse(raw);return options.find(s=>s.sourceId===saved?.sourceId&&s.ref===saved?.ref)||null;}catch{return null;}
}
function sameSource(actual,expected){return Boolean(actual&&expected&&actual.sourceId===expected.sourceId&&actual.ref===expected.ref&&actual.slug===expected.slug);}
function validSelectedResult(result,source){return !source||sameSource(result?.source,source)&&Array.isArray(result.citations)&&result.citations.every(c=>displayCitation(c)&&c.path.startsWith(source.slug+"/")&&c.ref===source.ref);}
function savedTurn(value,request){if(value?.chat?.id!==request.chatId||!Array.isArray(value.turns)||request.sourceId&&(value.source?.sourceId!==request.sourceId||value.source?.ref!==request.ref||value.chat.sourceId!==request.sourceId))return null;return value.turns.find(t=>t.requestId===request.requestId&&t.question===request.question&&t.mode===request.mode&&(!request.sourceId||t.sourceRef===request.ref)&&["grounded-ai","retrieval-only","no-evidence"].includes(t.result?.status))||null;}
async function readChatResponse(response,{signal,source=null,onStage=()=>{},onSection=()=>{}}={}){
 if(!String(response.headers.get("content-type")||"").includes("application/x-ndjson")||!response.body){const result=await response.json();if(response.status<400&&!validSelectedResult(result,source))throw Error("Source response mismatch");return {result,status:response.status};}
 const reader=response.body.getReader(),decoder=new TextDecoder();let pending="",sections=0;
 const cancel=()=>{void reader.cancel().catch(()=>{});};signal?.addEventListener("abort",cancel,{once:true});
 try{
  while(!signal?.aborted){
   const chunk=await reader.read();if(signal?.aborted)throw Error("Request cancelled");if(chunk.done)break;
   pending+=decoder.decode(chunk.value,{stream:true});if(pending.length>200000)throw Error("Stream too large");
   let end;while((end=pending.indexOf("\n"))>=0){const line=pending.slice(0,end);pending=pending.slice(end+1);if(!line)continue;
    const event=JSON.parse(line);
    if(source&&["stage","section"].includes(event.type)&&(event.sourceId!==source.sourceId||event.ref!==source.ref||event.type==="section"&&(!Array.isArray(event.citations)||event.citations.length<1||event.citations.length>8||event.citations.some(p=>!displayCitation({path:p,ref:source.ref})||!p.startsWith(source.slug+"/")))))throw Error("Source stream mismatch");
    if(event.type==="stage"&&Object.hasOwn(chatStages,event.stage))onStage(event.stage);
    else if(event.type==="section"){if(typeof event.text!=="string"||event.text.length>6000||++sections>6)throw Error("Invalid answer section");onSection(event.text);}
    else if(event.type==="final"||event.type==="error"){if(!Number.isInteger(event.status)||event.status<200||event.status>599||event.type==="final"&&(event.status>=400||!["grounded-ai","retrieval-only","no-evidence"].includes(event.result?.status))||event.type==="error"&&event.status<400||event.type==="final"&&!validSelectedResult(event.result,source))throw Error("Invalid terminal response");return {result:event.result,status:event.status};}
   }
  }
  throw Error("Incomplete stream");
 }finally{signal?.removeEventListener("abort",cancel);cancel();}
}
// This controller is bound once to the persistent message viewport, not to each chat.
function bindChatScrollTop(messages,button,view=window){
 if(!messages||!button)return;
 const update=()=>{const threshold=Math.min(240,Math.max(96,messages.clientHeight*.35));button.hidden=!(messages.scrollHeight>messages.clientHeight+1&&messages.scrollTop>threshold);};
 const goTop=()=>{messages.focus({preventScroll:true});messages.scrollTo({top:0,behavior:view.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches?"instant":"smooth"});};
 messages.addEventListener("scroll",update,{passive:true});button.addEventListener("click",goTop);
 const size=typeof view.ResizeObserver==="function"?new view.ResizeObserver(update):null;size?.observe(messages);
 const content=typeof view.MutationObserver==="function"?new view.MutationObserver(update):null;content?.observe(messages,{childList:true,subtree:true,characterData:true});
 messages.addEventListener("load",update,true);view.addEventListener("resize",update,{passive:true});update();
 return ()=>{size?.disconnect();content?.disconnect();messages.removeEventListener("scroll",update);messages.removeEventListener("load",update,true);button.removeEventListener("click",goTop);view.removeEventListener("resize",update);};
}
if(typeof module!=="undefined"&&module.exports)module.exports={deriveInitials,chatMarkdown,chatJson,displayCitation,renderSymbolRelations,elapsedLabel,previewText,savedTurn,readChatResponse,chatStages,normalizeSourceOptions,normalizeHostedOptions,hostedScopeHeaders,validHostedResult,sourceLabel,sameSource,validSelectedResult,verifiedArtifactCode,responseCopyText,bindChatScrollTop,renderSourceRevision,savedSourceSelection};
if(typeof document!=="undefined")(()=>{
 const hostedCatalogEnabled=document.body?.dataset?.hostedSourceCatalog==="true";
 const localWorkspace=document.body?.dataset?.workspace==="local",hostedSelected=document.getElementById("localSourcePickerWrap")?.dataset?.hostedCatalog==="true";
 const el=id=>document.getElementById(id),messages=el("chatMessages"),input=el("chatInput"),button=el("btnSend");
 let csrf=null,busy=false,controller=null,generation=0,answerMode="retrieval",aiAvailable=false,verifiedProfile=null,activeChatId=null,chats=[],historyReady=false,selectionBusy=false;
 const groupUI=window.PBGroupChat,isGroup=s=>s?.kind==="group";let groups=[],groupEnabled=false,groupHistoryEnabled=false,groupMode="retrieval",groupAIAvailable=false;
 let selectedMode=false,sourceScope=null,sourceOptions=[],loadedHistory=null,historyVersion=0;const scopeCurrent=scope=>!selectedMode||scope!==null&&sourceScope===scope;const staleSource=()=>Object.assign(Error("Source selection changed"),{code:"STALE_SOURCE"});const showScopedError=(scope,text)=>{if(scopeCurrent(scope))append("error",text);};
 if(button)button.disabled=true;
 const node=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=text;return e;};
 const mode=(label,vectorMode="",vectorStatus="")=>{const e=el("responseDetailCurrent");e.hidden=false;e.querySelector(".response-detail-current-label").textContent=label;const description=label==="Group AI answer"||label==="Group AI answer selected"?"Uses the configured Chat model to generate a complete answer grounded in the selected project-group snapshots.":label==="Group retrieval"?"Searches the approved project group snapshots and returns indexed evidence only. No language model is called.":label==="Knowledge retrieval"?(String(vectorMode).startsWith("disabled")?"Knowledge retrieval uses full-text and available code relationships. Vector search is disabled.":vectorStatus==="unavailable"?"Knowledge retrieval uses full-text and available code relationships. The vector service is unavailable for this result.":"Knowledge retrieval searches indexed files using full-text and "+(String(vectorMode).startsWith("semantic")?"semantic retrieval":"configured vector retrieval")+", with available code relationships when relevant.")+" It returns evidence and sources without generating an AI-written answer.":(label==="AI answer"||label==="AI answer selected")?"AI answer uses the configured language model to generate a response grounded in authorized indexed sources and citations.":"Answer mode: "+label;e.title=description;e.setAttribute("aria-label",description);e.setAttribute("tabindex","0");};
 async function bootstrap(){
  try{const response=await fetch("/auth/session",{credentials:"same-origin",cache:"no-store",redirect:"error"}),result=await response.json();
   if(response.status===401){location.replace("/login");return null;}if(!response.ok||result.status!=="authenticated"||!/^[A-Za-z0-9_-]{43}$/.test(result.csrf||""))throw Error();
   csrf=result.csrf;if(button)button.disabled=true;const display=result.displayName||result.email||"Signed in";el("userName").textContent=display;const avatar=el("userAvatar");let initials=el("userAvatarInitials");if(!initials){for(const child of [...avatar.childNodes])if(child.nodeType===3)child.remove();initials=document.createElement("span");initials.id="userAvatarInitials";initials.setAttribute("aria-hidden","true");avatar.prepend(initials);}initials.textContent=deriveInitials(result.displayName||result.email)||"U";el("userAvatar").setAttribute("aria-label",display);el("userRole").textContent=result.role==="admin"?"Administrator":"Demo guest";verifiedProfile=result;aiAvailable=result.answerModes?.aiAnswerAvailable===true;try{const saved=sessionStorage.getItem("ai-brain.answer-mode");answerMode=aiAvailable&&(localWorkspace?saved==="ai":saved!=="retrieval")?"ai":"retrieval";}catch{answerMode=aiAvailable&&!localWorkspace?"ai":"retrieval";}if(messages){mode(answerMode==="ai"?"AI answer selected":"Knowledge retrieval");syncModePicker();}if(el("adminNav"))el("adminNav").hidden=localWorkspace||result.role!=="admin";for(const id of ["dashboardNav","researcherNav","researcherStatsNav"]){const item=el(id);if(item)item.hidden=localWorkspace||!["admin","demo"].includes(result.role);}const gearWrap=el("adminGearWrap");if(gearWrap)gearWrap.hidden=false;return result;
  }catch{csrf=null;const status=node("div","welcome-message");status.setAttribute("role","alert");status.append(node("p",null,"Authentication service temporarily unavailable. Please reload this page to retry."));(messages||document.querySelector("main")||document.body).prepend(status);return null;}
 }
 function append(kind,text){messages.querySelector(".welcome-message")?.remove();const m=node("div","message message-"+kind),b=node("div","message-bubble",text);m.append(b);messages.append(m);messages.scrollTop=messages.scrollHeight;return b;}
 let mermaidReady=false,diagramSeq=0,multiSelect=false,selectedTurns=new Set(),deleteBar=null;
 function markdownFragment(raw){try{if(!window.marked||!window.DOMPurify)throw Error("Markdown unavailable");return window.DOMPurify.sanitize(window.marked.parse(raw,{gfm:true,breaks:true}),{RETURN_DOM_FRAGMENT:true,ALLOWED_TAGS:["p","br","strong","b","em","i","del","blockquote","pre","code","ul","ol","li","h1","h2","h3","h4","h5","h6","table","thead","tbody","tr","th","td","hr"],ALLOWED_ATTR:["class"],ALLOW_DATA_ATTR:false,ALLOW_ARIA_ATTR:false});}catch{const frag=document.createDocumentFragment();frag.append(document.createTextNode(responseCopyText(raw)));return frag;}}
 function actionButton(glyph,label,handler,cls="msg-action-btn"){const b=node("button",cls);b.type="button";b.title=label;b.setAttribute("aria-label",label);b.append(icon(glyph));b.addEventListener("click",handler);return b;}
 async function copyText(text,button){try{await navigator.clipboard.writeText(text);button.classList.add("is-copied");button.replaceChildren(icon("i-check"));if(button.dataset.copyShowLabel==="true")button.append(node("span",null,"Copied"));button.title="Copied";button.setAttribute("aria-label","Copied");setTimeout(()=>{button.classList.remove("is-copied");button.replaceChildren(icon("i-copy"));if(button.dataset.copyShowLabel==="true")button.append(node("span",null,button.dataset.copyLabel||"Copy"));button.title=button.dataset.copyLabel||"Copy";button.setAttribute("aria-label",button.title);},1200);}catch{button.title="Copy unavailable";button.setAttribute("aria-label","Copy unavailable");}}
 function copyControl(text,label){let b;b=actionButton("i-copy",label,()=>copyText(text,b),"msg-action-btn msg-copy-btn");b.dataset.copyLabel=label;return b;}
 let currentDiagram=null,artifactZoom=1,drag=null,artifactOpenGeneration=0;
 function setArtifactZoom(value){artifactZoom=Math.min(3,Math.max(.25,Math.round(value*100)/100));el("artifactRenderHost").style.zoom=String(artifactZoom);el("btnArtifactZoomReset").textContent=Math.round(artifactZoom*100)+"%";}
 async function openDiagram(svg,code,anchor=svg,meta="Saved answer · locally rendered"){
  if(!anchor?.isConnected||typeof code!=="string"||code.length>8000)return;
  const scope=sourceScope,current=generation,ticket=++artifactOpenGeneration;
  await customElements.whenDefined("sl-dialog");
  if(!anchor.isConnected||!scopeCurrent(scope)||generation!==current||ticket!==artifactOpenGeneration)return;
  const dialog=el("artifactOverlay");currentDiagram=code;
  const clone=svg?.cloneNode(true);
  if(clone){const remap=new Map();for(const elem of [clone,...clone.querySelectorAll("[id]")])if(elem.id){const old=elem.id;elem.id="artifact-"+old;remap.set(old,elem.id);}for(const elem of [clone,...clone.querySelectorAll("*")])for(const attr of [...elem.attributes])if(/^url\(#[A-Za-z0-9_.:-]+\)$/.test(attr.value)){const old=attr.value.slice(5,-1);if(remap.has(old))elem.setAttribute(attr.name,"url(#"+remap.get(old)+")");}}
  el("artifactTitle").textContent="Mermaid diagram";el("artifactMeta").textContent=meta;el("artifactRenderHost").replaceChildren(clone||node("p",null,"Diagram rendering unavailable. Open Source to inspect the original text."));el("artifactSource").textContent=code;setArtifactSourceVisible(false);dialog.classList.remove("artifact-expanded");setArtifactZoom(1);dialog.show();
 }

 function setArtifactSourceVisible(visible){const overlay=el("artifactOverlay"),toggle=el("btnArtifactToggleSource"),panel=el("artifactSourcePanel");overlay.querySelector(".artifact-modal-body").classList.toggle("source-hidden",!visible);panel.hidden=!visible;toggle.title=visible?"Hide source panel":"Show source panel";toggle.setAttribute("aria-label",toggle.title);toggle.setAttribute("aria-expanded",String(visible));}
 function clearDiagram(){artifactOpenGeneration++;currentDiagram=null;el("artifactRenderHost")?.replaceChildren();if(el("artifactSource"))el("artifactSource").textContent="";if(el("artifactOverlay")?.open)el("artifactOverlay").hide();}
 function setupArtifact(){const overlay=el("artifactOverlay"),viewport=el("artifactViewport");if(!overlay||!viewport)return;
 el("btnArtifactZoomOut").addEventListener("click",()=>setArtifactZoom(artifactZoom-.15));el("btnArtifactZoomIn").addEventListener("click",()=>setArtifactZoom(artifactZoom+.15));el("btnArtifactZoomReset").addEventListener("click",()=>setArtifactZoom(1));
 el("btnArtifactToggleSource").addEventListener("click",()=>setArtifactSourceVisible(el("artifactSourcePanel").hidden));
 const copySource=el("btnArtifactCopySource");copySource.dataset.copyLabel="Copy diagram source";copySource.dataset.copyShowLabel="true";copySource.addEventListener("click",()=>{if(currentDiagram&&!el("artifactSourcePanel").hidden)void copyText(currentDiagram,copySource);});
 el("btnArtifactToggleWidth").addEventListener("click",()=>{const wide=overlay.classList.toggle("artifact-expanded");el("btnArtifactToggleWidth").title=wide?"Restore width":"Expand to full width";el("btnArtifactToggleWidth").setAttribute("aria-label",el("btnArtifactToggleWidth").title);});
 el("btnArtifactClose").addEventListener("click",clearDiagram);overlay.addEventListener("sl-after-hide",()=>{if(overlay.open)return;artifactOpenGeneration++;currentDiagram=null;el("artifactRenderHost").replaceChildren();el("artifactSource").textContent="";});
 el("btnArtifactDownload").addEventListener("click",()=>{if(!currentDiagram)return;const url=URL.createObjectURL(new Blob([currentDiagram],{type:"text/plain;charset=utf-8"})),a=node("a");a.href=url;a.download="project-brain-diagram.mmd";document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);});
 viewport.addEventListener("pointerdown",event=>{if(event.button!==0)return;drag={x:event.clientX,y:event.clientY,left:viewport.scrollLeft,top:viewport.scrollTop};viewport.setPointerCapture(event.pointerId);viewport.classList.add("dragging");});viewport.addEventListener("pointermove",event=>{if(!drag)return;viewport.scrollLeft=drag.left+drag.x-event.clientX;viewport.scrollTop=drag.top+drag.y-event.clientY;});for(const name of ["pointerup","pointercancel","lostpointercapture"])viewport.addEventListener(name,()=>{drag=null;viewport.classList.remove("dragging");});
 }
 async function diagram(code,pre,meta){if(!window.mermaid||!window.DOMPurify||code.length>8000||!/^\s*(?:flowchart|graph|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|gantt|journey|pie|mindmap|timeline)\b/u.test(code)||/%%\s*\{|^\s*---\s*$|\b(?:click|href|link|image|callback)\b|<[^>]*>/imu.test(code))return;
  try{if(!mermaidReady){window.mermaid.initialize({startOnLoad:false,securityLevel:"strict",theme:"dark",htmlLabels:false,flowchart:{htmlLabels:false},maxTextSize:8000,maxEdges:100,suppressErrorRendering:true});mermaidReady=true;}
  const rendered=await window.mermaid.render("pb-diagram-"+(++diagramSeq),code);const safe=window.DOMPurify.sanitize(rendered.svg,{RETURN_DOM_FRAGMENT:true,USE_PROFILES:{svg:true,svgFilters:true},FORBID_TAGS:["script","foreignObject","a","image","style"],FORBID_ATTR:["href","xlink:href","style"]});
  const svg=safe.querySelector("svg");if(!svg||!pre.isConnected)return;for(const elem of [svg,...svg.querySelectorAll("*")])for(const attr of [...elem.attributes])if(/url\s*\(/i.test(attr.value)&&!/^url\(#[A-Za-z0-9_.:-]+\)$/i.test(attr.value)||/^(?:javascript|data):/i.test(attr.value))elem.removeAttribute(attr.name);const view=svg.getAttribute("viewBox")?.split(/\s+/).map(Number),width=view?.[2];if(Number.isFinite(width)&&width>0)svg.setAttribute("width",String(Math.min(800,Math.max(100,width))));const host=node("div","message-mermaid");host.append(svg);const open=actionButton("i-expand","Open diagram",()=>openDiagram(svg,code,svg,meta),"artifact-chip");open.append(node("span",null,"Open diagram"));host.append(open);pre.before(host);return true;}catch{return false;}}
 function formatAnswer(bubble,raw,result){
  const body=node("div","message-formatted msg-content");body.append(markdownFragment(raw));
  for(const elem of body.querySelectorAll("[class]"))if(elem.tagName!=="CODE"||!/^language-[A-Za-z0-9_-]{1,30}$/.test(elem.className))elem.removeAttribute("class");
  bubble.append(body);const scope=sourceScope;
  for(const pre of body.querySelectorAll("pre")){
   const code=pre.querySelector("code");if(!code)continue;const text=code.textContent;
   if(/^language-(?:mermaid|mmd)$/i.test(code.className)){
    pre.hidden=true;
    // Never insert a generic copy-code bar for a diagram, including malformed
    // and unsupported syntax. Its bounded text is available only in Source.
    void (async()=>{
     const imported=result.status==="imported-transcript";
     let exact=null;try{if(!imported)exact=await verifiedArtifactCode(raw,result.artifacts,text);}catch{}
     if(!pre.isConnected||!scopeCurrent(scope))return;
     const selected=exact??text,meta=imported?"Imported transcript · unverified":exact?"Saved answer · locally rendered":"Diagram source only · not validated for rendering";
     if((imported||exact!==null)&&await diagram(selected,pre,meta)){pre.remove();return;}
     if(!pre.isConnected||!scopeCurrent(scope))return;
     const host=node("div","message-mermaid");host.append(node("p",null,"Diagram rendering unavailable."));
     if(selected.length<=8000){const source=actionButton("i-file-text","Open diagram source",()=>openDiagram(null,selected,host,meta),"artifact-chip");source.append(node("span",null,"Open diagram source"));host.append(source);}
     else host.append(node("p","preview-meta","Diagram exceeds the safe source size."));
     pre.before(host);pre.remove();
    })();continue;
   }
   const bar=node("div","msg-actions-wrap");bar.append(node("span","msg-time",(code.className||"").replace("language-","")||"Code"),copyControl(text,"Copy code"));pre.before(bar);
  }
 }

 function showSuggestions(result){messages.querySelector(".suggestions-container")?.remove();const prompts=result.status==="grounded-ai"&&Array.isArray(result.relatedQuestions)?result.relatedQuestions.filter(p=>typeof p==="string"&&p.length>=12&&p.length<=180&&p.trim().endsWith("?")).slice(0,4):[];if(!prompts.length)return;const host=node("div","suggestions-container"),label=node("div","suggestions-label","Related questions:");host.append(label);for(const prompt of prompts){const b=node("button","suggestion-btn",prompt);b.type="button";b.addEventListener("click",()=>{input.value=prompt;input.focus();});host.append(b);}messages.append(host);}
 function turnActions(bubble,raw,chatId,requestId){const scope=sourceScope;const bar=node("div","msg-actions-wrap");if(raw){const expand=actionButton("i-chevron-down","Collapse response",()=>{const collapsed=bubble.classList.toggle("msg-collapsed");expand.classList.toggle("is-collapsed",collapsed);expand.setAttribute("aria-expanded",String(!collapsed));expand.setAttribute("aria-label",collapsed?"Expand response":"Collapse response");expand.title=collapsed?"Expand response":"Collapse response";if(requestId)try{sessionStorage.setItem("pb.msgCollapsed:"+requestId,collapsed?"1":"0");}catch{}},"msg-action-btn msg-expand-btn");let collapsed=false;if(requestId)try{collapsed=sessionStorage.getItem("pb.msgCollapsed:"+requestId)==="1";}catch{}bubble.classList.toggle("msg-collapsed",collapsed);expand.classList.toggle("is-collapsed",collapsed);expand.setAttribute("aria-expanded",String(!collapsed));expand.title=collapsed?"Expand response":"Collapse response";expand.setAttribute("aria-label",expand.title);bar.append(expand);let copy;const copyMenu=node("div","msg-copy-menu");copy=actionButton("i-copy","Copy response",e=>{e.stopPropagation();copyMenu.classList.toggle("show");},"msg-action-btn msg-copy-btn");for(const [label,content] of [["Copy as Markdown",responseCopyText(raw)],["Copy as text",(isGroup(scope)?responseCopyText(raw):bubble.querySelector(".message-formatted")?.innerText)||responseCopyText(raw)]]){const b=node("button",null,label);b.type="button";b.addEventListener("click",()=>{copy.dataset.copyLabel="Copy response";void copyText(label==="Copy as text"?((isGroup(scope)?responseCopyText(raw):bubble.querySelector(".message-formatted")?.innerText)||responseCopyText(raw)):content,copy);copyMenu.classList.remove("show");});copyMenu.append(b);}bar.append(copy,copyMenu);document.addEventListener("click",()=>copyMenu.classList.remove("show"));}if(chatId&&requestId){bubble.dataset.requestId=requestId;const check=node("sl-checkbox","turn-select-check");check.setAttribute("aria-label","Select question and answer");check.hidden=!multiSelect;check.addEventListener("sl-change",()=>{if(check.checked){if(selectedTurns.size>=40){check.checked=false;return;}selectedTurns.add(requestId);}else selectedTurns.delete(requestId);updateSelection();});bar.append(check);const b=actionButton("i-trash-2","Delete question and answer",async()=>{if(!scopeCurrent(scope)||busy||selectionBusy||activeChatId!==chatId)return;if(!await confirmDialog("Delete question and answer","Remove this question and its answer from your selected chat?",{danger:true}))return;if(!scopeCurrent(scope)||busy||selectionBusy||activeChatId!==chatId)return;try{await historyPost("delete-turn",{id:chatId,requestId},scope);if(scopeCurrent(scope)&&activeChatId===chatId)await selectChat(chatId,scope);}catch{showScopedError(scope,"Unable to delete conversation turn.");}});bar.append(b);}bubble.append(bar);}
 function syncModePicker(){const picker=el("chatAnswerMode");if(!picker)return;const ai=picker.querySelector('sl-option[value="ai"]');const grouped=isGroup(sourceScope);ai.disabled=grouped?!groupAIAvailable:!aiAvailable;ai.textContent=grouped?(groupAIAvailable?"AI answer (complete response)":"AI answer (unavailable)"):(aiAvailable?"AI answer":"AI answer (unavailable)");picker.disabled=!csrf||grouped&&!groupAIAvailable;picker.value=grouped?groupMode:answerMode;el("chatModeNote").textContent=grouped?(groupMode==="ai"?"Group AI answer · complete response":groupAIAvailable?"Project-group retrieval · no AI call":"Project-group retrieval only"):answerMode==="ai"?"Grounded generated answer":"Indexed evidence only";}
 function groupDisplayText(text){return responseCopyText(text).replaceAll("[Mermaid diagram: open its Source panel to copy diagram source.]","[Mermaid artifacts are not available for project-group answers yet.]");}
 function renderGroupResult(result,scope){
  if(!groupUI.validResult(result,scope,{historical:true}))throw Error("Group evidence mismatch");
  const generated=result.status==="grounded-ai",bubble=append("assistant",generated?"":result.citations.length?"Relevant evidence from "+new Set(result.citations.map(c=>c.sourceId)).size+" repositories.":"No matching evidence found."),body=node("div","message-formatted msg-content");if(scope.hostedGroup)body.append(node("p","preview-meta","Hosted read-only group · package dependencies not inspected."));body.append(node("p","preview-meta",generated?"Project-group AI answer · "+result.provider+" / "+result.model:result.status==="no-evidence"?"Project-group search found no evidence; no AI-generated answer":"Project-group retrieval · no AI-generated answer"));if(generated){body.append(markdownFragment(groupDisplayText(result.answer)));for(const elem of body.querySelectorAll("[class]"))if(elem.tagName!=="CODE"||!/^language-[A-Za-z0-9_-]{1,30}$/.test(elem.className))elem.removeAttribute("class");}
  const details=node("details","preview-citation source-disclosure");details.append(node("summary",null,"Sources ("+result.citations.length+")"));
  for(const c of result.citations){const row=node("div","preview-meta"),b=node("button","db-btn source-list-link",c.path+" · "+c.ref.slice(0,12));b.type="button";b.addEventListener("click",()=>openSource(c,scope));row.append(b,node("p",null,c.excerpt),node("div",null,c.channels.join(" · ")));details.append(row);}
  for(const status of result.retrievalStatusBySource)details.append(node("div","preview-meta",status.slug+": FTS "+status.retrievalStatus.fts+" · Graph "+status.retrievalStatus.graph+" · Vector "+status.retrievalStatus.vector));
  if(result.graph.length){const d=node("details","preview-citation");d.append(node("summary",null,"Indexed import relationships ("+result.graph.length+")"));for(const edge of result.graph)d.append(node("div","preview-meta",edge.source+" → "+edge.target));details.append(d);}
  const symbols=renderSymbolRelations(result,result.citations,node,c=>openSource(c,scope));if(symbols)details.append(symbols);
  if(result.dependencies.length){const d=node("details","preview-citation");d.append(node("summary",null,"Declared npm dependencies ("+result.dependencies.length+")"),node("p","preview-meta","Lockfile not indexed; runtime calls not verified."));for(const dep of result.dependencies)d.append(node("p",null,dep.from.slug+" → "+dep.targets.map(t=>t.slug).join(", ")+" · "+dep.packageName+" · "+dep.status));details.append(d);}
  bubble.append(body,details);turnActions(bubble,groupDisplayText(groupUI.resultMarkdown(result)),null,null);mode(generated?"Group AI answer":"Group retrieval");
 }
 function render(result,chatId=null,requestId=null,turnRef=undefined){
  if(isGroup(sourceScope)){renderGroupResult(result,sourceScope);return;}
  const scope=sourceScope,viewCitation=citation=>openSource(citation,scope);
  const ai=result.status==="grounded-ai",imported=result.status==="imported-transcript";
  const fallbackMessages={"ai-unavailable":"AI answer unavailable. Showing knowledge retrieval instead.","quota-exhausted":"AI allowance exhausted. Showing knowledge retrieval instead.","provider-unavailable":"AI provider unavailable. Showing knowledge retrieval instead.","input-limit":"AI input limit reached. Showing knowledge retrieval instead."};const raw=ai||imported?String(result.answer||""):"";const bubble=append("assistant",ai||imported?"":(fallbackMessages[result.fallbackReason]?fallbackMessages[result.fallbackReason]+"\n":"")+(result.status==="no-evidence"?"No matching evidence found.":"Relevant source excerpts:"));if(imported)bubble.append(node("div","preview-meta","Imported transcript · not AI-verified"));else if(scope&&turnRef!==undefined&&turnRef!==scope.ref)bubble.append(node("div","preview-meta",turnRef?"Historical answer · revision "+turnRef:"Historical answer · revision not recorded"));if(ai||imported)formatAnswer(bubble,raw,result);if(localWorkspace&&!imported&&result.retrievalStatus?.vector==="unavailable"&&!String(result.vectorMode).startsWith("disabled"))bubble.append(node("div","preview-meta","Vector service unavailable for this result. Evidence uses available full-text and CodeGraph retrieval."));
  mode(imported?"Imported transcript":ai?"AI answer":"Knowledge retrieval",result.vectorMode,localWorkspace?result.retrievalStatus?.vector:"");
  const citations=(Array.isArray(result.citations)?result.citations:[]).filter(displayCitation);
  const sources=[...new Set(citations.map(c=>c.path.split("/")[0]))];
  if(citations.length){const sourceGroup=node("details","preview-citation source-disclosure"),sourceSummary=node("summary",null,"Sources ("+citations.length+")");sourceGroup.append(sourceSummary);sourceGroup.addEventListener("toggle",()=>{sourceGroup.querySelector(".source-disclosure-body")?.remove();if(!sourceGroup.open||!scopeCurrent(scope))return;const content=node("div","source-disclosure-body");if(sources.length)content.append(node("div","preview-meta","Source: "+sources.join(", ")));if(result.retrievalSources)content.append(node("div","preview-meta","FTS: "+(result.retrievalSources.fts||[]).length+(localWorkspace&&result.retrievalStatus?.vector==="unavailable"?" | Vector unavailable":" | Vector: "+(result.retrievalSources.vector||[]).length)+(result.retrievalStatus?.graph==="unavailable"?" | CodeGraph unavailable":" | CodeGraph: "+(result.retrievalSources.graph||[]).length)));for(const citation of citations){const open=node("button","db-btn source-list-link",citation.path+(Array.isArray(citation.channels)&&citation.channels.length?" ["+citation.channels.map(c=>({fts:"FTS",vector:"Vector",graph:"CodeGraph"}[c]||"")).filter(Boolean).join(" · ")+"]":""));open.type="button";open.disabled=typeof citation.ref!=="string";open.addEventListener("click",()=>viewCitation(citation));content.append(open);}if(Array.isArray(result.graph)&&result.graph.length){const group=node("details","preview-citation");group.append(node("summary",null,"Indexed import relationships ("+result.graph.length+")"));for(const item of result.graph)group.append(node("div","preview-meta",String(item.source)+" → "+String(item.target)));content.append(group);}if(localWorkspace){const symbols=renderSymbolRelations(result,citations,node,viewCitation);if(symbols)content.append(symbols);}sourceGroup.append(content);});bubble.append(sourceGroup);}
  turnActions(bubble,raw,chatId,requestId);showSuggestions(result);messages.scrollTop=messages.scrollHeight;
 } 
 el("btnNewChat").addEventListener("click",()=>{if(!messages){location.assign("/");return;}const scope=sourceScope;if(mobileViewport.matches)setDrawer(false);createNewChat().catch(()=>showScopedError(scope,"Unable to create chat."));});
 const collapseKey="ai-brain.sidebar-collapsed",layout=el("chatLayout"),sidebar=el("dbSidebar"),sidebarToggle=el("sidebarToggle"),mobileSearch=el("mobileChatSearch");let backdrop=el("mobileSidebarBackdrop");
 const mobileViewport=window.matchMedia?.("(max-width: 760px)")||{matches:false,addEventListener(){}};let desktopCollapsed=false;
 try{desktopCollapsed=sessionStorage.getItem(collapseKey)==="true";}catch{}
 function applyCollapsed(state){layout.classList.toggle("is-collapsed",state);sidebarToggle.setAttribute("aria-expanded",String(!state));}
 function setMobileSearch(open){layout.classList.toggle("mobile-search-open",open);if(mobileSearch){mobileSearch.hidden=!mobileViewport.matches;mobileSearch.setAttribute("aria-expanded",String(open));}if(open)el("chatSearchInput").focus();}
 function setDrawer(open,{restoreFocus=true}={}){
  if(!mobileViewport.matches)return;
  if(!backdrop){backdrop=node("button","mobile-sidebar-backdrop");backdrop.type="button";backdrop.tabIndex=-1;backdrop.setAttribute("aria-label","Close navigation");backdrop.hidden=true;layout.append(backdrop);}
  layout.classList.toggle("mobile-drawer-open",open);layout.classList.remove("is-collapsed");
  sidebar.inert=!open;sidebar.setAttribute("aria-hidden",String(!open));layout.querySelector(".chat-main").inert=open;backdrop.hidden=!open;
  sidebarToggle.setAttribute("aria-expanded",String(open));const label=open?"Close navigation":"Open navigation";sidebarToggle.setAttribute("aria-label",label);sidebarToggle.title=label;
  (el("sidebarToggleGlyph")||sidebarToggle.querySelector?.("use"))?.setAttribute("href",open?"#i-chevron-left":"#i-layout-dashboard");
  if(restoreFocus)sidebarToggle.focus();
 }
 const desktopInputPlaceholder=input?.placeholder;
 function syncViewport(){
  if(input)input.placeholder=mobileViewport.matches?"Ask a question...":desktopInputPlaceholder;
  if(mobileViewport.matches){setMobileSearch(false);setDrawer(false,{restoreFocus:false});return;}
  layout.classList.toggle("mobile-drawer-open",false);layout.classList.toggle("mobile-search-open",false);sidebar.inert=false;sidebar.removeAttribute?.("aria-hidden");const main=layout.querySelector?.(".chat-main");if(main)main.inert=false;if(backdrop)backdrop.hidden=true;if(mobileSearch){mobileSearch.hidden=true;mobileSearch.setAttribute("aria-expanded","false");}
  sidebarToggle.setAttribute("aria-label","Collapse sidebar");sidebarToggle.title="Collapse sidebar";(el("sidebarToggleGlyph")||sidebarToggle.querySelector?.("use"))?.setAttribute("href","#i-chevron-left");applyCollapsed(desktopCollapsed);
 }
 syncViewport();mobileViewport.addEventListener("change",()=>{const previous=backdrop;syncViewport();if(backdrop&&backdrop!==previous)backdrop.addEventListener("click",()=>setDrawer(false));});
 sidebarToggle.addEventListener("click",()=>{if(mobileViewport.matches){setDrawer(!layout.classList.contains("mobile-drawer-open"));return;}desktopCollapsed=!desktopCollapsed;applyCollapsed(desktopCollapsed);try{sessionStorage.setItem(collapseKey,String(desktopCollapsed));}catch{}});
 backdrop?.addEventListener("click",()=>setDrawer(false));
 mobileSearch?.addEventListener("click",()=>setMobileSearch(!layout.classList.contains("mobile-search-open")));
 document.addEventListener?.("keydown",e=>{if(e.key!=="Escape"||e.defaultPrevented||!mobileViewport.matches)return;if(document.querySelector("sl-dialog[open]")||e.composedPath().some(n=>n.tagName==="SL-SELECT"&&n.open))return;if(layout.classList.contains("mobile-drawer-open")){e.preventDefault();setDrawer(false);}else if(layout.classList.contains("mobile-search-open")){setMobileSearch(false);mobileSearch.focus();}});
 el("logoutForm").addEventListener("submit",async e=>{e.preventDefault();try{if(csrf){const response=await fetch("/auth/logout",{method:"POST",headers:{"Content-Type":"application/json","X-AI-Brain-CSRF":csrf},credentials:"same-origin",body:"{}",redirect:"error"});if(!response.ok&&response.status!==401)throw Error();}csrf=null;location.replace("/login");}catch{if(messages)append("error","Unable to sign out. Please retry.");else if(el("inviteStatus"))el("inviteStatus").textContent="Unable to sign out. Please retry."; }});
 const gear=el("appHeaderGear"),menu=el("adminMenu");
 const aboutDialog=el("aboutDialog");let aboutReturnFocus=null;
 if(aboutDialog){
  const openAbout=async event=>{event.preventDefault();if(menu){menu.classList.remove("is-open");gear.setAttribute("aria-expanded","false");}aboutReturnFocus=event.currentTarget===el("aboutNav")?gear:mobileViewport.matches?sidebarToggle:event.currentTarget;if(mobileViewport.matches)setDrawer(false,{restoreFocus:false});await customElements.whenDefined("sl-dialog");aboutDialog.show();};
  el("deployedVersion")?.querySelector?.('a[href="/about"]')?.addEventListener("click",openAbout);
  aboutDialog.addEventListener("sl-after-hide",()=>aboutReturnFocus?.focus());
 }
 const profileDialog=el("profileDialog"),profileSelect=el("profileAnswerMode");
 function updateProfileMode(){
  if(!profileSelect)return;
  const grouped=isGroup(sourceScope);profileSelect.disabled=grouped&&!groupAIAvailable;const aiOption=profileSelect.querySelector('sl-option[value="ai"]');if(aiOption){aiOption.disabled=grouped?!groupAIAvailable:!aiAvailable;aiOption.textContent=(grouped?groupAIAvailable:aiAvailable)?"AI answer":"AI answer (not available)";}
  profileSelect.value=grouped?groupMode:answerMode;syncModePicker();
  el("profileModeHint").textContent=grouped?"The selected project group has its own answer mode. AI answers, if available, arrive complete; individual-source mode is unchanged.":answerMode==="ai"?"AI answer generates a grounded response using the configured provider.":"Knowledge retrieval returns indexed excerpts and citations without generating an AI-written answer.";
 }
 async function profilePost(action,body={}){
  const response=await fetch("/auth/profile/"+action,{method:"POST",headers:{"Content-Type":"application/json","X-AI-Brain-CSRF":csrf},credentials:"same-origin",cache:"no-store",redirect:"error",body:JSON.stringify(body)});
  if(response.status===401){location.replace("/login");throw Error("Sign in required");}
  if(!response.ok)throw Error("Unable to update profile");return (await response.json()).profile;
 }
 async function providerPost(action,body={}){
  const response=await fetch("/auth/provider/"+action,{method:"POST",headers:{"Content-Type":"application/json","X-AI-Brain-CSRF":csrf},credentials:"same-origin",cache:"no-store",redirect:"error",body:JSON.stringify(body)});
  if(response.status===401){location.replace("/login");throw Error("Sign in required");}if(!response.ok)throw Error("Provider settings unavailable");return (await response.json()).provider;
 }
 function renderProvider(data){
  const provider=el("profileProviderMode"),options=data?.options||[];provider.replaceChildren();
  for(const kind of ["none",...options]){const option=node("sl-option",null,kind==="none"?"Not selected":kind==="organization-managed"?"Organization managed":"Personal credential");option.value=kind;provider.append(option);}
  provider.value=data?.mode||"none";el("profileProviderSettings").hidden=!(data?.choiceAllowed||options.includes("user-managed"));el("profileProviderChoice").hidden=!data?.choiceAllowed;
  el("profilePersonalCredential").hidden=!options.includes("user-managed");el("profilePersonalKey").value="";el("profileDisconnectKey").disabled=!data?.personalConnected;
  el("profileProviderStatus").textContent=localWorkspace?(data?.available?"Chat configured locally. Streaming depends on the configured provider. Provider not externally verified.":"Chat unavailable; configure it in Project Settings."):options.length?(data.available?"Available":data.personalConnected?"Personal credential saved; select identity":"Not available"):"AI answers unavailable";
  aiAvailable=data?.available===true;if(!aiAvailable){answerMode="retrieval";if(messages)mode(isGroup(sourceScope)?"Group retrieval":"Knowledge retrieval");}updateProfileMode();
 }
 function renderQuota(profile,data){const value=el("profileQuota"),hint=el("profileQuotaReset");if(!value||!hint)return;const quota=data?.quota,parts=[],notes=[];
  if(localWorkspace){if(Number.isSafeInteger(quota?.personalLimit))parts.push(quota.personalLimit+" owner AI requests/day");if(Number.isSafeInteger(quota?.projectDailyLimit))parts.push(quota.projectDailyLimit+" project AI requests/day");notes.push("Configured local request and token limits apply.");}
  else if(profile.permission==="admin"){parts.push("No guest invitation quota");if(Number.isSafeInteger(quota?.projectDailyLimit))parts.push(quota.projectDailyLimit+" shared project requests/day");notes.push("Shared project request and token limits apply.");}
  else{const invitation=profile.invitation,expiry=invitation?.expiresAt;if(Number.isSafeInteger(expiry)){const days=Math.max(0,Math.ceil((expiry-Date.now())/86400000));parts.push("Expires "+new Date(expiry).toLocaleString()+" ("+days+" day"+(days===1?"":"s")+" remaining)");}else parts.push("Invitation expiry unavailable");
   if(Number.isSafeInteger(invitation?.dailyLimit))parts.push(invitation.dailyLimit+" invitation AI requests/day");if(Number.isSafeInteger(quota?.personalLimit)&&quota.personalLimit!==invitation?.dailyLimit)notes.push("Current policy: "+quota.personalLimit+" per-person AI requests/day.");}
  if(Number.isSafeInteger(data?.remainingRequests))parts.push((data.tokenBudgetAvailable===false?0:data.remainingRequests)+" effective AI requests left today");else parts.push("Remaining requests unavailable");
  if(data?.tokenBudgetAvailable===false&&quota)notes.push("Shared token budget exhausted.");if(Number.isSafeInteger(quota?.resetAt))notes.push("Resets "+new Date(quota.resetAt).toLocaleString()+" (midnight UTC).");
  value.textContent=parts.join(" · ");hint.textContent=notes.join(" ");}
 async function hostedProfileAccess(){
  try{const response=await fetch("/auth/demo/sources/available",{method:"POST",headers:{"Content-Type":"application/json","X-AI-Brain-CSRF":csrf},credentials:"same-origin",cache:"no-store",redirect:"error",body:"{}"});if(!response.ok)throw Error();const values=(await response.json()).sources;if(Array.isArray(values)&&!values.length)return "No approved Chat repository access";return normalizeHostedOptions(values).map(source=>source.label).join(", ");}
  catch{return "Connected Chat repository access unavailable";}
 }
 function profileError(message){const error=el("appHeaderUserInfoError");error.textContent=message;error.hidden=!message;}
 async function openProfile(){
  if(!verifiedProfile||!profileDialog)return;
  await Promise.all([customElements.whenDefined("sl-dialog"),customElements.whenDefined("sl-input"),customElements.whenDefined("sl-select")]);
  profileError("");el("appHeaderUserInfoSave").disabled=true;
  if(!profileDialog.open)profileDialog.show();
  try{
   const [profile,providerData,catalogAccess]=await Promise.all([profilePost("get"),providerPost("status"),hostedCatalogEnabled?hostedProfileAccess():null]);renderProvider(providerData);
   el("appHeaderFirstName").value=profile.first_name;el("appHeaderLastName").value=profile.last_name;
   el("appHeaderJobTeam").value=profile.job_team_key;el("appHeaderResponseDetailLevel").value=profile.response_detail_level;
   el("profileEmail").textContent=profile.email;el("profileMembership").textContent=hostedCatalogEnabled?catalogAccess:profile.projectAccess?(profile.projectAccess.sources?.length?profile.projectAccess.sources.map(source=>source.label).join(", "):"No repository access"):"Unavailable";el("profileRole").textContent=profile.permission==="admin"?"Administrator":"Demo guest";renderQuota(profile,providerData);
   await profileSelect.updateComplete;updateProfileMode();el("appHeaderUserInfoSave").disabled=false;
  }catch{profileError("Profile unavailable. Please retry.");}
 }
 const profileButton=el("dbUser");el("profileEditButton")?.addEventListener("click",openProfile);
 if(profileButton){profileButton.addEventListener("click",openProfile);profileButton.addEventListener("keydown",e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();openProfile();}});}
 if(profileDialog){
  el("closeProfileFooter").addEventListener("click",()=>{el("profilePersonalKey").value="";profileDialog.hide();});
  profileDialog.addEventListener("sl-after-hide",()=>{el("profilePersonalKey").value="";});
  el("profileProviderApply").addEventListener("click",async()=>{try{renderProvider(await providerPost("choose",{mode:el("profileProviderMode").value}));profileError("");}catch{profileError("Provider identity update unavailable.");}});
  el("profileConnectKey").addEventListener("click",async()=>{const input=el("profilePersonalKey"),secret=input.value;input.value="";if(!secret){profileError("Enter a personal API credential.");return;}try{renderProvider(await providerPost("connect",{secret,ttlDays:Number(el("profilePersonalTtl").value)}));profileError("");}catch{profileError("Credential could not be saved.");}});
  el("profileDisconnectKey").addEventListener("click",async()=>{try{if(!await confirmDialog("Disconnect credential","Remove your saved personal credential?",{danger:true}))return;renderProvider(await providerPost("disconnect"));profileError("");}catch{profileError("Credential removal unavailable.");}});

  el("appHeaderUserInfoSave").addEventListener("click",async()=>{
   const save=el("appHeaderUserInfoSave");save.disabled=true;profileError("");
   try{
    const updated=await profilePost("save",{first_name:el("appHeaderFirstName").value,last_name:el("appHeaderLastName").value,job_team_key:el("appHeaderJobTeam").value||"",response_detail_level:el("appHeaderResponseDetailLevel").value});
    if(isGroup(sourceScope)){setGroupMode(profileSelect.value);}else{answerMode=profileSelect.value==="ai"&&aiAvailable?"ai":"retrieval";try{sessionStorage.setItem("ai-brain.answer-mode",answerMode);}catch{}}
    verifiedProfile.displayName=updated.displayName;el("userName").textContent=updated.displayName;el("userAvatarInitials").textContent=deriveInitials(updated.displayName)||"U";el("userAvatar").setAttribute("aria-label",updated.displayName);
    if(messages)mode(isGroup(sourceScope)?(groupMode==="ai"?"Group AI answer selected":"Group retrieval"):answerMode==="ai"?"AI answer selected":"Knowledge retrieval");syncModePicker();profileDialog.hide();
   }catch{profileError("Unable to save profile. Check the fields and retry.");}finally{save.disabled=false;}
  });
 }
 async function confirmDialog(label,message,{danger=false,inputLabel=null,value=""}={}){
  await Promise.all([customElements.whenDefined("sl-dialog"),customElements.whenDefined("sl-button"),customElements.whenDefined("sl-input")]);
  return new Promise(resolve=>{
   const dialog=document.createElement("sl-dialog");dialog.className="db-dialog db-form stacked";dialog.dataset.chatConfirmation="true";dialog.label=label;
   const copy=node("p","db-dialog-message",message);if(message)dialog.append(copy);
   let inputField=null;if(inputLabel){inputField=document.createElement("sl-input");inputField.label=inputLabel;inputField.value=value;inputField.maxlength=100;dialog.append(inputField);}
   const cancel=document.createElement("sl-button"),confirm=document.createElement("sl-button");cancel.slot="footer";cancel.variant="neutral";cancel.textContent="Cancel";confirm.slot="footer";confirm.variant=danger?"danger":"primary";confirm.textContent=danger?"Delete":inputLabel?"Save":"Confirm";dialog.append(cancel,confirm);document.body.append(dialog);
   let settled=false;const finish=value=>{if(settled)return;settled=true;resolve(value);dialog.hide();setTimeout(()=>{if(!dialog.open)dialog.remove();},1000);};cancel.addEventListener("click",()=>finish(null));confirm.addEventListener("click",()=>finish(inputField?inputField.value:true));dialog.addEventListener("sl-after-hide",()=>{dialog.remove();if(!settled){settled=true;resolve(null);}},{once:true});dialog.show();
  });
 }
 window.AIBrainShell={ready:bootstrap(),confirmDialog};
 let researchOptions=[],researchCurrent=null,researchGeneration=0,researchIdentity=null;
 const researchPanel=el("hostedResearchStatusPanel");
 function schedulerRows(host,raw){const s=normalizeHostedScheduler(raw);if(!s)return;const format=v=>v===null?"Not yet recorded":new Date(v).toLocaleString(),reasons={PUBLICATION_UNAVAILABLE:"Approved publication unavailable",PIN_CHANGED_REVIEW_REQUIRED:"Pin changed; review required",APPROVAL_OR_PUBLICATION_CHANGED:"Approval or publication changed",INTERRUPTED_REVIEW_REQUIRED:"Interrupted; review required",VERIFICATION_UNAVAILABLE:"Verification unavailable",HISTORY_LIMIT_REVIEW_REQUIRED:"History limit; review required"};const grid=node("dl","hosted-repo-metrics");for(const [label,value] of [["Index scheduler","Shared fixed-pin checks"],["Queue state",s.state],["Policy",s.tracking?"Fixed-pin verification; separate approved tracking below":"Fixed pin; no automatic advancement"],["Last check",format(s.lastCheckedAt)],["Last verified unchanged",format(s.lastSuccessAt)],["Next due",format(s.nextDue)],["Proof",s.proofLevel==="legacy-pinned-integrity"?"Legacy pinned integrity checks":s.proofLevel==="immutable-publication-proof"?"Immutable publication proof":"Not yet verified"],["Files checked",s.filesChecked??"Not recorded"],["Index file changes",s.filesChanged??"Not recorded"],["Vector writes",s.vectorWrites??"Not recorded"]])grid.append(node("dt",null,label),node("dd",null,value));host.append(grid);if(s.reason)host.append(node("p","chat-mode-note",reasons[s.reason]||"Review required"));if(s.tracking){const t=s.tracking,track=node("dl","hosted-repo-metrics"),trackingReasons={POLICY_CHANGED:"Approval changed; review required",INTERRUPTED_REVIEW_REQUIRED:"Interrupted; review required",TRACKING_UNAVAILABLE:"Tracking unavailable; retained previous publication",CANDIDATE_LIMIT_REVIEW_REQUIRED:"Generation/history limit; review required",CANDIDATE_REVIEW_REQUIRED:"Candidate requires review",DRAIN_BUSY:"Verified candidate waiting for active requests to finish",RUNTIME_REVIEW_REQUIRED:"Reviewed runtime changes require explicit approval; serving prior publication",VECTOR_CAP_REVIEW_REQUIRED:"Candidate exceeds the approved semantic chunk capacity; serving prior publication until operator review"};for(const [label,value] of [["GitHub tracking",t.policy==="approved-reviewed-main"?"Approved public main · reviewed runtime":"Approved public main"],["Tracking state",t.state],["Serving commit",t.activeRef],["Last observed commit",t.observedRef??"Not checked"],["Staged candidate",t.candidateRef??"None"],["Last check",format(t.lastCheckedAt)],["Next due",format(t.nextDue)],["Last outcome",t.lastOutcome??"Not recorded"],["Changed files",t.filesChanged??"Not recorded"],["Git blobs read",t.blobReads??"Not recorded"],["Git blobs reused",t.blobReused??"Not recorded"],["New BGE embeddings",t.vectorsEmbedded??"Not recorded"],["Reused BGE vectors",t.vectorsReused??"Not recorded"]])track.append(node("dt",null,label),node("dd",null,value));if(t.vectorBudget!==null)track.append(node("dt",null,"Approved vector chunk limit"),node("dd",null,t.vectorBudget));if(t.requiredVectorChunks!==null)track.append(node("dt",null,"Required candidate chunk capacity"),node("dd",null,t.requiredVectorChunks));host.append(track);if(t.reason)host.append(node("p","chat-mode-note",trackingReasons[t.reason]||"Review required"));if(t.reviewChanges.length){const d=node("details","source-pin"),title=node("summary",null,t.reviewChanges.length+" runtime paths require review"),list=node("ul","hosted-research-file-list");for(const c of t.reviewChanges)list.append(node("li",null,c.kind+" · "+c.path));d.append(title,list);host.append(d);}}}
 async function loadResearchStatus(){
  if(!researchPanel)return;const generation=++researchGeneration,chosen=researchCurrent,result=el("hostedResearchResult"),status=el("hostedResearchStatus");result.replaceChildren();
  const primary=el("hostedPrimaryResearcher");primary.hidden=!(chosen?.primary);
  if(!chosen){status.textContent="Choose an approved Researcher source.";return;}status.textContent="Reading "+chosen.label+" exact indexed snapshot…";
  try{const response=await fetch("/auth/demo/researcher/source-status",{method:"POST",headers:{"Content-Type":"application/json","X-AI-Brain-CSRF":researchIdentity.csrf},credentials:"same-origin",cache:"no-store",redirect:"error",body:JSON.stringify({slug:chosen.slug,ref:chosen.ref,weekStart:el("hostedResearchWeek").value.trim()})});if(!response.ok)throw Error();const data=await response.json();if(generation!==researchGeneration)return;if(data?.source?.slug!==chosen.slug||data.source.ref!==chosen.ref||!Array.isArray(data.files)||data.files.length!==data.index?.files)throw Error();
   result.append(node("h4","db-card-title",chosen.label));const pin=node("div","chat-mode-note");renderSourceRevision(pin,chosen,node);result.append(pin,node("p","chat-mode-note",data.researcher.reason));schedulerRows(result,data.scheduler);if(data.scheduler&&data.researcher?.manualVerificationEnabled===true&&researchIdentity.role==="admin"){const verify=node("sl-button",null,"Verify this pinned snapshot");verify.disabled=["queued","running"].includes(data.scheduler.state);verify.addEventListener("click",async()=>{if(researchCurrent!==chosen||!await confirmDialog("Verify pinned repository","Check this exact approved repository revision? No index rebuild, network fetch, pin advance or AI call."))return;verify.disabled=true;try{const r=await fetch("/auth/admin/scanner/verify",{method:"POST",headers:{"Content-Type":"application/json","X-AI-Brain-CSRF":researchIdentity.csrf},credentials:"same-origin",cache:"no-store",redirect:"error",body:JSON.stringify({slug:chosen.slug,ref:chosen.ref,approved:true})});if(!r.ok)throw Error();if(researchCurrent===chosen)await loadResearchStatus();}catch{if(researchCurrent===chosen)status.textContent="Verification could not be queued. Refresh and retry.";verify.disabled=false;}});result.append(verify);}
   const details=node("details","source-pin"),summary=node("summary",null,data.index.files+" verified indexed files"),list=node("ul","hosted-research-files");for(const p of data.files)list.append(node("li",null,p));details.append(summary,list);result.append(details);
   if(data.week?.available){const rows=node("dl","hosted-repo-metrics");for(const [state,count] of Object.entries(data.week.counts||{}))rows.append(node("dt",null,"Legacy manual scans this UTC week · "+state),node("dd",null,count));result.append(rows);}else result.append(node("p","chat-mode-note","No scanner cycle history available for this source and revision."));
   if(data.verificationWeek?.available){const rows=node("dl","hosted-repo-metrics");for(const [state,count] of Object.entries(data.verificationWeek.counts||{}))rows.append(node("dt",null,"Fixed-pin checks this UTC week · "+state.replaceAll("_"," ")),node("dd",null,count));result.append(rows);}if(data.trackingWeek?.available){const rows=node("dl","hosted-repo-metrics");for(const [state,count] of Object.entries(data.trackingWeek.counts||{}))if(["running","deferred","unchanged","published","held","interrupted"].includes(state)&&Number.isSafeInteger(count)&&count>=0)rows.append(node("dt",null,"Tracking attempts this UTC week · "+state),node("dd",null,count));result.append(rows);}status.textContent="Read-only status for "+chosen.label+"; no work started.";
  }catch{if(generation===researchGeneration){result.replaceChildren();status.textContent="Selected Researcher source unavailable. Choose an approved repository or refresh."}}
 }
 async function setResearchOptions(options,identity){
  if(!researchPanel)return;researchPanel.hidden=false;researchOptions=options;researchIdentity=identity;
  await Promise.all([customElements.whenDefined("sl-select"),customElements.whenDefined("sl-option")]);const picker=el("hostedResearchSourcePicker");picker.replaceChildren();
  for(const option of options){const item=node("sl-option",null,option.label);item.value=option.sourceId;picker.append(item);}picker.disabled=false;
  const week=el("hostedResearchWeek");if(!week.value){const date=new Date();date.setUTCHours(0,0,0,0);date.setUTCDate(date.getUTCDate()-(date.getUTCDay()+6)%7);week.value=date.toISOString().slice(0,10);}
  let saved=null;try{saved=sessionStorage.getItem("pb.hosted-research-source");}catch{}researchCurrent=saved?savedSourceSelection(options,saved):options.find(o=>o.primary)||options[0]||null;picker.value=researchCurrent?.sourceId||"";void loadResearchStatus();
 }
 if(researchPanel?.dataset&&researchPanel.dataset.initialized!=="true"){researchPanel.dataset.initialized="true";el("hostedResearchSourcePicker").addEventListener("sl-change",()=>{researchCurrent=researchOptions.find(s=>s.sourceId===el("hostedResearchSourcePicker").value)||null;if(researchCurrent)try{sessionStorage.setItem("pb.hosted-research-source",JSON.stringify({sourceId:researchCurrent.sourceId,ref:researchCurrent.ref}));}catch{}void loadResearchStatus();});el("hostedResearchRefresh").addEventListener("click",loadResearchStatus);}
 const overview=el("hostedCatalogOverview");
 if(overview?.dataset?.hostedCatalog==="true"){
  let refreshingCatalog=false;
  async function loadCatalog(identity){
   if(!identity||refreshingCatalog)return;refreshingCatalog=true;
   const content=el("hostedCatalogRows"),selected=el("hostedCatalogSelected");
   try{
    const response=await fetch("/auth/demo/sources/available",{method:"POST",headers:{"Content-Type":"application/json","X-AI-Brain-CSRF":identity.csrf},credentials:"same-origin",cache:"no-store",redirect:"error",body:"{}"});
    if(!response.ok)throw Error();const options=normalizeHostedOptions((await response.json()).sources);
    let raw=null;try{raw=sessionStorage.getItem("pb.hosted-source-selection");}catch{}
    const current=savedSourceSelection(options,raw),savedGroup=groupUI?.savedSelection(raw);selected.textContent=current?"Selected in Chat: "+current.label:raw?"Previous Chat selection is unavailable. Choose an approved repository or project group in Chat.":"No repository selected in Chat yet.";if(savedGroup){try{const r=await fetch(groupUI.route(true,"available"),{method:"POST",headers:{"Content-Type":"application/json","X-AI-Brain-CSRF":identity.csrf},credentials:"same-origin",cache:"no-store",redirect:"error",body:"{}"});if(!r.ok)throw Error();const groups=groupUI.hostedOptions(await r.json(),options),g=groups.groups.find(g=>g.groupId===savedGroup.groupId&&g.version===savedGroup.version&&g.expectedSnapshot===savedGroup.snapshotDigest);if(g)selected.textContent="Selected in Chat: "+g.label+" (project group; individual repository status below).";}catch{}}
    content.replaceChildren();for(const source of options){
     const card=node("section","demo-admin-card hosted-repo-card"),title=node("h4","db-card-title",source.label);card.append(title);
     const pin=node("div","chat-mode-note");renderSourceRevision(pin,source,node);card.append(pin);
     if(source.counts){const grid=node("dl","hosted-repo-metrics");for(const [key,name] of [["indexedFiles","Indexed files"],["graphNodes","CodeGraph nodes"],["graphEdges","CodeGraph edges"],["vectorCount","Vector chunks"]])grid.append(node("dt",null,name),node("dd",null,source.counts[key]??"Unavailable"));card.append(grid);}else card.append(node("p","chat-mode-note","Index counts unavailable."));
     schedulerRows(card,source.scheduler);card.append(node("p","chat-mode-note",source.scheduler?.tracking?"One shared Researcher dispatcher follows approved public main and verifies exact publications. Reviewed Brain runtime changes require approval. No LLM calls.":source.scheduler?"Shared fixed-pin verification scheduler; no automatic indexing or AI.":source.primary?"Researcher: detailed Fabric scanner status is shown below; availability depends on its configuration.":"Connected to Chat retrieval. Researcher: not configured for this repository; hosted scanner and cycle history are limited to AI Agent Fabric."));
     content.append(card);
    }
    await setResearchOptions(options,identity);
   }catch{content.replaceChildren();selected.textContent="Connected repository details unavailable. Detailed tables below retain their named scope.";researchOptions=[];researchCurrent=null;researchGeneration++;if(researchPanel){el("hostedResearchResult").replaceChildren();el("hostedResearchSourcePicker").disabled=true;el("hostedResearchStatus").textContent="Approved Researcher sources unavailable.";el("hostedPrimaryResearcher").hidden=true;}}finally{refreshingCatalog=false;}
  }
  window.AIBrainShell.ready.then(loadCatalog);el("adminRefresh")?.addEventListener("click",()=>window.AIBrainShell.ready.then(loadCatalog));
 }

 if(!el("chatComposerForm"))return;bindChatScrollTop(messages,el("chatScrollTop"));setupArtifact();
 const instructionsDialog=el("systemInstructionsDialog");
 if(instructionsDialog){
  const instructionsNav=el("systemInstructionsNav");
  const openFromHash=()=>{if(location.hash==="#instructions")void window.AIBrainShell.ready.then(openInstructions);};
  instructionsNav?.addEventListener("click",event=>{event.preventDefault();void window.AIBrainShell.ready.then(openInstructions);});
  window.addEventListener("hashchange",openFromHash);openFromHash();
  const field=el("systemInstructionsText"),save=el("systemInstructionsSave"),cancel=el("systemInstructionsCancel"),hint=el("systemInstructionsLimit"),err=el("systemInstructionsError");let requestVersion=0,readyInstructions=false;
  function showError(message){err.textContent=message;err.hidden=!message;}
  function refreshInstructions(){const text=field.value||"",bytes=new TextEncoder().encode(text).length;hint.textContent=bytes+" / 1200 bytes. Do not include passwords or API credentials.";save.disabled=!readyInstructions||bytes>1200||[...text].length>1000;}
  async function instructionsPost(action,body={}){if(!csrf)throw Error("Sign in required");const res=await fetch("/auth/profile/instructions/"+action,{method:"POST",headers:{"Content-Type":"application/json","X-AI-Brain-CSRF":csrf},credentials:"same-origin",cache:"no-store",redirect:"error",body:JSON.stringify(body)});if(res.status===401){location.replace("/login");throw Error("Sign in required");}if(!res.ok)throw Error("Unable to update instructions");const data=await res.json();if(typeof data.instructions!=="string")throw Error("Invalid preference");return data.instructions;}
  async function openInstructions(){if(!verifiedProfile||!csrf||instructionsDialog.open)return;window.ProjectNavigation?.close();await Promise.all([customElements.whenDefined("sl-dialog"),customElements.whenDefined("sl-textarea")]);const version=++requestVersion;readyInstructions=false;field.value="";showError("");refreshInstructions();instructionsDialog.show();try{const text=await instructionsPost("get");if(version!==requestVersion||!instructionsDialog.open)return;field.value=text;readyInstructions=true;refreshInstructions();field.focus();}catch{if(version===requestVersion)showError("Unable to load system instructions. Please retry.");}}
  field.addEventListener("sl-input",refreshInstructions);cancel.addEventListener("click",()=>instructionsDialog.hide());
  instructionsDialog.addEventListener("sl-after-hide",()=>{if(location.hash==="#instructions")history.replaceState(null,"",location.pathname);gear?.focus();requestVersion++;readyInstructions=false;field.value="";refreshInstructions();showError("");});
  save.addEventListener("click",async()=>{if(save.disabled||!readyInstructions)return;const version=requestVersion,text=field.value||"";readyInstructions=false;refreshInstructions();showError("");try{await instructionsPost("save",{instructions:text});if(version===requestVersion)instructionsDialog.hide();}catch{if(version===requestVersion){readyInstructions=true;refreshInstructions();showError("Unable to save instructions. Check length and remove credentials, then retry.");}}});
 }
 function invalidateHistory(){loadedHistory=null;historyVersion++;}
 function rememberHistory(value,scope,version=historyVersion){if(version===historyVersion&&localWorkspace&&scopeCurrent(scope)&&value?.chat?.id===activeChatId&&Array.isArray(value.turns))loadedHistory={value,scope,generation,version:historyVersion};}
 async function historyPost(path,body={},scope=sourceScope){
  if(!csrf)throw Error("Sign in required");
  if(selectedMode&&!scopeCurrent(scope))throw staleSource();
  const mutating=!["get","list"].includes(path);if(mutating)invalidateHistory();
  const response=await fetch(isGroup(scope)?groupUI.route(scope.hostedGroup,"chats/"+path):selectedMode&&!hostedSelected?"/local/sources/chats/"+path:"/auth/chats/"+path,{method:"POST",headers:{"Content-Type":"application/json","X-AI-Brain-CSRF":csrf,...(hostedSelected&&!isGroup(scope)?hostedScopeHeaders(scope):{})},credentials:"same-origin",cache:"no-store",redirect:"error",body:JSON.stringify(isGroup(scope)?{...body,...groupUI.binding(scope)}:selectedMode&&!hostedSelected?{...body,sourceId:scope.sourceId,ref:scope.ref}:body)});
  if(!scopeCurrent(scope))throw staleSource();
  if(response.status===401){invalidateHistory();csrf=null;location.replace("/login");throw Error("Sign in required");}
  if(!response.ok){invalidateHistory();if(hostedSelected&&response.status===503&&response.headers.get("Retry-After")==="2")throw Object.assign(Error("Source publication switching"),{publicationBusy:true});if(isGroup(scope)&&[403,409,503].includes(response.status)||hostedSelected&&response.status===403){historyReady=false;button.disabled=true;if(hostedSelected&&sourceNote)sourceNote.textContent="Selected source access or revision changed. Refresh and choose an approved source explicitly. Previous source chats remain in Archive when available.";}throw Error("Chat unavailable");}const value=await response.json();
  if(!scopeCurrent(scope))throw staleSource();
  if(isGroup(scope)){if(!groupUI.validHistory(value,scope,path,body.id))throw Error("Group history mismatch");}
  else if(hostedSelected){
   const validChat=c=>c&&sourceUuid.test(c.id||"");
   if(value.chat&&!validChat(value.chat)||value.chats&&(!Array.isArray(value.chats)||value.chats.some(c=>!validChat(c)))||value.turns&&(!Array.isArray(value.turns)||value.turns.some(t=>!validHostedResult(t.result,scope,{historical:true}))))throw Error("Source history mismatch");
  }else if(selectedMode){
   const validChat=c=>c?.sourceId===scope.sourceId&&c.sourceSlug===scope.slug&&sourceUuid.test(c.id||"");
   if(!sameSource(value.source,scope)||value.chat&&!validChat(value.chat)||value.chats&&(!Array.isArray(value.chats)||value.chats.some(c=>!validChat(c))))throw Error("Source history mismatch");
   if(value.turns&&(!Array.isArray(value.turns)||value.turns.some(t=>!Array.isArray(t.result?.citations)||t.result.citations.some(c=>!displayCitation(c)||!c.path.startsWith(scope.slug+"/")||t.sourceRef!==c.ref))))throw Error("Source turn mismatch");
  }
  if(mutating)invalidateHistory();return value;
 }
 function icon(id){const svg=document.createElementNS("http://www.w3.org/2000/svg","svg"),use=document.createElementNS("http://www.w3.org/2000/svg","use");svg.setAttribute("class","db-ico chat-list-icon");svg.setAttribute("aria-hidden","true");use.setAttribute("href","#"+id);svg.append(use);return svg;}
 function renderChatList(){
  const scope=sourceScope,host=el("chatList");host.replaceChildren();
  if(!chats.length){host.append(node("div","preview-nav-note","No chats yet"));return;}
  for(const chat of chats){
   const item=node("div","chat-list-item"+(chat.id===activeChatId?" active":""));item.tabIndex=0;item.setAttribute("role","button");item.setAttribute("aria-pressed",String(chat.id===activeChatId));item.title=chat.title;item.dataset.chatId=chat.id;
   const kind=node("span","chat-list-kind");kind.append(icon(chat.pinned?"i-pin":"i-message-circle"));const title=node("span","chat-title",chat.title),actions=node("div","chat-list-actions");
   function action(glyph,label,handler){const b=node("button",null);b.type="button";b.title=label;b.setAttribute("aria-label",label);b.append(icon(glyph));b.addEventListener("click",e=>{e.stopPropagation();handler();});actions.append(b);}
   action("i-pin",chat.pinned?"Unpin chat":"Pin chat",async()=>{try{await historyPost("pin",{id:chat.id,pinned:!chat.pinned},scope);await refreshChats(scope);}catch{showScopedError(scope,"Unable to pin chat.");}});
   action("i-pencil","Rename chat",()=>openRename(chat,scope));action("i-trash-2","Delete chat",()=>openDelete(chat,scope));
   item.append(kind,title,actions);item.addEventListener("click",()=>{if(mobileViewport.matches)setDrawer(false);selectChat(chat.id,scope).catch(()=>showScopedError(scope,"Unable to open chat."));});item.addEventListener("keydown",e=>{if(e.target===item&&(e.key==="Enter"||e.key===" ")){e.preventDefault();if(mobileViewport.matches)setDrawer(false);selectChat(chat.id,scope).catch(()=>showScopedError(scope,"Unable to open chat."));}});host.append(item);
  }
 }
 async function refreshChats(scope=sourceScope){const result=await historyPost("list",{},scope);if(!scopeCurrent(scope))throw staleSource();if(isGroup(scope))updateGroupCapability(result,false);chats=Array.isArray(result.chats)?result.chats:[];renderChatList();}
 function clearConversation(){invalidateHistory();clearDiagram();clearSelection();searchInput.value="";clearSearch();messages.replaceChildren();const welcome=node("div","welcome-message");welcome.append(node("h2",null,"Welcome to Project Brain"),node("p",null,sourceScope?"Ask about "+(isGroup(sourceScope)?sourceScope.label+" (project group, retrieval only)":sourceLabel(sourceScope))+".":"Ask me anything about Project knowledge & code."),node("p","hint","Open Help from the top-right menu to find example questions and learn how Project Brain works."));messages.append(welcome);el("chatHeaderTitle").textContent="Chat";mode(isGroup(sourceScope)?(groupMode==="ai"?"Group AI answer selected":"Group retrieval"):"Ready");}
 let selectionGeneration=0;
 async function selectChat(id,scope=sourceScope){
  if(!scopeCurrent(scope))throw staleSource();invalidateHistory();generation++;controller?.abort();const selection=++selectionGeneration,readVersion=historyVersion;selectionBusy=true;button.disabled=true;
  let result;try{result=await historyPost("get",{id},scope);}catch(e){if(scopeCurrent(scope)&&selection===selectionGeneration){selectionBusy=false;button.disabled=!historyReady||busy;}throw e;}if(!scopeCurrent(scope)||selection!==selectionGeneration)return;
  activeChatId=result.chat.id;clearDiagram();clearSelection();searchInput.value="";clearSearch();messages.replaceChildren();if(!result.turns.length)clearConversation();
  for(const turn of result.turns){append("user",turn.question);render(turn.result,result.chat.id,turn.requestId,turn.sourceRef);}
  el("chatHeaderTitle").textContent=result.chat.title;rememberHistory(result,scope,readVersion);renderChatList();messages.scrollTop=messages.scrollHeight;selectionBusy=false;if(historyReady&&!busy)button.disabled=false;
 }
 async function createNewChat(){
  if(!csrf||!historyReady)return;const scope=sourceScope;const result=await historyPost("create",{},scope);await refreshChats(scope);if(scopeCurrent(scope))await selectChat(result.chat.id,scope);input.focus();
 }
 let renameTarget=null,deleteTarget=null;
 async function openRename(chat,scope){await Promise.all([customElements.whenDefined("sl-dialog"),customElements.whenDefined("sl-input")]);if(!scopeCurrent(scope))return;renameTarget={id:chat.id,scope};el("renameChatInput").value=chat.title;el("renameChatDialog").show();}
 async function openDelete(chat,scope){await customElements.whenDefined("sl-dialog");if(!scopeCurrent(scope))return;deleteTarget={id:chat.id,scope};el("deleteChatMessage").textContent='Delete "'+chat.title+'"? This removes only your selected conversation.';el("deleteChatDialog").show();}
 el("renameChatCancel").addEventListener("click",()=>el("renameChatDialog").hide());
 el("deleteChatCancel").addEventListener("click",()=>el("deleteChatDialog").hide());
 el("renameChatConfirm").addEventListener("click",async e=>{e.preventDefault();if(!renameTarget)return;const target=renameTarget;if(!scopeCurrent(target.scope))return;try{await historyPost("rename",{id:target.id,title:el("renameChatInput").value},target.scope);if(!scopeCurrent(target.scope))return;el("renameChatDialog").hide();await refreshChats(target.scope);const current=chats.find(c=>c.id===activeChatId);if(current)el("chatHeaderTitle").textContent=current.title;}catch{showScopedError(target.scope,"Unable to rename chat.");}});
 el("deleteChatConfirm").addEventListener("click",async()=>{if(!deleteTarget)return;const target=deleteTarget;if(!scopeCurrent(target.scope))return;try{await historyPost("delete",{id:target.id},target.scope);if(!scopeCurrent(target.scope))return;el("deleteChatDialog").hide();if(target.id===activeChatId){generation++;controller?.abort();activeChatId=null;clearConversation();}await refreshChats(target.scope);}catch{showScopedError(target.scope,"Unable to delete chat.");}});
 const sourcePicker=el("localSourcePicker"),sourceNote=el("localSourceRef"),sourceWrap=el("localSourcePickerWrap"),collapsedSource=el("collapsedSourceButton"),sourceKey=hostedSelected?"pb.hosted-source-selection":"pb.local-source-selection";
 function resetScope(option){
  invalidateHistory();generation++;selectionGeneration++;viewerGeneration++;controller?.abort();
  sourceScope=Object.freeze({...option});groupMode="retrieval";groupAIAvailable=false;const scope=sourceScope;
  historyReady=false;selectionBusy=false;button.disabled=true;activeChatId=null;chats=[];renameTarget=deleteTarget=null;latestRequest=null;previousRecovery?.();previousRecovery=null;
  for(const id of ["renameChatDialog","deleteChatDialog","sourceViewer"]){const dialog=el(id);if(dialog?.open)dialog.hide();}
  for(const dialog of document.querySelectorAll("sl-dialog[data-chat-confirmation]"))if(dialog.open)dialog.hide();
  if(el("sourceViewerText"))el("sourceViewerText").textContent="";
  input.value="";renderChatList();clearConversation();updateProfileMode();updateGroupActions();return scope;
 }
 async function switchSource(option,{persist=true}={}){
  if(!selectedMode||!option||!sourceOptions.includes(option)||!isGroup(sourceScope)&&sameSource(sourceScope,option))return;
  const scope=resetScope(option);sourcePicker.value=option.sourceId;renderSourceRevision(sourceNote,option,node);
  if(persist)try{sessionStorage.setItem(sourceKey,JSON.stringify({sourceId:option.sourceId,ref:option.ref}));}catch{}
  try{await refreshChats(scope);if(!scopeCurrent(scope))return;if(chats.length)await selectChat(chats[0].id,scope);if(scopeCurrent(scope)){historyReady=true;button.disabled=busy||selectionBusy;}}
  catch{if(scopeCurrent(scope)){historyReady=false;button.disabled=true;renderSourceRevision(sourceNote,option,node,"This source history is unavailable. Select another approved source explicitly or reload.");append("error","Conversation history unavailable for the selected source.");}}
 }
 async function switchGroup(option,{expectedSnapshot=null}={}){
  if(!groupEnabled||!option?.available||!groups.includes(option))return;const pending=resetScope(option);let opened=pending;sourcePicker.value="group:"+option.groupId;sourceNote.textContent="Opening approved project group…";
  try{const response=await fetch(groupUI.route(option.hostedGroup,"chats/open"),{method:"POST",headers:{"Content-Type":"application/json","X-AI-Brain-CSRF":csrf},credentials:"same-origin",cache:"no-store",redirect:"error",body:JSON.stringify({groupId:option.groupId,version:option.version})});if(!response.ok)throw Error();const value=await response.json();if(!scopeCurrent(pending))return;const scope=groupUI.openScope(value,option);if(expectedSnapshot&&scope.snapshotDigest!==expectedSnapshot)throw Error("Changed snapshot");sourceScope=scope;opened=scope;updateGroupCapability(value,true);chats=value.chats;renderChatList();const d=node("details","source-pin");d.append(node("summary",null,"Project group · "+scope.scope.sources.length+" repositories"));for(const member of scope.scope.sources){const row=node("div","source-pin-note");row.append(node("strong",null,member.slug+" · "+member.sourceRole),node("code","source-pin-full",member.ref));d.append(row);}sourceNote.replaceChildren(d);try{sessionStorage.setItem(sourceKey,JSON.stringify({kind:"group",groupId:option.groupId,version:option.version,snapshotDigest:scope.snapshotDigest}));}catch{}if(chats.length)await selectChat(chats[0].id,scope);if(scopeCurrent(scope)){historyReady=true;button.disabled=busy||selectionBusy;}}catch{if(sourceScope===opened){historyReady=false;button.disabled=true;sourcePicker.value="";sourceNote.textContent="Project group unavailable or changed. Select an approved group again explicitly.";append("error","Could not open this project group snapshot.");}}
 }
 async function initializeSources(){
  sourceWrap.hidden=false;collapsedSource.hidden=false;sourcePicker.disabled=true;sourceNote.textContent="Loading approved sources…";
  const response=await fetch(hostedSelected?"/auth/demo/sources/available":"/local/sources/chats/available",{method:"POST",headers:{"Content-Type":"application/json","X-AI-Brain-CSRF":csrf},credentials:"same-origin",cache:"no-store",redirect:"error",body:"{}"});
  if(!response.ok)throw Error("Source list unavailable");sourceOptions=(hostedSelected?normalizeHostedOptions:normalizeSourceOptions)((await response.json()).sources);
  if(groupUI){try{const response=await fetch(groupUI.route(hostedSelected,hostedSelected?"available":"list"),{method:"POST",headers:{"Content-Type":"application/json","X-AI-Brain-CSRF":csrf},credentials:"same-origin",cache:"no-store",redirect:"error",body:"{}"});if(response.ok){const payload=await response.json(),result=hostedSelected?groupUI.hostedOptions(payload,sourceOptions):groupUI.groupOptions(payload,sourceOptions);groupEnabled=result.enabled;groupHistoryEnabled=hostedSelected?result.historyEnabled:result.enabled;groups=result.groups;}}catch{groups=[];groupEnabled=false;groupHistoryEnabled=false;}}
  await customElements.whenDefined("sl-select");await customElements.whenDefined("sl-option");
  sourcePicker.replaceChildren();for(const s of sourceOptions){const option=node("sl-option",null,hostedSelected?s.label:sourceLabel(s));option.value=s.sourceId;sourcePicker.append(option);}for(const g of groups){if(g.state!=="active")continue;const option=node("sl-option",null,"Project · "+g.label+" ("+g.sourceIds.length+" repositories)");option.value="group:"+g.groupId;option.disabled=!g.available;sourcePicker.append(option);}updateGroupActions();if(sourcePicker.updateComplete)await sourcePicker.updateComplete;sourcePicker.disabled=false;
  let saved=null,hadSaved=false;try{const raw=sessionStorage.getItem(sourceKey);hadSaved=raw!==null;if(hadSaved)saved=JSON.parse(raw);}catch{hadSaved=true;}
  if(saved?.kind==="group"){const g=groups.find(g=>g.groupId===saved.groupId&&g.available);if(g&&groupUI.savedSelection(JSON.stringify(saved)))await switchGroup(g,{expectedSnapshot:saved.snapshotDigest});else{sourcePicker.value="";sourceNote.textContent="Previous project group unavailable. Choose an approved source or project explicitly.";button.disabled=true;}return;}
  const chosen=hadSaved?sourceOptions.find(s=>s.sourceId===saved?.sourceId&&s.ref===saved?.ref):sourceOptions.find(s=>s.primary);
  if(!chosen){sourcePicker.value="";sourceNote.textContent="Previous source or revision unavailable. Choose an approved source explicitly. Prior source chats are available in Archive when authorized.";clearConversation();button.disabled=true;return;}
  await switchSource(chosen);
 }
 if(sourcePicker)sourcePicker.addEventListener("sl-change",()=>{const g=groups.find(g=>"group:"+g.groupId===sourcePicker.value);if(g?.available){if(mobileViewport.matches)setDrawer(false);void switchGroup(g);return;}const chosen=sourceOptions.find(s=>s.sourceId===sourcePicker.value);if(chosen){if(mobileViewport.matches)setDrawer(false);void switchSource(chosen);}});
 if(collapsedSource)collapsedSource.addEventListener("click",()=>{if(el("chatLayout").classList.contains("is-collapsed"))el("sidebarToggle").click();sourcePicker.focus();});
 window.AIBrainShell.ready.then(async identity=>{
  if(!identity)return;
  selectedMode=hostedSelected||localWorkspace&&identity.email===null;
  if(selectedMode){try{if(!sourcePicker||!sourceWrap||!sourceNote||!collapsedSource)throw Error("Source selector unavailable");await initializeSources();}catch{historyReady=false;button.disabled=true;if(sourceNote)sourceNote.textContent="Approved sources unavailable. Reload to retry; no source was selected.";append("error","Approved source list unavailable.");}return;}
  try{await refreshChats();if(chats.length)await selectChat(chats[0].id);historyReady=true;button.disabled=false;}catch{historyReady=false;button.disabled=true;append("error","Conversation history unavailable.");}
 });
 const viewer=el("sourceViewer");let viewerGeneration=0;
 async function openSource(citation,scope=sourceScope){
  if(!csrf||!viewer||!scopeCurrent(scope)||!displayCitation(citation))return;
  await customElements.whenDefined("sl-dialog");if(!scopeCurrent(scope))return;
  const current=++viewerGeneration,meta=el("sourceViewerMeta"),text=el("sourceViewerText");viewer.label=citation.path;meta.textContent="Loading indexed snapshot…";text.textContent="";if(!viewer.open)viewer.show();
  if(isGroup(scope)?!groupUI.citation(citation,scope):scope&&(!citation.path.startsWith(scope.slug+"/")||citation.ref!==scope.ref)){meta.textContent="This citation belongs to an older or different approved revision. Its indexed snapshot is unavailable here.";return;}
  try{
   const grouped=isGroup(scope),candidate=Boolean(scope&&!scope.primary&&!hostedSelected&&!grouped),response=await fetch(grouped?groupUI.route(scope.hostedGroup,"page"):candidate?"/local/sources/page":"/source/read",{method:"POST",headers:{"Content-Type":"application/json","X-AI-Brain-CSRF":csrf,...(hostedSelected&&!isGroup(scope)?hostedScopeHeaders(scope):{})},credentials:"same-origin",cache:"no-store",redirect:"error",body:JSON.stringify(grouped?{...groupUI.binding(scope),sourceId:citation.sourceId,ref:citation.ref,path:citation.path}:candidate?{sourceId:scope.sourceId,ref:scope.ref,path:citation.path}:{path:citation.path,ref:citation.ref})});
   const value=await response.json();if(current!==viewerGeneration||!scopeCurrent(scope))return;
   const result=grouped||candidate?value.result:value;if(!response.ok||grouped&&!groupUI.validPage(value,citation,scope)||candidate&&!sameSource(value.source,scope)||result?.path!==citation.path||result.ref!==citation.ref)throw Error("Unavailable");
   meta.textContent="Indexed snapshot | Revision "+result.ref+" | Snapshot lines "+result.snapshotLineStart+"–"+result.snapshotLineEnd+(result.truncated?" | Truncated to viewer limit":" | Stored snapshot")+(Number.isSafeInteger(citation.codeLine)&&citation.codeLine>=1&&citation.codeLine<=8*1024*1024?" | Graph code line "+citation.codeLine+" (source body)":"");text.textContent=String(result.text||"");
  }catch{if(current===viewerGeneration&&scopeCurrent(scope))meta.textContent="Indexed source unavailable or revision changed.";}
 }
 if(viewer){const close=()=>{viewerGeneration++;if(viewer.open)viewer.hide();};viewer.addEventListener("sl-after-hide",()=>{viewerGeneration++;});el("closeSourceViewerFooter").addEventListener("click",close);}
 const hints=el("quickHintsMenu"),hintButton=el("btnQuickHints");
 const closeHints=node("button","db-btn quick-hints-close","×");closeHints.type="button";closeHints.setAttribute("aria-label","Close quick hints");hints.prepend(closeHints);closeHints.addEventListener("click",()=>{showHints(false);hintButton.focus();});
 document.addEventListener("keydown",e=>{if(e.key==="Escape"&&hints.classList.contains("open")){showHints(false);hintButton.focus();}});
 function showHints(open){hints.classList.toggle("open",open);hintButton.setAttribute("aria-expanded",String(open));}
 hintButton.addEventListener("click",()=>showHints(!hints.classList.contains("open")));
 for(const item of hints.querySelectorAll(".quick-hint-item"))item.addEventListener("click",()=>{input.value=item.textContent.trim();showHints(false);input.focus();});
 document.addEventListener("click",event=>{if(!hints.contains(event.target)&&!hintButton.contains(event.target))showHints(false);});
 async function showHelp(){const dialog=el("helpDialog");if(dialog){await customElements.whenDefined("sl-dialog");if(!dialog.open)dialog.show();}}
 const helpDialog=el("helpDialog");let helpPromptSelected=false;const closeHelp=()=>{if(helpDialog.open)helpDialog.hide();};el("closeHelpFooter").addEventListener("click",closeHelp);for(const item of helpDialog.querySelectorAll(".help-question"))item.addEventListener("click",()=>{input.value=item.textContent.trim();helpPromptSelected=true;closeHelp();});helpDialog.addEventListener("sl-after-hide",()=>{if(location.hash==="#help")history.replaceState(null,"",location.pathname);if(helpPromptSelected){helpPromptSelected=false;input.focus();}else el("appHeaderGear")?.focus();});
 if(location.hash==="#help")showHelp();
 window.addEventListener("hashchange",()=>{if(location.hash==="#help")showHelp();});
 const helpNav=el("helpNav");if(helpNav)helpNav.addEventListener("click",event=>{event.preventDefault();if(menu){menu.classList.remove("is-open");gear.setAttribute("aria-expanded","false");}showHelp();});
 const searchInput=el("chatSearchInput"),searchCounter=el("chatSearchCounter"),searchPrev=el("searchPrev"),searchNext=el("searchNext");let searchMarks=[],searchAt=-1;
 function clearSearch(){for(const mark of messages.querySelectorAll("mark.search-mark")){const parent=mark.parentNode;mark.replaceWith(document.createTextNode(mark.textContent));parent.normalize();}searchMarks=[];searchAt=-1;searchCounter.textContent="";searchPrev.disabled=searchNext.disabled=true;}
 function searchNav(delta){if(!searchMarks.length)return;searchMarks[searchAt]?.classList.remove("search-current");searchAt=(searchAt+delta+searchMarks.length)%searchMarks.length;const current=searchMarks[searchAt];current.classList.add("search-current");current.scrollIntoView({block:"center"});searchCounter.textContent=(searchAt+1)+"/"+searchMarks.length;}
 function searchChat(){clearSearch();const q=searchInput.value.trim();if(!q||q.length>100)return;const regex=new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g,"\\$&"),"gi");const walker=document.createTreeWalker(messages,NodeFilter.SHOW_TEXT),texts=[];while(walker.nextNode()){const t=walker.currentNode;if(t.parentElement?.closest(".message-bubble")&&!t.parentElement.closest("button,.msg-actions-wrap,.source-disclosure,.message-mermaid,details,.preview-meta"))texts.push(t);}for(const text of texts){const value=text.nodeValue||"";regex.lastIndex=0;let cursor=0,match,frag=document.createDocumentFragment();while((match=regex.exec(value))&&searchMarks.length<500){frag.append(document.createTextNode(value.slice(cursor,match.index)));const mark=node("mark","search-mark",match[0]);frag.append(mark);searchMarks.push(mark);cursor=match.index+match[0].length;}if(cursor){frag.append(document.createTextNode(value.slice(cursor)));text.replaceWith(frag);}}if(searchMarks.length){searchPrev.disabled=searchNext.disabled=false;searchNav(1);}else searchCounter.textContent="0";}
 searchInput.disabled=false;searchInput.maxLength=100;searchInput.addEventListener("input",searchChat);searchInput.addEventListener("keydown",e=>{if(e.key==="Enter"){e.preventDefault();searchNav(e.shiftKey?-1:1);}else if(e.key==="Escape"){searchInput.value="";clearSearch();}});searchPrev.addEventListener("click",()=>searchNav(-1));searchNext.addEventListener("click",()=>searchNav(1));
 function clearSelection(){multiSelect=false;selectedTurns.clear();deleteBar?.remove();deleteBar=null;for(const check of messages.querySelectorAll(".turn-select-check")){check.checked=false;check.hidden=true;}}
 function updateSelection(){if(!multiSelect)return;if(!deleteBar){deleteBar=node("div","delete-bar");const count=node("span","delete-bar-count"),remove=node("button","delete-bar-btn delete-bar-confirm","Delete"),cancel=node("button","delete-bar-btn delete-bar-cancel","Cancel");remove.type=cancel.type="button";remove.addEventListener("click",async()=>{const id=activeChatId,ids=[...selectedTurns],scope=sourceScope;if(!id||!ids.length||busy||selectionBusy)return;if(!await confirmDialog("Delete selected question/answer pairs","Remove "+ids.length+" selected conversation turns from this chat?",{danger:true}))return;if(!scopeCurrent(scope)||activeChatId!==id||busy||selectionBusy)return;try{await historyPost("delete-turns",{id,requestIds:ids},scope);if(scopeCurrent(scope)){clearSelection();await selectChat(id,scope);}}catch{showScopedError(scope,"Unable to delete selected conversation turns.");}});cancel.addEventListener("click",clearSelection);deleteBar.append(count,remove,cancel);el("chatComposerForm").parentElement.append(deleteBar);}
 deleteBar.querySelector(".delete-bar-count").textContent=selectedTurns.size+" selected (max 40)";deleteBar.querySelector(".delete-bar-confirm").disabled=selectedTurns.size===0;}
 async function openFabricArchive(brain=false){
  if((brain?document.body?.dataset?.hostedBrainArchive:document.body?.dataset?.hostedFabricArchive)!=="true"||!csrf)return;
  const dialog=el("fabricArchiveDialog"),rows=el("fabricArchiveRows"),status=el("fabricArchiveStatus");await customElements.whenDefined("sl-dialog");if(dialog.open)return;dialog.label=brain?"Archived Project Brain chats":"Archived AI Agent Fabric chats";dialog.show();let sequence=0;
  const post=async(action,body)=>{const r=await fetch("/auth/demo/"+(brain?"brain":"fabric")+"-history/archive/"+action,{method:"POST",credentials:"same-origin",cache:"no-store",redirect:"error",headers:{"Content-Type":"application/json","X-AI-Brain-CSRF":csrf},body:JSON.stringify(body)});if(!r.ok)throw Error();return r.json();};
  const button=(label,run)=>{const b=node("sl-button",null,label);b.addEventListener("click",()=>void run());return b;};
  const provenance=(ref,kind)=>ref?(kind==="selected"?"Selected revision ":"Recorded revision ")+ref:kind==="mixed"?"Mixed or invalid revision evidence":"Revision not established";
  const alive=id=>dialog.open&&sequence===id;
  const pageNav=(offset,total,size,run)=>{if(offset>0)rows.append(button("Previous",()=>run(offset-size)));if(offset+size<total)rows.append(button("Next",()=>run(offset+size)));};
  async function list(offset=0){const id=++sequence;rows.replaceChildren();status.textContent="Loading archived conversations…";try{const v=await post("list",{offset});if(!alive(id))return;if(!Array.isArray(v.chats)||!Number.isSafeInteger(v.total)||v.offset!==offset)throw Error();status.textContent=(v.total?v.total+" archived conversations. Read-only.":brain?"No archived Project Brain chats.":"No archived AI Agent Fabric chats.")+(Array.isArray(v.unavailableRefs)&&v.unavailableRefs.length?" "+v.unavailableRefs.length+" retained revision histories unavailable.":"");for(const saved of v.chats){const box=node("div","preview-citation");box.append(node("strong",null,saved.title),node("p","preview-meta",provenance(saved.ref,saved.provenance)+" · "+new Date(saved.updatedAt).toLocaleString()),button("Read conversation",()=>read(saved.id,0,offset,saved.ref)));rows.append(box);}pageNav(offset,v.total,100,list);}catch{if(alive(id))status.textContent="Archived conversation list unavailable.";}}
  async function read(chatId,offset,listOffset,recordedRef){const id=++sequence;rows.replaceChildren();status.textContent="Loading archived conversation…";try{const v=await post("read",{id:chatId,offset,...(brain?{ref:recordedRef}:{})});if(!alive(id))return;if(v.chat?.id!==chatId||v.scope?.readOnly!==true||!Array.isArray(v.turns)||v.offset!==offset||!Number.isSafeInteger(v.total))throw Error();status.textContent=v.chat.title+" · "+provenance(v.scope.ref,v.scope.provenance)+" · Read-only; not used as new Chat context.";rows.append(button("Back to archived chats",()=>list(listOffset)));
   for(const turn of v.turns){const box=node("div","preview-citation"),r=turn.result;box.append(node("strong",null,turn.question));if(r?.answer)box.append(node("p",null,r.answer));else if(r?.status==="unavailable-legacy-result")box.append(node("p","preview-meta","Saved result is unavailable; original record is retained."));for(const c of Array.isArray(r?.citations)?r.citations:[]){box.append(node("p","preview-meta",c.path+" · "+c.ref));if(c.excerpt)box.append(node("p",null,c.excerpt));if(c.ref===v.scope.currentCitationRef||v.scope.historicalCitationRefs?.includes(c.ref)){const result=node("pre","source-viewer-text");result.hidden=true;box.append(button("View exact available citation",async()=>{try{const p=await post("page",{id:chatId,path:c.path,ref:c.ref});if(!alive(id))return;if(p.path!==c.path||p.ref!==c.ref)throw Error();result.textContent=p.text;result.hidden=false;}catch{if(alive(id)){result.textContent="Exact cited file is unavailable.";result.hidden=false;}}}),result);}else box.append(node("p","preview-meta","Exact snapshot not available for source viewing."));}rows.append(box);}pageNav(offset,v.total,20,next=>read(chatId,next,listOffset,recordedRef));
  }catch{if(alive(id))status.textContent="Archived conversation unavailable.";}}
  dialog.addEventListener("sl-after-hide",()=>{sequence++;rows.replaceChildren();},{once:true});await list();
 }
 if(el("chatActionsMenu")&&(document.body?.dataset?.hostedFabricArchive==="true"||document.body?.dataset?.hostedBrainArchive==="true")){for(const brain of [false,true]){if((brain?document.body.dataset.hostedBrainArchive:document.body.dataset.hostedFabricArchive)!=="true")continue;const label=brain?"Archived Project Brain chats":"Archived AI Agent Fabric chats",li=node("li"),b=actionButton("i-file-text",label,()=>void openFabricArchive(brain),"");b.id=brain?"brainArchiveButton":"fabricArchiveButton";b.append(node("span",null,label));li.append(b);el("chatActionsMenu").append(li);}el("closeFabricArchiveFooter")?.addEventListener("click",()=>el("fabricArchiveDialog").hide());}
 async function openGroupArchive(){
  if(!groupHistoryEnabled||!csrf)return;const dialog=el("groupArchiveDialog"),rows=el("groupArchiveRows"),status=el("groupArchiveStatus");await customElements.whenDefined("sl-dialog");dialog.show();rows.replaceChildren();status.textContent="Loading saved group snapshots…";
  const post=async(action,body={})=>{const r=await fetch(groupUI.route(hostedSelected,"chats/archive/"+action),{method:"POST",credentials:"same-origin",cache:"no-store",redirect:"error",headers:{"Content-Type":"application/json","X-AI-Brain-CSRF":csrf},body:JSON.stringify(body)});if(!r.ok)throw Error();return r.json();};
  try{const saved=groupUI.archivedRows(await post("list"),hostedSelected);if(!dialog.open)return;status.textContent=saved.length?saved.length+" stored chats. Only metadata is shown; inaccessible snapshots cannot be read.":"No stored group chats.";for(const row of saved){const box=node("div","preview-citation"),label=groups.find(g=>g.groupId===row.groupId)?.label||(hostedSelected?groupUI.HOSTED_LABEL:row.groupId);box.append(node("strong",null,label),node("p","preview-meta",row.sourceCount+" repositories · snapshot "+row.snapshotDigest.slice(0,12)+" · "+new Date(row.updatedAt).toLocaleString()));const b=node("sl-button",null,"Delete stored chat");b.variant="danger";b.addEventListener("click",async()=>{if(!await confirmDialog("Delete stored group chat","Permanently delete this stored chat and all its turns? This cannot be undone.",{danger:true}))return;b.disabled=true;try{if((await post("delete",{id:row.id})).deleted!==true)throw Error();if(isGroup(sourceScope)&&sourceScope.snapshotDigest===row.snapshotDigest){if(activeChatId===row.id){generation++;controller?.abort();activeChatId=null;clearConversation();}await refreshChats(sourceScope);}box.remove();status.textContent="Stored chat deleted.";}catch{status.textContent="Unable to delete stored chat. Reopen the archive to refresh.";b.disabled=false;}});box.append(b);rows.append(box);}}catch{status.textContent="Stored group history unavailable."; }
 }
 if((localWorkspace||hostedSelected)&&el("chatActionsMenu")){const li=node("li"),b=actionButton("i-file-text","Stored group chats",()=>void openGroupArchive(),"");b.id="groupArchiveButton";b.hidden=true;b.append(node("span",null,"Stored group chats"));li.append(b);el("chatActionsMenu").append(li);el("closeGroupArchiveFooter")?.addEventListener("click",()=>el("groupArchiveDialog").hide());}
 function setGroupMode(value){if(!isGroup(sourceScope)||!sourceScope.snapshotDigest)return;groupMode=value==="ai"&&groupAIAvailable?"ai":"retrieval";try{sessionStorage.setItem("pb.group-answer-mode:"+sourceScope.snapshotDigest,groupMode);}catch{}updateProfileMode();mode(groupMode==="ai"?"Group AI answer selected":"Group retrieval");}
 function updateGroupCapability(value,restore){groupAIAvailable=!sourceScope?.hostedGroup&&groupUI.aiCapability(value);if(!groupAIAvailable)groupMode="retrieval";else if(restore){try{groupMode=sessionStorage.getItem("pb.group-answer-mode:"+sourceScope.snapshotDigest)==="ai"?"ai":"retrieval";}catch{groupMode="retrieval";}}updateProfileMode();}
 function updateGroupActions(){const grouped=isGroup(sourceScope);for(const id of ["chatSelectTurns","chatImportTranscript"])if(el(id)){el(id).disabled=grouped;el(id).title=grouped?"Unavailable in project-group retrieval":"";}const archive=el("groupArchiveButton");if(archive)archive.hidden=!groupHistoryEnabled;const hints=el("quickHintsMenu");if(hints){for(const item of hints.querySelectorAll(".quick-hint-item"))item.hidden=grouped!==Boolean(item.dataset.groupHint);if(!hints.querySelector("[data-group-hint]"))for(const q of [hostedSelected?"Compare the architecture of these repositories":"Find package dependencies","Find code and documentation across these repositories"]){const b=node("button","quick-hint-item",q);b.type="button";b.dataset.groupHint="true";b.hidden=!grouped;b.addEventListener("click",()=>{input.value=q;showHints(false);input.focus();});hints.append(b);}}}
 function startMultiSelection(){if(isGroup(sourceScope)||!activeChatId||busy||selectionBusy)return;multiSelect=true;selectedTurns.clear();for(const check of messages.querySelectorAll(".turn-select-check")){check.hidden=false;check.checked=false;}updateSelection();}
 async function exportChat(format="markdown"){
  if(!activeChatId||!csrf||!historyReady||busy||selectionBusy)return;
  const id=activeChatId,scope=sourceScope,current=generation,version=historyVersion;
  const stillCurrent=()=>Boolean(csrf&&historyReady&&!busy&&!selectionBusy&&scopeCurrent(scope)&&activeChatId===id&&current===generation&&version===historyVersion);
  try{
   // Local data already fetched under the exact current owner/source/chat
   // proof may be exported directly; hosted keeps its fresh invitation/ACL check.
   const cached=!isGroup(scope)&&format==="json"&&localWorkspace&&loadedHistory?.scope===scope&&loadedHistory.generation===current&&loadedHistory.version===version&&loadedHistory.value.chat.id===id?loadedHistory.value:null;
   const value=cached||await historyPost("get",{id},scope);if(!stillCurrent()||value?.chat?.id!==id||!Array.isArray(value.turns))return;
   const json=format==="json",content=isGroup(scope)?groupUI.exportChat(value,scope,format):json?chatJson(value):chatMarkdown(value);if(json&&!cached)rememberHistory(value,scope,version);
   const url=URL.createObjectURL(new Blob([content],{type:json?"application/json;charset=utf-8":"text/markdown;charset=utf-8"})),a=node("a");a.href=url;a.download=(isGroup(scope)?"project-brain-group-chat":"project-brain-chat")+(json?".json":".md");document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }catch(e){if(csrf&&scopeCurrent(scope)&&activeChatId===id&&current===generation&&!busy&&!selectionBusy)showScopedError(scope,e?.code==="TRANSCRIPT_BOUNDS"?"JSON needs 1–50 complete turns within 64 KiB for re-import. Download Markdown for larger chats.":"Unable to download current chat.");}
 }
 el("chatSelectTurns")?.addEventListener("click",startMultiSelection);
 el("chatDownloadMarkdown")?.addEventListener("click",()=>void exportChat());
 el("chatDownloadJson")?.addEventListener("click",()=>void exportChat("json"));
 el("chatImportTranscript")?.addEventListener("click",()=>el("importChatInput").click());
 el("importChatInput").addEventListener("change",async event=>{const file=event.target.files?.[0],scope=sourceScope;event.target.value="";if(isGroup(scope)||!file||!csrf||!scopeCurrent(scope)||!historyReady||busy||selectionBusy)return;const ext=file.name.toLowerCase().split(".").pop(),format=ext==="json"?"json":["md","markdown"].includes(ext)?"markdown":null;if(!format||file.size>65536){append("error","Choose a Markdown or JSON transcript no larger than 64 KiB.");return;}if(!await confirmDialog("Import private transcript","Import this file into a new chat? It is unverified transcript text only: no source access, identity, provider settings, URLs or AI calls are imported."))return;if(!scopeCurrent(scope))return;try{const text=await file.text();if(!scopeCurrent(scope))return;const result=await historyPost("import",{format,text},scope);await refreshChats(scope);if(scopeCurrent(scope))await selectChat(result.chat.id,scope);}catch{showScopedError(scope,"Import unavailable. Use complete question/answer pairs and supported bounded transcript format.");}});
 el("collapsedModeButton").addEventListener("click",()=>{if(el("chatLayout").classList.contains("is-collapsed"))el("sidebarToggle").click();el("chatAnswerMode").focus();});
 el("chatAnswerMode").addEventListener("sl-change",()=>{const selected=el("chatAnswerMode").value;if(isGroup(sourceScope)){setGroupMode(selected);return;}if(!["ai","retrieval"].includes(selected)||selected==="ai"&&!aiAvailable){syncModePicker();return;}answerMode=selected;try{sessionStorage.setItem("ai-brain.answer-mode",answerMode);}catch{}updateProfileMode();mode(answerMode==="ai"?"AI answer selected":"Knowledge retrieval");});
 const stopButton=el("btnStop");let latestRequest=null,previousRecovery=null;
 function connection(state){if(!localWorkspace)return;const dot=el("connectionDot");if(!dot)return;dot.classList.toggle("disconnected",state==="disconnected");dot.classList.toggle("reconnecting",state==="reconnecting");dot.title=state==="connected"?"Chat connected":state==="reconnecting"?"Checking saved response":"Chat response connection interrupted";dot.setAttribute("aria-label",dot.title);}
 function recovery(request,current,stopped,scope=sourceScope){
  const bubble=append("error",stopped?"Stopped waiting. The server may already have completed the answer.":"Response interrupted. Completion is not confirmed.");
  const check=node("button","suggestion-btn","Check saved response");check.type="button";bubble.append(check);
  const status=node("div","preview-meta");bubble.append(status);previousRecovery=()=>{check.disabled=true;status.textContent="To check this older request, reopen its chat history.";};
  check.addEventListener("click",async()=>{
   if(!scopeCurrent(scope)||busy||selectionBusy||current!==generation||activeChatId!==request.chatId||latestRequest!==request)return;
   check.disabled=true;busy=true;button.disabled=true;connection("reconnecting");const readVersion=historyVersion;
   try{
    const value=await historyPost("get",{id:request.chatId},scope);
    if(!scopeCurrent(scope)||current!==generation||activeChatId!==request.chatId||latestRequest!==request)return;
    connection("connected");const turn=savedTurn(value,request);
    if(!turn){status.textContent="No completed response is saved yet. Nothing was resent. You can check again or submit a new request explicitly.";return;}
    // Read-only recovery uses the existing exact owner/chat/request history;
    // no reconstruction of a partial answer and no repeat paid request.
    previousRecovery=null;bubble.closest(".message")?.remove();rememberHistory(value,scope,readVersion);render(turn.result,request.chatId,request.requestId,turn.sourceRef);el("chatHeaderTitle").textContent=value.chat.title;void refreshChats(scope).catch(()=>{});
   }catch{if(scopeCurrent(scope)&&current===generation&&latestRequest===request){connection("disconnected");status.textContent="Saved history could not be checked. Try again when connected.";}}
   finally{check.disabled=false;busy=false;button.disabled=!csrf||!historyReady||selectionBusy;}
  });
 }
 if(stopButton)stopButton.addEventListener("click",()=>{if((localWorkspace||isGroup(sourceScope))&&controller){stopButton.disabled=true;controller.abort();}});
 el("chatComposerForm").addEventListener("submit",async e=>{
  e.preventDefault();if(busy||!csrf||!historyReady||selectionBusy)return;
  const question=input.value.trim(),scope=sourceScope,startGeneration=generation;if(!question||!scopeCurrent(scope)||isGroup(scope)&&(!scope.scope||question.length<2))return;
  invalidateHistory();clearSelection();busy=true;button.disabled=true;
  try{if(!activeChatId){const fresh=await historyPost("create",{},scope);if(!scopeCurrent(scope)||generation!==startGeneration)throw staleSource();activeChatId=fresh.chat.id;await refreshChats(scope);}if(!scopeCurrent(scope)||generation!==startGeneration)throw staleSource();}
  catch(e){busy=false;button.disabled=!csrf||!historyReady||selectionBusy;showScopedError(scope,e?.publicationBusy?"Repository publication is switching. Your question remains in the composer; retry shortly.":"Unable to create chat.");return;}
  const chatId=activeChatId,requestId=crypto.randomUUID(),request={question,mode:isGroup(scope)?groupMode:answerMode,chatId,requestId,...(isGroup(scope)?groupUI.binding(scope):scope&&!hostedSelected?{sourceId:scope.sourceId,ref:scope.ref}:{})};
  previousRecovery?.();previousRecovery=null;latestRequest=request;input.value="";const current=generation,attempt=new AbortController();controller=attempt;
  messages.querySelector(".suggestions-container")?.remove();const sentBubble=append("user",question);mode("Searching");
  let partial=null,progress=null,stageText=null,elapsed=null,timer=null,committed=false;
  if(localWorkspace||isGroup(scope)){
   if(stopButton){button.hidden=true;stopButton.hidden=false;stopButton.disabled=false;}
   progress=node("div","typing-indicator");progress.setAttribute("role","status");const dots=node("div","typing-dots");dots.setAttribute("aria-hidden","true");dots.append(node("span"),node("span"),node("span"));stageText=node("span",null,"Waiting for response");elapsed=node("span","preview-meta","0:00");elapsed.setAttribute("aria-hidden","true");progress.append(dots,stageText,elapsed);messages.append(progress);messages.scrollTop=messages.scrollHeight;
   const started=Date.now();timer=setInterval(()=>{elapsed.textContent=elapsedLabel(Date.now()-started);},250);
  }
  function clearPreview(){partial?.closest(".message")?.remove();partial=null;progress?.remove();}
  try{
   const response=await fetch(isGroup(scope)?groupUI.route(scope.hostedGroup,"chat"):scope&&!hostedSelected?"/local/sources/chat":"/search",{method:"POST",headers:{"Accept":isGroup(scope)?"application/json":"application/x-ndjson","Content-Type":"application/json","X-AI-Brain-CSRF":csrf,...(hostedSelected&&!isGroup(scope)?hostedScopeHeaders(scope):{})},credentials:"same-origin",cache:"no-store",redirect:"error",signal:attempt.signal,body:JSON.stringify(request)});
   if(!scopeCurrent(scope)||current!==generation)return;connection("connected");
   const {result,status}=isGroup(scope)?{result:await response.json(),status:response.status}:await readChatResponse(response,{signal:attempt.signal,source:hostedSelected?null:scope,onStage:stage=>{
    if(scopeCurrent(scope)&&current===generation&&stageText)stageText.textContent=chatStages[stage];
   },onSection:text=>{
    if(!scopeCurrent(scope)||current!==generation||attempt.signal.aborted)return;
    if(!partial){partial=append("assistant","");partial.classList.add("stream-preview");partial.append(node("div","preview-meta","Answer in progress"));}
    const content=node("div","message-formatted");content.append(markdownFragment(previewText(text)));for(const code of content.querySelectorAll("pre code.language-mermaid,pre code.language-mmd"))code.closest("pre")?.replaceWith(node("p",null,"Diagram available after the answer is validated."));partial.append(content);if(progress)messages.append(progress);messages.scrollTop=messages.scrollHeight;
   }});
   clearPreview();if(!scopeCurrent(scope)||current!==generation)return;
   if(status===401){csrf=null;location.replace("/login");return;}
   if(status>=400){if(hostedSelected&&status===503&&response.headers.get("Retry-After")==="2"&&result?.error==="Source publication is switching. Retry shortly."){if(!input.value){input.value=question;sentBubble.closest(".message")?.remove();}append("error","Repository publication is switching. This request was not accepted. Your question is retained; retry shortly.");mode("Retry shortly");return;}if(hostedSelected&&status===403){historyReady=false;if(sourceNote)sourceNote.textContent="Selected source access or revision changed. Refresh and choose an approved source explicitly. Previous source chats remain in Archive when available.";}append("error",isGroup(scope)&&request.mode==="ai"?"Group AI answer unavailable. Nothing was resent; reopen this chat to check saved history, or explicitly choose retrieval.":String(result?.error||"Unavailable"));mode("Unavailable");if(isGroup(scope)&&request.mode==="ai"){try{await refreshChats(scope);}catch{}}return;}
   if(isGroup(scope)&&!groupUI.validResult(result,scope,{mode:request.mode}))throw Error("Group response mismatch");
   if(hostedSelected&&!isGroup(scope)&&!validHostedResult(result,scope))throw Error("Source response mismatch");
   if(!result||!["grounded-ai","retrieval-only","no-evidence"].includes(result.status))throw Error("Incomplete response");
   committed=true;if(stopButton)stopButton.disabled=true;render(result,chatId,requestId);
   try{await refreshChats(scope);if(!scopeCurrent(scope))return;const selected=chats.find(c=>c.id===activeChatId);if(selected)el("chatHeaderTitle").textContent=selected.title;}catch{/* A saved answer is still valid if refreshing the list fails. */}
  }catch{
   clearPreview();if(scopeCurrent(scope)&&current===generation&&!committed){mode("Unavailable");if(localWorkspace||isGroup(scope)){if(!attempt.signal.aborted)connection("disconnected");recovery(request,current,attempt.signal.aborted,scope);}else append("error","Request unavailable.");}
  }finally{
   clearPreview();if(timer!==null)clearInterval(timer);busy=false;button.disabled=!csrf||!historyReady||selectionBusy;if(stopButton){stopButton.hidden=true;button.hidden=false;}if(controller===attempt)controller=null;input.focus();
  }
 });
 input.addEventListener("keydown",e=>{if(e.key==="Enter"&&!e.shiftKey){e.preventDefault();el("chatComposerForm").requestSubmit();}});
})();
