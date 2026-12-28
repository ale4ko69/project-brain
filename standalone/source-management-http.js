"use strict";
const fs=require("node:fs"),path=require("node:path"),{createPublicInfo}=require("../runtime/public-info"),{readRuntimeSourceMetadata}=require("./source-registry");
const html=fs.readFileSync(path.join(__dirname,"ui-sources.html"),"utf8"),script=fs.readFileSync(path.join(__dirname,"ui-sources.js"),"utf8"),publicInfo=createPublicInfo("production");
const ROUTES=new Set(["/sources","/local/source-management/status","/local-assets/sources.js"]),TOKEN=/^[A-Za-z0-9_-]{43}$/;
function duplicate(req,name){return req.rawHeaders.filter((h,i)=>i%2===0&&h.toLowerCase()===name).length>1;}
function cookie(req,name){const raw=req.headers.cookie;if(typeof raw!=="string"||raw.length>4096||duplicate(req,"cookie"))throw Error();const matches=raw.split(";").map(v=>v.trim()).filter(v=>v.startsWith(name+"="));const value=matches[0]?.slice(name.length+1);if(matches.length!==1||!TOKEN.test(value??""))throw Error();return value;}
async function emptyJson(req){if(req.headers["content-type"]!=="application/json"||req.headers["content-encoding"]!==undefined)throw Error();const chunks=[];let length=0;for await(const part of req){length+=part.length;if(length>256)throw Error();chunks.push(part);}const data=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks)));if(!data||typeof data!=="object"||Array.isArray(data)||Object.keys(data).length!==0)throw Error();}
function createSourceManagement({db,auth,knowledge,config,workspaceIdentity,workspaceNamespace}={}){
 if(typeof auth?.verifyPasswordSession!=="function")throw Error("Explicit owner source management authority required");
 const same=(a,b)=>a.subject===b.subject&&a.generation===b.generation;
 function session(req){if(req.headers.authorization!==undefined||["host","origin","x-ai-brain-csrf"].some(k=>duplicate(req,k))||!TOKEN.test(req.headers["x-ai-brain-csrf"]??""))throw Error();return {sessionId:cookie(req,auth.cookieName),csrf:req.headers["x-ai-brain-csrf"],requestOrigin:req.headers.origin};}
 return {async handle(req,res){
  if(!ROUTES.has(req.url))return false;
  const send=(status,value,type="application/json")=>{if(!res.destroyed&&!res.writableEnded){res.writeHead(status,{"Content-Type":type+"; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer","Content-Security-Policy":type==="text/html"?"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'":"default-src 'none'"});res.end(type==="application/json"?JSON.stringify(value):value);}return true;};
  try{auth.checkRequest(req);}catch{return send(403,{error:"Local access required"});}
  if(req.method==="GET"&&req.url==="/local-assets/sources.js")return send(200,script,"application/javascript");
  if(req.method==="GET"&&req.url==="/sources"){
   try{const resumed=await auth.resume({sessionId:cookie(req,auth.cookieName)}),identity=resumed.identity;if(auth.status().passwordSetupRequired===false&&identity?.verified===true&&identity.role==="admin"&&identity.identityProvider==="local-owner"&&identity.email===null&&identity.subject===auth.getAdminSubject())return send(200,publicInfo.renderShell(html,{kind:"local-owner",route:req.url}),"text/html");}catch{}
   return send(403,"Sign in with the local owner password to view Sources.","text/plain");
  }
  if(req.method!=="POST"||req.url!=="/local/source-management/status"){req.resume();return send(405,{error:"Read-only source inventory"});}
  let input,owner;try{input=session(req);owner=auth.verifyPasswordSession(input);}catch{req.resume();return send(401,{error:"Password-authenticated owner required"});}
  try{await emptyJson(req);}catch{return send(400,{error:"Expected empty JSON object"});}
  try{if(!same(owner,auth.verifyPasswordSession(input)))throw Error();const data=readRuntimeSourceMetadata({db,config,workspaceIdentity,workspaceNamespace,session:owner,knowledge});if(!same(owner,auth.verifyPasswordSession(input)))throw Error();return send(200,data);}catch{return send(503,{error:"Source inventory unavailable. No source operation was performed."});}
 }};
}
module.exports={createSourceManagement};
