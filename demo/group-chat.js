"use strict";
const {createHash}=require("node:crypto"),{FABRIC,BRAIN}=require("./source-catalog"),{createHostedGroupHistory,snapshot,validResult}=require("./group-history"),{validateSelectedRetrieval,validateSelectedPage}=require("../standalone/selected-source-http"),{fuseGroup}=require("../standalone/group-retrieval"),{containsCredential}=require("../runtime/history"),{canonicalSourcePath}=require("../shared/source-access-policy");
const PREFIX="/auth/demo/groups/",GROUP="55dbbac3-219f-4d1b-aacb-a816de652252",BRAIN_ID="05578896-af0d-4bbb-ac88-2142ab0dbe48",FABRIC_ID="ce762f36-7c48-474d-a15e-cac2aa01ec02",LABEL="Project Brain + AI Agent Fabric";
const REF=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/,UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/,SHA=/^[a-f0-9]{64}$/;
const exact=(o,keys)=>o&&typeof o==="object"&&!Array.isArray(o)&&Object.keys(o).sort().join(",")===keys,match=(v,r)=>typeof v==="string"&&r.test(v),hash=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex"),sameIdentity=(a,b)=>a.subject===b.subject&&a.role===b.role&&a.dailyLimit===b.dailyLimit&&a.clientId===b.clientId;
const fail=()=>Error("Hosted project group unavailable");
function createHostedGroupRoutes({catalog,knowledge,historyDb,retrievalAdmission,fabricIndexMode,admitted,timeoutMs=20000}={}){
 if(!catalog||!knowledge||!historyDb||!["semantic-bge","lexical-chroma"].includes(fabricIndexMode)||typeof admitted!=="function"||typeof retrievalAdmission?.admit!=="function"||!Number.isSafeInteger(timeoutMs)||timeoutMs<100||timeoutMs>30000)throw fail();
 const history=createHostedGroupHistory(historyDb),actions=new Set(["open","list","create","get","rename","pin","delete","archive/list","archive/delete","chat","page","available"]);
 function resolve(identity){
  const primary=knowledge.checkpoint.get(FABRIC),brainRef=catalog.secondaryRef,fabricRef=primary?.ref;
  if(!match(brainRef,REF)||!match(fabricRef,REF))return null;
  const brainVersion=catalog.proofVersion(identity,BRAIN,brainRef),fabricVersion=catalog.proofVersion(identity,FABRIC,fabricRef);
  if(brainVersion===null||fabricVersion===null||!Number.isSafeInteger(brainVersion)||!Number.isSafeInteger(fabricVersion))return null;
  const sources=[{sourceId:BRAIN_ID,slug:BRAIN,ref:brainRef,indexMode:"semantic-bge",sourceRole:"main"},{sourceId:FABRIC_ID,slug:FABRIC,ref:fabricRef,indexMode:fabricIndexMode,sourceRole:"related"}];
  const scope={groupId:GROUP,groupVersion:1,mainSourceId:BRAIN_ID,scopeDigest:hash([GROUP,identity.subject,identity.role,identity.dailyLimit,brainVersion,fabricVersion,sources]),sources};
  return Object.freeze(scope);
 }
 function availability(identity){const scope=resolve(identity);return scope?{groupChatEnabled:true,groupHistoryEnabled:true,snapshotDigest:snapshot(scope),groups:[{id:GROUP,label:LABEL,mainSourceId:BRAIN_ID,sourceIds:[BRAIN_ID,FABRIC_ID],state:"active",version:1}],sources:scope.sources.map(({sourceId,slug,ref,indexMode})=>({sourceId,slug,ref,indexMode,label:slug===BRAIN?"Project Brain":"AI Agent Fabric"}))}:{groupChatEnabled:false,groupHistoryEnabled:true,groups:[],sources:[]};}
 function adapter(source){return source.slug===BRAIN?catalog.scopedKnowledge:knowledge;}
 async function retrieve(scope,question,authorize,signal){
  const results=[];
  for(const source of scope.sources){
   if(signal.aborted||!await authorize())throw fail();
   const raw=await adapter(source).search(source.slug,question,{authorized:authorize,signal}),checked=validateSelectedRetrieval(raw,source);
   if(signal.aborted||!await authorize())throw fail();
   const channels=raw.retrievalSources;if(!exact(channels,"fts,graph,vector"))throw fail();const ranks={};
   for(const ch of ["fts","graph","vector"]){const list=channels[ch];if(!Array.isArray(list)||list.length>64||new Set(list).size!==list.length||list.some(p=>typeof p!=="string"||p.length>512||canonicalSourcePath(p)!==source.slug))throw fail();ranks[ch]=new Map(list.map((p,i)=>[p,i+1]));}
   const ranked=checked.citations.map(c=>{const vals=c.channels.map(ch=>ranks[ch].get(c.path));if(!vals.length||vals.some(r=>!Number.isSafeInteger(r)))throw fail();return {citation:{...c,sourceId:source.sourceId,slug:source.slug},score:vals.reduce((n,r)=>n+1/(30+r),0)};});
   results.push({source,checked,ranked});
  }
  const result=fuseGroup(scope,results);result.coverage.dependencyEvidence="not-inspected-hosted";
  if(!validResult(result,scope))throw fail();return result;
 }
 async function handle({req,res,send,json,authenticateRequest}){
  const action=req.url.slice(PREFIX.length);
  const deny=(status=403)=>send(status,{error:"Hosted project group unavailable or not authorized."});
  if(!actions.has(action))return deny(404);
  if(req.headers["x-project-brain-source"]!==undefined||req.headers["x-project-brain-ref"]!==undefined||req.headers["content-encoding"]!==undefined)return deny(400);
  const identity=await authenticateRequest(req),body=await json(req,8192),fresh=await authenticateRequest(req);
  if(!sameIdentity(identity,fresh)||!admitted(fresh))return deny();
  if(action==="available")return exact(body,"")?send(200,availability(fresh)):deny(400);
  if(action==="archive/list"||action==="archive/delete"){if(!exact(body,action==="archive/list"?"":"id")||action==="archive/delete"&&!match(body.id,UUID))return deny(400);try{return send(200,history.archive(fresh,action.slice(8),body.id));}catch{return deny();}}
  const keys=action==="open"?"groupId,version":action==="list"||action==="create"?"groupId,scopeDigest,version":action==="chat"?"chatId,groupId,mode,question,requestId,scopeDigest,version":action==="page"?"groupId,path,ref,scopeDigest,sourceId,version":action==="rename"?"groupId,id,scopeDigest,title,version":action==="pin"?"groupId,id,pinned,scopeDigest,version":"groupId,id,scopeDigest,version";
  if(!exact(body,keys)||body.groupId!==GROUP||body.version!==1||action!=="open"&&!match(body.scopeDigest,SHA)||action==="chat"&&(!match(body.chatId,UUID)||!match(body.requestId,UUID)||body.mode!=="retrieval"||typeof body.question!=="string"||body.question.trim().length<2||body.question.length>1000||Buffer.byteLength(body.question)>4000||containsCredential(body.question))||action==="page"&&(!match(body.sourceId,UUID)||!match(body.ref,REF)||typeof body.path!=="string"||body.path.length>512)||["get","rename","pin","delete"].includes(action)&&!match(body.id,UUID))return deny(400);
  const scope=resolve(fresh);if(!scope||action!=="open"&&body.scopeDigest!==scope.scopeDigest)return deny();
  let live=fresh;const current=()=>resolve(live)?.scopeDigest===scope.scopeDigest;
  const authorize=async()=>{try{const next=await authenticateRequest(req);if(!sameIdentity(identity,next)||!admitted(next))return false;live=next;return current();}catch{return false;}};
  const release=(action==="chat"||action==="page")?catalog.gate.tryAcquire():null;if((action==="chat"||action==="page")&&!release)return deny(429);
  const controller=new AbortController(),signal=AbortSignal.any([controller.signal,AbortSignal.timeout(timeoutMs)]),abort=()=>controller.abort();req.on?.("aborted",abort);res?.on?.("close",abort);
  try{
   if(!await authorize()||signal.aborted)return deny();const bound=history.open(live,scope,()=>!signal.aborted&&current());
   let result;
   if(action==="open"||action==="list")result={scope,chats:bound.list(),snapshotDigest:bound.snapshotDigest,aiAvailable:false,completeOnly:true};
   else if(action==="create")result={scope,chat:bound.create()};
   else if(action==="get")result={scope,...bound.read(body.id)};
   else if(action==="rename")result={chat:bound.rename(body.id,body.title)};
   else if(action==="pin")result={chat:bound.pin(body.id,body.pinned)};
   else if(action==="delete")result=bound.delete(body.id);
   else if(action==="page"){const source=scope.sources.find(s=>s.sourceId===body.sourceId&&s.ref===body.ref);if(!source||canonicalSourcePath(body.path)!==source.slug)return deny();result={scope,source,result:validateSelectedPage(adapter(source).readIndexedFile(source.slug,body.path,source.ref),source,body.path)};}
   else{
    const q=body.question.trim(),old=bound.completed(body.chatId,body.requestId);
    if(old){if(old.question!==q)return deny(409);result=old.result;}
    else{bound.capacity(body.chatId);if(!retrievalAdmission.admit(live.subject,2))return deny(429);const value=await retrieve(scope,q,authorize,signal);if(!await authorize()||signal.aborted)return deny();result=bound.append(body.chatId,body.requestId,q,value);}
   }
   if(!await authorize()||signal.aborted)return deny();return send(200,result);
  }catch{return deny(signal.aborted?503:403);}finally{req.off?.("aborted",abort);res?.off?.("close",abort);release?.();}
 }
 return Object.freeze({matches:url=>typeof url==="string"&&url.startsWith(PREFIX)&&actions.has(url.slice(PREFIX.length)),handle,availability,recover:()=>false});
}
module.exports={createHostedGroupRoutes,GROUP,BRAIN_ID,FABRIC_ID,LABEL};
