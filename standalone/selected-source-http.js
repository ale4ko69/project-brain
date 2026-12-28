"use strict";
const {canonicalSourcePath}=require("../shared/source-access-policy"),{safeText,containsCredential}=require("../runtime/history");
const PREFIX="/local/sources/",PATHS=new Set(["available","search","page"].map(x=>PREFIX+x));
const ID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/,REF=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/,TOKEN=/^[A-Za-z0-9_-]{43}$/;
const FAIL="Selected source unavailable or not authorized.",MAX_BODY=4096;
const keys=(v,k)=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).sort().join(",")===k;
function duplicate(req,name){return req.rawHeaders.filter((h,i)=>i%2===0&&h.toLowerCase()===name).length>1;}
function session(req,auth){if(req.headers.authorization!==undefined||["host","origin","cookie","x-ai-brain-csrf"].some(k=>duplicate(req,k)))throw Error();const raw=req.headers.cookie;if(typeof raw!=="string"||raw.length>4096)throw Error();const found=raw.split(";").map(v=>v.trim()).filter(v=>v.startsWith(auth.cookieName+"="));const sessionId=found[0]?.slice(auth.cookieName.length+1),csrf=req.headers["x-ai-brain-csrf"];if(found.length!==1||!TOKEN.test(sessionId??"")||!TOKEN.test(csrf??""))throw Error();return {sessionId,csrf,requestOrigin:req.headers.origin};}
function body(req,signal){return new Promise((resolve,reject)=>{const chunks=[];let size=0;const fail=()=>{cleanup();req.resume();reject(Error("Invalid request"));},chunk=data=>{size+=data.length;if(size>MAX_BODY)return fail();chunks.push(data);},end=()=>{cleanup();try{resolve(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks))));}catch{reject(Error("Invalid request"));}},cleanup=()=>{req.off("data",chunk);req.off("end",end);req.off("error",fail);req.off("aborted",fail);signal.removeEventListener("abort",fail);};req.on("data",chunk);req.once("end",end);req.once("error",fail);req.once("aborted",fail);signal.addEventListener("abort",fail,{once:true});if(signal.aborted)fail();});}
function send(res,status,data){if(res.destroyed||res.writableEnded)return true;res.writeHead(status,{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer","Content-Security-Policy":"default-src 'none'","Cross-Origin-Resource-Policy":"same-origin"});res.end(JSON.stringify(data));return true;}
const deny=(res,status=403)=>send(res,status,{error:FAIL});
const validPath=(p,slug)=>typeof p==="string"&&p.length<=512&&canonicalSourcePath(p)===slug;
const selected=access=>({sourceId:access.sourceId,slug:access.slug,ref:access.ref,label:access.label,kind:access.kind,branch:access.branch,branchState:access.branchState,indexMode:access.indexMode});
const boundedInt=v=>Number.isSafeInteger(v)&&v>=1&&v<=8*1024*1024;
const symbolName=v=>typeof v==="string"&&v.length>0&&v.length<=180&&/^[\p{L}\p{N}\p{M}_.]+$/u.test(v)&&!containsCredential(v);
function retrieval(result,access){
 if(result?.status!=="retrieval-only"||result.answer!==null||!Array.isArray(result.citations)||result.citations.length>8||!Array.isArray(result.graph)||result.graph.length>30)throw Error();
 const vectorRequired=access.indexMode!=="fts-only",vectorMode=access.indexMode==="semantic-bge"?"semantic-bge-small-en-v1.5":access.indexMode==="lexical-chroma"?"lexical-hash (not semantic AI)":"disabled (FTS and graph only)";
 if(!["fts-only","lexical-chroma","semantic-bge"].includes(access.indexMode)||result.vectorMode!==vectorMode)throw Error();
 const allowed=p=>validPath(p,access.slug);
 const citations=result.citations.map(c=>{
  if(!c||!allowed(c.path)||c.ref!==access.ref||typeof c.title!=="string"||typeof c.excerpt!=="string"||c.title.length>512||c.excerpt.length>2000||!Array.isArray(c.channels)||c.channels.length>3||c.channels.some(x=>!(vectorRequired?["fts","graph","vector"]:["fts","graph"]).includes(x)))throw Error();
  const out={path:c.path,title:safeText(c.title,512),ref:access.ref,excerpt:safeText(c.excerpt,2000),channels:[...new Set(c.channels)]};
  if(c.symbol&&symbolName(c.symbol.name)&&typeof c.symbol.kind==="string"&&/^[a-z-]{1,40}$/.test(c.symbol.kind)&&boundedInt(c.symbol.line))out.symbol={name:c.symbol.name,kind:c.symbol.kind,line:c.symbol.line};
  return out;
 });
 const paths=new Set(citations.map(c=>c.path));
 const graph=result.graph.map(e=>{if(!e||!paths.has(e.source)||!paths.has(e.target)||!["python-import","relative-js-import"].includes(e.kind))throw Error();return {source:e.source,target:e.target,kind:e.kind};});
 const raw=result.symbolRelations??[];if(!Array.isArray(raw)||raw.length>30)throw Error();
 const symbolRelations=raw.map(e=>{if(!e||!paths.has(e.source)||!paths.has(e.target)||e.ref!==access.ref||!((["python-static-call","python-static-inheritance"].includes(e.kind)||e.kind==="js-static-named-call"&&/\.[cm]?[jt]sx?$/.test(e.source)&&/\.[cm]?[jt]sx?$/.test(e.target))||e.kind==="typescript-declared-implements"&&e.source===e.target&&/\.[cm]?ts$/.test(e.source))||!symbolName(e.sourceSymbol)||!symbolName(e.targetSymbol)||![e.sourceLine,e.line,e.targetLine].every(boundedInt)||!Number.isSafeInteger(e.column)||e.column<0||e.column>8*1024*1024)throw Error();return {source:e.source,sourceSymbol:e.sourceSymbol,sourceLine:e.sourceLine,line:e.line,column:e.column,target:e.target,targetSymbol:e.targetSymbol,targetLine:e.targetLine,kind:e.kind,ref:access.ref};});
 const c=result.symbolRelationCoverage,coverage=c&&["calls","inheritance","dynamic","unresolved","resolved"].every(k=>Number.isSafeInteger(c[k])&&c[k]>=0&&c[k]<=8*1024*1024)&&c.calls+c.inheritance===c.dynamic+c.unresolved+c.resolved?{calls:c.calls,inheritance:c.inheritance,dynamic:c.dynamic,unresolved:c.unresolved,resolved:c.resolved}:null;
 const a=result.jsAstCoverage,astCoverage=a&&["parsed","skipped","observed","dynamic","unresolved","resolved"].every(k=>Number.isSafeInteger(a[k])&&a[k]>=0&&a[k]<=8*1024*1024)&&a.observed===a.dynamic+a.unresolved+a.resolved?{parsed:a.parsed,skipped:a.skipped,observed:a.observed,dynamic:a.dynamic,unresolved:a.unresolved,resolved:a.resolved}:null;
 const t=result.tsRelationCoverage,tsCoverage=t&&["eligible","skipped","observed","unresolved","resolved"].every(k=>Number.isSafeInteger(t[k])&&t[k]>=0&&t[k]<=8*1024*1024)&&t.observed===t.unresolved+t.resolved?{eligible:t.eligible,skipped:t.skipped,observed:t.observed,unresolved:t.unresolved,resolved:t.resolved}:null;
 if(result.retrievalStatus?.fts!=="ready"||result.retrievalStatus?.vector!==(vectorRequired?"ready":"unavailable")||!["ready","unavailable"].includes(result.retrievalStatus?.graph))throw Error();
 return {status:"retrieval-only",citations,graph,symbolRelations,symbolRelationCoverage:coverage,...(t!==undefined?{tsRelationCoverage:tsCoverage}:{}),...(a!==undefined?{jsAstCoverage:astCoverage}:{}),retrievalStatus:{fts:"ready",graph:result.retrievalStatus.graph,vector:vectorRequired?"ready":"unavailable"},vectorMode};
}
function page(value,access,requested){if(!value||value.path!==requested||!validPath(value.path,access.slug)||value.ref!==access.ref||typeof value.title!=="string"||value.title.length>512||typeof value.text!=="string"||Buffer.byteLength(value.text)>64*1024||typeof value.truncated!=="boolean"||value.snapshotLineStart!==1||!boundedInt(value.snapshotLineEnd)||value.kind!=="indexed-snapshot")throw Error();return {path:value.path,ref:access.ref,title:safeText(value.title,512),text:value.text,truncated:value.truncated,snapshotLineStart:1,snapshotLineEnd:value.snapshotLineEnd,kind:"indexed-snapshot"};}
/** Dedicated password-owner selected source retrieval; no model, history,
 * bearer grant, source mutation, route fallback or cross-source search. */
function createSelectedSourceHttp({auth,authority,knowledge,ftsKnowledge=knowledge,timeoutMs=15000}={}){
 if(typeof auth?.verifyPasswordSession!=="function"||typeof authority?.authorize!=="function"||typeof authority?.available!=="function"||typeof knowledge?.search!=="function"||typeof knowledge?.readIndexedFile!=="function"||typeof ftsKnowledge?.search!=="function"||typeof ftsKnowledge?.readIndexedFile!=="function"||!Number.isSafeInteger(timeoutMs)||timeoutMs<100||timeoutMs>30000)throw Error("Explicit selected-source authority required");
 const times=[];let active=0;
 return {async handle(req,res){
  if(!PATHS.has(req.url))return false;
  if(req.method!=="POST"){req.resume();res.setHeader("Allow","POST");return deny(res,405);}
  let input;try{auth.checkRequest(req);input=session(req,auth);auth.verifyPasswordSession(input);}catch{req.resume();return deny(res,401);}
  if(req.headers["content-type"]!=="application/json"||req.headers["content-encoding"]!==undefined){req.resume();return deny(res,415);}
  const length=req.headers["content-length"];if(length!==undefined&&(!/^\d+$/.test(length)||Number(length)>MAX_BODY)){req.resume();return deny(res,413);}
  const now=Date.now();while(times.length&&times[0]+60000<=now)times.shift();if(times.length>=60||active>=4){req.resume();return deny(res,429);}times.push(now);active++;
  const controller=new AbortController(),signal=controller.signal,abort=()=>controller.abort();req.once("aborted",abort);res.once("close",abort);const timer=setTimeout(()=>{abort();deny(res,503);},timeoutMs);
  try{
   let request;try{request=await body(req,signal);auth.verifyPasswordSession(input);}catch{return deny(res,400);}
   if(signal.aborted)return deny(res,503);
   if(req.url===PREFIX+"available"){if(!keys(request,""))return deny(res,400);const sources=authority.available(input);auth.verifyPasswordSession(input);if(signal.aborted)return deny(res,503);return send(res,200,{sources});}
   const search=req.url===PREFIX+"search";
   if(!keys(request,search?"question,ref,sourceId":"path,ref,sourceId")||typeof request.sourceId!=="string"||!ID.test(request.sourceId)||typeof request.ref!=="string"||!REF.test(request.ref)||search&&(typeof request.question!=="string"||!request.question.trim()||request.question.length>1000||containsCredential(request.question))||!search&&(typeof request.path!=="string"||request.path.length>512))return deny(res,400);
   const access=authority.authorize(input,request.sourceId,request.ref);if(!access)return deny(res);
   const current=()=>{if(signal.aborted)return false;const fresh=authority.authorize(input,request.sourceId,request.ref);return Boolean(fresh&&fresh.sourceId===access.sourceId&&fresh.slug===access.slug&&fresh.ref===access.ref&&fresh.version===access.version&&fresh.indexMode===access.indexMode&&!signal.aborted);};
   if(!current())return deny(res);
   if(!search&&!validPath(request.path,access.slug))return deny(res);
   const selectedKnowledge=access.indexMode==="fts-only"?ftsKnowledge:knowledge;
   if(access.indexMode!=="fts-only"&&!access.vectorProof)return deny(res);
   const value=search?await selectedKnowledge.search(access.slug,request.question.trim(),{authorized:current,signal,vectorProof:access.vectorProof}):selectedKnowledge.readIndexedFile(access.slug,request.path,access.ref);
   if(!current())return deny(res);
   const result=search?retrieval(value,access):page(value,access,request.path);
   if(!current())return deny(res);
   return send(res,200,{source:selected(access),result});
  }catch{return deny(res,503);}finally{clearTimeout(timer);req.off("aborted",abort);res.off("close",abort);active--;}
 }};
}
module.exports={createSelectedSourceHttp,validateSelectedRetrieval:retrieval,validateSelectedPage:page};
