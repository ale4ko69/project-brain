"use strict";
(()=>{
 const $=id=>document.getElementById(id),status=$("researchStatus"),jobs=$("researchJobs"),approve=$("researchApproveRun");
 let csrf=null,data=null,poll=null,refreshing=false,runPending=false,requestGeneration=0;
 const text=(id,value)=>{$(id).textContent=String(value??"Unavailable");};
 async function post(route,body={}){
  const r=await fetch(route,{method:"POST",headers:{"Content-Type":"application/json","X-AI-Brain-CSRF":csrf},credentials:"same-origin",cache:"no-store",redirect:"error",body:JSON.stringify(body)});
  const payload=await r.json();if(r.status===401||r.status===403){csrf=null;throw Error("Sign in with the owner password.");}
  if(!r.ok)throw Error(typeof payload.error==="string"?payload.error:"Researcher request unavailable.");return payload;
 }
 function endpoint(action,body){return post("/local/researcher/"+action,body);}
 function action(label,handler,disabled=false){
  const button=document.createElement("sl-button");button.textContent=label;button.disabled=disabled;button.addEventListener("click",handler);return button;
 }
 function hideNote(){$("researchNotePanel").hidden=true;text("researchNoteText","");text("researchNoteModel","");text("researchCitationText","");$("researchCitationText").hidden=true;$("researchCitations").replaceChildren();}
 function renderFiles(){
  const selected=$("researchFile").value,filter=$("researchFilter").value.trim().toLowerCase(),matches=(data?.files||[]).filter(p=>!filter||p.toLowerCase().includes(filter));
  const select=$("researchFile");select.replaceChildren();
  for(const file of matches.slice(0,100)){const option=document.createElement("sl-option");option.value=file;option.textContent=file;select.append(option);}
  select.value=matches.slice(0,100).includes(selected)?selected:"";
  text("researchFileCount",matches.length+" matching indexed files"+(matches.length>100?" · showing first 100; refine your filter":""));
  $("researchEnqueue").disabled=!csrf||!data?.source?.ready||!matches.length;
 }
 function schedulePoll(){
  clearTimeout(poll);poll=null;
  if(csrf&&(runPending||data?.jobs.some(j=>j.state==="running")))poll=setTimeout(()=>void refresh(false),1500);
 }
 async function requestAction(name,body){
  try{const res=await endpoint(name,body);status.textContent=res.job?"Job "+res.job.state+".":name==="recover"?"Marked "+res.recovered+" interrupted job(s). No automatic retries.":"Updated.";await refresh(false);return res;}
  catch(error){status.textContent=error.message;await refresh(false);return null;}
 }
 function renderJobs(){
  jobs.replaceChildren();if(!data?.jobs.length){const empty=document.createElement("p");empty.textContent="No research jobs yet.";jobs.append(empty);}
  const running=data?.jobs.some(j=>j.state==="running")||runPending;
  for(const job of data?.jobs||[]){
   const card=document.createElement("section");card.className="local-workload";
   const heading=document.createElement("h4");heading.textContent=job.path;card.append(heading);
   const state=document.createElement("p");state.textContent=job.state+" · "+job.stage+(job.reason?" · "+job.reason:"");card.append(state);
   const revision=document.createElement("p");revision.textContent="Revision: "+job.ref;card.append(revision);
   const actions=document.createElement("div");actions.className="local-actions";
   if(job.state==="queued"){
    actions.append(action("Run",async()=>{
     if(!approve.checked||runPending||!csrf)return;runPending=true;approve.checked=false;renderJobs();schedulePoll();
     await requestAction("run",{id:job.id,approved:true});runPending=false;await refresh(false);
    },!csrf||running||!approve.checked||!data.capability.available||data.capability.remainingRequests<=0||!data.capability.tokenBudgetAvailable||!data.capability.concurrencyAvailable||job.ref!==data.source.ref));
    actions.append(action("Cancel",()=>void requestAction("cancel",{id:job.id}),!csrf));
   }else if(job.state==="running")actions.append(action("Cancel",()=>void requestAction("cancel",{id:job.id}),!csrf));
   else if(job.state==="complete")actions.append(action("View note",()=>void openNote(job.id),!csrf||job.ref!==data.source.ref||!data.source.ready));
   card.append(actions);jobs.append(card);
  }
  $("researchRecover").disabled=!csrf||!$("researchStopped").checked||runPending||!data?.jobs.some(j=>j.state==="running");
 }
 async function openNote(id){
  hideNote();try{
   const {note}=await endpoint("note",{id});if(!csrf)return;
   text("researchNoteText",note.summary);text("researchNoteModel",note.provider+" / "+note.model+" · "+note.ref);$("researchNotePanel").hidden=false;
   for(const path of note.citations){$("researchCitations").append(action("View source: "+path,async()=>{
    try{const file=await post("/source/read",{path,ref:note.ref});text("researchCitationText",file.text);$("researchCitationText").hidden=false;}
    catch(error){status.textContent=error.message;}
   }));}
  }catch(error){status.textContent=error.message;}
 }
 async function refresh(initial=true){
  if(!csrf||refreshing)return;refreshing=true;const generation=++requestGeneration;
  try{
   const next=await endpoint("status",{});if(generation!==requestGeneration)return;
   const changed=!data||data.source.ref!==next.source.ref||data.source.ready!==next.source.ready;data=next;
   text("researchSource",data.source.slug);text("researchRef",data.source.ref);
   text("researchProvider",data.capability.available?data.capability.provider+" / "+data.capability.model:"Not configured or unavailable");
   text("researchBudget",data.capability.available?(data.capability.tokenBudgetAvailable?data.capability.remainingRequests:0)+" requests remaining in configured budget":"Unavailable");
   if(changed||initial)renderFiles();renderJobs();$("researchRefresh").disabled=false;
   if(initial)status.textContent="Researcher loaded. No model call was performed.";
  }catch(error){status.textContent=error.message;renderJobs();}
  finally{refreshing=false;schedulePoll();}
 }
 $("researchQueueForm").addEventListener("submit",async e=>{
  e.preventDefault();if(!csrf||!data?.source.ready||!$("researchFile").value)return;
  $("researchEnqueue").disabled=true;await requestAction("enqueue",{path:$("researchFile").value,ref:data.source.ref,approved:true});renderFiles();
 });
 $("researchFilter").addEventListener("sl-input",renderFiles);$("researchRefresh").addEventListener("click",()=>void refresh());
 approve.addEventListener("sl-change",renderJobs);$("researchStopped").addEventListener("sl-change",renderJobs);
 $("researchRecover").addEventListener("click",async()=>{if(!$("researchStopped").checked||runPending)return;$("researchStopped").checked=false;await requestAction("recover",{previousWorkerStopped:true});renderJobs();});
 $("researchCloseNote").addEventListener("click",hideNote);
 async function bootstrap(){
  try{
   await Promise.all(["sl-input","sl-select","sl-option","sl-checkbox","sl-button"].map(n=>customElements.whenDefined(n)));
   const r=await fetch("/auth/session",{credentials:"same-origin",cache:"no-store",redirect:"error"}),session=await r.json();
   if(!r.ok||session.email!==null||!/^[A-Za-z0-9_-]{43}$/.test(session.csrf||""))throw Error("Sign in with owner password.");
   csrf=session.csrf;await refresh();
  }catch(error){status.textContent=error.message;csrf=null;}
 }
 void bootstrap();
})();
