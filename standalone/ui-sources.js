"use strict";
(()=>{
 const el=id=>document.getElementById(id),status=el("sourcesStatus"),content=el("sourcesContent"),refresh=el("sourcesRefresh");let csrf=null,busy=false;
 const node=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=String(text);return e;};
 const show=v=>v==null?"Not available":typeof v==="number"?v.toLocaleString("en-US"):String(v);
 const label=(v,map)=>map[v]??"Unknown";
 function line(host,name,value){const row=node("div","demo-admin-row");row.append(node("span","demo-admin-label",name),node("span","demo-admin-value",show(value)));host.append(row);}
 function render(d){
  const host=el("sourcesCards");host.replaceChildren();
  el("sourcesSummary").textContent="Registry: "+(d.registryStatus==="initialized"?"Initialized":"Not initialized (primary shown from verified configuration)")+". Workspace vector mode: "+show(d.workspaceVectorMode)+". New source registration is available here when the workspace is locked and running; other source changes use the stopped terminal workflow.";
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
  el("sourceRegistration").hidden=!d.liveRegistrationAvailable;el("primaryRepinGuide").hidden=!allowRepin;el("primaryVectorGuide").hidden=d.workspaceVectorMode==="fts-only";content.hidden=false;
 }
 async function load(){
  if(busy||!csrf)return;busy=true;refresh.disabled=true;content.hidden=true;el("primaryRepinGuide").hidden=true;el("primaryVectorGuide").hidden=true;status.textContent="Checking existing source metadata…";
  try{const response=await fetch("/local/source-management/status",{method:"POST",headers:{"Content-Type":"application/json","X-AI-Brain-CSRF":csrf},credentials:"same-origin",cache:"no-store",redirect:"error",body:"{}"});if(!response.ok)throw Error();render(await response.json());status.textContent="Source inventory updated. No source operation was performed.";}catch{status.textContent="Source inventory unavailable. Reauthenticate with the owner password or refresh manually.";content.hidden=true;}finally{busy=false;refresh.disabled=false;}
 }
 let registrationPreview=null,registrationBusy=false;
 const registerField=id=>el("register"+id),registerStatus=registerField("Status");
 function registrationRequest(action,body){return fetch("/local/source-management/register-"+action,{method:"POST",headers:{"Content-Type":"application/json","X-AI-Brain-CSRF":csrf},credentials:"same-origin",cache:"no-store",redirect:"error",body:JSON.stringify(body)}).then(async r=>{if(!r.ok)throw Error();return r.json();});}
 function syncRegistration(){const git=registerField("Kind").value==="git";registerField("Origin").disabled=!git;registerField("Policy").disabled=!git;if(!git)registerField("Policy").value="fixed-pin";registerField("Interval").disabled=!git||registerField("Policy").value!=="tracked-branch";
  registerField("Preview").disabled=!csrf||registrationBusy||!registerField("ReadApproval").checked||!registerField("Path").value?.trim()||!registerField("Slug").value?.trim()||!registerField("Label").value?.trim();registerField("Confirm").disabled=registrationBusy||!registrationPreview||!registerField("ConfirmApproval").checked;registerField("Cancel").disabled=registrationBusy;
 }
 function discardRegistration(){const old=registrationPreview;registrationPreview=null;registerField("Review").hidden=true;registerField("ReviewDetails").replaceChildren();registerField("ConfirmApproval").checked=false;if(old&&csrf)void registrationRequest("cancel",{token:old.token}).catch(()=>{});syncRegistration();}
 const inputs=["Kind","Path","Slug","Label","Origin","Policy","Interval"];
 for(const key of inputs){for(const event of ["sl-input","sl-change"])registerField(key).addEventListener(event,()=>{if(registrationBusy)return;registerField("ReadApproval").checked=false;discardRegistration();});}
 registerField("ReadApproval").addEventListener("sl-change",syncRegistration);registerField("ConfirmApproval").addEventListener("sl-change",syncRegistration);
 registerField("Cancel").addEventListener("click",()=>{discardRegistration();registerStatus.textContent="Preview cancelled. No registration or indexing.";});
 registerField("Preview").addEventListener("click",async()=>{if(registrationBusy||registerField("Preview").disabled)return;discardRegistration();registrationBusy=true;syncRegistration();registerStatus.textContent="Reading approved local source for preview…";
  try{const kind=registerField("Kind").value,policy=kind==="git"?registerField("Policy").value:"fixed-pin";const result=await registrationRequest("preview",{approved:true,kind,policy,location:registerField("Path").value.trim(),slug:registerField("Slug").value.trim(),label:registerField("Label").value.trim(),origin:kind==="git"?registerField("Origin").value.trim()||null:null,intervalMinutes:policy==="tracked-branch"?Number(registerField("Interval").value):null});
   registrationPreview=result;const rows=registerField("ReviewDetails");rows.replaceChildren();for(const [k,v] of [["Source",result.label],["Permanent slug",result.slug],["Exact revision",result.ref],["Branch",result.branch??result.branchState],["Index mode",result.indexMode],["Files eligible",result.fileCount],["Excluded",result.excluded],["Policy",result.policy],["Check interval",result.intervalMinutes==null?"Not tracked":result.intervalMinutes+" min"]]){rows.append(node("dt",null,k),node("dd",null,show(v)));}
   registerField("Review").hidden=false;registerField("ConfirmApproval").checked=false;registerStatus.textContent="Review the exact revision and policy. Preview expires in five minutes.";
  }catch{registerStatus.textContent="Source preview unavailable. Check local path, approved origin and clean Git checkout.";}finally{registrationBusy=false;syncRegistration();}
 });
 registerField("Confirm").addEventListener("click",async()=>{if(registrationBusy||registerField("Confirm").disabled||!registrationPreview)return;const selected=registrationPreview;registrationPreview=null;registrationBusy=true;syncRegistration();registerStatus.textContent="Registering exact approved source…";
  try{const result=await registrationRequest("confirm",{token:selected.token,ref:selected.ref,approved:true});registerField("Review").hidden=true;registerField("ReviewDetails").replaceChildren();registerField("ReadApproval").checked=false;registerField("ConfirmApproval").checked=false;for(const key of ["Path","Slug","Label","Origin"])registerField(key).value="";registerStatus.textContent=result.source.label+" registered and queued. No restart or paid request.";await load();}
  catch{registerField("Review").hidden=true;registerField("ReviewDetails").replaceChildren();registerField("ConfirmApproval").checked=false;registerField("ReadApproval").checked=false;registerStatus.textContent="Registration refused or expired. Preview again; no automatic retry.";}finally{registrationBusy=false;syncRegistration();}
 });
 refresh.addEventListener("click",load);
 document.querySelectorAll("[data-source-copy]").forEach(button=>button.addEventListener("click",async()=>{try{const command=el(button.dataset.sourceCopy).textContent;await navigator.clipboard.writeText(command);el("sourcesCopyStatus").textContent="Copied command. Replace the private config path and source slug before running it in your own terminal.";}catch{el("sourcesCopyStatus").textContent="Clipboard unavailable. Select the command text to copy manually.";}}));
 (async()=>{try{const response=await fetch("/auth/session",{credentials:"same-origin",cache:"no-store",redirect:"error"}),data=await response.json();if(!response.ok||data.status!=="authenticated"||!/^[A-Za-z0-9_-]{43}$/.test(data.csrf??""))throw Error();csrf=data.csrf;void window.PBGroupChat?.renderSavedContext(document.getElementById("selectedChatGroupContext"),csrf,"Source registry below manages individual repositories, not duplicate group indexes.");await load();}catch{status.textContent="Sign in with the local owner password to view Sources.";}})();
})();
