"use strict";
const {randomUUID}=require("node:crypto"),{containsCredential}=require("../runtime/history");
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/,SHA=/^[a-f0-9]{64}$/;
const MAX_GROUPS=32,MAX_SOURCES=8;
const fail=()=>Error("Project group unavailable, invalid or changed"),table=(db,n)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(n);
const keys=(v,k)=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).sort().join(",")===k;
function label(v){if(typeof v!=="string"||v!==v.trim()||v!==v.normalize("NFC")||!v.length||v.length>80||/[\p{Cc}\p{Cf}]/u.test(v)||containsCredential(v))throw fail();return v;}
const labelKey=v=>v.toLowerCase(),time=v=>Number.isSafeInteger(v)&&v>=0;
function registry(db,binding){
 if(!UUID.test(binding.ownerSubject??"")||!SHA.test(binding.workspaceIdentity??""))throw fail();
 const rows=db.prepare("SELECT format,owner_subject,workspace_identity FROM local_source_registry_meta WHERE singleton=1").all();
 if(rows.length!==1||rows[0].format!==1||rows[0].owner_subject!==binding.ownerSubject||rows[0].workspace_identity!==binding.workspaceIdentity)throw fail();
}
function verifyProjectGroups(db,binding){
 const present=["local_project_group_meta","local_project_groups","local_project_group_sources"].map(n=>table(db,n));
 if(!present.some(Boolean))return false;if(!present.every(Boolean))throw fail();registry(db,binding);
 const m=db.prepare("SELECT * FROM local_project_group_meta").all();
 if(m.length!==1||m[0].singleton!==1||m[0].format!==1||m[0].owner_subject!==binding.ownerSubject||m[0].workspace_identity!==binding.workspaceIdentity)throw fail();
 const rows=db.prepare("SELECT * FROM local_project_groups LIMIT ?").all(MAX_GROUPS+1),members=db.prepare("SELECT * FROM local_project_group_sources LIMIT ?").all(MAX_GROUPS*MAX_SOURCES+1),seen=new Set();
 if(rows.length>MAX_GROUPS||members.length>MAX_GROUPS*MAX_SOURCES)throw fail();
 for(const r of rows){
  if(!UUID.test(r.id??"")||!UUID.test(r.main_source_id??"")||labelKey(label(r.label))!==r.label_key||seen.has(r.label_key)||!["active","archived"].includes(r.state)||!Number.isSafeInteger(r.version)||r.version<1||!time(r.created_at)||!time(r.updated_at)||r.updated_at<r.created_at)throw fail();seen.add(r.label_key);
  const ms=members.filter(x=>x.group_id===r.id).sort((a,b)=>a.position-b.position);
  if(ms.length<2||ms.length>MAX_SOURCES||ms[0].source_id!==r.main_source_id||new Set(ms.map(x=>x.source_id)).size!==ms.length||ms.some((x,i)=>x.position!==i||!UUID.test(x.source_id??"")||!db.prepare("SELECT 1 FROM local_source_registry WHERE id=? AND state IN ('primary','registered','disabled')").get(x.source_id)))throw fail();
 }
 if(members.some(x=>!rows.some(r=>r.id===x.group_id)))throw fail();return true;
}
function createProjectGroups(db,{ownerSubject,workspaceIdentity,clock=Date.now}={}){
 const binding={ownerSubject,workspaceIdentity};
 function init(){if(verifyProjectGroups(db,binding))return;registry(db,binding);
  db.exec("CREATE TABLE local_project_group_meta(singleton INTEGER PRIMARY KEY CHECK(singleton=1),format INTEGER NOT NULL CHECK(format=1),owner_subject TEXT NOT NULL,workspace_identity TEXT NOT NULL); CREATE TABLE local_project_groups(id TEXT PRIMARY KEY,label TEXT NOT NULL,label_key TEXT NOT NULL UNIQUE,main_source_id TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('active','archived')),version INTEGER NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,FOREIGN KEY(main_source_id) REFERENCES local_source_registry(id)); CREATE TABLE local_project_group_sources(group_id TEXT NOT NULL,source_id TEXT NOT NULL,position INTEGER NOT NULL,PRIMARY KEY(group_id,source_id),UNIQUE(group_id,position),FOREIGN KEY(group_id) REFERENCES local_project_groups(id),FOREIGN KEY(source_id) REFERENCES local_source_registry(id))");
  db.prepare("INSERT INTO local_project_group_meta VALUES(1,1,?,?)").run(ownerSubject,workspaceIdentity);
 }
 const view=r=>({id:r.id,label:r.label,mainSourceId:r.main_source_id,sourceIds:db.prepare("SELECT source_id FROM local_project_group_sources WHERE group_id=? ORDER BY position").all(r.id).map(x=>x.source_id),state:r.state,version:r.version,createdAt:r.created_at,updatedAt:r.updated_at});
 function list(){return verifyProjectGroups(db,binding)?db.prepare("SELECT * FROM local_project_groups ORDER BY state,label_key,id").all().map(view):[];}
 function mutate(action,input,authorized){
  if(typeof authorized!=="function"||!authorized())throw fail();db.exec("BEGIN IMMEDIATE");try{init();if(!authorized())throw fail();
   const create=action==="create",archive=action==="archive";
   if(!["create","update","archive"].includes(action)||!keys(input,create?"label,mainSourceId,sourceIds":archive?"id,version":"id,label,mainSourceId,sourceIds,version"))throw fail();
   const id=create?randomUUID():input.id;if(!UUID.test(id??""))throw fail();
   const previous=create?null:db.prepare("SELECT * FROM local_project_groups WHERE id=?").get(id);
   if(create?list().length>=MAX_GROUPS:!previous||previous.state!=="active"||!Number.isSafeInteger(input.version)||input.version!==previous.version||previous.version>=Number.MAX_SAFE_INTEGER)throw fail();
   const now=Math.max(clock(),previous?.updated_at??0);
   if(archive)db.prepare("UPDATE local_project_groups SET state='archived',version=version+1,updated_at=? WHERE id=?").run(now,id);
   else{
    const name=label(input.label),ids=input.sourceIds,main=input.mainSourceId;
    if(!Array.isArray(ids)||ids.length<2||ids.length>MAX_SOURCES||ids[0]!==main||new Set(ids).size!==ids.length||ids.some(v=>typeof v!=="string"||!UUID.test(v)||!db.prepare("SELECT 1 FROM local_source_registry WHERE id=? AND state IN ('primary','registered')").get(v)))throw fail();
    if(create)db.prepare("INSERT INTO local_project_groups VALUES(?,?,?,?,'active',1,?,?)").run(id,name,labelKey(name),main,now,now);
    else{db.prepare("UPDATE local_project_groups SET label=?,label_key=?,main_source_id=?,version=version+1,updated_at=? WHERE id=?").run(name,labelKey(name),main,now,id);db.prepare("DELETE FROM local_project_group_sources WHERE group_id=?").run(id);}
    const insert=db.prepare("INSERT INTO local_project_group_sources VALUES(?,?,?)");ids.forEach((v,i)=>insert.run(id,v,i));
   }
   verifyProjectGroups(db,binding);if(!authorized())throw fail();const result=view(db.prepare("SELECT * FROM local_project_groups WHERE id=?").get(id));db.exec("COMMIT");return result;
  }catch{db.exec("ROLLBACK");throw fail();}
 }
 return Object.freeze({list,mutate});
}
module.exports={createProjectGroups,verifyProjectGroups};
