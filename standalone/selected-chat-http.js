"use strict";
const {createLocalChat}=require("./local-chat");
const {readSelectedSession,readSelectedBody}=require("./selected-history-http");
const {validateSelectedRetrieval}=require("./selected-source-http");
const {canonicalSourcePath}=require("../shared/source-access-policy");
const {safeText,containsCredential}=require("../runtime/history");
const ROUTE="/local/sources/chat",ID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/,REF=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const uuid=v=>typeof v==="string"&&ID.test(v);
function createLocalChatGate(){let held=false;return Object.freeze({tryAcquire(){if(held)return null;held=true;let released=false;return ()=>{if(!released){released=true;held=false;}};}});}
function createSelectedChatHttp({db,auth,history,knowledge,ftsKnowledge=knowledge,workloads,profiles,gate,timeoutMs=140000}={}){
 if(typeof auth?.verifyPasswordSession!=="function"||typeof history?.openSelected!=="function"||typeof gate?.tryAcquire!=="function"||typeof knowledge?.search!=="function"||!Number.isSafeInteger(timeoutMs)||timeoutMs<100||timeoutMs>140000)throw Error("Explicit selected Chat authority required");
 return {async handle(req,res){
  if(req.url!==ROUTE)return false;
  const headers={"Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer","Content-Security-Policy":"default-src 'none'","Cross-Origin-Resource-Policy":"same-origin"};
  let streaming=false,release=null,selected=null;
  function send(status,result){
   if(res.destroyed||res.writableEnded)return true;
   if(streaming){res.end(JSON.stringify({type:status>=400?"error":"final",status,result})+"\n");return true;}
   res.writeHead(status,{...headers,"Content-Type":"application/json; charset=utf-8"});res.end(JSON.stringify(result));return true;
  }
  const unavailable=(status=403)=>send(status,{error:"Selected Chat unavailable or not authorized."});
  if(req.method!=="POST"){req.resume();res.setHeader("Allow","POST");return unavailable(405);}
  let input,initial;try{auth.checkRequest(req);input=readSelectedSession(req,auth);initial=auth.verifyPasswordSession(input);}catch{req.resume();return unavailable(401);}
  if(req.headers["content-type"]!=="application/json"||req.headers["content-encoding"]!==undefined){req.resume();return unavailable(415);}
  const length=req.headers["content-length"];if(length!==undefined&&(!/^\d+$/.test(length)||Number(length)>4096)){req.resume();return unavailable(413);}
  const controller=new AbortController(),bodySignal=AbortSignal.any([controller.signal,AbortSignal.timeout(10000)]),abort=()=>controller.abort();req.once("aborted",abort);res.once("close",abort);
  let signal=controller.signal;
  const currentSession=()=>{try{const s=auth.verifyPasswordSession(input);return s.subject===initial.subject&&s.generation===initial.generation;}catch{return false;}};
  const current=()=>!signal.aborted&&currentSession()&&selected?.current()===true;
  try{
   let request;try{request=await readSelectedBody(req,4096,bodySignal);}catch{return unavailable(400);}
   if(!currentSession())return unavailable(401);
   if(!request||typeof request!=="object"||Array.isArray(request)||Object.keys(request).sort().join(",")!=="chatId,mode,question,ref,requestId,sourceId"||!uuid(request.sourceId)||!uuid(request.chatId)||!uuid(request.requestId)||typeof request.ref!=="string"||!REF.test(request.ref)||!["retrieval","ai"].includes(request.mode)||typeof request.question!=="string"||!request.question.trim()||request.question.length>1000||containsCredential(request.question))return unavailable(400);
   const {sourceId,ref,chatId,requestId,question,mode}=request;
   signal=AbortSignal.any([controller.signal,AbortSignal.timeout(mode==="ai"?timeoutMs:Math.min(timeoutMs,20000))]);
   release=gate.tryAcquire();if(!release)return send(429,{error:"One search at a time"});
   try{selected=history.openSelected(input,{sourceId,ref});}catch{return unavailable();}
   if(!current())return unavailable();
   let existing;try{existing=selected.execute("completed",chatId,requestId);if(existing){if(existing.question!==safeText(question,1000)||existing.mode!==mode)return send(409,{error:"Request identifier conflict"});if(!current())return unavailable();return send(200,{...existing.result,source:selected.source});}selected.execute("ensureCapacity",chatId);}catch{return unavailable();}
   const {source,identity}=selected,access=selected.access();if(!access||!current()||!["fts-only","lexical-chroma","semantic-bge"].includes(access.indexMode)||!access.primary&&access.indexMode!=="fts-only"&&!access.vectorProof)return unavailable();
   const chosen=access.indexMode==="fts-only"?ftsKnowledge:knowledge;
   // Validate the actual configured channel and exact citations before any
   // model dispatch; unavailable vectors are not a successful semantic answer.
   const scopedKnowledge={checkpoint:chosen.checkpoint,async search(slug,q,options={}){
    if(slug!==source.slug||!current())throw Error("Source access revoked");
    const fresh=selected.access();if(!fresh||!current())throw Error("Source access revoked");
    const raw=await chosen.search(slug,q,{...options,vectorProof:fresh.vectorProof??null});
    if(!current())throw Error("Source access revoked");
    const checked=validateSelectedRetrieval(raw,access);
    return {...checked,answer:null,retrievalSources:raw.retrievalSources,graphContext:raw.graphContext};
   }};
   const progress=req.headers.accept==="application/x-ndjson";
   async function event(value){
    if(!current()||res.destroyed||signal.aborted)throw Error("Stream access revoked");
    if(!streaming){res.writeHead(200,{...headers,"Content-Type":"application/x-ndjson; charset=utf-8","X-Accel-Buffering":"no","Cache-Control":"no-store, no-transform"});streaming=true;}
    const frame={...value,sourceId:source.sourceId,ref:source.ref};
    if(res.write(JSON.stringify(frame)+"\n")===false)await new Promise((resolve,reject)=>{
     const cleanup=()=>{res.off("drain",drain);res.off("close",abortWait);signal.removeEventListener("abort",abortWait);},drain=()=>{cleanup();resolve();},abortWait=()=>{cleanup();reject(Error("Stream closed"));};
     res.once("drain",drain);res.once("close",abortWait);signal.addEventListener("abort",abortWait,{once:true});if(signal.aborted||res.destroyed)abortWait();
    });
   }
   let result,chat=null;
   if(mode==="ai"){
    chat=createLocalChat({db,auth,knowledge:scopedKnowledge,source:{slug:source.slug,ref:source.ref},workloads});
    if(!chat.capability(identity).available)return send(503,{error:"AI answer mode is not configured for this account"});
    result=await chat.answer(question,{identity,authorized:current,signal,responseDetailLevel:profiles?.get(identity).response_detail_level||"standard",context:selected.execute("context",chatId,ref),personalInstructions:profiles?.getInstructions?.(identity)||"",onStage:progress?stage=>event({type:"stage",stage}):null,onSection:progress?section=>{if(section.citations.some(p=>canonicalSourcePath(p)!==source.slug))throw Error("Source access revoked");return event({type:"section",text:safeText(section.text,6000),citations:section.citations});}:null});
   }else{
    if(progress)await event({type:"stage",stage:"retrieving"});
    result=await scopedKnowledge.search(source.slug,question,{authorized:current,signal:AbortSignal.any([signal,AbortSignal.timeout(15000)])});
   }
   if(!current()||chat&&!chat.resultCurrent(result,identity))return unavailable(503);
   if(progress)await event({type:"stage",stage:"saving"});
   if(!current()||chat&&!chat.resultCurrent(result,identity))return unavailable(503);
   let saved;try{saved=selected.execute("append",chatId,requestId,question,mode,result);}catch{return send(409,{error:"Conversation update could not be confirmed. Check saved history."});}
   if(!current())return unavailable();return send(200,{...saved,source});
  }catch(error){if(signal.aborted)return send(503,{error:"Request cancelled or timed out."});if(!currentSession())return unavailable(401);if(selected&&!selected.current())return unavailable();if(error?.code==="QUOTA_EXCEEDED")return send(429,{error:"Configured daily AI limit reached"});return send(503,{error:"Configured AI or approved source unavailable; no fallback attempted"});}
  finally{release?.();req.off("aborted",abort);res.off("close",abort);}
 }};
}
module.exports={createSelectedChatHttp,createLocalChatGate};
