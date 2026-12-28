"use strict";
const {readSelectedSession,readSelectedBody}=require("./selected-history-http"),{createGroupHistory}=require("./group-history"),{containsCredential}=require("../runtime/history");
const PREFIX="/local/project-groups/chats/",QUERY="/local/project-groups/chat",ACTIONS=new Set(["open","list","create","get","rename","pin","delete","archive/list","archive/delete"]),UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/,SHA=/^[a-f0-9]{64}$/;
const keys=(v,k)=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).sort().join(",")===k,match=(v,r)=>typeof v==="string"&&r.test(v);
function createGroupChatHttp({db,auth,workspaceIdentity,groupRuntime,chatGate,workloads,timeoutMs=20000}){
 const {resolver,retrieval,gate}=groupRuntime,history=createGroupHistory(db,{ownerSubject:auth.getAdminSubject(),workspaceIdentity}),ai=require("./group-ai").createGroupAI({db,workloads,retrieval});
 return {async handle(req,res){
  const chat=req.url===QUERY,action=req.url?.startsWith(PREFIX)?req.url.slice(PREFIX.length):null;if(!chat&&!ACTIONS.has(action))return false;
  function send(status,value){if(!res.destroyed&&!res.writableEnded){res.writeHead(status,{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'none'","Referrer-Policy":"no-referrer","Cross-Origin-Resource-Policy":"same-origin"});res.end(JSON.stringify(value));}return true;}
  const deny=(status=403)=>send(status,{error:"Group Chat unavailable or not authorized."});
  if(req.method!=="POST"){req.resume();return deny(405);}
  let input;try{auth.checkRequest(req);input=readSelectedSession(req,auth);auth.apiGrantOwner(input);}catch{req.resume();return deny(401);}
  if(req.headers["content-type"]!=="application/json"||req.headers["content-encoding"]!==undefined){req.resume();return deny(415);}
  const length=req.headers["content-length"];if(length!==undefined&&(!/^\d+$/.test(length)||Number(length)>8192)){req.resume();return deny(413);}
  const release=gate.tryAcquire();if(!release){req.resume();return deny(429);}let releaseChat=null;
  const deadline=Date.now()+timeoutMs,controller=new AbortController(),signal=controller.signal,abort=()=>controller.abort(),timer=setTimeout(()=>{abort();deny(503);},timeoutMs);req.once("aborted",abort);res.once("close",abort);
  try{
   let body;try{body=await readSelectedBody(req,8192,signal);auth.apiGrantOwner(input);}catch{return deny(400);}
   if(action==="archive/list"||action==="archive/delete"){
    if(!keys(body,action==="archive/list"?"":"id")||action==="archive/delete"&&!match(body.id,UUID))return deny(400);
    const authorized=()=>{try{return !signal.aborted&&Date.now()<deadline&&!!auth.apiGrantOwner(input);}catch{return false;}};
    const result=history.manage(authorized,action==="archive/list"?"list":"delete",body.id);
    return authorized()?send(200,action==="archive/list"?{chats:result}:result):deny();
   }
   const expected=chat?"chatId,groupId,mode,question,requestId,scopeDigest,version":action==="open"?"groupId,version":action==="list"||action==="create"?"groupId,scopeDigest,version":action==="rename"?"groupId,id,scopeDigest,title,version":action==="pin"?"groupId,id,pinned,scopeDigest,version":"groupId,id,scopeDigest,version";
   if(!keys(body,expected)||!match(body.groupId,UUID)||!Number.isSafeInteger(body.version)||body.version<1||action!=="open"&&!match(body.scopeDigest,SHA)||chat&&(!match(body.chatId,UUID)||!match(body.requestId,UUID)||!["retrieval","ai"].includes(body.mode)||typeof body.question!=="string"||body.question.trim().length<2||body.question.length>1000||Buffer.byteLength(body.question)>4000||containsCredential(body.question))||!chat&&["get","rename","pin","delete"].includes(action)&&!match(body.id,UUID))return deny(400);
   const scope=resolver.open(input,body.groupId,body.version);if(action!=="open"&&body.scopeDigest!==scope.scope.scopeDigest)return deny();
   const current=()=>!signal.aborted&&Date.now()<deadline&&scope.current(),bound=history.open({...scope,current});
   // Opening history is explicitly separate from sending a question. Check
   // the whole vector/member scope before exposing stored data.
   await retrieval.verifyScope(scope,signal,deadline);if(!current())return deny();
   let result;
   if(chat){
    releaseChat=chatGate.tryAcquire();if(!releaseChat)return deny(429);
    const question=body.question.trim(),old=bound.completed(body.chatId,body.requestId);
    if(old){if(old.question!==question||old.mode!==body.mode)return deny(409);result=old.result;}
    else{
     if(bound.attempted(body.chatId,body.requestId))return deny(409);
     const owner=auth.apiGrantOwner(input);let prepared=null;if(body.mode==="ai"){try{prepared=ai.prepare(owner);}catch{return deny(503);}}
     bound.capacity(body.chatId);
     const context=body.mode==="ai"?bound.context(body.chatId):[],prior=context.at(-1);
     const query=prior&&(/^(?:and|what about|how about|why|how|which|where|what happens|а |почему|как|что|где|какие)/i.test(question)||question.length<80)?(question+" "+prior.question).slice(0,1000):question;
     const retrieved=await retrieval.search(input,{groupId:body.groupId,version:body.version,question:query},signal,deadline,scope);if(!current())return deny();
     const commit=value=>bound.append(body.chatId,body.requestId,question,body.mode,value).result;
     result=body.mode==="retrieval"?commit(retrieved):await ai.answer({owner,prepared,scope,signal,deadline,result:retrieved,question,context,beginAttempt:()=>bound.beginAttempt(body.chatId,body.requestId,question),commit});
    }
   }else if(action==="open"||action==="list")result={scope:scope.scope,chats:bound.list(),snapshotDigest:bound.snapshotDigest,aiAvailable:ai.capability(auth.apiGrantOwner(input)),completeOnly:true};
   else if(action==="create")result={chat:bound.create(),scope:scope.scope};
   else if(action==="get")result={...bound.read(body.id),scope:scope.scope};
   else if(action==="delete")result=bound.mutate(action,body.id);
   else result={chat:bound.mutate(action,body.id,action==="rename"?body.title:body.pinned)};
   if(!current())return deny(signal.aborted||Date.now()>=deadline?503:403);return send(200,result);
  }catch{return deny(signal.aborted||Date.now()>=deadline?503:403);}finally{releaseChat?.();clearTimeout(timer);req.off("aborted",abort);res.off("close",abort);release();}
 }};
}
module.exports={createGroupChatHttp};
