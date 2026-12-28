"use strict";
const {normalizeConfigEnv}=require("./config-env");
const {createHash}=require("node:crypto");
const path=require("node:path");
const fabric={id:"ai-agent-fabric",slug:"ai-agent-fabric",kind:"github",label:"AI Agent Fabric",locator:"https://github.com/ale4ko69/ai-agent-fabric.git"};
function approvedSourceRegistry(raw="[]"){
 const values=JSON.parse(raw);if(!Array.isArray(values)||values.length>31)throw Error("Invalid approved source configuration");
 const map=new Map([[fabric.id,fabric]]);
 for(const input of values){
  if(!input||typeof input!=="object")throw Error("Invalid approved source record");
  let locator,label,kind=input.kind;
  if(kind==="github"){
   if(typeof input.url!=="string")throw Error("Explicit approved public GitHub URL required");
   const url=new URL(input.url);const match=/^\/([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9_.-]{1,100})(?:\.git)?\/?$/.exec(url.pathname);
   if(url.protocol!=="https:"||url.hostname!=="github.com"||url.port||url.username||url.password||url.search||url.hash||!match||match[2]==="."||match[2]==="..")throw Error("Invalid approved GitHub repository");
   const repo=match[2].replace(/\.git$/,"");if(!repo)throw Error("Invalid repository");
   locator="https://github.com/"+match[1].toLowerCase()+"/"+repo.toLowerCase()+".git";label=repo;
  }else if(kind==="folder"){
   if(typeof input.path!=="string"||!path.isAbsolute(input.path)||input.path.includes("\0"))throw Error("Explicit approved local folder path required");
   // Configuration is controlled by the deployment owner. Registration is
   // metadata only; this does not read/scan the folder or permit arbitrary paths.
   locator=path.resolve(input.path);label=path.basename(locator);if(!label)throw Error("Root folder cannot be registered");
  }else throw Error("Unknown source kind");
  if(locator===fabric.locator)continue;
  const id=createHash("sha256").update(kind+"\0"+locator).digest("hex").slice(0,20);
  const normalized=label.toLowerCase().replace(/[^a-z0-9-]/g,"-").replace(/^-+|-+$/g,"").slice(0,36)||"source";
  const slug=normalized+"-"+id.slice(0,12);
  const refType=input.refType||"branch",refValue=input.refValue||"main";
  if(!["branch","tag","commit"].includes(refType)||typeof refValue!=="string"||refValue.length>100||!(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/).test(refValue)||refValue.includes("..")||refValue.includes("//")||refType==="commit"&&!/^[a-f0-9]{40,64}$/.test(refValue))throw Error("Invalid approved ref");
  map.set(id,{id,slug,kind,label,locator,refType,refValue});
 }
 return map;
}
function createAdminObservability({db,knowledgeDb=db,knowledge=null,vector,getAdminSubject,sourcePolicy=null,scanner=null,providerSettings=null,env={},readDbBytes=()=>null,readKnowledgeDbBytes=null,clock=()=>new Date()}={}){
 env=normalizeConfigEnv(env);
 if(typeof getAdminSubject!=="function")throw Error("Project admin subject registry required");
 const approved=approvedSourceRegistry(env.APPROVED_SOURCES_JSON||"[]");
 db.exec("CREATE TABLE IF NOT EXISTS demo_source_registry(id TEXT PRIMARY KEY,slug TEXT NOT NULL UNIQUE,kind TEXT NOT NULL,label TEXT NOT NULL,registered_at INTEGER NOT NULL)");db.exec("CREATE TABLE IF NOT EXISTS demo_source_settings(id TEXT PRIMARY KEY,ref_type TEXT NOT NULL,ref_value TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 0,scope TEXT NOT NULL DEFAULT 'none')");
 db.exec("CREATE TABLE IF NOT EXISTS demo_source_pending(id TEXT PRIMARY KEY,locator TEXT NOT NULL)");
 function admin(identity){if(identity?.verified!==true||identity.role!=="admin"||identity.clientId!=="ai-brain"||!identity.subject||identity.subject!==getAdminSubject())throw Error("Administrator required");}
 const checkpoint=slug=>knowledge?knowledge.checkpoint.get(slug):knowledgeDb.prepare("SELECT slug,ref,state FROM local_knowledge_checkpoint WHERE slug=?").get(slug)||null;
 // Existing explicitly approved public source is registered only when index exists.
 if(checkpoint(fabric.slug))db.prepare("INSERT OR IGNORE INTO demo_source_registry VALUES(?,?,?,?,?)").run(fabric.id,fabric.slug,fabric.kind,fabric.label,clock().getTime());
 function snapshotSources(){
  return db.prepare("SELECT * FROM demo_source_registry ORDER BY registered_at,id").all().map(row=>{
   const source=approved.get(row.id),cp=checkpoint(row.slug),policy=sourcePolicy?.record(row.slug),settings=db.prepare("SELECT * FROM demo_source_settings WHERE id=?").get(row.id),pending=db.prepare("SELECT locator FROM demo_source_pending WHERE id=?").get(row.id);const exactApproval=Boolean(source)&&(!pending||source.refType===settings?.ref_type&&source.refValue===settings?.ref_value&&source.locator===pending.locator);
   return {id:row.id,slug:row.slug,kind:row.kind,label:row.label,reference:source?.kind==="github"?source.locator:pending?.locator||null,approved:exactApproval,pendingApproval:Boolean(pending)&&!exactApproval,refType:row.id===fabric.id?"commit":settings?.ref_type||source?.refType||null,refValue:row.id===fabric.id?cp?.ref||null:settings?.ref_value||source?.refValue||null,enabled:policy?policy.state==="active":row.id===fabric.id||Boolean(settings?.enabled),scope:policy?.scope||(row.id===fabric.id?"public-demo":"none"),policy,locked:row.id===fabric.id||Boolean(cp),index:{state:cp?.state||"not-indexed",ref:cp?.ref||null},scanMode:row.id===fabric.id&&scanner?.trackingStatus?.()?"approved public main tracking":"manual"};
  });
 }
 function listSources(identity){
  admin(identity);const registered=snapshotSources();return {registered,available:[...approved.values()].filter(src=>!registered.some(row=>row.id===src.id)).map(src=>({id:src.id,kind:src.kind,label:src.label,reference:src.kind==="github"?src.locator:null,refType:src.refType||null,refValue:src.refValue||null}))};
 }
 function registerSource(identity,{id,label,refType,refValue,enabled=false,scope="none",candidateUrl=null}={}){
  admin(identity);if(candidateUrl!==null){
   if(id!==undefined&&id!==null&&id!==""||enabled!==false||scope!=="none"||typeof candidateUrl!=="string"||!/^https:\/\/github\.com\/[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}\/?$/i.test(candidateUrl)||!["branch","tag","commit"].includes(refType)||typeof refValue!=="string"||!refValue)throw Error("Invalid disabled repository candidate");
   const proposed=[...approvedSourceRegistry(JSON.stringify([{kind:"github",url:candidateUrl,refType,refValue}])).values()].find(value=>value.id!==fabric.id);if(!proposed)throw Error("Existing repository");const candidate=label==null||label===""?proposed.label:typeof label==="string"?label.trim():"";if(!candidate||candidate.length>100||/[\u0000-\u001f]/.test(candidate))throw Error("Invalid display label");
   const existing=db.prepare("SELECT id FROM demo_source_registry WHERE id=?").get(proposed.id);if(existing)return listSources(identity);
   db.exec("BEGIN IMMEDIATE");try{db.prepare("INSERT INTO demo_source_registry VALUES(?,?,?,?,?)").run(proposed.id,proposed.slug,"github",candidate,clock().getTime());db.prepare("INSERT INTO demo_source_settings VALUES(?,?,?,?,?)").run(proposed.id,proposed.refType,proposed.refValue,0,"none");db.prepare("INSERT INTO demo_source_pending VALUES(?,?)").run(proposed.id,proposed.locator);db.exec("COMMIT");}catch(e){db.exec("ROLLBACK");throw e;}
   return listSources(identity);
  }const src=approved.get(id);if(!src)throw Error("Source not explicitly approved");
  const candidate=label==null?src.label:typeof label==="string"?label.trim():"";
  if(!candidate||candidate.length>100||/[\u0000-\u001f]/.test(candidate))throw Error("Invalid display label");
  if(src.id===fabric.id)return listSources(identity);
  if(enabled!==false||scope!=="none"||(refType!=null&&refType!==src.refType)||(refValue!=null&&refValue!==src.refValue))throw Error("Only explicitly approved ref and disabled, unscoped registration allowed");
  db.exec("BEGIN IMMEDIATE");try{
   db.prepare("INSERT OR IGNORE INTO demo_source_registry VALUES(?,?,?,?,?)").run(src.id,src.slug,src.kind,candidate,clock().getTime());
   db.prepare("INSERT OR IGNORE INTO demo_source_settings(id,ref_type,ref_value,enabled,scope) VALUES(?,?,?,?,?)").run(src.id,src.refType,src.refValue,0,"none");
   db.exec("COMMIT");
  }catch(e){db.exec("ROLLBACK");throw e;}
  return listSources(identity);
 }
 function renameSource(identity,{id,label}={}){
  admin(identity);if(typeof label!=="string"||!label.trim()||label.trim().length>100||/[\u0000-\u001f]/.test(label))throw Error("Invalid display label");
  db.prepare("UPDATE demo_source_registry SET label=? WHERE id=?").run(label.trim(),id);
  return listSources(identity);
 }
 function removeSource(identity,{id}={}){
  admin(identity);
  const row=db.prepare("SELECT id,slug FROM demo_source_registry WHERE id=?").get(id);
  if(!row||id===fabric.id||checkpoint(row.slug))throw Error("Indexed source requires a separate decommission procedure");
  db.exec("BEGIN IMMEDIATE");try{db.prepare("DELETE FROM demo_source_pending WHERE id=?").run(id);db.prepare("DELETE FROM demo_source_settings WHERE id=?").run(id);db.prepare("DELETE FROM demo_source_registry WHERE id=?").run(id);db.exec("COMMIT");}catch(e){db.exec("ROLLBACK");throw e;}
  return listSources(identity);
 }
 function provider(prefix){
  if(providerSettings){const data=providerSettings.current(prefix==="CHAT_AI"?"chat":"researcher");return {enabled:data.enabled,provider:data.provider,model:data.model};}const enabled=env[prefix+"_ENABLED"]==="true";
  return {enabled,provider:enabled?env[prefix+"_PROVIDER"]||null:null,model:enabled?env[prefix+"_MODEL"]||null:null};
 }
 function usage(){
  const exists=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='local_workload_ledger'").get();
  if(!exists)return {available:false,records:null};
  const day=clock().toISOString().slice(0,10);
  const columns=new Set(db.prepare("PRAGMA table_info(local_workload_ledger)").all().map(x=>x.name));const extra=["actual_input_tokens","actual_output_tokens","cached_input_tokens"].every(k=>columns.has(k))?",sum(actual_input_tokens) AS inputTokens,sum(actual_output_tokens) AS outputTokens,sum(cached_input_tokens) AS cachedInputTokens,count(actual_input_tokens) AS measuredRequests":"";return {available:true,day,records:db.prepare("SELECT role,status,count(*) AS requests"+extra+" FROM local_workload_ledger WHERE day=? GROUP BY role,status ORDER BY role,status").all(day)};
 }
 async function dashboard(identity){
  admin(identity);
  const before=checkpoint(fabric.slug),start=Date.now();
  const indexed=before?.state==="ready";
  const counts=indexed?{
   indexedPages:knowledgeDb.prepare("SELECT count(*) AS n FROM wiki_search WHERE path LIKE ?").get(fabric.slug+"/%").n,
   graphNodes:knowledgeDb.prepare("SELECT count(*) AS n FROM demo_graph_nodes WHERE slug=?").get(fabric.slug).n,
   graphEdges:knowledgeDb.prepare("SELECT count(*) AS n FROM demo_graph_edges WHERE slug=?").get(fabric.slug).n
  }:{indexedPages:null,graphNodes:null,graphEdges:null};
  let vectors={status:"unavailable",count:null,ref:null,mode:null};
  if(indexed&&typeof vector?.describe==="function"){try{vectors=await vector.describe(fabric.slug,before.ref);}catch{}}
  const after=checkpoint(fabric.slug);
  if(after?.state!==before?.state||after?.ref!==before?.ref){counts.indexedPages=counts.graphNodes=counts.graphEdges=null;vectors={status:"unavailable",count:null,ref:null,mode:null};}
  return {
   checkedAt:clock().toISOString(),source:after?{slug:fabric.slug,ref:after.ref,state:after.state}:null,
   deterministicIndex:after?.state==="ready"?"complete":after?.state||"not-indexed",
   counts,vectors,storage:{sqliteBytes:readDbBytes(),...(readKnowledgeDbBytes?{knowledgeSqliteBytes:readKnowledgeDbBytes()}: {})},providers:{chat:provider("CHAT_AI"),researcher:provider("RESEARCHER_AI")},
   scanner:{mode:"manual",schedulerEnabled:false,sourceCount:snapshotSources().length,historyAvailable:Boolean(scanner),...(scanner?scanner.status(identity):{})},
   usage:usage(),runtime:{uptimeSeconds:Math.floor(process.uptime()),rssBytes:process.memoryUsage().rss,inspectionMs:Date.now()-start},
   unavailable:[...(scanner?.status(identity).schedulerEnabled?[]:["Scheduler cycle history"]),"Full knowledge coverage","Exact provider billing"]
  };
 }
 return {dashboard,listSources,registerSource,renameSource,removeSource};
}
module.exports={createAdminObservability,approvedSourceRegistry};