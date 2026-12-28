"use strict";
const fs=require("node:fs"),path=require("node:path"),{createPublicInfo}=require("../runtime/public-info"),{createLocalMembers}=require("./local-members");
const page=name=>fs.readFileSync(path.join(__dirname,name),"utf8"),userHtml=page("ui-users.html"),memberHtml=page("ui-member.html"),script=page("ui-members.js"),publicInfo=createPublicInfo("production"),TOKEN=/^[A-Za-z0-9_-]{43}$/;
const adminPrefix="/local/users/",memberPrefix="/local/member/",adminActions=new Set(["list","invite","disable","assign-team","revoke-team"]),memberActions=new Set(["enroll","login","session","logout"]);
function duplicate(req,name){return req.rawHeaders.filter((h,i)=>i%2===0&&h.toLowerCase()===name).length>1;}
function cookie(req,name,required=true){const raw=req.headers.cookie;if(typeof raw!=="string"){if(!required)return null;throw Error();}if(raw.length>4096||duplicate(req,"cookie"))throw Error();const values=raw.split(";").map(v=>v.trim()).filter(v=>v.startsWith(name+"="));if(!values.length&&!required)return null;const value=values[0]?.slice(name.length+1);if(values.length!==1||!TOKEN.test(value??""))throw Error();return value;}
async function body(req){if(req.headers["content-type"]!=="application/json"||req.headers["content-encoding"]!==undefined)throw Error();const chunks=[];let size=0;for await(const part of req){size+=part.length;if(size>2048)throw Error();chunks.push(part);}const value=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks)));if(!value||typeof value!=="object"||Array.isArray(value))throw Error();return value;}
function createMembersHttp({db,auth,ownerSubject,workspaceIdentity,origin}){
 const members=createLocalMembers(db,{auth,ownerSubject,workspaceIdentity,origin}),memberships=require("./team-memberships").createTeamMemberships(db,{ownerSubject,workspaceIdentity});
 return {members,async handle(req,res){
  const admin=req.url?.startsWith(adminPrefix)?req.url.slice(adminPrefix.length):null,member=req.url?.startsWith(memberPrefix)?req.url.slice(memberPrefix.length):null;
  if(!["/users","/member","/local-assets/members.js"].includes(req.url)&&!adminActions.has(admin)&&!memberActions.has(member))return false;
  const send=(status,value,type="application/json",headers={})=>{if(!res.destroyed&&!res.writableEnded){res.writeHead(status,{"Content-Type":type+"; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer","Content-Security-Policy":type==="text/html"?"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'":"default-src 'none'",...headers});res.end(type==="application/json"?JSON.stringify(value):value);}return true;};
  try{auth.checkRequest(req);}catch{return send(403,{error:"Local access required"});}
  if(req.method==="GET"&&req.url==="/local-assets/members.js")return send(200,script,"application/javascript");
  if(req.method==="GET"&&req.url==="/member")return send(200,publicInfo.renderShell(memberHtml),"text/html");
  if(req.method==="GET"&&req.url==="/users"){try{const {identity}=await auth.resume({sessionId:cookie(req,auth.cookieName)});if(!auth.status().passwordSetupRequired&&identity?.verified===true&&identity.identityProvider==="local-owner"&&identity.role==="admin"&&identity.email===null&&identity.subject===ownerSubject)return send(200,publicInfo.renderShell(userHtml),"text/html");}catch{}return send(403,"Password-authenticated owner required.","text/plain");}
  if(req.headers.authorization!==undefined||["host","origin","x-ai-brain-csrf","cookie"].some(k=>duplicate(req,k)))return send(403,{error:"Access denied"});
  if(memberActions.has(member)){
   if(member==="session"&&req.method==="GET"){try{const s=members.session(cookie(req,members.cookieName));return send(200,{member:s.member,csrf:s.csrf,teams:memberships.memberTeams(s.member.id),sourceAccessEnabled:false});}catch{return send(401,{error:"Member sign-in required"});}}
   if(req.method!=="POST"||member==="session"){req.resume();return send(405,{error:"Unsupported member operation"});}
   try{const data=await body(req);
    if(member==="enroll")return send(200,await members.enroll(data));
    if(member==="login"){const result=await members.login(data);return send(200,{member:result.member,csrf:result.csrf,teams:memberships.memberTeams(result.member.id),sourceAccessEnabled:false},"application/json",{"Set-Cookie":result.cookie});}
    if(Object.keys(data).length||!TOKEN.test(req.headers["x-ai-brain-csrf"]??""))throw Error();const cleared=members.logout(cookie(req,members.cookieName),req.headers["x-ai-brain-csrf"]);return send(200,{status:"signed-out"},"application/json",{"Set-Cookie":cleared});
   }catch{return send(401,{error:"Member account unavailable or access denied"});}
  }
  if(req.method!=="POST"||!adminActions.has(admin)){req.resume();return send(405,{error:"Unsupported user operation"});}
  let input,owner;try{if(!TOKEN.test(req.headers["x-ai-brain-csrf"]??""))throw Error();input={sessionId:cookie(req,auth.cookieName),csrf:req.headers["x-ai-brain-csrf"],requestOrigin:req.headers.origin};owner=auth.verifyPasswordSession(input);if(owner.subject!==ownerSubject)throw Error();}catch{req.resume();return send(401,{error:"Password-authenticated owner required"});}
  const current=()=>{try{const fresh=auth.verifyPasswordSession(input);return fresh.subject===owner.subject&&fresh.generation===owner.generation;}catch{return false;}};
  try{const data=await body(req);if(!current())throw Error();if(admin==="list"){if(Object.keys(data).length)throw Error();const rows=members.list();if(!current())throw Error();return send(200,{members:rows,teams:memberships.teams(),memberships:memberships.list(),sourceAccessEnabled:false});}if(admin==="assign-team"||admin==="revoke-team")return send(200,{membership:memberships.mutate(admin==="assign-team"?"assign":"revoke",data,current),sourceAccessEnabled:false});return send(200,members.manage(admin,data,current));}catch{return send(409,{error:"User record unavailable, invalid or changed. Refresh and retry."});}
 }};
}
module.exports={createMembersHttp};
