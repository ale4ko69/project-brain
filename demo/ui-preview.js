"use strict";
(()=>{
 const el=id=>document.getElementById(id), messages=el("chatMessages"), input=el("chatInput"), token=el("demoToken"), button=el("btnSend"), mode=el("previewMode");
 let busy=false,sessionGeneration=0,controller=null,authMode="checking",csrf=null,role=null;
 token.disabled=true;button.disabled=true;
 function element(tag,cls,text){const node=document.createElement(tag);if(cls)node.className=cls;if(text!=null)node.textContent=text;return node;}
 function appendMessage(kind,text){
  const welcome=messages.querySelector(".welcome-message");if(welcome)welcome.remove();
  const wrapper=element("div","message message-"+kind),bubble=element("div","message-bubble",text);
  wrapper.append(bubble);messages.append(wrapper);messages.scrollTop=messages.scrollHeight;return bubble;
 }
 function render(result){
  const ai=result.status==="grounded-ai";
  const bubble=appendMessage("assistant",ai?String(result.answer||""):(result.status==="no-evidence"?"No permitted evidence found.":"Retrieval-only: excerpts below are relevant source evidence, not an AI-generated answer."));
  const type=element("div","preview-meta",ai?"AI answer · "+String(result.provider||"")+" / "+String(result.model||""):"Retrieval mode · "+String(result.vectorMode||"not reported"));
  bubble.append(type);mode.textContent=type.textContent;
  for(const citation of result.citations||[]){
   if(typeof citation.path!=="string")continue;
   const details=element("details","preview-citation"),title=element("summary","",citation.path),excerpt=element("pre","",String(citation.excerpt||""));
   details.append(title,excerpt);bubble.append(details);
  }
  if(result.retrievalSources){
   const counts="FTS: "+(result.retrievalSources.fts||[]).length+" · Vector: "+(result.retrievalSources.vector||[]).length;
   bubble.append(element("div","preview-meta",counts));
  }
  if(Array.isArray(result.graph)&&result.graph.length){
   const details=element("details","preview-citation"),title=element("summary","","Module relationships ("+result.graph.length+")");
   details.append(title);for(const edge of result.graph)details.append(element("div","preview-meta",String(edge.source)+" → "+String(edge.target)));
   bubble.append(details);
  }
  messages.scrollTop=messages.scrollHeight;
 }
 function reset(clearToken){
  sessionGeneration++;if(controller)controller.abort();if(clearToken)token.value="";
  messages.replaceChildren();const welcome=element("div","welcome-message");
  welcome.append(element("h2","","Welcome to Project Brain"),element("p","","Ask about the approved AI Agent Fabric source."));messages.append(welcome);mode.textContent="Awaiting response";
 }
 el("chatList").append(element("div","preview-nav-note","Local conversation only. History is not saved."));
 el("btnNewChat").addEventListener("click",()=>reset(false));
 el("logoutForm").addEventListener("submit",async event=>{event.preventDefault();if(authMode==="otp"&&csrf){try{await authPost("/auth/logout",{});}catch{}csrf=null;role=null;el("otpPanel").hidden=false;el("otpStart").hidden=false;el("otpVerify").hidden=true;el("invitePanel").hidden=true;el("authBanner").textContent="Email OTP required";button.disabled=true;}reset(true);});
 el("sidebarToggle").addEventListener("click",()=>{const layout=el("chatLayout"),collapsed=layout.classList.toggle("is-collapsed");el("sidebarToggle").setAttribute("aria-expanded",String(!collapsed));});
 el("chatComposerForm").addEventListener("submit",async event=>{
  event.preventDefault();if(busy)return;
  const question=input.value.trim(),credential=token.value.trim();
  if(authMode==="otp"&&!csrf){appendMessage("error","Verify your email first.");return;}
  if(authMode!=="otp"&&authMode!=="token"){appendMessage("error","Authentication unavailable.");return;}
  if(authMode==="token"&&!/^[a-f0-9]{64}$/.test(credential)){appendMessage("error","Enter the temporary VM demo token.");token.focus();return;}
  if(!question)return;
  busy=true;button.disabled=true;input.value="";const generation=sessionGeneration;controller=new AbortController();
  appendMessage("user",question);mode.textContent="Searching approved source…";
  try{
   const response=await fetch("/search",{method:"POST",headers:{"Content-Type":"application/json",...(authMode==="otp"?{"X-AI-Brain-CSRF":csrf}:{"Authorization":"Bearer "+credential})},body:JSON.stringify({question}),signal:controller.signal,cache:"no-store",redirect:"error"});
   const result=await response.json();if(generation!==sessionGeneration)return;
   if(!response.ok){appendMessage("error",String(result.error||"Source unavailable"));mode.textContent="Unavailable";return;}
   render(result);
  }catch{if(generation===sessionGeneration){appendMessage("error","Request unavailable.");mode.textContent="Unavailable";}}
  finally{busy=false;button.disabled=authMode==="otp"&&!csrf||authMode==="checking"||authMode==="unavailable";controller=null;input.focus();}
 });
 async function authPost(path,data){
  const response=await fetch(path,{method:"POST",headers:{"Content-Type":"application/json",...(csrf?{"X-AI-Brain-CSRF":csrf}:{})},body:JSON.stringify(data),credentials:"same-origin",cache:"no-store",redirect:"error"});
  const result=await response.json();if(!response.ok)throw Error(String(result.error||"Authentication unavailable"));return result;
 }
 async function loadAuth(){
  try{
   const response=await fetch("/auth/status",{cache:"no-store",redirect:"error"}),result=await response.json();
   if(response.ok&&result.status==="available"&&result.method==="email-otp"){
    authMode="otp";el("previewTokenLabel").hidden=true;token.value="";el("otpPanel").hidden=false;el("authBanner").textContent="Email OTP required";button.disabled=true;
   }else if(response.status===503&&result.status==="not-provisioned"){
    authMode="token";token.disabled=false;button.disabled=false;el("authBanner").textContent="Email OTP not provisioned; private temporary token only";
   }else throw Error("Unknown authentication mode");
  }catch{authMode="unavailable";button.disabled=true;el("authBanner").textContent="Authentication unavailable";}
 }
 el("otpStart").addEventListener("submit",async event=>{event.preventDefault();if(authMode!=="otp")return;try{await authPost("/auth/start",{email:el("otpEmail").value,language:"en"});el("otpVerify").hidden=false;el("otpStatus").textContent="If eligible, a code will arrive by email.";}catch{el("otpStatus").textContent="Authentication unavailable."; }});
 el("otpResend").addEventListener("click",async()=>{try{await authPost("/auth/resend",{});el("otpStatus").textContent="If eligible, a new code will arrive.";}catch{el("otpStatus").textContent="Authentication unavailable.";}});
 el("otpVerify").addEventListener("submit",async event=>{event.preventDefault();try{const result=await authPost("/auth/verify",{code:el("otpCode").value});if(!/^[A-Za-z0-9_-]{43}$/.test(result.csrf||"")||!["admin","demo"].includes(result.role))throw Error("Invalid session");csrf=result.csrf;role=result.role;el("otpCode").value="";el("otpPanel").hidden=true;el("invitePanel").hidden=role!=="admin";el("authBanner").textContent="Verified email · "+role;button.disabled=false;if(role==="admin")await refreshInvites();}catch{el("otpStatus").textContent="Code invalid or authentication unavailable.";}});
 async function refreshInvites(){
  if(role!=="admin")return;
  try{const result=await authPost("/auth/invitations/list",{}),list=el("inviteList");list.replaceChildren();for(const invite of result.invitations||[]){
    const row=element("div","preview-invite-row",invite.email+" · "+(invite.active?"active":"revoked")+" · "+new Date(invite.expiresAt).toLocaleString()+" · "+invite.dailyLimit+"/day");
    const revoke=element("button","","Revoke");revoke.type="button";revoke.disabled=!invite.active;revoke.addEventListener("click",async()=>{if(!confirm("Revoke this invitation?"))return;try{await authPost("/auth/invitations/revoke",{email:invite.email});await refreshInvites();}catch{el("inviteStatus").textContent="Revocation failed.";}});row.append(revoke);list.append(row);
  }}catch{el("inviteStatus").textContent="Invitation list unavailable.";}
 }
 el("inviteRefresh").addEventListener("click",refreshInvites);
 el("inviteCreate").addEventListener("submit",async event=>{event.preventDefault();if(role!=="admin")return;if(!confirm("Allow this email to request OTP? No email is sent by this action."))return;try{await authPost("/auth/invitations/create",{email:el("inviteEmail").value,ttlDays:Number(el("inviteDays").value),dailyLimit:Number(el("inviteLimit").value)});el("inviteStatus").textContent="Invitation saved.";await refreshInvites();}catch{el("inviteStatus").textContent="Invitation not saved."; }});
 loadAuth();
 input.addEventListener("keydown",event=>{if(event.key==="Enter"&&!event.shiftKey){event.preventDefault();el("chatComposerForm").requestSubmit();}});
})();