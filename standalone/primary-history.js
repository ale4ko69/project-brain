"use strict";
const {prepareRuntimePrimaryRegistry}=require("./source-registry");
const {createLocalSourceHistory}=require("./local-source-history");
// Legacy HTTP paths remain strictly primary-only. The first authenticated
// durable owner use migrates history after the approved index is ready;
// temporary bootstrap sessions cannot create either a registry or a chat.
function createPrimaryHistoryFacade({db,auth,config,workspaceIdentity,lockFd,selectedAuthority=null}={}){
 const source=config.source,ownerSubject=auth.getAdminSubject();
 let primary=null,store=null,bound=null;const selectedContexts=new WeakMap();
 function owner(identity){
  try{return identity?.verified===true&&identity.role==="admin"&&identity.clientId==="ai-brain"&&identity.identityProvider==="local-owner"&&identity.subject===ownerSubject&&auth.getAdminSubject()===ownerSubject&&auth.status().passwordSetupRequired===false;}catch{return false;}
 }
 function password(input){
  const verified=auth.verifyPasswordSession(input);
  if(verified.subject!==ownerSubject||auth.getAdminSubject()!==ownerSubject||auth.status().passwordSetupRequired!==false)throw Error("Password-authenticated owner required");
  return verified;
 }
 function selectedProof(input,sourceId,ref){
  if(primary&&sourceId===primary.sourceId&&ref===primary.ref){
   const cp=db.prepare("SELECT ref,state FROM local_knowledge_checkpoint WHERE slug=?").get(source.slug),row=db.prepare("SELECT id,slug,state,descriptor_json FROM local_source_registry WHERE id=?").get(sourceId);
   const meta=db.prepare("SELECT owner_subject,workspace_identity FROM local_source_registry_meta WHERE singleton=1").get(),binding=db.prepare("SELECT owner_subject,workspace_identity,primary_source_id,primary_slug FROM local_history_scope WHERE singleton=1").get();
   if(cp?.state!=="ready"||cp.ref!==ref||row?.state!=="primary"||row.slug!==source.slug||JSON.parse(row.descriptor_json).ref!==ref||meta?.owner_subject!==ownerSubject||meta.workspace_identity!==workspaceIdentity||binding?.owner_subject!==ownerSubject||binding.workspace_identity!==workspaceIdentity||binding.primary_source_id!==sourceId||binding.primary_slug!==source.slug)return null;
   return {...primary,primary:true,indexMode:config.vector.mode==="disabled"?"fts-only":config.vector.mode,version:ref};
  }
  const proof=selectedAuthority?.authorize(input,sourceId,ref);
  return proof?{...proof,primary:false}:null;
 }
 function sameProof(a,b){return Boolean(a&&b&&a.sourceId===b.sourceId&&a.slug===b.slug&&a.ref===b.ref&&a.primary===b.primary&&a.indexMode===b.indexMode&&a.version===b.version);}
 function authorize(identity,{sourceId,ref}){
  if(!owner(identity))return null;
  const ctx=selectedContexts.get(identity);
  if(ctx){
   try{const fresh=password(ctx.input);if(fresh.generation!==ctx.generation||sourceId!==ctx.proof.sourceId||ref!==ctx.proof.ref)return null;const proof=selectedProof(ctx.input,sourceId,ref);return sameProof(proof,ctx.proof)?proof:null;}catch{return null;}
  }
  return primary&&sourceId===primary.sourceId&&ref===source.ref&&primary.slug===source.slug?primary:null;
 }
 function get(identity){
  if(!owner(identity))throw Error("Durable local owner required");
  if(!bound){
   primary=prepareRuntimePrimaryRegistry({db,config,workspaceIdentity,lockFd});
   store=createLocalSourceHistory(db,{ownerSubject,workspaceIdentity,primarySlug:source.slug,authorize});
   if(store.primarySourceId!==primary.sourceId)throw Error("Primary history binding mismatch");
   bound=store.forSource({sourceId:primary.sourceId,ref:primary.ref});
  }
  return bound;
 }
 const methods=["list","create","read","rename","pin","remove","removeTurn","removeTurns","importTranscript","completed","append","ensureCapacity","context"];
 const identityFor=verified=>Object.freeze({verified:true,role:"admin",clientId:"ai-brain",identityProvider:"local-owner",subject:verified.subject,email:null});
 const publicSource=p=>({sourceId:p.sourceId,slug:p.slug,ref:p.ref,label:p.label,kind:p.kind,branch:p.branch,branchState:p.branchState,indexMode:p.indexMode,primary:p.primary});
 function availableSelected(input){
  const verified=password(input),identity=identityFor(verified);get(identity);
  const first=selectedProof(input,primary.sourceId,primary.ref);if(!first)throw Error("Primary unavailable");
  const candidates=selectedAuthority?.available(input)||[];
  const result=[publicSource(first)];
  for(const c of candidates){if(c.sourceId===primary.sourceId)continue;const exact=selectedProof(input,c.sourceId,c.ref);if(exact&&!exact.primary)result.push(publicSource(exact));}
  if(password(input).generation!==verified.generation)throw Error("Owner changed");return result;
 }
 function openSelected(input,{sourceId,ref}={}){
  // Copy only the server-extracted password session input, never accept a
  // supplied identity or globally selected source as authority.
  input=Object.freeze({sessionId:input?.sessionId,csrf:input?.csrf,requestOrigin:input?.requestOrigin});
  const verified=password(input),identity=identityFor(verified);get(identity);
  const proof=selectedProof(input,sourceId,ref);if(!proof)throw Error("Selected source unavailable");
  selectedContexts.set(identity,{input,proof,generation:verified.generation});
  const scoped=store.forSource({sourceId,ref});
  const access=()=>authorize(identity,{sourceId,ref});
  const current=()=>Boolean(access());
  const execute=(method,...args)=>{if(!methods.includes(method)||!current())throw Error("Selected source unavailable");const result=scoped[method](identity,...args);if(!current())throw Error("Selected source unavailable");return result;};
  return Object.freeze({source:publicSource(proof),current,execute,access,identity});
 }
 return Object.freeze({...Object.fromEntries(methods.map(name=>[name,(identity,...args)=>get(identity)[name](identity,...args)])),availableSelected,openSelected});
}
module.exports={createPrimaryHistoryFacade};
