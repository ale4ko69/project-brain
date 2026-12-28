"use strict";
const {readSelectedSession,readSelectedBody}=require("./selected-history-http"),{containsCredential}=require("../runtime/history"),{createProjectGroups}=require("./project-groups"),{createGroupScopeResolver,createGroupRetrieval}=require("./group-retrieval");
const PREFIX="/local/project-groups/",UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/,REF=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/,SHA=/^[a-f0-9]{64}$/;
const keys=(v,k)=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).sort().join(",")===k,match=(v,re)=>typeof v==="string"&&re.test(v);
function createGroupRetrievalHttp({db,auth,workspaceIdentity,primaryAuthority,candidateAuthority,knowledge,ftsKnowledge,vectorAdapter,timeoutMs=20000}){
 if(!Number.isSafeInteger(timeoutMs)||timeoutMs<100||timeoutMs>20000)throw Error("Invalid group retrieval deadline");
 const groups=createProjectGroups(db,{ownerSubject:auth.getAdminSubject(),workspaceIdentity}),resolver=createGroupScopeResolver({db,auth,groups,primaryAuthority,candidateAuthority}),dependencies=require("./group-dependencies").createGroupDependencyEvidence(db,{ownerSubject:auth.getAdminSubject(),workspaceIdentity}),retrieval=createGroupRetrieval({resolver,knowledge,ftsKnowledge,vectorAdapter,dependencies});
 const times=[];let active=false;
 const gate=Object.freeze({tryAcquire(){const now=Date.now();while(times.length&&times[0]+60000<=now)times.shift();if(active||times.length>=30)return null;times.push(now);active=true;let released=false;return()=>{if(!released){released=true;active=false;}};}});
 return {resolver,retrieval,gate,async handle(req,res){
  const search=req.url===PREFIX+"search";if(!search&&req.url!==PREFIX+"page")return false;
  function send(status,value){if(!res.destroyed&&!res.writableEnded){res.writeHead(status,{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'none'","Referrer-Policy":"no-referrer","Cross-Origin-Resource-Policy":"same-origin"});res.end(JSON.stringify(value));}return true;}
  const deny=(status=403)=>send(status,{error:"Group retrieval unavailable or not authorized."});
  if(req.method!=="POST"){req.resume();return deny(405);}
  let input;try{auth.checkRequest(req);input=readSelectedSession(req,auth);auth.apiGrantOwner(input);}catch{req.resume();return deny(401);}
  if(req.headers["content-type"]!=="application/json"||req.headers["content-encoding"]!==undefined){req.resume();return deny(415);}
  const length=req.headers["content-length"];if(length!==undefined&&(!/^\d+$/.test(length)||Number(length)>8192)){req.resume();return deny(413);}
  const release=gate.tryAcquire();if(!release){req.resume();return deny(429);}
  const deadline=Date.now()+timeoutMs,controller=new AbortController(),signal=controller.signal,abort=()=>controller.abort(),timer=setTimeout(()=>{abort();deny(503);},timeoutMs);req.once("aborted",abort);res.once("close",abort);
  try{let body;try{body=await readSelectedBody(req,8192,signal);auth.apiGrantOwner(input);}catch{return deny(400);}
   if(!keys(body,search?"groupId,question,version":"groupId,path,ref,scopeDigest,sourceId,version")||!match(body.groupId,UUID)||!Number.isSafeInteger(body.version)||body.version<1||search&&(typeof body.question!=="string"||body.question.trim().length<2||body.question.length>1000||Buffer.byteLength(body.question)>4000||containsCredential(body.question))||!search&&(!match(body.scopeDigest,SHA)||!match(body.sourceId,UUID)||!match(body.ref,REF)||typeof body.path!=="string"||body.path.length>512))return deny(400);
   const result=search?await retrieval.search(input,{...body,question:body.question.trim()},signal,deadline):await retrieval.page(input,body,signal,deadline);
   if(signal.aborted||Date.now()>=deadline)return deny(503);return send(200,result);
  }catch{return deny(signal.aborted||Date.now()>=deadline?503:403);}finally{clearTimeout(timer);req.off("aborted",abort);res.off("close",abort);release();}
 }};
}
module.exports={createGroupRetrievalHttp};
