"use strict";
const fs=require("node:fs"),path=require("node:path");
const script=fs.readFileSync(path.join(__dirname,"ui-smtp-settings.js"),"utf8");
const PATHS=new Set(["/local-assets/smtp-settings.js","/local/settings/smtp/get","/local/settings/smtp/save","/local/settings/smtp/discard","/local/settings/smtp/start","/local/settings/smtp/resend","/local/settings/smtp/verify","/local/settings/smtp/disable"]);
const TOKEN=/^[A-Za-z0-9_-]{43}$/;
function cookieValue(req,name){
 const raw=req.headers.cookie;if(raw===undefined)return undefined;
 if(typeof raw!=="string"||raw.length>4096)throw Error("Invalid cookie");
 let found;
 for(const part of raw.split(";")){const at=part.indexOf("=");if(at<0||part.slice(0,at).trim()!==name)continue;const value=part.slice(at+1).trim();if(found!==undefined||!TOKEN.test(value))throw Error("Invalid cookie");found=value;}
 return found;
}
async function json(req){
 if(req.headers["content-type"]!=="application/json")throw Error("Invalid JSON");
 let raw="";for await(const x of req){raw+=x;if(Buffer.byteLength(raw)>4096)throw Error("Oversized JSON");}
 const body=JSON.parse(raw);if(!body||typeof body!=="object"||Array.isArray(body))throw Error("Invalid JSON");
 return body;
}
function createSmtpSettingsHttp({auth,settings}={}){
 function state(input){const info=settings.inspect(input),otpEnabled=auth.status().methods.includes("email-otp");return {...info,otpEnabled,restartRequired:!!info.active&&!otpEnabled&&info.active.credentialConfigured===true};}
 async function handle(req,res){
  if(!PATHS.has(req.url))return false;
  const send=(status,body,cookie=null,type="application/json")=>{
   const headers={"Content-Type":type+"; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer","Content-Security-Policy":"default-src 'none'"};
   if(cookie)headers["Set-Cookie"]=cookie;res.writeHead(status,headers);res.end(type==="application/json"?JSON.stringify(body):body);return true;
  };
  try{auth.checkRequest(req);}catch{return send(403,{error:"Local access required"});}
  if(req.url==="/local-assets/smtp-settings.js"&&req.method==="GET")return send(200,script,null,"application/javascript");
  if(req.method!=="POST")return send(405,{error:"Method not allowed"});
  let input;
  try{input={sessionId:cookieValue(req,auth.cookieName),csrf:req.headers["x-ai-brain-csrf"],requestOrigin:req.headers.origin};auth.verifyPasswordSession(input);}
  catch{return send(401,{error:"Sign in with the owner password to manage Email OTP."});}
  if(!settings)return send(503,{error:"Email settings unavailable. Password sign-in is unchanged."});
  let data;try{data=await json(req);auth.verifyPasswordSession(input);}catch{return send(400,{error:"Invalid settings request."});}
  const action=req.url.split("/").at(-1),expected=action==="get"?"":action==="save"?"settings,version":action==="verify"?"code,version":"version";
  if(Object.keys(data).sort().join(",")!==expected||action!=="get"&&(!Number.isSafeInteger(data.version)||data.version<0))return send(400,{error:"Invalid settings request."});
  try{
   if(action==="get")return send(200,state(input));
   if(action==="save")settings.saveCandidate(input,data);
   else if(action==="discard")settings.discardCandidate(input,data);
   else if(action==="disable")settings.disable(input,data);
   else if(action==="start"||action==="resend"){
    const result=await settings[action==="start"?"startTest":"resendTest"](input,{version:data.version,handle:cookieValue(req,settings.testCookieName)});
    return send(202,{status:"pending"},result.cookie);
   }else if(action==="verify"){
    if(typeof data.code!=="string"||!/^\d{6}$/.test(data.code))throw Error("Invalid code");
    const result=await settings.verifyAndActivate(input,{version:data.version,handle:cookieValue(req,settings.testCookieName),code:data.code});
    return send(200,state(input),result.clearChallenge);
   }
   return send(200,state(input));
  }catch{return send(422,{error:action==="verify"?"Code unavailable or incorrect. Active settings and password sign-in are unchanged.":"Email settings unavailable or changed. Check local SMTP details, reload, and retry. Existing password sign-in is unchanged."});}
 }
 return Object.freeze({handle});
}
module.exports={createSmtpSettingsHttp};
