"use strict";
const PREFIX="/local/sources/chats/",ACTIONS=new Set(["available","list","create","get","rename","pin","delete","delete-turn","delete-turns","import"]);
const ID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/,REF=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/,TOKEN=/^[A-Za-z0-9_-]{43}$/;
const FAIL="Selected chat unavailable or not authorized.";
const uuid=v=>typeof v==="string"&&ID.test(v),revision=v=>typeof v==="string"&&REF.test(v);
const keys=(v,k)=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).sort().join(",")===k;
function session(req,auth){
 if(req.headers.authorization!==undefined||["host","origin","cookie","x-ai-brain-csrf"].some(name=>req.rawHeaders.filter((h,i)=>i%2===0&&h.toLowerCase()===name).length!==1))throw Error();
 const raw=req.headers.cookie;if(typeof raw!=="string"||raw.length>4096)throw Error();const matches=raw.split(";").map(x=>x.trim()).filter(x=>x.startsWith(auth.cookieName+"=")),sessionId=matches[0]?.slice(auth.cookieName.length+1),csrf=req.headers["x-ai-brain-csrf"];
 if(matches.length!==1||!TOKEN.test(sessionId||"")||!TOKEN.test(csrf||""))throw Error();return {sessionId,csrf,requestOrigin:req.headers.origin};
}
function body(req,max,signal){return new Promise((resolve,reject)=>{
 const chunks=[];let size=0;const cleanup=()=>{req.off("data",chunk);req.off("end",end);req.off("error",fail);req.off("aborted",fail);signal.removeEventListener("abort",fail);},fail=()=>{cleanup();req.resume();reject(Error("Invalid request"));},chunk=data=>{size+=data.length;if(size>max)return fail();chunks.push(data);},end=()=>{cleanup();try{resolve(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks))));}catch{reject(Error("Invalid request"));}};
 req.on("data",chunk);req.once("end",end);req.once("error",fail);req.once("aborted",fail);signal.addEventListener("abort",fail,{once:true});if(signal.aborted)fail();
});}
function send(res,status,data){if(res.destroyed||res.writableEnded)return true;res.writeHead(status,{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer","Content-Security-Policy":"default-src 'none'","Cross-Origin-Resource-Policy":"same-origin"});res.end(JSON.stringify(data));return true;}
const deny=(res,status=403)=>send(res,status,{error:FAIL});
function argumentsFor(action,request){
 if(!uuid(request?.sourceId)||!revision(request?.ref))throw Error();
 if(action==="list"||action==="create"){if(!keys(request,"ref,sourceId"))throw Error();return [];}
 if(action==="import"){if(!keys(request,"format,ref,sourceId,text")||!["markdown","json"].includes(request.format)||typeof request.text!=="string"||Buffer.byteLength(request.text)>65536)throw Error();return [{format:request.format,text:request.text}];}
 if(!uuid(request.id))throw Error();
 if(action==="get"||action==="delete"){if(!keys(request,"id,ref,sourceId"))throw Error();return [request.id];}
 if(action==="rename"){if(!keys(request,"id,ref,sourceId,title")||typeof request.title!=="string"||!request.title.trim()||request.title.length>80)throw Error();return [request.id,request.title];}
 if(action==="pin"){if(!keys(request,"id,pinned,ref,sourceId")||typeof request.pinned!=="boolean")throw Error();return [request.id,request.pinned];}
 if(action==="delete-turn"){if(!keys(request,"id,ref,requestId,sourceId")||!uuid(request.requestId))throw Error();return [request.id,request.requestId];}
 if(action==="delete-turns"){if(!keys(request,"id,ref,requestIds,sourceId")||!Array.isArray(request.requestIds)||request.requestIds.length<1||request.requestIds.length>40||request.requestIds.some(v=>!uuid(v))||new Set(request.requestIds).size!==request.requestIds.length)throw Error();return [request.id,request.requestIds];}
 throw Error();
}
function createSelectedHistoryHttp({auth,history,timeoutMs=10000}={}){
 if(typeof auth?.verifyPasswordSession!=="function"||typeof history?.openSelected!=="function"||typeof history?.availableSelected!=="function"||!Number.isSafeInteger(timeoutMs)||timeoutMs<100||timeoutMs>30000)throw Error("Explicit selected history authority required");
 const times=[];let active=0;
 return {async handle(req,res){
  if(!req.url.startsWith(PREFIX)||!ACTIONS.has(req.url.slice(PREFIX.length)))return false;
  const action=req.url.slice(PREFIX.length),max=action==="import"?135000:4096;
  if(req.method!=="POST"){req.resume();res.setHeader("Allow","POST");return deny(res,405);}
  let input,initial;try{auth.checkRequest(req);input=session(req,auth);initial=auth.verifyPasswordSession(input);}catch{req.resume();return deny(res,401);}
  if(req.headers["content-type"]!=="application/json"||req.headers["content-encoding"]!==undefined){req.resume();return deny(res,415);}
  const length=req.headers["content-length"];if(length!==undefined&&(!/^\d+$/.test(length)||Number(length)>max)){req.resume();return deny(res,413);}
  const now=Date.now();while(times.length&&times[0]+60000<=now)times.shift();if(times.length>=120||active>=4){req.resume();return deny(res,429);}times.push(now);active++;
  const controller=new AbortController(),signal=controller.signal,abort=()=>controller.abort();req.once("aborted",abort);res.once("close",abort);const timer=setTimeout(()=>{abort();deny(res,503);},timeoutMs);
  try{
   let request;try{request=await body(req,max,signal);}catch{return deny(res,400);}
   const currentSession=()=>{try{const s=auth.verifyPasswordSession(input);return !signal.aborted&&s.subject===initial.subject&&s.generation===initial.generation;}catch{return false;}};
   if(!currentSession())return deny(res,401);
   if(action==="available"){if(!keys(request,""))return deny(res,400);const sources=history.availableSelected(input);if(!currentSession())return deny(res,401);return send(res,200,{sources});}
   let args;try{args=argumentsFor(action,request);}catch{return deny(res,400);}
   let selected;try{selected=history.openSelected(input,{sourceId:request.sourceId,ref:request.ref});}catch{return deny(res);}
   if(!currentSession()||!selected.current())return deny(res);
   const method=({get:"read",delete:"remove","delete-turn":"removeTurn","delete-turns":"removeTurns",import:"importTranscript"})[action]||action;
   let result;try{result=selected.execute(method,...args);}catch{return deny(res);}
   if(!currentSession()||!selected.current())return deny(res);
   const value=action==="get"?result:action==="list"?{chats:result}:action.startsWith("delete")?{deleted:result}:{chat:result};
   return send(res,200,{source:selected.source,...value});
  }catch{return deny(res,503);}finally{clearTimeout(timer);req.off("aborted",abort);res.off("close",abort);active--;}
 }};
}
module.exports={createSelectedHistoryHttp,readSelectedSession:session,readSelectedBody:body};
