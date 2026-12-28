"use strict";
(()=>{
 const $=id=>document.getElementById(id),roles=["chat","researcher"],cards=new Map();
 let csrf=null;
 const status=$("settingsStatus"),change=$("changePassword");
 const setText=(id,value)=>{$(id).textContent=String(value??"Unavailable");};
 async function post(url,body){
  if(!csrf)throw Error("Authentication required");
  const response=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json","X-AI-Brain-CSRF":csrf},credentials:"same-origin",cache:"no-store",redirect:"error",body:JSON.stringify(body)});
  const data=await response.json();
  if(response.status===401){csrf=null;location.replace("/login");throw Error("Sign in required");}
  if(!response.ok)throw Error(typeof data.error==="string"?data.error:"Settings unavailable");
  return data;
 }
 function defaults(role){return {provider:"openai-compatible",model:"",endpoint:"",credential:"environment",timeoutMs:15000,allowHttpLoopback:false,budget:{perDeployment:role==="chat"?20:10,perPrincipal:role==="chat"?20:10,maxInputTokens:8192,maxOutputTokens:1024,maxDailyTokens:24000}};}
 function field(card,name){return card.element.querySelector('[data-field="'+name+'"]');}
 function value(card,name){return String(field(card,name).value??"");}
 function number(card,name){const raw=value(card,name);if(!/^\d+$/.test(raw)||!Number.isSafeInteger(Number(raw)))throw Error("Enter whole numbers for the timeout and all budgets.");return Number(raw);}
 function credentialHint(card){card.element.querySelector(".credential-hint").textContent=value(card,"credential")==="private-file"?"Supply the credential only in <private runtime>/credentials/"+card.role+".credential (owner-only directory 0700, regular file 0600).":"Supply "+(card.role==="chat"?"CHAT_AI_API_KEY":"RESEARCHER_AI_API_KEY")+" in the server process environment. Restart after changing it. No key is shown or sent to the browser.";}
 function apply(card,data){
  card.version=data.version;card.enabled=data.enabled===true;
  const settings=card.enabled?data:defaults(card.role);
  for(const key of ["provider","model","endpoint","credential","timeoutMs"])field(card,key).value=String(settings[key]??"");
  field(card,"allowHttpLoopback").checked=settings.allowHttpLoopback===true;
  for(const key of ["perDeployment","perPrincipal","maxInputTokens","maxOutputTokens","maxDailyTokens"])field(card,key).value=String(settings.budget[key]);
  card.element.querySelector(".workload-state").textContent=card.enabled?
   (data.credentialConfigured?"Configuration saved; local credential present.":"Configuration saved; local credential missing or invalid.")+(data.runtimeEnabled?(card.role==="chat"?" Chat ready for complete grounded responses.":" Researcher ready for explicit manual file jobs.")+(Number.isSafeInteger(data.remainingRequests)?" "+(data.tokenBudgetAvailable===false?0:data.remainingRequests)+" effective requests remaining today.":""):" Runtime unavailable.")+" No external verification."+(card.role==="researcher"?" Scheduled worker: "+(data.scheduleWorkerEnabled?data.scheduleWorkerState:"disabled by operator")+".":""):
   "Configuration disabled. Runtime disabled; no external verification."+(card.role==="researcher"?" Scheduled worker: "+(data.scheduleWorkerEnabled?data.scheduleWorkerState:"disabled by operator")+".":"");
  card.save.disabled=false;card.disable.disabled=!card.enabled;credentialHint(card);
 }
 function payload(card){
  return {enabled:true,provider:value(card,"provider"),model:value(card,"model").trim(),endpoint:value(card,"endpoint").trim(),credential:value(card,"credential"),allowHttpLoopback:field(card,"allowHttpLoopback").checked===true,timeoutMs:number(card,"timeoutMs"),budget:{perDeployment:number(card,"perDeployment"),perPrincipal:number(card,"perPrincipal"),maxInputTokens:number(card,"maxInputTokens"),maxOutputTokens:number(card,"maxOutputTokens"),maxDailyTokens:number(card,"maxDailyTokens")}};
 }
 async function save(card,disable=false){
  if(!csrf||card.busy)return;card.message.textContent="";
  let settings;try{settings=disable?{enabled:false}:payload(card);}catch(error){card.message.textContent=error.message;return;}
  card.busy=true;card.save.disabled=true;card.disable.disabled=true;
  try{const data=await post("/local/settings/save",{role:card.role,version:card.version,settings});apply(card,data.workloads[card.role]);card.message.textContent=disable?"Configuration disabled.":"Configuration saved locally. No external request was sent.";}
  catch(error){card.message.textContent=error.message;}
  finally{card.busy=false;card.save.disabled=!csrf;card.disable.disabled=!csrf||!card.enabled;}
 }
 function setupCards(){
  for(const role of roles){
   const element=$("workloadTemplate").content.firstElementChild.cloneNode(true);$("workloadCards").append(element);
   const card={role,element,version:0,enabled:false,busy:false,save:element.querySelector(".save-workload"),disable:element.querySelector(".disable-workload"),message:element.querySelector(".workload-message")};cards.set(role,card);
   element.querySelector(".workload-title").textContent=role==="chat"?"Chat":"Researcher";
   field(card,"perDeployment").max=role==="chat"?"1000":"100";
   element.querySelector("form").addEventListener("submit",event=>{event.preventDefault();void save(card);});
   card.disable.addEventListener("click",()=>void save(card,true));
   field(card,"credential").addEventListener("sl-change",()=>credentialHint(card));
   field(card,"provider").addEventListener("sl-change",()=>{if(value(card,"provider")==="openai"&&!value(card,"endpoint"))field(card,"endpoint").value="https://api.openai.com/v1/chat/completions";});
  }
 }
 function applySource(data){
  setText("sourceSlug",data.source.slug);setText("sourceKind",data.source.kind==="local-folder"?"Local documentation folder":"Git commit");setText("sourceRef",data.source.ref);setText("sourceStatus",data.source.indexStatus);setText("vectorMode",data.source.vectorMode);const manifest=data.source.indexChanges;setText("indexChanges",manifest?(manifest.baselineAvailable?"Changes since previous published revision: ":"Initial manifest: ")+Object.entries(manifest.counts).map(([key,n])=>n+" "+key).join(", ")+". "+manifest.fileCount+" files."+(manifest.ftsDelta?" FTS: "+manifest.ftsDelta.inserted+" inserted, "+manifest.ftsDelta.updated+" updated, "+manifest.ftsDelta.removed+" removed, "+manifest.ftsDelta.unchanged+" reused.":"")+(manifest.graphParse?" Graph syntax: "+manifest.graphParse.parsed+" unique parser inputs, "+manifest.graphParse.reused+" descriptor reuses, "+manifest.graphParse.skipped+" skipped Python files.":""):"Unavailable");const health=data.source.vectorHealth;setText("vectorHealth",health?(health.status+(health.model?" · Expected "+health.model+" · "+health.dimensions+" dimensions":"")+(Number.isSafeInteger(health.count)?" · "+health.count+" indexed vectors":"")+(health.indexChanges?" · "+health.indexChanges.embedded+" embedded, "+health.indexChanges.reused+" reused":"")):"Unavailable");
  setText("authMethod",data.authentication.method==="local-owner-password"?"Local owner password":"Unavailable");
 }
 async function bootstrap(){
  try{
   await Promise.all(["sl-input","sl-select","sl-option","sl-checkbox","sl-button"].map(name=>customElements.whenDefined(name)));setupCards();
   const response=await fetch("/auth/session",{credentials:"same-origin",cache:"no-store",redirect:"error"}),session=await response.json();
   if(response.status===401){location.replace("/login");return;}
   if(!response.ok||session.status!=="authenticated"||!/^[A-Za-z0-9_-]{43}$/.test(session.csrf||""))throw Error("Authentication unavailable.");
   csrf=session.csrf;void window.PBGroupChat?.renderSavedContext(document.getElementById("selectedChatGroupContext"),csrf,"Settings manage the workspace and groups; Chat selection does not change owner permissions.");const data=await post("/local/settings/get",{});for(const role of roles)apply(cards.get(role),data.workloads[role]);applySource(data);change.disabled=false;status.textContent="Settings loaded locally. No provider verification was performed.";
  }catch(error){status.textContent="Unable to load settings. Reload to retry.";csrf=null;}
 }
 $("passwordChange").addEventListener("submit",async event=>{
  event.preventDefault();if(!csrf||change.disabled)return;
  const current=$("currentPassword"),next=$("newPassword"),confirmation=$("confirmPassword"),message=$("passwordStatus");
  const currentPassword=current.value,password=next.value,match=confirmation.value;
  current.value="";next.value="";confirmation.value="";
  if(password!==match||[...password].length<15||[...password].length>128){message.textContent="New passwords must match and contain 15–128 characters. Enter all fields again.";return;}
  change.disabled=true;message.textContent="Changing password…";
  try{
   const response=await fetch("/auth/local/password/change",{method:"POST",headers:{"Content-Type":"application/json","X-AI-Brain-CSRF":csrf},credentials:"same-origin",cache:"no-store",redirect:"error",body:JSON.stringify({currentPassword,password})});
   if(!response.ok||(await response.json()).status!=="sign-in-required")throw Error("Password change unavailable");
   csrf=null;location.replace("/login");
  }
  catch{message.textContent="Password change unavailable. Check the current password and try again.";}
  finally{change.disabled=!csrf;}
 });
 void bootstrap();
})();
