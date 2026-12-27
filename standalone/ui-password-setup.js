"use strict";
const form=document.getElementById("passwordSetup"),first=document.getElementById("newPassword"),second=document.getElementById("confirmPassword"),status=document.getElementById("setupStatus"),submit=form.querySelector("button"),cancel=document.getElementById("setupCancel");
let csrf=null,busy=false;
function clear(){first.value="";second.value="";}
async function bootstrap(){
 try{
  const response=await fetch("/auth/session",{credentials:"same-origin",cache:"no-store",redirect:"error"}),data=await response.json();
  if(response.status===401){location.replace("/login");return;}
  if(!response.ok||data.status!=="authenticated"||!/^[A-Za-z0-9_-]{43}$/.test(data.csrf||""))throw Error("Unavailable");
  csrf=data.csrf;submit.disabled=false;cancel.disabled=false;
 }catch{status.textContent="Setup unavailable. Reload this page to retry.";}
}
form.addEventListener("submit",async event=>{
 event.preventDefault();if(!csrf||busy)return;
 const password=first.value,confirmation=second.value;clear();
 if(password!==confirmation){status.textContent="Passwords do not match. Please enter both again.";first.focus();return;}
 if([...password].length<15||[...password].length>128){status.textContent="Use 15–128 characters. Please enter both again.";first.focus();return;}
 busy=true;submit.disabled=true;cancel.disabled=true;status.textContent="Setting your password…";
 try{
  const response=await fetch("/auth/local/password/setup",{method:"POST",headers:{"Content-Type":"application/json","X-AI-Brain-CSRF":csrf},credentials:"same-origin",cache:"no-store",redirect:"error",body:JSON.stringify({password})});
  if(!response.ok||(await response.json()).status!=="sign-in-required")throw Error("Unavailable");
  csrf=null;location.replace("/login");
 }catch{status.textContent="Password setup unavailable. Enter both passwords again or reload to retry.";first.focus();}finally{busy=false;submit.disabled=!csrf;cancel.disabled=!csrf;}
});
cancel.addEventListener("click",async()=>{
 if(!csrf||busy)return;clear();busy=true;submit.disabled=true;cancel.disabled=true;
 try{const response=await fetch("/auth/logout",{method:"POST",headers:{"Content-Type":"application/json","X-AI-Brain-CSRF":csrf},credentials:"same-origin",cache:"no-store",redirect:"error",body:"{}"});if(!response.ok&&response.status!==401)throw Error("Unavailable");csrf=null;location.replace("/login");}
 catch{status.textContent="Sign-out unavailable. Reload to retry.";}finally{busy=false;submit.disabled=!csrf;cancel.disabled=!csrf;}
});
void bootstrap();
