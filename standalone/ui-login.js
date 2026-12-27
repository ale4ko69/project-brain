"use strict";
const form=document.getElementById("localLogin"),key=document.getElementById("accessKey"),status=document.getElementById("localStatus"),button=form.querySelector("button"),label=form.querySelector("label"),help=document.getElementById("localLoginHelp");
const chooser=document.getElementById("localMethodChooser"),otpStart=document.getElementById("localOtpStart"),otpVerify=document.getElementById("localOtpVerify"),otpStatus=document.getElementById("otpStatus"),email=document.getElementById("localEmail");
// Equivalent pure digit rules to the hosted OTP controls; standalone
// intentionally does not arm/read the clipboard or auto-submit a code.
const cells=Array.from({length:6},(_,i)=>document.getElementById("localOtpCode"+(i+1)));
const pasteButton=document.getElementById("localOtpPaste"),pasteHint=document.getElementById("otpClipboardHint");
let method=null,otpEnabled=false,otpBusy=false,clipboardGeneration=0,clipboardReading=null;
button.disabled=true;
function feedback(target,message,state="info"){target.textContent=message;target.dataset.state=message?state:"";}
function clipboardMessage(message){pasteHint.textContent=message;pasteHint.hidden=!message;}
function resetCells(focus=false){clipboardGeneration++;clipboardReading=null;for(const cell of cells)cell.value="";clipboardMessage("");if(focus)cells[0].focus();}
function fill(start,text){
 const digits=String(text||"").replace(/[^0-9]/g,"").slice(0,6);
 if(!digits){cells[start].value="";return;}
 if(digits.length===6)start=0;
 for(let i=0;i<digits.length&&start+i<6;i++)cells[start+i].value=digits[i];
 cells[Math.min(5,start+digits.length)].focus();
}
function collected(){return cells.every(cell=>/^[0-9]$/.test(cell.value))?cells.map(cell=>cell.value).join(""):null;}
cells.forEach((cell,i)=>{
 cell.addEventListener("input",()=>{clipboardGeneration++;fill(i,cell.value);});
 cell.addEventListener("paste",event=>{event.preventDefault();clipboardGeneration++;fill(i,event.clipboardData?.getData("text")||"");});
 cell.addEventListener("keydown",event=>{
  if(event.key==="Backspace"&&!cell.value&&i>0){event.preventDefault();clipboardGeneration++;cells[i-1].value="";cells[i-1].focus();}
  else if(event.key==="ArrowLeft"&&i>0){event.preventDefault();cells[i-1].focus();}
  else if(event.key==="ArrowRight"&&i<5){event.preventDefault();cells[i+1].focus();}
 });
});
pasteButton.addEventListener("click",async()=>{
 if(!otpEnabled||otpBusy||clipboardReading||otpVerify.hidden)return;
 const generation=clipboardGeneration;
 if(!navigator.clipboard?.readText){clipboardMessage("Clipboard access is unavailable. Paste or type the six-digit code directly into the cells.");return;}
 const attempt=Symbol();clipboardReading=attempt;
 try{
  const raw=await navigator.clipboard.readText();
  if(generation!==clipboardGeneration||otpVerify.hidden||otpBusy)return;
  if(typeof raw!=="string"||!/^\d{6}$/.test(raw.trim())){clipboardMessage("No six-digit verification code found. Copy the code or enter it manually.");return;}
  fill(0,raw.trim());clipboardMessage("Code pasted. Select Sign in to verify it.");
 }catch{if(generation===clipboardGeneration&&!otpVerify.hidden)clipboardMessage("Clipboard access denied or unavailable. Paste or type the code directly into the cells.");}
 finally{if(clipboardReading===attempt)clipboardReading=null;}
});
function chooseOtp(active){
 if(active&&!otpEnabled)return;
 form.hidden=active;otpStart.hidden=!active;otpVerify.hidden=true;feedback(status,"");feedback(otpStatus,"");key.value="";resetCells();
 help.textContent=active?"Use the verified local owner's mailbox. Password sign-in remains available.":"Enter your local owner password.";
}
document.getElementById("choosePassword").addEventListener("click",()=>chooseOtp(false));
document.getElementById("chooseOtp").addEventListener("click",()=>chooseOtp(true));
document.getElementById("localOtpBack").addEventListener("click",()=>chooseOtp(true));
async function otpPost(route,body){
 const r=await fetch(route,{method:"POST",headers:{"Content-Type":"application/json"},credentials:"same-origin",cache:"no-store",redirect:"error",body:JSON.stringify(body)});
 if(!r.ok)throw Error("Unavailable");return r.json();
}
async function requestOtp(resend=false){
 if(!otpEnabled||otpBusy)return;otpBusy=true;feedback(otpStatus,"Requesting verification code…");
 try{await otpPost(resend?"/auth/resend":"/auth/start",resend?{}:{email:email.value.trim()});otpStart.hidden=true;otpVerify.hidden=false;feedback(otpStatus,"If eligible, a verification code will arrive. Enter the six-digit code.");resetCells(true);}
 catch{feedback(otpStatus,"Email OTP unavailable. Try again or use password sign-in.","error");}
 finally{otpBusy=false;}
}
otpStart.addEventListener("submit",e=>{e.preventDefault();void requestOtp();});
document.getElementById("localOtpResend").addEventListener("click",()=>void requestOtp(true));
otpVerify.addEventListener("submit",async e=>{
 e.preventDefault();if(!otpEnabled||otpBusy)return;const code=collected();if(!code){feedback(otpStatus,"Enter all six digits.","error");return;}resetCells();
 otpBusy=true;feedback(otpStatus,"Verifying…");
 try{await otpPost("/auth/verify",{code});location.replace("/");}
 catch{feedback(otpStatus,"Verification unavailable or incorrect. Try again, or use password sign-in.","error");}
 finally{otpBusy=false;}
});
async function loadStatus(){
 try {
  const response=await fetch("/auth/status",{credentials:"same-origin",cache:"no-store",redirect:"error"}),data=await response.json();
  if(!response.ok||data.status!=="available"||!["local-owner-key","local-owner-password"].includes(data.method))throw Error("Unavailable");
  method=data.method;
  if(method==="local-owner-password"){label.textContent="Local owner password";key.maxLength=256;help.textContent="Enter your local owner password. No email or hosted authentication is used.";}
  otpEnabled=method==="local-owner-password"&&Array.isArray(data.methods)&&data.methods.includes("email-otp");chooser.hidden=!otpEnabled;
  if(otpEnabled)help.textContent="Sign in with your local password or verified Email OTP.";
  button.disabled=false;
 }catch{feedback(status,"Local sign-in unavailable. Reload to retry.","error");}
}
form.addEventListener("submit",async event=>{
 event.preventDefault();if(!method)return;
 const value=key.value;key.value="";button.disabled=true;feedback(status,"Signing in…");
 try {
  const password=method==="local-owner-password";
  const response=await fetch(password?"/auth/local/password/login":"/auth/local/login",{method:"POST",headers:{"Content-Type":"application/json"},credentials:"same-origin",redirect:"error",cache:"no-store",body:JSON.stringify(password?{password:value}:{accessKey:value})});
  if(!response.ok)throw Error("Denied");
  location.replace("/");
 }catch{feedback(status,"Sign-in unavailable. Check your local credential and retry.","error");}finally{button.disabled=false;}
});
void loadStatus();
