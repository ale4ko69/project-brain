"use strict";
(()=>{
 const $=id=>document.getElementById(id),status=v=>{$("projectGroupStatus").textContent=v;};
 const node=(tag,text,cls)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(cls)e.className=cls;return e;};
 let csrf=null,busy=false,groups=[],sources=[],editing=null;
 async function post(action,data={}){const response=await fetch("/local/project-groups/"+action,{method:"POST",credentials:"same-origin",cache:"no-store",redirect:"error",headers:{"Content-Type":"application/json","X-AI-Brain-CSRF":csrf},body:JSON.stringify(data)});if(!response.ok)throw Error();const value=await response.json();if(value.retrievalEnabled!==false)throw Error();return value;}
 const selectable=s=>s.state!=="disabled";
 function controls(ready=true){for(const key of ["projectGroupSave","projectGroupRefresh","projectGroupMain","projectGroupRelated","projectGroupLabel"])$(key).disabled=busy||!ready;$("projectGroupSave").disabled=busy||!ready||sources.filter(selectable).length<2;}
 const name=s=>s.label===s.slug?s.label:s.label+" ("+s.slug+")";
 const mode=s=>s.indexMode+" · "+s.indexStatus;
 function sourceRow(id,primary){
  const row=node("li",undefined,"project-group-source"),source=sources.find(s=>s.sourceId===id);
  row.append(node("strong",(primary?"Main: ":"Related: ")+(source?name(source):"Unavailable source")));
  if(source){row.append(node("span",[source.kind,source.branch||null,source.indexMode,source.state,source.indexStatus,source.selectedAccess].filter(Boolean).join(" · "),"project-group-source-status"));const ref=node("span","Pinned repository revision: ","project-group-source-ref");ref.append(node("code",source.ref));row.append(ref);}
  return row;
 }
 function preview(){
  const host=$("projectGroupSelection"),main=$("projectGroupMain").value,related=$("projectGroupRelated").value,ids=[main,...(Array.isArray(related)?related:[])].filter(Boolean);host.replaceChildren();host.hidden=!ids.length;if(!ids.length)return;
  const list=node("ul",undefined,"project-group-sources");for(const id of ids)list.append(sourceRow(id,id===main));host.append(node("h4","Selected sources"),list);
 }
 function options(picker,{related=false,selected=[]}={}){
  // Retain the original locally rendered Shoelace expand-icon slot.
  const glyph=picker.querySelector('[slot="expand-icon"]'),rows=sources.filter(s=>selectable(s)&&(!related||s.sourceId!==$("projectGroupMain").value));picker.replaceChildren();if(glyph)picker.append(glyph);
  for(const row of rows){const o=node("sl-option",name(row)+" · "+mode(row));o.value=row.sourceId;picker.append(o);}
  const allowed=selected.filter(id=>rows.some(row=>row.sourceId===id));picker.value=related?allowed:allowed[0]??"";
 }
 function reset(){editing=null;$("projectGroupLabel").value="";options($("projectGroupMain"));options($("projectGroupRelated"),{related:true});$("projectGroupSave").textContent="Create group";$("projectGroupCancel").hidden=true;preview();}
 function confirmArchive(group,trigger){return new Promise(resolve=>{
  const dialog=$("archiveProjectGroupDialog");let approved=false;
  $("archiveProjectGroupMessage").textContent='Archive "'+group.label+'"? The group and its name remain reserved; source indexes and permissions are unchanged.';
  const cancel=()=>dialog.hide(),confirm=()=>{approved=true;dialog.hide();};
  $("archiveProjectGroupCancel").addEventListener("click",cancel);$("archiveProjectGroupConfirm").addEventListener("click",confirm);
  dialog.addEventListener("sl-after-hide",()=>{$("archiveProjectGroupCancel").removeEventListener("click",cancel);$("archiveProjectGroupConfirm").removeEventListener("click",confirm);trigger.focus();resolve(approved);},{once:true});dialog.show();
 });}
 function render(){
  const host=$("projectGroupList");host.replaceChildren();
  for(const group of groups){
   const box=node("section",undefined,"local-workload project-group-card"),list=node("ul",undefined,"project-group-sources");
   box.append(node("h4",group.label),node("p",group.state+" · revision "+group.version,"project-group-state"));
   for(const id of group.sourceIds)list.append(sourceRow(id,id===group.mainSourceId));box.append(list);
   if(group.state==="active"){
    const edit=node("sl-button","Edit"),archive=node("sl-button","Archive"),actions=node("div",undefined,"local-actions");edit.variant="neutral";archive.variant="danger";
    edit.addEventListener("click",()=>{if(busy)return;editing=group;$("projectGroupLabel").value=group.label;options($("projectGroupMain"),{selected:[group.mainSourceId]});options($("projectGroupRelated"),{related:true,selected:group.sourceIds.filter(id=>id!==group.mainSourceId)});$("projectGroupSave").textContent="Save group";$("projectGroupCancel").hidden=false;preview();status("Choose sources explicitly. Unavailable sources must be replaced before saving.");});
    archive.addEventListener("click",async()=>{if(busy)return;busy=true;controls();try{if(!await confirmArchive(group,archive))return;await post("archive",{id:group.id,version:group.version});await refresh();status("Group archived. Source indexes unchanged.");}catch{status("Group unavailable or changed. Refresh.");}finally{busy=false;controls();}});
    actions.append(edit,archive);box.append(actions);
   }
   host.append(box);
  }
 }
 async function refresh(){const result=await post("list");if(!Array.isArray(result.groups)||!Array.isArray(result.sources))throw Error();groups=result.groups;sources=result.sources;const cap=$("projectGroupCapability");if(cap)cap.textContent=result.groupChatEnabled===true?"In Chat, select an active group for retrieval across its approved repository snapshots. When configured and available, group AI answers can be selected explicitly. No source is scanned again.":"This is organization only; grouped search and Chat are not enabled.";reset();render();}
 $("projectGroupMain").addEventListener("sl-change",()=>{const value=$("projectGroupRelated").value;options($("projectGroupRelated"),{related:true,selected:Array.isArray(value)?value:[]});preview();});
 $("projectGroupRelated").addEventListener("sl-change",preview);
 $("projectGroupCancel").addEventListener("click",reset);
 $("projectGroupRefresh").addEventListener("click",async()=>{if(busy)return;busy=true;controls();try{await refresh();status("Group settings refreshed.");}catch{status("Group settings unavailable.");}finally{busy=false;controls();}});
 $("projectGroupForm").addEventListener("submit",async e=>{e.preventDefault();if(busy||!csrf)return;const main=$("projectGroupMain").value,related=$("projectGroupRelated").value;if(!main||!Array.isArray(related)||related.length<1||related.length>7||related.includes(main)){status("Choose one main and one to seven related sources.");return;}busy=true;controls();try{const data={label:$("projectGroupLabel").value.trim().normalize("NFC"),mainSourceId:main,sourceIds:[main,...related]};await post(editing?"update":"create",editing?{...data,id:editing.id,version:editing.version}:data);await refresh();status("Group saved. Source indexes and permissions unchanged.");}catch{status("Group unavailable, invalid or changed. Refresh.");}finally{busy=false;controls();}});
 void(async()=>{try{const r=await fetch("/auth/session",{credentials:"same-origin",cache:"no-store"});if(!r.ok)throw Error();csrf=(await r.json()).csrf;if(!csrf)throw Error();await refresh();controls();status("Manage project groups.");}catch{csrf=null;controls(false);status("Password-authenticated owner required; groups unavailable.");}})();
})();
