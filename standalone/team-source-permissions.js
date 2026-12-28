"use strict";
const {verifyTeamMetadata}=require("./team-metadata");
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/,SHA=/^[a-f0-9]{64}$/,REF=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/,MAX=1024;
const deny=()=>Error("Team source permission unavailable or changed"),table=(db,n)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(n),keys=(v,k)=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).sort().join(",")===k;
function verifyPermissions(db,binding){
 const a=table(db,"local_team_source_meta"),b=table(db,"local_team_source_permissions");if(!a&&!b)return false;
 if(a!==b||!verifyTeamMetadata(db,binding))throw deny();
 const meta=db.prepare("SELECT * FROM local_team_source_meta").all();if(meta.length!==1||meta[0].singleton!==1||meta[0].format!==1||meta[0].owner_subject!==binding.ownerSubject||meta[0].workspace_identity!==binding.workspaceIdentity)throw deny();
 const rows=db.prepare("SELECT * FROM local_team_source_permissions LIMIT ?").all(MAX+1);if(rows.length>MAX)throw deny();
 for(const r of rows){const t=db.prepare("SELECT state FROM local_teams WHERE id=?").get(r.team_id);if(!t||!UUID.test(r.team_id)||!UUID.test(r.source_id)||!REF.test(r.source_ref)||!SHA.test(r.source_proof)||!SHA.test(r.owner_generation)||typeof r.source_slug!=="string"||!/^[a-z0-9][a-z0-9-]{0,63}$/.test(r.source_slug)||![r.version,r.activation_version].every(v=>Number.isSafeInteger(v)&&v>0)||!["active","revoked"].includes(r.state)||r.state==="active"&&t.state!=="active")throw deny();}
 return true;
}
function revokePermissions(db,teamId=null){if(!table(db,"local_team_source_permissions"))return;const rows=db.prepare("SELECT * FROM local_team_source_permissions WHERE state='active'"+(teamId?" AND team_id=?":"")).all(...(teamId?[teamId]:[]));for(const r of rows){if(r.version>=Number.MAX_SAFE_INTEGER)throw deny();db.prepare("UPDATE local_team_source_permissions SET state='revoked',version=version+1 WHERE team_id=? AND source_id=?").run(r.team_id,r.source_id);}}
// Called only inside the exact primary publication transaction. Revocation
// prevents a later rollback to the same ref from resurrecting an old grant.
function revokePrimaryPermissions(db,slug){
 if(!table(db,"local_team_source_permissions"))return;if(!db.isTransaction)throw deny();
 const row=db.prepare("SELECT id FROM local_source_registry WHERE state='primary' AND slug=?").get(slug);if(!row)throw deny();
 for(const r of db.prepare("SELECT * FROM local_team_source_permissions WHERE source_id=? AND state='active'").all(row.id)){if(r.version>=Number.MAX_SAFE_INTEGER)throw deny();db.prepare("UPDATE local_team_source_permissions SET state='revoked',version=version+1 WHERE team_id=? AND source_id=?").run(r.team_id,r.source_id);}
}
function createTeamSourcePermissions(db,{auth,authority,primaryAuthority,ownerSubject,workspaceIdentity,memberships}){
 const binding={ownerSubject,workspaceIdentity},rows=()=>verifyPermissions(db,binding)?db.prepare("SELECT * FROM local_team_source_permissions ORDER BY team_id,source_id").all():[];
 function init(){if(verifyPermissions(db,binding))return;if(!verifyTeamMetadata(db,binding))throw deny();db.exec("CREATE TABLE local_team_source_meta(singleton INTEGER PRIMARY KEY CHECK(singleton=1),format INTEGER NOT NULL,owner_subject TEXT NOT NULL,workspace_identity TEXT NOT NULL); CREATE TABLE local_team_source_permissions(team_id TEXT NOT NULL,source_id TEXT NOT NULL,source_slug TEXT NOT NULL,source_ref TEXT NOT NULL,activation_version INTEGER NOT NULL,source_proof TEXT NOT NULL,owner_generation TEXT NOT NULL,state TEXT NOT NULL,version INTEGER NOT NULL,PRIMARY KEY(team_id,source_id),FOREIGN KEY(team_id) REFERENCES local_teams(id))");db.prepare("INSERT INTO local_team_source_meta VALUES(1,1,?,?)").run(ownerSubject,workspaceIdentity);}
 const accessFor=r=>primaryAuthority?.authorizeBinding(r)??authority.authorizeTeamBinding(r);
 const view=r=>{const access=r.state==="active"?accessFor(r):null;return {teamId:r.team_id,sourceId:r.source_id,slug:r.source_slug,ref:r.source_ref,version:r.version,indexMode:access?.indexMode??null,state:r.state==="revoked"?"revoked":access?"active":"invalidated"};};
 function list(input){return {permissions:rows().map(view),sources:[...(primaryAuthority?.available(input)??[]),...authority.available(input).map(s=>({...s,sourceRole:"candidate"}))]};}
 function mutate(action,data,input,current){
  if(!current())throw deny();db.exec("BEGIN IMMEDIATE");try{init();if(!current()||!keys(data,action==="grant"?"ref,sourceId,teamId,teamVersion,version":"sourceId,teamId,version")||!UUID.test(data.teamId??"")||!UUID.test(data.sourceId??"")||!Number.isSafeInteger(data.version)||data.version<0||data.version>=Number.MAX_SAFE_INTEGER)throw deny();
   const old=rows().find(r=>r.team_id===data.teamId&&r.source_id===data.sourceId);if((old?.version??0)!==data.version)throw deny();
   if(action==="grant"){const team=db.prepare("SELECT state,version FROM local_teams WHERE id=?").get(data.teamId),pin=primaryAuthority?.issue(input,data.sourceId,data.ref)??authority.issueMachineBinding(input,data.sourceId,data.ref),access=primaryAuthority?.authorize(input,data.sourceId,data.ref)??authority.authorize(input,data.sourceId,data.ref),owner=auth.apiGrantOwner(input);
    if(team?.state!=="active"||team.version!==data.teamVersion||!pin||(!access||access.indexMode!=="fts-only"&&!access.vectorProof)||owner.subject!==ownerSubject||old&&view(old).state==="active"||!old&&rows().length>=MAX)throw deny();
    db.prepare("INSERT INTO local_team_source_permissions VALUES(?,?,?,?,?,?,?,'active',?) ON CONFLICT(team_id,source_id) DO UPDATE SET source_slug=excluded.source_slug,source_ref=excluded.source_ref,activation_version=excluded.activation_version,source_proof=excluded.source_proof,owner_generation=excluded.owner_generation,state='active',version=excluded.version").run(data.teamId,data.sourceId,pin.slug,pin.ref,pin.version,pin.sourceProof,owner.generationProof,data.version+1);
   }else{if(action!=="revoke"||old?.state!=="active")throw deny();db.prepare("UPDATE local_team_source_permissions SET state='revoked',version=version+1 WHERE team_id=? AND source_id=?").run(data.teamId,data.sourceId);}
   const result=view(rows().find(r=>r.team_id===data.teamId&&r.source_id===data.sourceId));if(!current()||action==="grant"&&result.state!=="active")throw deny();db.exec("COMMIT");return result;
  }catch{db.exec("ROLLBACK");throw deny();}
 }
 function allowed(memberId){const teams=memberships.memberTeams(memberId),result=[];for(const r of rows()){const t=teams.find(t=>t.id===r.team_id);if(!t||r.state!=="active")continue;const access=accessFor(r);if(access)result.push({access,proof:[r.team_id,t.membershipVersion,r.version,access.version,r.source_proof].join(":")});}return result;}
 function available(memberId){const distinct=new Map();for(const {access} of allowed(memberId))distinct.set(access.sourceId,access);return [...distinct.values()];}
 function authorize(memberId,sourceId,ref,proof=null){return allowed(memberId).find(r=>r.access.sourceId===sourceId&&r.access.ref===ref&&(proof===null||r.proof===proof))??null;}
 return Object.freeze({list,mutate,available,authorize,hasActive:()=>rows().some(r=>view(r).state==="active")});
}
module.exports={createTeamSourcePermissions,verifyPermissions,revokePermissions,revokePrimaryPermissions};
