"use strict";
const {createHash}=require("node:crypto"),{canonicalSourcePath}=require("../shared/source-access-policy"),{validateSelectedRetrieval,validateSelectedPage}=require("./selected-source-http");
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/,REF=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/,SHA=/^[a-f0-9]{64}$/;
const fail=()=>Error("Group retrieval unavailable or not authorized");
const digest=v=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const MODE=new Set(["fts-only","lexical-chroma","semantic-bge"]),CHANNELS=["fts","vector","graph"],LIMIT=8,EXCERPT_BYTES=16384;
function createGroupScopeResolver({db,auth,groups,primaryAuthority,candidateAuthority}){
 function resolve(input,groupId,version){
  if(typeof groupId!=="string"||!UUID.test(groupId)||!Number.isSafeInteger(version)||version<1)throw fail();
  const owner=auth.apiGrantOwner(input),group=groups.list().find(g=>g.id===groupId&&g.version===version&&g.state==="active");
  if(!group||group.sourceIds.length<2||group.sourceIds.length>8||group.sourceIds[0]!==group.mainSourceId)throw fail();
  const internal=group.sourceIds.map((id,i)=>{
   const row=db.prepare("SELECT id,slug,state,descriptor_json FROM local_source_registry WHERE id=?").get(id);
   if(!row||!["primary","registered"].includes(row.state))throw fail();const ref=JSON.parse(row.descriptor_json).ref;
   if(typeof ref!=="string"||!REF.test(ref))throw fail();
   const primary=row.state==="primary",authority=primary?primaryAuthority:candidateAuthority,access=authority.authorize(input,id,ref),pin=primary?authority.issue(input,id,ref):authority.issueMachineBinding(input,id,ref);
   if(!access||!pin||pin.sourceId!==id||pin.slug!==row.slug||pin.ref!==ref||access.sourceId!==id||access.slug!==row.slug||access.ref!==ref||access.version!==pin.version||!SHA.test(pin.sourceProof)||!MODE.has(access.indexMode)||access.indexMode!=="fts-only"&&!access.vectorProof)throw fail();
   return {access,proof:pin.sourceProof,public:{sourceId:id,slug:row.slug,ref,indexMode:access.indexMode,sourceRole:i===0?"main":"related"}};
  });
  const scopeDigest=digest(["project-brain/group-scope/v1",owner.subject,owner.generationProof,groupId,version,group.mainSourceId,internal.map(v=>[v.public,v.access.version,v.proof])]);
  const current=auth.apiGrantOwner(input);if(current.subject!==owner.subject||current.generationProof!==owner.generationProof)throw fail();
  return {scope:{groupId,groupVersion:version,mainSourceId:group.mainSourceId,sources:internal.map(v=>v.public),scopeDigest},internal};
 }
 // Request-local metadata fence. Full authority/index hashing still occurs
 // before dispatch and immediately before returning. The tight callbacks
 // re-read bounded metadata only, never hash whole FTS bodies repeatedly.
 function metadata(input,id,version,sourceIds){
  const owner=auth.apiGrantOwner(input),group=db.prepare("SELECT * FROM local_project_groups WHERE id=?").get(id);
  if(!group||group.version!==version||group.state!=="active")throw fail();
  const members=db.prepare("SELECT * FROM local_project_group_sources WHERE group_id=? ORDER BY position LIMIT 9").all(id);
  if(members.length!==sourceIds.length||members.some((m,i)=>m.position!==i||m.source_id!==sourceIds[i]))throw fail();
  const optional=(table,key,value)=>db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)?db.prepare("SELECT * FROM "+table+" WHERE "+key+"=?").all(value):null;
  const records=sourceIds.map(sourceId=>{
   const row=db.prepare("SELECT * FROM local_source_registry WHERE id=?").get(sourceId);if(!row)throw fail();
   return [row,optional("local_source_activation","source_id",sourceId),optional("local_source_index_modes","source_id",sourceId),optional("local_knowledge_checkpoint","slug",row.slug),optional("local_index_manifest","slug",row.slug),optional("local_knowledge_builds","slug",row.slug)];
  });
  return digest([owner.subject,owner.generationProof,group,members,optional("local_project_group_meta","singleton",1),optional("local_source_registry_meta","singleton",1),optional("local_primary_vector_binding","singleton",1),records]);
 }
 function open(input,id,version){
  const initial=resolve(input,id,version),ids=initial.scope.sources.map(s=>s.sourceId),fence=metadata(input,id,version,ids);
  const current=()=>{try{return metadata(input,id,version,ids)===fence;}catch{return false;}};
  const verify=()=>{try{return current()&&resolve(input,id,version).scope.scopeDigest===initial.scope.scopeDigest&&current();}catch{return false;}};
  return Object.freeze({scope:Object.freeze(initial.scope),internal:initial.internal,current,verify});
 }
 return Object.freeze({open});
}
function truncateUtf8(text,max){let out="",bytes=0;for(const cp of text){const n=Buffer.byteLength(cp);if(bytes+n>max)break;out+=cp;bytes+=n;}return out;}
function ranked(raw,checked,source){
 const channels=raw.retrievalSources;if(!channels||typeof channels!=="object"||Array.isArray(channels)||Object.keys(channels).sort().join(",")!=="fts,graph,vector")throw fail();
 const ranks={};for(const ch of CHANNELS){const list=channels[ch];if(!Array.isArray(list)||list.length>64||new Set(list).size!==list.length||list.some(p=>typeof p!=="string"||p.length>512||canonicalSourcePath(p)!==source.slug))throw fail();ranks[ch]=new Map(list.map((p,i)=>[p,i+1]));}
 return checked.citations.map(c=>{
  const derived=c.channels.map(ch=>ranks[ch].get(c.path));if(!derived.length||derived.some(r=>!Number.isSafeInteger(r)))throw fail();
  return {citation:{...c,sourceId:source.sourceId,slug:source.slug},score:derived.reduce((sum,r)=>sum+1/(30+r),0)};
 });
}
function fuseGroup(scope,results){
 if(results.length!==scope.sources.length||results.some((r,i)=>r.source.sourceId!==scope.sources[i].sourceId))throw fail();
 const order=(a,b)=>b.score-a.score||a.citation.sourceId.localeCompare(b.citation.sourceId)||a.citation.path.localeCompare(b.citation.path);
 const lists=results.map(r=>r.ranked.slice().sort(order)),seen=new Set(),citations=[];let remaining=EXCERPT_BYTES;
 const take=row=>{if(!row||citations.length>=LIMIT)return;const c=row.citation,key=JSON.stringify([c.sourceId,c.ref,c.path]);if(seen.has(key))return;seen.add(key);citations.push({...c});};
 // Main first, then one real relevant citation per linked source (never invent).
 for(const list of lists)take(list[0]);for(const row of lists.flat().sort(order))take(row);
 for(let i=0;i<citations.length;i++){const c=citations[i];c.excerpt=truncateUtf8(c.excerpt,Math.floor(remaining/(citations.length-i)));remaining-=Buffer.byteLength(c.excerpt);}
 const paths=new Set(citations.map(c=>JSON.stringify([c.sourceId,c.ref,c.path]))),graph=[],symbolRelations=[];
 for(const {source,checked} of results){
  const allowed=p=>paths.has(JSON.stringify([source.sourceId,source.ref,p]));
  for(const e of checked.graph){if(graph.length+symbolRelations.length>=30)break;if(allowed(e.source)&&allowed(e.target))graph.push({...e,sourceId:source.sourceId,slug:source.slug,ref:source.ref,targetSourceId:source.sourceId,targetRef:source.ref});}
  for(const e of checked.symbolRelations){if(graph.length+symbolRelations.length>=30)break;if(allowed(e.source)&&allowed(e.target))symbolRelations.push({...e,sourceId:source.sourceId,slug:source.slug,targetSourceId:source.sourceId,targetRef:source.ref});}
 }
 return {scope,status:"retrieval-only",answer:null,citations,graph,symbolRelations,dependencies:[],retrievalStatusBySource:results.map(({source,checked})=>({...source,retrievalStatus:checked.retrievalStatus,vectorMode:checked.vectorMode,symbolRelationCoverage:checked.symbolRelationCoverage,tsRelationCoverage:checked.tsRelationCoverage??null,jsAstCoverage:checked.jsAstCoverage??null})),coverage:{sourcesSearched:results.length,candidateCitations:lists.reduce((n,v)=>n+v.length,0),returnedCitations:citations.length,excerptBytes:EXCERPT_BYTES-remaining,dependencyEvidence:"not-implemented"}};
}
function createGroupRetrieval({resolver,knowledge,ftsKnowledge=knowledge,vectorAdapter=null,dependencies=null}){
 async function check(scope,access,signal){if(signal?.aborted||!scope.current())throw fail();if(access.indexMode!=="fts-only"){if(!access.vectorProof||typeof vectorAdapter?.verifyProof!=="function")throw fail();await vectorAdapter.verifyProof(access.slug,access.ref,access.vectorProof,{signal});}if(signal?.aborted||!scope.current())throw fail();}
 const adapter=access=>access.indexMode==="fts-only"?ftsKnowledge:knowledge;
 async function search(input,{groupId,version,question},signal,deadline=Infinity,bound=null){
  const scope=bound??resolver.open(input,groupId,version);if(scope.scope.groupId!==groupId||scope.scope.groupVersion!==version||!scope.current())throw fail();const results=new Array(scope.internal.length);
  const local=new AbortController(),combined=signal?AbortSignal.any([signal,local.signal]):local.signal;
  let next=0;
  async function worker(){while(next<scope.internal.length){const i=next++,v=scope.internal[i],a=v.access;try{
    await check(scope,a,combined);const raw=await adapter(a).search(a.slug,question,{authorized:()=>!combined.aborted&&scope.current(),signal:combined,vectorProof:a.vectorProof??null});
    await check(scope,a,combined);const checked=validateSelectedRetrieval(raw,a);results[i]={source:v.public,checked,ranked:ranked(raw,checked,v.public)};
   }catch{local.abort();throw fail();}}}
  // Drain both workers before releasing the global request slot; cancellation
  // does not permit abandoned provider work to run alongside another group.
  const settled=await Promise.allSettled([worker(),worker()]);
  if(combined.aborted||settled.some(r=>r.status==="rejected")||!scope.current())throw fail();
  const result=fuseGroup(scope.scope,results);
  if(combined.aborted||Date.now()>=deadline||!scope.current())throw fail();
  const pending=dependencies?.prepare(scope,(access,path)=>adapter(access).readIndexedFile(access.slug,path,access.ref),combined);
  // Recheck previously completed vector proofs after all stored package
  // reads and before publishing either aggregate response or evidence.
  for(const v of scope.internal)await check(scope,v.access,combined);
  if(combined.aborted||Date.now()>=deadline||!scope.verify()||Date.now()>=deadline)throw fail();
  if(pending){const evidence=pending.publish();result.dependencies=evidence.dependencies;result.coverage.dependencyEvidence=evidence.dependencyCoverage;}
  if(combined.aborted||Date.now()>=deadline||!scope.current())throw fail();return result;
 }
 async function page(input,{groupId,version,scopeDigest,sourceId,ref,path},signal,deadline=Infinity){
  const scope=resolver.open(input,groupId,version),v=scope.internal.find(x=>x.public.sourceId===sourceId&&x.public.ref===ref);
  if(scope.scope.scopeDigest!==scopeDigest||!v||canonicalSourcePath(path)!==v.public.slug)throw fail();
  for(const member of scope.internal)await check(scope,member.access,signal);
  const result=validateSelectedPage(adapter(v.access).readIndexedFile(v.access.slug,path,ref),v.access,path);
  for(const member of scope.internal)await check(scope,member.access,signal);
  if(signal?.aborted||Date.now()>=deadline||!scope.verify()||Date.now()>=deadline)throw fail();return {scope:scope.scope,source:v.public,result};
 }
 async function verifyScope(scope,signal,deadline=Infinity){for(const v of scope.internal)await check(scope,v.access,signal);if(signal?.aborted||Date.now()>=deadline||!scope.verify()||Date.now()>=deadline)throw fail();return true;}
 return Object.freeze({search,page,verifyScope});
}
module.exports={createGroupScopeResolver,createGroupRetrieval,fuseGroup};
