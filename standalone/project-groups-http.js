"use strict";
const fs=require("node:fs"),path=require("node:path"),{prepareRuntimePrimaryRegistry,readRuntimeSourceMetadata}=require("./source-registry"),{createProjectGroups}=require("./project-groups"),{readSelectedSession,readSelectedBody}=require("./selected-history-http");
const script=fs.readFileSync(path.join(__dirname,"ui-project-groups.js"),"utf8"),PREFIX="/local/project-groups/",ASSET="/local-assets/project-groups.js",ACTIONS=new Set(["list","create","update","archive"]);
function createProjectGroupsHttp({db,auth,config,workspaceIdentity,workspaceNamespace,lockFd,knowledge}){
 const ownerSubject=auth.getAdminSubject(),store=createProjectGroups(db,{ownerSubject,workspaceIdentity});
 return {async handle(req,res){
  const action=req.url?.startsWith(PREFIX)?req.url.slice(PREFIX.length):null;if(req.url!==ASSET&&!ACTIONS.has(action))return false;
  function send(status,value,type="application/json"){if(!res.destroyed&&!res.writableEnded){res.writeHead(status,{"Content-Type":type+"; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'none'","Referrer-Policy":"no-referrer"});res.end(type==="application/json"?JSON.stringify(value):value);}return true;}
  try{auth.checkRequest(req);}catch{return send(403,{error:"Local access required"});}
  if(req.method==="GET"&&req.url===ASSET)return send(200,script,"application/javascript");
  if(req.method!=="POST"||!ACTIONS.has(action)){req.resume();return send(405,{error:"Unsupported project group operation"});}
  let input,owner;try{input=readSelectedSession(req,auth);owner=auth.verifyPasswordSession(input);if(owner.subject!==ownerSubject)throw Error();}catch{req.resume();return send(401,{error:"Password-authenticated owner required"});}
  const current=()=>{try{const s=auth.verifyPasswordSession(input);return s.subject===owner.subject&&s.generation===owner.generation;}catch{return false;}};
  try{
   if(req.headers["content-type"]!=="application/json"||req.headers["content-encoding"]!==undefined)throw Error();
   const data=await readSelectedBody(req,4096,AbortSignal.timeout(10000));if(!current()||!data||typeof data!=="object"||Array.isArray(data))throw Error();
   if(action==="list"){
    if(Object.keys(data).length)throw Error();
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='local_source_registry'").get())prepareRuntimePrimaryRegistry({db,config,workspaceIdentity,lockFd});
    const groups=store.list(),metadata=readRuntimeSourceMetadata({db,config,workspaceIdentity,workspaceNamespace,session:owner,knowledge});
    const sources=metadata.sources.map(({id,slug,label,kind,ref,branch,branchState,indexMode,state,indexStatus,selectedAccess})=>({sourceId:id,slug,label,kind,ref,branch,branchState,indexMode,state,indexStatus,selectedAccess}));
    if(!current())throw Error();return send(200,{groups,sources,retrievalEnabled:false,groupChatEnabled:true});
   }
   const group=store.mutate(action,data,current);if(!current())throw Error();return send(200,{group,retrievalEnabled:false});
  }catch{return send(409,{error:"Project group unavailable, invalid or changed. Refresh and retry."});}
 }};
}
module.exports={createProjectGroupsHttp};
