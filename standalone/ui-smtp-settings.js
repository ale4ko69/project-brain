"use strict";
(()=>{
 const $=id=>document.getElementById(id),summary=$("smtpStatus"),message=$("smtpMessage");
 let csrf=null,version=0,info=null,busy=false,pending=false;
 const buttons=["smtpSave","smtpDiscard","smtpDisable","smtpSend","smtpResend","smtpVerify"];
 function enable(){
  const ready=!!csrf&&!!info&&!busy,hasCandidate=ready&&info.candidate?.credentialConfigured===true;
  $("smtpSave").disabled=!ready||!info.ownerEmail;$("smtpDiscard").disabled=!ready||!info.candidate;$("smtpDisable").disabled=!ready||!info.active;
  $("smtpSend").disabled=!hasCandidate;$("smtpResend").disabled=!hasCandidate||!pending;$("smtpVerify").disabled=!hasCandidate||!pending;
 }
 function credentialHint(){
  $("smtpCredentialHint").textContent=($("smtpCredential").value==="private-file"?"Store password only in <private runtime>/credentials/smtp.credential (0700 directory, 0600 file).":"Set SMTP_AUTH_PASSWORD in the local server environment; restart after changing it.")+" Never enter the password here. Install optional SMTP runtime: npm ci --prefix shared/smtp-runtime --ignore-scripts.";
 }
 function apply(data){
  info=data;version=data.version;$("smtpMailbox").textContent=data.ownerEmail||"Not bound. Use the stopped-workspace command above.";
  const display=x=>!x?"None":x.credentialConfigured&&x.host?x.host+":"+x.port+" ("+x.tlsMode+")":"Unavailable (credential missing, changed or invalid)";
  $("smtpActive").textContent=display(data.active);$("smtpCandidate").textContent=display(data.candidate);
  summary.textContent=data.otpEnabled?"Email OTP available; password remains available.":data.restartRequired?"Verified and activated. Restart the workspace to enable Email OTP sign-in.":data.active?"Email OTP unavailable; password sign-in remains available.":"Not configured; no mail will be sent.";
  const form=data.candidate?.host?data.candidate:data.active?.host?data.active:{host:"",port:587,tlsMode:"starttls",sender:"",username:"",credential:"environment",timeoutMs:8000};
  for(const [field,key] of [["smtpHost","host"],["smtpPort","port"],["smtpTls","tlsMode"],["smtpSender","sender"],["smtpUsername","username"],["smtpCredential","credential"],["smtpTimeout","timeoutMs"]])$(field).value=String(form[key]??"");
  credentialHint();enable();
 }
 async function post(action,body){
  const r=await fetch("/local/settings/smtp/"+action,{method:"POST",headers:{"Content-Type":"application/json","X-AI-Brain-CSRF":csrf},credentials:"same-origin",cache:"no-store",redirect:"error",body:JSON.stringify(body)});
  const data=await r.json();if(!r.ok)throw Error(data.error||"Email settings unavailable");return data;
 }
 async function action(name,body={}){
  if(!csrf||busy)return;busy=true;enable();message.textContent="";
  try{
   const data=await post(name,{version,...body});
   if(name==="start"||name==="resend"){pending=true;message.textContent="Verification requested. If delivery succeeds, enter the code from the bound mailbox. Wait at least 60 seconds before resending.";}
   else {pending=false;apply(data);$("smtpCode").value="";message.textContent=name==="verify"?"Code verified. Candidate activated. Restart the workspace to enable the new Email OTP sign-in; password remains valid.":name==="save"?"Candidate saved. No mail sent.":name==="disable"?"Email OTP disabled; password sign-in retained.":"Candidate discarded.";}
  }catch(error){message.textContent=error.message;}
  finally{busy=false;enable();}
 }
 $("smtpForm").addEventListener("submit",e=>{e.preventDefault();if($("smtpSave").disabled)return;void action("save",{settings:{enabled:true,host:$("smtpHost").value.trim(),port:Number($("smtpPort").value),tlsMode:$("smtpTls").value,sender:$("smtpSender").value.trim(),username:$("smtpUsername").value,credential:$("smtpCredential").value,timeoutMs:Number($("smtpTimeout").value)}});});
 $("smtpVerifyForm").addEventListener("submit",e=>{e.preventDefault();if($("smtpVerify").disabled)return;const code=$("smtpCode").value;$("smtpCode").value="";if(!/^\d{6}$/.test(code)){message.textContent="Enter the six-digit code.";return;}void action("verify",{code});});
 for(const [id,name] of [["smtpDiscard","discard"],["smtpDisable","disable"],["smtpSend","start"],["smtpResend","resend"]])$(id).addEventListener("click",()=>{if(!$(id).disabled)void action(name);});
 $("smtpCredential").addEventListener("sl-change",credentialHint);
 async function load(){
  try{await Promise.all(["sl-input","sl-select","sl-button"].map(n=>customElements.whenDefined(n)));const r=await fetch("/auth/session",{credentials:"same-origin",cache:"no-store",redirect:"error"}),s=await r.json();if(!r.ok||!/^[A-Za-z0-9_-]{43}$/.test(s.csrf||""))throw Error("Sign in with owner password.");csrf=s.csrf;apply(await post("get",{}));}
  catch(error){summary.textContent=error.message;csrf=null;}
  enable();
 }
 void load();
})();
