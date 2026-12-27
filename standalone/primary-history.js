"use strict";
const {prepareRuntimePrimaryRegistry}=require("./source-registry");
const {createLocalSourceHistory}=require("./local-source-history");
// Legacy HTTP paths remain strictly primary-only. The first authenticated
// durable owner use migrates history after the approved index is ready;
// temporary bootstrap sessions cannot create either a registry or a chat.
function createPrimaryHistoryFacade({db,auth,config,workspaceIdentity,lockFd}={}){
 const source=config.source,ownerSubject=auth.getAdminSubject();
 let primary=null,store=null,bound=null;
 function owner(identity){
  try{return identity?.verified===true&&identity.role==="admin"&&identity.clientId==="ai-brain"&&identity.identityProvider==="local-owner"&&identity.subject===ownerSubject&&auth.getAdminSubject()===ownerSubject&&auth.status().passwordSetupRequired===false;}catch{return false;}
 }
 function authorize(identity,{sourceId,ref}){
  return owner(identity)&&primary&&sourceId===primary.sourceId&&ref===source.ref&&primary.slug===source.slug?primary:null;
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
 return Object.freeze(Object.fromEntries(methods.map(name=>[name,(identity,...args)=>get(identity)[name](identity,...args)])));
}
module.exports={createPrimaryHistoryFacade};
