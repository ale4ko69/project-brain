"use strict";
(()=>{
 const el=id=>document.getElementById(id),status=el("sourcesStatus"),content=el("sourcesContent"),refresh=el("sourcesRefresh");let csrf=null,busy=false;
 const node=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=String(text);return e;};
 const show=v=>v==null?"Not available":typeof v==="number"?v.toLocaleString("en-US"):String(v);
 const label=(v,map)=>map[v]??"Unknown";
 function line(host,name,value){const row=node("div","demo-admin-row");row.append(node("span","demo-admin-label",name),node("span","demo-admin-value",show(value)));host.append(row);}
 function render(d){
  const host=el("sourcesCards");host.replaceChildren();
  el("sourcesSummary").textContent="Registry: "+(d.registryStatus==="initialized"?"Initialized":"Not initialized (primary shown from verified configuration)")+". Workspace vector mode: "+show(d.workspaceVectorMode)+". Changes require the stopped terminal workflow.";
  let allowRepin=false;
  for(const s of d.sources){
   const card=node("section","db-card demo-admin-card"),head=node("div","db-card-head");head.append(node("h3","db-card-title",s.label));card.append(head);
   line(card,"Permanent slug",s.slug);line(card,"Source UUID",s.id);line(card,"Source type",s.kind==="git"?"Git checkout":s.kind==="local-folder"?"Documentation folder":"Unknown");
   line(card,"Branch",s.branchState==="branch"?s.branch:label(s.branchState,{"unknown":"Unknown (legacy Git pin)","detached":"Detached commit","not-applicable":"Not applicable"}));
   line(card,"Pinned revision",s.ref);line(card,"Registry status",label(s.state,{primary:"Primary source",registered:"Registered candidate",disabled:"Permanently disabled"}));
   line(card,"Verified local index",label(s.indexStatus,{ready:"Ready",failed:"Failed",pending:"Pending / recovery required",unavailable:"Unavailable or unverified","not-indexed":"Not indexed",disabled:"Disabled candidate"}));
   line(card,"Index mode",label(s.indexMode,{"fts-only":"FTS / CodeGraph only","semantic-bge":"Semantic BGE + Chroma","lexical-chroma":"Lexical Chroma (not semantic AI)","unverified":"Unverified"}));
   if(s.state==="primary")line(card,"Primary vector proof",label(s.vectorProofStatus,{"not-applicable":"No vector mode","unverified":"Configured, not explicitly bound","verified":"Bound (stored proof verified)","invalidated":"Invalidated / recovery required"}));
   line(card,"Selected access configuration",label(s.selectedAccess,{"primary-only":"Primary only","activated":"Activation configured","invalidated":"Invalidated","not-activated":"Not activated","deactivated":"Deactivated","disabled":"Disabled"}));
   if(s.indexQueue){const q=s.indexQueue;line(card,"Researcher index queue",label(q.state,{initial_required:"Waiting · first index",initial_running:"First index running",ready:"Published",failed:"Failed · review required",update_due:"Waiting / backoff for approved update",update_running:"Incremental update running",cancelled:"Superseded / cancelled"}));line(card,"Tracking policy",q.policy==="fixed-pin"?"Fixed approved revision":"Approved tracked branch");line(card,"Index attempts",q.attempts);if(q.reason)line(card,"Queue status detail",q.reason);if(q.lastSuccess)line(card,"Last successful publication",new Date(q.lastSuccess).toLocaleString());if(q.intervalMinutes)line(card,"Tracking interval",q.intervalMinutes+" min");if(q.nextDue)line(card,"Next check",new Date(q.nextDue).toLocaleString());if(q.blobReads!=null){line(card,"Git blobs read last check",q.blobReads);line(card,"Verified unchanged blobs reused",q.blobReused);}}
   line(card,"Approved file count",s.fileCount);line(card,"Verified indexed files",s.indexedFileCount);
   const delta=s.indexChanges;if(delta){line(card,"Index comparison baseline",delta.baselineAvailable?"Previous published snapshot":"Initial snapshot / no previous baseline");for(const key of ["added","modified","removed","renamed","unchanged"])line(card,"Index change · "+key,delta.counts?.[key]);}
   else line(card,"Index change comparison","Not available");
   if(s.state==="primary"&&s.kind==="local-folder"&&(d.workspaceVectorMode==="fts-only"||s.vectorProofStatus==="verified")&&s.indexStatus==="ready")allowRepin=true;
   host.append(card);
  }
  el("primaryRepinGuide").hidden=!allowRepin;el("primaryVectorGuide").hidden=d.workspaceVectorMode==="fts-only";content.hidden=false;
 }
 async function load(){
  if(busy||!csrf)return;busy=true;refresh.disabled=true;content.hidden=true;el("primaryRepinGuide").hidden=true;el("primaryVectorGuide").hidden=true;status.textContent="Checking existing source metadata…";
  try{const response=await fetch("/local/source-management/status",{method:"POST",headers:{"Content-Type":"application/json","X-AI-Brain-CSRF":csrf},credentials:"same-origin",cache:"no-store",redirect:"error",body:"{}"});if(!response.ok)throw Error();render(await response.json());status.textContent="Source inventory updated. No source operation was performed.";}catch{status.textContent="Source inventory unavailable. Reauthenticate with the owner password or refresh manually.";content.hidden=true;}finally{busy=false;refresh.disabled=false;}
 }
 refresh.addEventListener("click",load);
 document.querySelectorAll("[data-source-copy]").forEach(button=>button.addEventListener("click",async()=>{try{const command=el(button.dataset.sourceCopy).textContent;await navigator.clipboard.writeText(command);el("sourcesCopyStatus").textContent="Copied command. Replace the private config path and source slug before running it in your own terminal.";}catch{el("sourcesCopyStatus").textContent="Clipboard unavailable. Select the command text to copy manually.";}}));
 (async()=>{try{const response=await fetch("/auth/session",{credentials:"same-origin",cache:"no-store",redirect:"error"}),data=await response.json();if(!response.ok||data.status!=="authenticated"||!/^[A-Za-z0-9_-]{43}$/.test(data.csrf??""))throw Error();csrf=data.csrf;void window.PBGroupChat?.renderSavedContext(document.getElementById("selectedChatGroupContext"),csrf,"Source registry below manages individual repositories, not duplicate group indexes.");await load();}catch{status.textContent="Sign in with the local owner password to view Sources.";}})();
})();
