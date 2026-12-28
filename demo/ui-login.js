"use strict";
function otpDigits(value){return String(value||"").replace(/[^0-9]/g,"").slice(0,6);}
function distributeOtp(values,start,input){const next=values.slice();const digits=otpDigits(input);for(let i=0;i<digits.length&&start+i<6;i++)next[start+i]=digits[i];return next;}
function clipboardOtp(value){return typeof value==="string"&&/^[0-9]{6}$/.test(value.trim())?value.trim():null;}
function collectOtp(values){const code=values.join("");return values.length===6&&values.every(v=>/^[0-9]$/.test(v))?code:null;}
if(typeof module!=="undefined"&&module.exports)module.exports={otpDigits,distributeOtp,collectOtp,clipboardOtp};
if(typeof document!=="undefined")(()=>{
 const el=id=>document.getElementById(id);
 // Browser-local presentation preference only; no account identity, OTP or credential.
 const offer=el("loginDemoOffer"),recovery=el("requestAccessRecovery"),offerKey="project-brain.demo-offer.dismissed-until.v2",legacyOfferKey="project-brain.demo-offer.dismissed-until.v1",offerTtl=180*86400000;
 function hideOffer(remember=false){if(offer)offer.hidden=true;if(recovery)recovery.hidden=false;
  if(remember)try{localStorage.setItem(offerKey,String(Date.now()+offerTtl));}catch{/* Storage unavailable: current page still hides the offer. */}}
 // v1 also saved an accidental dismissal merely on entering code mode.
 // Its intent cannot be recovered; start fresh rather than retain a false dismissal.
 let offerSeen=false;try{localStorage.removeItem(legacyOfferKey);const expiry=Number(localStorage.getItem(offerKey));offerSeen=Number.isSafeInteger(expiry)&&expiry>Date.now()&&expiry<=Date.now()+offerTtl;if(!offerSeen)localStorage.removeItem(offerKey);}catch{}
 if(offer){if(offerSeen)hideOffer();else offer.hidden=false;}
 el("loginDemoDismiss")?.addEventListener("click",()=>{hideOffer(true);el("otpEmail")?.focus();});
 const status=el("otpStatus"),cells=Array.from({length:6},(_,i)=>el("otpCode"+(i+1)));
 const values=()=>cells.map(cell=>cell.value);const resetCells=()=>{for(const cell of cells)cell.value="";};const clear=()=>{resetCells();cells[0].focus();};
 function fill(start,text){const digits=otpDigits(text);if(!digits){cells[start].value="";return;}if(digits.length===6)start=0;const next=distributeOtp(values(),start,digits);next.forEach((v,i)=>cells[i].value=v);cells[Math.min(5,start+digits.length)].focus();}
 cells.forEach((cell,i)=>{cell.addEventListener("input",()=>fill(i,cell.value));cell.addEventListener("paste",e=>{e.preventDefault();fill(i, e.clipboardData?.getData("text")||"");});cell.addEventListener("keydown",e=>{if(e.key==="Backspace"&&!cell.value&&i>0){e.preventDefault();cells[i-1].value="";cells[i-1].focus();}else if(e.key==="ArrowLeft"&&i>0){e.preventDefault();cells[i-1].focus();}else if(e.key==="ArrowRight"&&i<5){e.preventDefault();cells[i+1].focus();}});});
 let busy=false,clipboardEnabled=false,clipboardAway=false,clipboardReading=false,clipboardGeneration=0,clipboardBaseline=null,clipboardDenied=false,clipboardTimer=null,clipboardPermissionState=null,clipboardPermissionStatus=null,clipboardPromptAttempted=false,clipboardNeedsArm=false;const clipboardTried=new Set();
 const clipboardButton=el("otpClipboardFallback"),clipboardHint=el("otpClipboardHint");
 const clipboardScreen=()=>el("otpStart").hidden&&!el("otpVerify").hidden&&!el("emailMethod").hidden&&document.visibilityState==="visible"&&document.hasFocus()&&!el("accessRequestDialog")?.open;
 const digestCode=async code=>code==null?null:[...new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(code)))].map(n=>n.toString(16).padStart(2,"0")).join("");
 function clipboardMessage(message){clipboardHint.hidden=!message;clipboardHint.textContent=message;}
 function clipboardReset(){clearTimeout(clipboardTimer);clipboardTimer=null;clipboardEnabled=false;clipboardAway=false;clipboardReading=false;clipboardGeneration++;clipboardBaseline=null;clipboardNeedsArm=false;clipboardTried.clear();clipboardButton.hidden=true;clipboardMessage("");}
 function clipboardFallback(){clipboardEnabled=false;clipboardDenied=true;clipboardButton.hidden=!navigator.clipboard?.readText||!crypto.subtle;clipboardMessage("");}
 function observeClipboardPermission(state){
  if(state===clipboardPermissionState)return;
  const previous=clipboardPermissionState;clipboardPermissionState=state;
  if(state==="prompt"){clipboardPromptAttempted=false;if(previous!==null)clipboardNeedsArm=true;}
  else if(state==="granted"&&previous!==null){clipboardNeedsArm=true;clipboardDenied=false;}
  else if(state==="denied"){clipboardEnabled=false;clipboardNeedsArm=false;}
 }
 async function clipboardPermission(){try{const current=await navigator.permissions.query({name:"clipboard-read"});if(!clipboardPermissionStatus){clipboardPermissionStatus=current;current.addEventListener("change",()=>{observeClipboardPermission(current.state);clipboardReturn();});}observeClipboardPermission(current.state);return current.state;}catch{return null;}}
 async function clipboardCandidate({manual=false,arm=false}={}){
  if(!clipboardScreen()||busy||clipboardReading||!navigator.clipboard?.readText||!crypto.subtle)return;
  const generation=clipboardGeneration;clipboardReading=true;
  try{const permission=await clipboardPermission();if(generation!==clipboardGeneration||!clipboardScreen()||busy)return;if(permission==="denied"||!manual&&!arm&&permission!=="granted"||arm&&permission==="prompt"&&clipboardPromptAttempted){clipboardFallback();return;}if(permission==="prompt")clipboardPromptAttempted=true;const candidate=clipboardOtp(await navigator.clipboard.readText());const fingerprint=await digestCode(candidate);if(generation!==clipboardGeneration||!clipboardScreen()||busy)return;
   if(arm){clipboardBaseline=fingerprint;clipboardEnabled=true;clipboardDenied=false;clipboardNeedsArm=false;clipboardButton.hidden=true;clipboardMessage("Copy the six-digit code from your email, then return to this page.");return;}
   if(!candidate||clipboardTried.has(fingerprint)||clipboardTried.size>=5||!manual&&fingerprint===clipboardBaseline){if(manual)clipboardMessage("No new six-digit verification code found. Copy the code or paste it manually.");return;}
   clipboardEnabled=true;clipboardDenied=false;clipboardNeedsArm=false;clipboardButton.hidden=true;clipboardTried.add(fingerprint);fill(0,candidate);if(clipboardScreen())el("otpVerify").requestSubmit();
  }catch{if(generation===clipboardGeneration)clipboardFallback();}finally{if(generation===clipboardGeneration)clipboardReading=false;}
 }
 async function clipboardArm(){
  clipboardNeedsArm=true;if(!clipboardScreen()||busy||clipboardReading)return;
  if(!navigator.clipboard?.readText||!crypto.subtle){clipboardNeedsArm=false;clipboardFallback();return;}
  const generation=clipboardGeneration,permission=await clipboardPermission();if(generation!==clipboardGeneration||!clipboardScreen()||busy||clipboardReading)return;
  clipboardNeedsArm=false;if(permission==="denied"||permission==="prompt"&&clipboardPromptAttempted||permission===null&&clipboardDenied){clipboardFallback();return;}
  await clipboardCandidate({arm:true});
 }
 clipboardButton.addEventListener("click",()=>{if(!clipboardScreen()||busy)return;void clipboardCandidate({manual:true});});
 function clipboardLeft(){if(!el("otpVerify").hidden)clipboardAway=true;}
 function clipboardReturn(){if(el("otpVerify").hidden)return;clearTimeout(clipboardTimer);const generation=clipboardGeneration;clipboardTimer=setTimeout(async()=>{if(generation!==clipboardGeneration||!clipboardScreen()||busy||clipboardReading)return;const permission=await clipboardPermission();if(generation!==clipboardGeneration||!clipboardScreen()||busy||clipboardReading)return;if(permission==="denied"){clipboardFallback();return;}if(clipboardNeedsArm){clipboardAway=false;void clipboardArm();return;}if(clipboardEnabled&&clipboardAway){clipboardAway=false;void clipboardCandidate();}},180);}
 window.addEventListener("blur",clipboardLeft);window.addEventListener("focus",clipboardReturn);document.addEventListener("visibilitychange",()=>{if(document.visibilityState!=="visible")clipboardLeft();else clipboardReturn();});
 function feedback(target,message,state="info"){target.textContent=message;target.dataset.state=message?state:"";}
 function select(method){const email=method==="email";el("methodEmail").setAttribute("aria-selected",String(email));el("methodGithub").setAttribute("aria-selected",String(!email));el("emailMethod").hidden=!email;el("githubMethod").hidden=email;feedback(status,"");}
 el("methodEmail").addEventListener("click",()=>select("email"));function showCode(){clipboardReset();el("otpStart").hidden=true;el("otpVerify").hidden=false;clear();void clipboardArm();}el("otpResume").addEventListener("click",()=>{if(busy)return;showCode();feedback(status,"Enter the code already sent to this browser. No new email has been sent.");});el("otpNewCode").addEventListener("click",()=>{if(busy)return;clipboardReset();resetCells();el("otpVerify").hidden=true;el("otpStart").hidden=false;feedback(status,"");el("otpEmail").focus();});
 async function send(path,data){
  if(busy)return null;busy=true;
  try{const response=await fetch(path,{method:"POST",headers:{"Content-Type":"application/json"},credentials:"same-origin",cache:"no-store",redirect:"error",body:JSON.stringify(data)});const result=await response.json();if(!response.ok)throw Object.assign(Error("Authentication failed"),{code:result?.code});return result;}
  finally{busy=false;}
 }
 el("otpStart").addEventListener("submit",async e=>{e.preventDefault();try{if(await send("/auth/start",{email:el("otpEmail").value,language:"en"})){showCode();feedback(status,"If eligible, a verification code will arrive by email.");}}catch{feedback(status,"Authentication unavailable.","error");}});
 el("otpVerify").addEventListener("submit",async e=>{e.preventDefault();try{const code=collectOtp(values());if(!code){feedback(status,"Enter all six digits.","error");return;}const result=await send("/auth/verify",{code});if(result?.status==="authenticated"){hideOffer(true);location.replace("/");}}catch(e){if(e.code==="challenge-unavailable"){clipboardReset();clear();}feedback(status,e.code==="challenge-unavailable"?"This verification session has expired or is unavailable. Request a new code.":e.code==="unavailable"?"Authentication service is temporarily unavailable. Please try again later.":"Code could not be verified. Check the code or request a new one.","error");}});
 const accessDialog=el("accessRequestDialog");
 if(accessDialog){
  const openAccess=async()=>{await Promise.all([customElements.whenDefined("sl-dialog"),customElements.whenDefined("sl-input"),customElements.whenDefined("sl-textarea")]);accessDialog.show();};
  el("requestAccessOpen").addEventListener("click",openAccess);recovery?.addEventListener("click",openAccess);
  el("requestAccessCancel").addEventListener("click",()=>accessDialog.hide());
  el("requestAccessSubmit").addEventListener("click",async()=>{const e=el("accessEmail"),m=el("accessMessage");if(!e.reportValidity()||!m.reportValidity())return;try{const result=await send("/auth/access-request",{email:e.value,message:m.value,website:el("accessWebsite").value});if(result?.status==="received"){feedback(el("accessRequestStatus"),"If eligible, your request will be reviewed by the project administrator. You can sign in when access is granted.");m.value="";}else if(result)feedback(el("accessRequestStatus"),"Request unavailable. Please try later.","error");}catch{feedback(el("accessRequestStatus"),"Request unavailable. Please try later.","error");}});
 } el("otpResend").addEventListener("click",async()=>{try{if(await send("/auth/resend",{})){clipboardReset();clear();void clipboardArm();feedback(status,"If eligible, a new verification code will arrive.");}}catch{feedback(status,"Authentication unavailable.","error");}});
})();