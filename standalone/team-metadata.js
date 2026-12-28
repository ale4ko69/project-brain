"use strict";
const {randomUUID}=require("node:crypto"),{containsCredential}=require("../runtime/history");
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/,SHA=/^[a-f0-9]{64}$/,MAX=128;
const fail=()=>Error("Team metadata unavailable or changed");
const table=(db,name)=>Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
function text(value,max,empty=false){if(typeof value!=="string")throw fail();const v=value.trim().normalize("NFC");if((!empty&&!v)||v.length>max||/[\u0000-\u001f\u007f]/u.test(v)||containsCredential(v))throw fail();return v;}
const key=value=>value.toLowerCase().normalize("NFC");
function verifyTeamMetadata(db,{ownerSubject,workspaceIdentity}){
 if(!UUID.test(ownerSubject??"")||!SHA.test(workspaceIdentity??""))throw fail();
 const a=table(db,"local_team_metadata"),b=table(db,"local_teams");if(!a&&!b)return false;if(a!==b)throw fail();
 const meta=db.prepare("SELECT * FROM local_team_metadata").all();if(meta.length!==1||meta[0].singleton!==1||meta[0].format!==1||meta[0].owner_subject!==ownerSubject||meta[0].workspace_identity!==workspaceIdentity)throw fail();
 const rows=db.prepare("SELECT * FROM local_teams LIMIT ?").all(MAX+1),seen=new Set();
 if(rows.length>MAX)throw fail();for(const r of rows){if(!UUID.test(r.id??"")||text(r.label,80)!==r.label||text(r.description,240,true)!==r.description||r.label_key!==key(r.label)||seen.has(r.label_key)||!["active","archived"].includes(r.state)||!Number.isSafeInteger(r.version)||r.version<1||!Number.isSafeInteger(r.created_at)||r.created_at<0||!Number.isSafeInteger(r.updated_at)||r.updated_at<r.created_at)throw fail();seen.add(r.label_key);}
 return true;
}
const publicRow=r=>({id:r.id,label:r.label,description:r.description,state:r.state,version:r.version,createdAt:r.created_at,updatedAt:r.updated_at});
const exact=(o,keys)=>o&&typeof o==="object"&&!Array.isArray(o)&&Object.keys(o).sort().join(",")===keys;
function createTeamMetadata(db,{ownerSubject,workspaceIdentity,clock=Date.now}={}){
 const binding={ownerSubject,workspaceIdentity};
 function init(){if(verifyTeamMetadata(db,binding))return;db.exec("CREATE TABLE local_team_metadata(singleton INTEGER PRIMARY KEY CHECK(singleton=1),format INTEGER NOT NULL CHECK(format=1),owner_subject TEXT NOT NULL,workspace_identity TEXT NOT NULL); CREATE TABLE local_teams(id TEXT PRIMARY KEY,label TEXT NOT NULL,label_key TEXT NOT NULL UNIQUE,description TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('active','archived')),version INTEGER NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL)");db.prepare("INSERT INTO local_team_metadata VALUES(1,1,?,?)").run(ownerSubject,workspaceIdentity);}
 function list(){if(!verifyTeamMetadata(db,binding))return [];return db.prepare("SELECT * FROM local_teams ORDER BY state,label_key,id").all().map(publicRow);}
 function mutate(action,input,authorized){
  if(typeof authorized!=="function"||!authorized())throw fail();db.exec("BEGIN IMMEDIATE");
  try{init();if(!authorized())throw fail();let id;
   if(action==="create"){if(!exact(input,"description,label")||list().length>=MAX)throw fail();const label=text(input.label,80),description=text(input.description,240,true),now=clock();id=randomUUID();db.prepare("INSERT INTO local_teams VALUES(?,?,?,?,'active',1,?,?)").run(id,label,key(label),description,now,now);}
   else {const rename=action==="rename";if(!["rename","archive"].includes(action)||!exact(input,rename?"description,id,label,version":"id,version")||!UUID.test(input.id??"")||!Number.isSafeInteger(input.version))throw fail();id=input.id;const row=db.prepare("SELECT * FROM local_teams WHERE id=?").get(id);if(!row||row.state!=="active"||row.version!==input.version||row.version>=Number.MAX_SAFE_INTEGER)throw fail();const now=Math.max(clock(),row.updated_at);
    const changed=rename?db.prepare("UPDATE local_teams SET label=?,label_key=?,description=?,version=version+1,updated_at=? WHERE id=? AND version=? AND state='active'").run(text(input.label,80),key(text(input.label,80)),text(input.description,240,true),now,id,input.version):db.prepare("UPDATE local_teams SET state='archived',version=version+1,updated_at=? WHERE id=? AND version=? AND state='active'").run(now,id,input.version);if(changed.changes!==1)throw fail();if(!rename){require("./team-memberships").revokeMemberships(db,now,{teamId:id});require("./team-source-permissions").revokePermissions(db,id);}}
   verifyTeamMetadata(db,binding);if(!authorized())throw fail();const result=publicRow(db.prepare("SELECT * FROM local_teams WHERE id=?").get(id));db.exec("COMMIT");return result;
  }catch(e){db.exec("ROLLBACK");throw fail();}
 }
 return Object.freeze({list,mutate});
}
module.exports={createTeamMetadata,verifyTeamMetadata};
