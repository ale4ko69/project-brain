"use strict";
(()=>{
 const $=id=>document.getElementById(id),status=$("researchStatus"),jobs=$("researchJobs"),approve=$("researchApproveRun");
 let csrf=null,data=null,poll=null,refreshing=false,runPending=false,requestGeneration=0,scheduleBusy=false;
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
 let noteId=null,wikiGeneration=0;
 function hideNote(){noteId=null;$("wikiApprove").checked=false;$("wikiPublish").disabled=true;$("researchNotePanel").hidden=true;text("researchNoteText","");text("researchNoteModel","");text("researchCitationText","");$("researchCitationText").hidden=true;$("researchCitations").replaceChildren();}
 function renderFiles(){
  const selected=$("researchFile").value,filter=$("researchFilter").value.trim().toLowerCase(),matches=(data?.files||[]).filter(p=>!filter||p.toLowerCase().includes(filter));
  const select=$("researchFile");select.replaceChildren();
  for(const file of matches.slice(0,100)){const option=document.createElement("sl-option");option.value=file;option.textContent=file;select.append(option);}
  select.value=matches.slice(0,100).includes(selected)?selected:"";
  if(select.value!==selected)$("scheduleCostApproval").checked=false;
  text("researchFileCount",matches.length+" matching indexed files"+(matches.length>100?" · showing first 100; refine your filter":""));
  $("researchEnqueue").disabled=!csrf||!data?.source?.ready||!matches.length;renderScheduleControls();
 }
 function schedulePoll(){
  clearTimeout(poll);poll=null;
  if(csrf&&(runPending||data?.jobs.some(j=>j.state==="running")||data?.scheduling?.worker?.enabled))poll=setTimeout(()=>void refresh(false),runPending||data?.jobs.some(j=>j.state==="running")?1500:5000);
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
   if(job.heartbeatAt!=null){const beat=document.createElement("p");beat.textContent="Last recorded local worker heartbeat: "+new Date(job.heartbeatAt).toLocaleString()+" (not model progress)";card.append(beat);}
   if(job.retryOf){const note=document.createElement("p");note.textContent="Retry of job: "+job.retryOf;card.append(note);}
   if(job.retryQueued){const note=document.createElement("p");note.textContent="Retry queued as: "+job.retryQueued;card.append(note);}
   if(job.scheduleId){const linked=document.createElement("p");linked.textContent="Scheduled occurrence: "+job.occurrenceId;card.append(linked);}
   const actions=document.createElement("div");actions.className="local-actions";
   if(job.state==="queued"){
    if(!job.scheduleId)actions.append(action("Run",async()=>{
     if(!approve.checked||runPending||!csrf)return;runPending=true;approve.checked=false;renderJobs();schedulePoll();
     await requestAction("run",{id:job.id,approved:true});runPending=false;await refresh(false);
    },!csrf||running||!approve.checked||!data.capability.available||data.capability.remainingRequests<=0||!data.capability.tokenBudgetAvailable||!data.capability.concurrencyAvailable||job.ref!==data.source.ref));
    actions.append(action("Cancel",()=>void requestAction("cancel",{id:job.id}),!csrf));
   }else if(job.state==="running")actions.append(action("Cancel",()=>void requestAction("cancel",{id:job.id}),!csrf));
   else if(job.state==="complete")actions.append(action("View note",()=>void openNote(job.id),!csrf||job.ref!==data.source.ref||!data.source.ready));
   if(["failed","interrupted"].includes(job.state)&&!job.scheduleId&&!job.retryQueued)actions.append(action("Queue retry (no model call)",()=>void requestAction("retry",{id:job.id,approved:true}),!csrf||job.ref!==data.source.ref||!data.source.ready));
   card.append(actions);jobs.append(card);
  }
  $("researchRecover").disabled=!csrf||!$("researchStopped").checked||runPending||!data?.jobs.some(j=>j.state==="running"&&!j.scheduleId);
 }
 function renderScheduleControls(){
  const file=$("researchFile").value,ready=!!csrf&&!!data?.source.ready&&data?.capability.available===true;
  text("scheduleSelected",file&&data?.source.ref?file+" · "+data.source.ref:"Select an indexed file above.");
  $("scheduleApprove").disabled=!ready||!file||!$("scheduleCostApproval").checked||scheduleBusy;
  $("scheduleRecover").disabled=!csrf||scheduleBusy||!$("scheduleStopped").checked||data?.scheduling?.worker?.state==="running"||!data?.scheduling?.runs.some(r=>r.state==="running");
 }
 function renderSchedules(){
  const state=data?.scheduling,worker=state?.worker;
  text("scheduleWorkerStatus",worker?.enabled?"Operator opted in · "+worker.state+(worker.lastTick?" · last check: "+worker.lastTick:""):"Worker disabled by operator. No scheduled model requests will run.");
  const list=$("scheduleList"),runs=$("scheduleRuns");list.replaceChildren();runs.replaceChildren();
  if(!state?.schedules.length){const p=document.createElement("p");p.textContent="No schedules approved.";list.append(p);}
  for(const item of state?.schedules||[]){
   const card=document.createElement("section");card.className="local-workload";
   const h=document.createElement("h4");h.textContent=item.path;card.append(h);
   const details=document.createElement("p");details.textContent=item.state+" · every "+item.intervalMinutes+" minutes · "+item.remainingOccurrences+" occurrences remaining"+(item.reason?" · "+item.reason:"");card.append(details);
   const revision=document.createElement("p");revision.textContent="Revision: "+item.ref+" · "+item.provider+" / "+item.model;card.append(revision);
   const due=document.createElement("p");due.textContent="Next due: "+new Date(item.nextDueAt).toLocaleString();card.append(due);
   if(item.state==="active")card.append(action("Pause schedule",()=>void scheduleAction("schedule-pause",{id:item.id,version:item.version}),!csrf||scheduleBusy));
   list.append(card);
  }
  if(!state?.runs.length){const p=document.createElement("p");p.textContent="No scheduled occurrences yet.";runs.append(p);}
  for(const item of state?.runs||[]){
   const card=document.createElement("section");card.className="local-workload";
   const h=document.createElement("h4");h.textContent=item.state;card.append(h);
   const details=document.createElement("p");details.textContent=new Date(item.dueAt).toLocaleString()+" · "+item.occurrences+" occurrence(s)"+(item.reason?" · "+item.reason:"");card.append(details);
   if(item.jobId){const linked=document.createElement("p");linked.textContent="Research job: "+item.jobId;card.append(linked);}
   if(item.state==="complete"&&item.jobId)card.append(action("View note",()=>void openNote(item.jobId),!csrf));
   runs.append(card);
  }
  renderScheduleControls();
 }
 async function scheduleAction(name,body){
  if(!csrf||scheduleBusy)return;scheduleBusy=true;renderScheduleControls();
  try{
   const result=await endpoint(name,body);
   text("scheduleStatus",name==="schedule-approve"?"Schedule approved. No model request was sent.":name==="schedule-pause"?"Schedule paused. No future occurrence will be dispatched.":"Recovered "+result.recovered+" interrupted occurrence(s); no retries.");
   await refresh(false);
  }catch(error){text("scheduleStatus",error.message);}
  finally{scheduleBusy=false;renderSchedules();}
 }
 async function openNote(id){
  hideNote();try{
   const {note}=await endpoint("note",{id});if(!csrf)return;
   noteId=note.jobId;$("wikiTitle").value=note.path.split("/").pop().slice(0,100);$("wikiCategory").value="general";$("wikiApprove").checked=false;$("wikiPublish").disabled=true;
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
   const changed=!data||data.source.ref!==next.source.ref||data.source.ready!==next.source.ready;if(changed)$("scheduleCostApproval").checked=false;data=next;
   text("researchSource",data.source.slug);text("researchRef",data.source.ref);
   text("researchProvider",data.capability.available?data.capability.provider+" / "+data.capability.model:"Not configured or unavailable");
   text("researchBudget",data.capability.available?(data.capability.tokenBudgetAvailable?data.capability.remainingRequests:0)+" requests remaining in configured budget":"Unavailable");
   if(changed||initial)renderFiles();renderJobs();renderSchedules();$("researchRefresh").disabled=false;
   if(initial)status.textContent="Researcher loaded. No model call was performed.";
  }catch(error){status.textContent=error.message;renderJobs();renderSchedules();}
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
 function resetScheduleConsent(){$("scheduleCostApproval").checked=false;renderScheduleControls();}
 $("researchFile").addEventListener("sl-change",resetScheduleConsent);
 $("scheduleInterval").addEventListener("sl-input",resetScheduleConsent);$("scheduleOccurrences").addEventListener("sl-input",resetScheduleConsent);
 $("scheduleCostApproval").addEventListener("sl-change",renderScheduleControls);$("scheduleStopped").addEventListener("sl-change",renderScheduleControls);
 $("scheduleApproveForm").addEventListener("submit",e=>{
  e.preventDefault();if(!csrf||!data?.source.ready||!$("researchFile").value||!$("scheduleCostApproval").checked)return;
  const intervalMinutes=Number($("scheduleInterval").value),maxOccurrences=Number($("scheduleOccurrences").value);
  if(!Number.isSafeInteger(intervalMinutes)||intervalMinutes<60||intervalMinutes>10080||!Number.isSafeInteger(maxOccurrences)||maxOccurrences<1||maxOccurrences>100||intervalMinutes*maxOccurrences>129600){text("scheduleStatus","Choose a finite schedule within 90 days, 60–10,080 minutes and 1–100 occurrences.");return;}
  $("scheduleCostApproval").checked=false;void scheduleAction("schedule-approve",{path:$("researchFile").value,ref:data.source.ref,intervalMinutes,maxOccurrences,approved:true});
 });
 $("scheduleRecover").addEventListener("click",()=>{if($("scheduleStopped").checked){$("scheduleStopped").checked=false;void scheduleAction("schedule-recover",{previousWorkerStopped:true});}});
 function closeWiki(){ $("wikiReadPanel").hidden=true;text("wikiReadText","");text("wikiReadSource","");$("wikiReadSource").hidden=true;$("wikiReadCitations").replaceChildren(); }
 async function loadWiki(){
  if(!csrf)return;const generation=++wikiGeneration;closeWiki();$("wikiPages").replaceChildren();text("wikiStatus","Loading generated Wiki…");
  try{
   const result=await endpoint("wiki-list",{query:$("wikiSearch").value.trim()});if(generation!==wikiGeneration||!csrf)return;
   const c=result.counts;text("wikiStatus",c.published+" published · "+c["held-stale"]+" held stale · "+c["held-invalid"]+" held invalid · "+c.withdrawn+" withdrawn");
   for(const page of result.pages){
    const card=document.createElement("section");card.className="local-workload";const title=document.createElement("h4"),info=document.createElement("p");
    title.textContent=page.title;info.textContent=page.category+" · "+page.state+" · "+page.path+" · "+page.ref;card.append(title,info);
    if(page.state==="published")card.append(action("Read generated page",()=>void readWiki(page.id)));
    if(page.state!=="withdrawn")card.append(action("Withdraw page",async()=>{if(!window.confirm("Withdraw this Wiki page? The original note and history are retained."))return;try{await endpoint("wiki-withdraw",{id:page.id,approved:true});await loadWiki();}catch(error){text("wikiStatus",error.message);}}));
    $("wikiPages").append(card);
   }
  }catch(error){if(generation===wikiGeneration)text("wikiStatus",error.message);}
 }
 async function readWiki(id){
  closeWiki();try{const {page}=await endpoint("wiki-read",{id});if(!csrf)return;text("wikiReadTitle",page.title);text("wikiReadMeta","Generated research (not verified source facts) · "+page.category+" · "+page.ref);text("wikiReadText",page.summary);$("wikiReadPanel").hidden=false;
   for(const citation of page.citations)$("wikiReadCitations").append(action("View exact source: "+citation.path,async()=>{try{const file=await post("/source/read",citation);text("wikiReadSource",file.text);$("wikiReadSource").hidden=false;}catch(error){text("wikiStatus",error.message);}}));
  }catch(error){text("wikiStatus",error.message);}
 }
 $("wikiReadClose").addEventListener("click",closeWiki);
 $("wikiSearchForm").addEventListener("submit",e=>{e.preventDefault();void loadWiki();});
 $("wikiApprove").addEventListener("sl-change",()=>{$("wikiPublish").disabled=!csrf||!noteId||!$("wikiApprove").checked;});
 $("wikiPublishForm").addEventListener("submit",async e=>{
  e.preventDefault();if(!csrf||!noteId||!$("wikiApprove").checked)return;$("wikiApprove").checked=false;$("wikiPublish").disabled=true;
  try{await endpoint("wiki-publish",{id:noteId,title:$("wikiTitle").value.trim(),category:$("wikiCategory").value,approved:true});$("wikiSearch").value="";await loadWiki();text("researchStatus","Published private generated Wiki page.");}
  catch(error){text("researchStatus",error.message);}
 });
 let weekReport=null,weekGeneration=0;
 function clearWeek(){weekReport=null;$("researchWeekExport").disabled=true;$("researchWeekFiles").replaceChildren();}
 $("researchWeekStart").addEventListener("sl-input",()=>{weekGeneration++;clearWeek();text("researchWeekStatus","Load the selected week.");});
 $("researchWeekForm").addEventListener("submit",async e=>{
  e.preventDefault();if(!csrf)return;const generation=++weekGeneration;clearWeek();text("researchWeekStatus","Loading stored metadata…");
  try{
   const report=await endpoint("weekly",{weekStart:$("researchWeekStart").value.trim()});if(generation!==weekGeneration||!csrf)return;
   const groups=new Map();for(const [kind,rows] of [["Job",report.jobs],["Occurrence",report.occurrences]])for(const row of rows){const key=JSON.stringify([row.path,row.ref]);if(!groups.has(key))groups.set(key,{path:row.path,ref:row.ref,rows:[]});groups.get(key).rows.push({kind,row});}
   for(const group of groups.values()){
    const pane=document.createElement("details"),heading=document.createElement("summary"),revision=document.createElement("p");
    heading.textContent=group.path+" · "+group.rows.length+" stored records";revision.textContent="Revision: "+group.ref;pane.append(heading,revision);
    for(const {kind,row} of group.rows){const line=document.createElement("p");line.textContent=kind+" "+row.id+" · "+row.state+(row.stage?" · "+row.stage:"")+(row.reason?" · "+row.reason:"")+(row.occurrences>1?" · "+row.occurrences+" grouped occurrences":"")+(row.retryOf?" · retry of "+row.retryOf:"")+" · "+new Date(kind==="Job"?row.createdAt:row.dueAt).toISOString();pane.append(line);}
    $("researchWeekFiles").append(pane);
   }
   weekReport=report;$("researchWeekExport").disabled=false;text("researchWeekStatus",report.jobs.length+" job attempts; "+report.occurrences.length+" scheduled occurrence records; current state as of "+report.generatedAtUtc+(report.schedulingHistoryAvailable?"":" · scheduling history unavailable"));
  }catch(error){if(generation===weekGeneration){clearWeek();text("researchWeekStatus",error.message);}}
 });
 $("researchWeekExport").addEventListener("click",()=>{
  if(!csrf||!weekReport)return;const blob=new Blob([JSON.stringify(weekReport,null,2)+"\n"],{type:"application/json"}),url=URL.createObjectURL(blob),link=document.createElement("a");link.href=url;link.download="project-brain-researcher-"+weekReport.weekStartUtc+".json";link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
 });
 const week=new Date();week.setUTCHours(0,0,0,0);week.setUTCDate(week.getUTCDate()-((week.getUTCDay()+6)%7));$("researchWeekStart").value=week.toISOString().slice(0,10);
 let researchSources=[],chosenResearchSource=null,sourceReadGeneration=0,candidateData=null,candidateRunPending=false;
 async function sourcePost(action,body){const r=await fetch("/local/researcher/"+action,{method:"POST",headers:{"Content-Type":"application/json","X-AI-Brain-CSRF":csrf},credentials:"same-origin",cache:"no-store",redirect:"error",body:JSON.stringify(body)});if(!r.ok)throw Error("Selected Researcher source unavailable.");return r.json();}
 const sourcePicker=$("researchSourcePicker"),candidatePanel=$("candidateResearchStatus"),primaryPanel=$("primaryResearcherControls"),sourceStatus=$("researchSourceStatus");
 function hideCandidateNote(){$("candidateResearchNote").hidden=true;text("candidateResearchNoteText","");text("candidateResearchNoteMeta","");}
 function clearCandidate(){candidateData=null;$("candidateStaleDetails").hidden=true;$("candidateStaleList").replaceChildren();$("candidateStaleApprove").checked=false;$("candidateStaleCancel").disabled=true;hideCandidateNote();$("candidateResearchFile").replaceChildren();$("candidateResearchFile").disabled=true;$("candidateResearchEnqueue").disabled=true;$("candidateResearchJobs").replaceChildren();for(const id of ["candidateResearchTitle","candidateResearchPin","candidateResearchCapabilities"])text(id,"");for(const id of ["candidateResearchCounts","candidateResearchFiles","candidateResearchWeekly"])$(id).replaceChildren();}
 function pairs(id,sections){const host=$(id);host.replaceChildren();for(const [label,values] of sections)for(const [state,count] of Object.entries(values)){const dt=document.createElement("dt"),dd=document.createElement("dd");dt.textContent=label+" · "+state;dd.textContent=String(count);host.append(dt,dd);}}
 function candidateControls(){const c=candidateData?.capabilities;const ready=Boolean(c?.manualExecution),busy=candidateRunPending||candidateData?.currentJobs?.some(j=>j.state==="running");$("candidateResearchFile").disabled=!ready;$("candidateResearchEnqueue").disabled=!ready||!$("candidateResearchFile").value;
  const held=candidateData?.staleJobs;$("candidateStaleDetails").hidden=!held?.count;text("candidateStaleSummary",String(held?.count??0)+" held historical jobs · "+String(held?.queued??0)+" stale queued");$("candidateStaleList").replaceChildren();for(const j of held?.jobs||[]){const item=document.createElement("li");item.textContent=j.state+" · "+new Date(j.createdAt).toLocaleString()+" · "+j.ref.slice(0,12);$("candidateStaleList").append(item);}$("candidateStaleCancel").disabled=!held?.queued||!$("candidateStaleApprove").checked;
  const list=$("candidateResearchJobs");list.replaceChildren();if(!candidateData?.currentJobs?.length){const p=document.createElement("p");p.textContent="No current authorized jobs for this activation.";list.append(p);}
  for(const j of candidateData?.currentJobs||[]){const card=document.createElement("section"),h=document.createElement("h4"),summary=document.createElement("p"),buttons=document.createElement("div");card.className="local-workload";h.textContent=j.path;summary.textContent=j.state+" · "+j.stage+(j.reason?" · "+j.reason:"");buttons.className="local-actions";card.append(h,summary,buttons);
   if(j.state==="queued")buttons.append(action("Run",async()=>{if(candidateRunPending||!$("candidateResearchApprove").checked)return;candidateRunPending=true;$("candidateResearchApprove").checked=false;candidateControls();await candidateAction("source-run",{id:j.id,approved:true});candidateRunPending=false;candidateControls();},!ready||busy||!$("candidateResearchApprove").checked||!c.tokenBudgetAvailable||!c.concurrencyAvailable||c.remainingRequests<=0));
   if(["queued","running"].includes(j.state))buttons.append(action("Cancel",()=>void candidateAction("source-cancel",{id:j.id})));
   if(["failed","interrupted"].includes(j.state)&&!j.retryQueued)buttons.append(action("Queue retry (no model call)",()=>void candidateAction("source-retry",{id:j.id,approved:true}),!ready));
   if(j.state==="complete")buttons.append(action("View note",()=>void candidateAction("source-note",{id:j.id})));
   list.append(card);
  }
 }
 async function candidateAction(name,body){const selected=chosenResearchSource,generation=sourceReadGeneration;if(!selected||selected.primary)return;
  try{const result=await sourcePost(name,{sourceId:selected.sourceId,ref:selected.ref,...body});if(generation!==sourceReadGeneration)return;
   if(result.note){text("candidateResearchNoteText",result.note.summary);text("candidateResearchNoteMeta",result.note.provider+" / "+result.note.model+" · "+result.note.ref+" · "+result.note.citations.join(", "));$("candidateResearchNote").hidden=false;return;}
   await readResearchSource();
  }catch{if(generation===sourceReadGeneration){sourceStatus.textContent="Selected Researcher job unavailable or shared worker busy. No automatic retry.";}}
 }
 $("candidateStaleApprove").addEventListener("sl-change",candidateControls);$("candidateStaleCancel").addEventListener("click",()=>{if($("candidateStaleApprove").checked){$("candidateStaleApprove").checked=false;void candidateAction("source-cancel-stale",{approved:true});}});
 $("candidateResearchFile").addEventListener("sl-change",candidateControls);$("candidateResearchApprove").addEventListener("sl-change",candidateControls);$("candidateResearchClose").addEventListener("click",hideCandidateNote);
 $("candidateResearchEnqueue").addEventListener("click",()=>{const path=$("candidateResearchFile").value;if(path)void candidateAction("source-enqueue",{approved:true,path});});
 async function readResearchSource(){
  const generation=++sourceReadGeneration,selected=chosenResearchSource;clearCandidate();
  if(!selected||selected.primary){candidatePanel.hidden=true;primaryPanel.hidden=false;sourceStatus.textContent=selected?"Primary source: "+selected.label+" (existing Researcher controls).":"Select a source.";return;}
  primaryPanel.hidden=true;candidatePanel.hidden=false;sourceStatus.textContent="Reading selected source…";
  try{const result=await sourcePost("source-status",{sourceId:selected.sourceId,ref:selected.ref,weekStart:$("candidateResearchWeek").value.trim()});if(generation!==sourceReadGeneration)return;if(result?.source?.sourceId!==selected.sourceId||result.source.ref!==selected.ref||result.source.slug!==selected.slug)throw Error();text("candidateResearchTitle",selected.label);text("candidateResearchPin","Pinned source revision: "+selected.ref);text("candidateResearchCapabilities",result.capabilities.reason);pairs("candidateResearchCounts",[["Indexed",{files:result.indexedFileCount}],["Stored jobs at this revision (all recorded activations)",result.jobs],["Stored schedules at this revision",result.schedules]]);pairs("candidateResearchWeekly",[["Jobs this UTC week",result.week.jobs],["Scheduled occurrences this UTC week",result.week.occurrences]]);for(const name of result.files){const li=document.createElement("li");li.textContent=name;$("candidateResearchFiles").append(li);}candidateData=result;const picker=$("candidateResearchFile");for(const path of result.files){const option=document.createElement("sl-option");option.value=path;option.textContent=path;picker.append(option);}candidateControls();sourceStatus.textContent="Read "+selected.label+" · exact indexed snapshot; no work started.";}catch{if(generation===sourceReadGeneration){clearCandidate();sourceStatus.textContent="Selected source unavailable. Choose an approved source or refresh.";}}
 }
 async function loadResearchSources(){
  $("candidateResearchWeek").value=week.toISOString().slice(0,10);try{const result=await sourcePost("source-catalog",{});researchSources=result.sources;if(!Array.isArray(researchSources)||!researchSources[0]?.primary)throw Error();sourcePicker.replaceChildren();for(const source of researchSources){const option=document.createElement("sl-option");option.value=source.primary?"primary":source.sourceId;option.textContent=source.label+(source.primary?" (workspace primary)":"");sourcePicker.append(option);}sourcePicker.value="primary";sourcePicker.disabled=false;chosenResearchSource=researchSources[0];await readResearchSource();}catch{sourceStatus.textContent="Source catalog unavailable; primary controls unchanged.";}
 }
 sourcePicker.addEventListener("sl-change",()=>{$("candidateResearchApprove").checked=false;chosenResearchSource=researchSources.find(s=>(s.primary?"primary":s.sourceId)===sourcePicker.value);void readResearchSource();});
 document.querySelector('a[href="#generatedWiki"]')?.addEventListener("click",()=>{if(researchSources[0]?.primary){sourcePicker.value="primary";chosenResearchSource=researchSources[0];void readResearchSource();}});
 $("candidateResearchRefresh").addEventListener("click",()=>void readResearchSource());
 async function bootstrap(){
  try{
   await Promise.all(["sl-input","sl-select","sl-option","sl-checkbox","sl-button"].map(n=>customElements.whenDefined(n)));
   const r=await fetch("/auth/session",{credentials:"same-origin",cache:"no-store",redirect:"error"}),session=await r.json();
   if(!r.ok||session.email!==null||!/^[A-Za-z0-9_-]{43}$/.test(session.csrf||""))throw Error("Sign in with owner password.");
   csrf=session.csrf;void window.PBGroupChat?.renderSavedContext(document.getElementById("selectedChatGroupContext"),csrf,"Researcher has its own repository selector. It does not run grouped jobs or schedules.");await refresh();await loadWiki();await loadResearchSources();
  }catch(error){status.textContent=error.message;csrf=null;}
 }
 void bootstrap();
})();
