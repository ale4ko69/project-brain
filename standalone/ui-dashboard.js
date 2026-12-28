"use strict";
(()=>{
 const el=id=>document.getElementById(id),status=el("dashboardStatus"),refresh=el("dashboardRefresh"),content=el("dashboardContent");let csrf=null,busy=false;
 function node(tag,cls,text){const e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=String(text);return e;}
 const show=v=>v==null?"Not available":typeof v==="number"?v.toLocaleString("en-US"):String(v);
 function rows(id,items){const host=el(id);host.replaceChildren();for(const [label,value] of items){const row=node("div","demo-admin-row");row.append(node("span","demo-admin-label",label),node("span","demo-admin-value",show(value)));host.append(row);}}
 const statusRows=(label,values)=>Object.entries(values||{}).map(([state,n])=>[label+" · "+state,n]);
 function workload(id,data){
  const usage=data.usage,b=data.budget;
  rows(id,[["Configured",data.enabled?"Enabled":"Disabled"],["Local credential",data.credentialConfigured?"Present":"Not configured"],["External verification","Not checked"],["Configured requests/day",b?.perDeployment],["Configured per principal/day",b?.perPrincipal],["Configured token budget/day",b?.maxDailyTokens],["Usage ledger",usage.ledgerAvailable?"Recorded":"Not created"],["Attempts today",usage.attempts],["Complete",usage.complete],["Failed",usage.failed],["Reserved today",usage.reserved],["Outstanding reservations (all dates)",usage.activeAllDays],["Requests with measured tokens",usage.measuredRequests],["Reported input tokens",usage.inputTokens],["Reported output tokens",usage.outputTokens],["Requests with measured cache",usage.cachedMeasuredRequests],["Reported cached input tokens",usage.cachedInputTokens],["Requests with reservation bounds",usage.reservationBoundRequests],["Reserved token bounds",usage.reservedTokenBounds]]);
 }
 function render(d){
  el("dashboardSourceScope").textContent="Dashboard source: "+d.source.slug+" (workspace primary). Index and Researcher figures below apply to this exact primary source; workload usage and runtime are workspace-wide.";
  const host=el("dashboardCards");host.replaceChildren();for(const [label,value] of [["Indexed files",d.index.files],["Graph nodes",d.index.graphNodes],["Graph edges",d.index.graphEdges],["Vector chunks",d.vectors.count]]){const card=node("div","demo-admin-card demo-kpi");card.append(node("div","db-kpi-label",label),node("div","demo-kpi-value",show(value)));host.append(card);}
  rows("dashboardIndex",[["Source",d.source.slug],["Source type",d.source.kind],["Pinned revision",d.source.ref],["Index state",d.index.state],["Indexed FTS pages",d.index.ftsPages],["CodeGraph symbols",d.index.graphSymbols],["Typed symbol relations",d.index.typedRelations],["Vector mode",d.vectors.mode],["Vector status",d.vectors.status],["Index comparison baseline",d.index.baselineAvailable==null?null:d.index.baselineAvailable?"Previous published snapshot":"Initial snapshot / no previous baseline"],...statusRows("Index change",d.index.changes)]);
  el("dashboardUsageDay").textContent="Usage day (UTC): "+d.usageDayUtc;workload("dashboardChat",d.workloads.chat);workload("dashboardResearcher",d.workloads.researcher);
  const r=d.researcher,w=r.worker;rows("dashboardScheduler",[["Worker",w.state],["Last tick outcome",w.lastTick],["Last checked",w.lastCheckedAt==null?null:new Date(w.lastCheckedAt).toISOString()],...statusRows("Jobs",r.jobs),...statusRows("Schedules",r.schedules),...statusRows("Occurrences",r.occurrences)]);
  rows("dashboardRuntime",[["Process uptime (seconds)",d.runtime.uptimeSeconds],["Process RSS memory (bytes)",d.runtime.rssBytes],["Checked at (UTC)",d.checkedAt]]);content.hidden=false;
 }
 async function load(){
  if(busy||!csrf)return;busy=true;refresh.disabled=true;content.hidden=true;status.textContent="Checking current status…";
  try{const response=await fetch("/local/dashboard/status",{method:"POST",headers:{"Content-Type":"application/json","X-AI-Brain-CSRF":csrf},credentials:"same-origin",cache:"no-store",redirect:"error",body:"{}"});
   if(!response.ok)throw Error();render(await response.json());status.textContent="Status updated.";
  }catch{content.hidden=true;status.textContent="Dashboard unavailable. Reauthenticate with the owner password or refresh manually.";}
  finally{busy=false;refresh.disabled=false;}
 }
 refresh.addEventListener("click",load);
 (async()=>{try{const response=await fetch("/auth/session",{credentials:"same-origin",cache:"no-store",redirect:"error"});const data=await response.json();if(!response.ok||data.status!=="authenticated"||!/^[A-Za-z0-9_-]{43}$/.test(data.csrf||""))throw Error();csrf=data.csrf;void window.PBGroupChat?.renderSavedContext(document.getElementById("selectedChatGroupContext"),csrf,"Dashboard statistics below remain workspace-primary or workspace-wide, not group aggregates.");await load();}catch{status.textContent="Sign in with the local owner password to view the dashboard.";}})();
})();
