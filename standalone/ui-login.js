"use strict";
const form=document.getElementById("localLogin"),key=document.getElementById("accessKey"),status=document.getElementById("localStatus"),button=form.querySelector("button"),label=form.querySelector("label"),help=document.getElementById("localLoginHelp");
let method=null;button.disabled=true;
async function loadStatus(){
 try {
  const response=await fetch("/auth/status",{credentials:"same-origin",cache:"no-store",redirect:"error"}),data=await response.json();
  if(!response.ok||data.status!=="available"||!["local-owner-key","local-owner-password"].includes(data.method))throw Error("Unavailable");
  method=data.method;
  if(method==="local-owner-password"){label.textContent="Local owner password";key.maxLength=256;help.textContent="Enter your local owner password. No email or hosted authentication is used.";}
  button.disabled=false;
 }catch{status.textContent="Local sign-in unavailable. Reload to retry.";}
}
form.addEventListener("submit",async event=>{
 event.preventDefault();if(!method)return;
 const value=key.value;key.value="";button.disabled=true;status.textContent="Signing in…";
 try {
  const password=method==="local-owner-password";
  const response=await fetch(password?"/auth/local/password/login":"/auth/local/login",{method:"POST",headers:{"Content-Type":"application/json"},credentials:"same-origin",redirect:"error",cache:"no-store",body:JSON.stringify(password?{password:value}:{accessKey:value})});
  if(!response.ok)throw Error("Denied");
  location.replace("/");
 }catch{status.textContent="Sign-in unavailable. Check your local credential and retry.";}finally{button.disabled=false;}
});
void loadStatus();
