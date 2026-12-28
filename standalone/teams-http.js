"use strict";
const fs=require("node:fs"),path=require("node:path"),{createPublicInfo}=require("../runtime/public-info"),{createTeamMetadata}=require("./team-metadata");
const html=fs.readFileSync(path.join(__dirname,"ui-teams.html"),"utf8"),script=fs.readFileSync(path.join(__dirname,"ui-teams.js"),"utf8"),publicInfo=createPublicInfo("production"),PREFIX="/local/teams/",actions=new Set(["list","create","rename","archive"]),TOKEN=/^[A-Za-z0-9_-]{43}$/;
function duplicate(req,name){return req.rawHeaders.filter((h,i)=>i%2===0&&h.toLowerCase()===name).length>1;}
function sessionId(req,auth){const raw=req.headers.cookie;if(typeof raw!=="string"||raw.length>4096||duplicate(req,"cookie"))throw Error();const parts=raw.split(";").map(v=>v.trim()).filter(v=>v.startsWith(auth.cookieName+"="));const token=parts[0]?.slice(auth.cookieName.length+1);if(parts.length!==1||!TOKEN.test(token??""))throw Error();return token;}
async function body(req){if(req.headers["content-type"]!=="application/json"||req.headers["content-encoding"]!==undefined)throw Error();let size=0;const chunks=[];for await(const part of req){size+=part.length;if(size>2048)throw Error();chunks.push(part);}const data=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks)));if(!data||typeof data!=="object"||Array.isArray(data))throw Error();return data;}
function createTeamsHttp({db,auth,workspaceIdentity,ownerSubject}){
 const teams=createTeamMetadata(db,{ownerSubject,workspaceIdentity});
 return {async handle(req,res){
  const action=req.url?.startsWith(PREFIX)?req.url.slice(PREFIX.length):null;
  if(req.url!=="/teams"&&req.url!=="/local-assets/teams.js"&&!actions.has(action))return false;
  const send=(status,value,type="application/json")=>{if(!res.destroyed&&!res.writableEnded){res.writeHead(status,{"Content-Type":type+"; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer","Content-Security-Policy":type==="text/html"?"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'":"default-src 'none'"});res.end(type==="application/json"?JSON.stringify(value):value);}return true;};
  try{auth.checkRequest(req);}catch{return send(403,{error:"Local access required"});}
  if(req.method==="GET"&&req.url==="/local-assets/teams.js")return send(200,script,"application/javascript");
  if(req.method==="GET"&&req.url==="/teams"){
   try{const {identity}=await auth.resume({sessionId:sessionId(req,auth)});if(!auth.status().passwordSetupRequired&&identity?.verified===true&&identity.role==="admin"&&identity.identityProvider==="local-owner"&&identity.email===null&&identity.subject===ownerSubject)return send(200,publicInfo.renderShell(html,{kind:"local-owner",route:req.url}),"text/html");}catch{}
   return send(403,"Sign in with the local owner password to view Teams.","text/plain");
  }
  if(req.method!=="POST"||!actions.has(action)){req.resume();return send(405,{error:"Unsupported team operation"});}
  let input,owner;try{if(req.headers.authorization!==undefined||["host","origin","x-ai-brain-csrf"].some(k=>duplicate(req,k))||!TOKEN.test(req.headers["x-ai-brain-csrf"]??""))throw Error();input={sessionId:sessionId(req,auth),csrf:req.headers["x-ai-brain-csrf"],requestOrigin:req.headers.origin};owner=auth.verifyPasswordSession(input);if(owner.subject!==ownerSubject)throw Error();}catch{req.resume();return send(401,{error:"Password-authenticated owner required"});}
  let data;try{data=await body(req);}catch{return send(400,{error:"Invalid team request"});}
  const current=()=>{try{const fresh=auth.verifyPasswordSession(input);return fresh.subject===owner.subject&&fresh.generation===owner.generation;}catch{return false;}};
  try{if(!current())throw Error();if(action==="list"){if(Object.keys(data).length)throw Error();const rows=teams.list();if(!current())throw Error();return send(200,{teams:rows,accessModel:"single-owner",authorizationEnabled:false});}return send(200,{team:teams.mutate(action,data,current),authorizationEnabled:false});}catch{return send(409,{error:"Team metadata unavailable, invalid or changed. Refresh and retry."});}
 }};
}
module.exports={createTeamsHttp};
