"use strict";
const {verifyMemberBindings}=require("./local-members"),{verifyTeamMetadata}=require("./team-metadata");
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/,MAX=1024;
const deny=()=>Error("Team membership unavailable or changed");
const table=(db,name)=>Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
const validTime=v=>Number.isSafeInteger(v)&&v>=0;
const keys=(v,k)=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).sort().join(",")===k;
function verifyMemberships(db,binding){
 const a=table(db,"local_membership_meta"),b=table(db,"local_team_memberships");if(!a&&!b)return false;if(a!==b||!verifyMemberBindings(db,binding)||!verifyTeamMetadata(db,binding))throw deny();
 const meta=db.prepare("SELECT * FROM local_membership_meta").all();if(meta.length!==1||meta[0].singleton!==1||meta[0].format!==1||meta[0].owner_subject!==binding.ownerSubject||meta[0].workspace_identity!==binding.workspaceIdentity)throw deny();
 const rows=db.prepare("SELECT * FROM local_team_memberships LIMIT ?").all(MAX+1);if(rows.length>MAX)throw deny();
 for(const r of rows){if(!UUID.test(r.team_id??"")||!UUID.test(r.member_id??"")||!["active","revoked"].includes(r.state)||!Number.isSafeInteger(r.version)||r.version<1||!validTime(r.created_at)||!validTime(r.updated_at)||r.updated_at<r.created_at)throw deny();
  const team=db.prepare("SELECT state FROM local_teams WHERE id=?").get(r.team_id),member=db.prepare("SELECT state FROM local_members WHERE id=?").get(r.member_id);
  if(!team||!member||r.state==="active"&&(team.state!=="active"||member.state!=="active"))throw deny();
 }
 return true;
}
// Caller holds the same transaction as archive, disable, or restore.
function revokeMemberships(db,now,{teamId=null,memberId=null}={}){
 if(!table(db,"local_team_memberships"))return;
 const where=teamId!==null?" AND team_id=?":memberId!==null?" AND member_id=?":"",args=teamId!==null?[teamId]:memberId!==null?[memberId]:[];
 for(const r of db.prepare("SELECT * FROM local_team_memberships WHERE state='active'"+where).all(...args)){if(r.version>=Number.MAX_SAFE_INTEGER)throw deny();db.prepare("UPDATE local_team_memberships SET state='revoked',version=version+1,updated_at=? WHERE team_id=? AND member_id=?").run(Math.max(now,r.updated_at),r.team_id,r.member_id);}
}
const publicRow=r=>({teamId:r.team_id,memberId:r.member_id,state:r.state,version:r.version,createdAt:r.created_at,updatedAt:r.updated_at});
function createTeamMemberships(db,{ownerSubject,workspaceIdentity,clock=Date.now}={}){
 const binding={ownerSubject,workspaceIdentity};
 function init(){if(verifyMemberships(db,binding))return;if(!verifyMemberBindings(db,binding)||!verifyTeamMetadata(db,binding))throw deny();db.exec("CREATE TABLE local_membership_meta(singleton INTEGER PRIMARY KEY CHECK(singleton=1),format INTEGER NOT NULL CHECK(format=1),owner_subject TEXT NOT NULL,workspace_identity TEXT NOT NULL); CREATE TABLE local_team_memberships(team_id TEXT NOT NULL,member_id TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('active','revoked')),version INTEGER NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,PRIMARY KEY(team_id,member_id),FOREIGN KEY(team_id) REFERENCES local_teams(id),FOREIGN KEY(member_id) REFERENCES local_members(id))");db.prepare("INSERT INTO local_membership_meta VALUES(1,1,?,?)").run(ownerSubject,workspaceIdentity);}
 function list(){return verifyMemberships(db,binding)?db.prepare("SELECT * FROM local_team_memberships ORDER BY team_id,member_id").all().map(publicRow):[];}
 function teams(){if(!verifyTeamMetadata(db,binding))return [];return db.prepare("SELECT id,label,state,version FROM local_teams ORDER BY label_key,id").all();}
 function memberTeams(id){if(!UUID.test(id??"")||!verifyMemberships(db,binding))return [];return db.prepare("SELECT t.id,t.label,m.version AS membershipVersion FROM local_team_memberships m JOIN local_teams t ON t.id=m.team_id JOIN local_members u ON u.id=m.member_id WHERE m.member_id=? AND m.state='active' AND t.state='active' AND u.state='active' ORDER BY t.label_key,t.id").all(id);}
 function mutate(action,input,authorized){
  if(!authorized())throw deny();db.exec("BEGIN IMMEDIATE");try{init();if(!authorized())throw deny();
   if(!["assign","revoke"].includes(action)||!keys(input,action==="assign"?"memberId,memberVersion,teamId,teamVersion,version":"memberId,teamId,version")||!UUID.test(input.teamId??"")||!UUID.test(input.memberId??"")||!Number.isSafeInteger(input.version)||input.version<0||input.version>=Number.MAX_SAFE_INTEGER)throw deny();
   const old=db.prepare("SELECT * FROM local_team_memberships WHERE team_id=? AND member_id=?").get(input.teamId,input.memberId);
   if((old?.version??0)!==input.version)throw deny();
   const now=Math.max(clock(),old?.updated_at??0);
   if(action==="assign"){
    const team=db.prepare("SELECT state,version FROM local_teams WHERE id=?").get(input.teamId),member=db.prepare("SELECT state,version FROM local_members WHERE id=?").get(input.memberId);
    if(team?.state!=="active"||member?.state!=="active"||team.version!==input.teamVersion||member.version!==input.memberVersion||old?.state==="active"||!old&&list().length>=MAX)throw deny();
    if(old)db.prepare("UPDATE local_team_memberships SET state='active',version=version+1,updated_at=? WHERE team_id=? AND member_id=?").run(now,input.teamId,input.memberId);
    else db.prepare("INSERT INTO local_team_memberships VALUES(?,?,'active',1,?,?)").run(input.teamId,input.memberId,now,now);
   }else{if(!old||old.state!=="active")throw deny();db.prepare("UPDATE local_team_memberships SET state='revoked',version=version+1,updated_at=? WHERE team_id=? AND member_id=?").run(now,input.teamId,input.memberId);}
   verifyMemberships(db,binding);if(!authorized())throw deny();const result=publicRow(db.prepare("SELECT * FROM local_team_memberships WHERE team_id=? AND member_id=?").get(input.teamId,input.memberId));db.exec("COMMIT");return result;
  }catch{db.exec("ROLLBACK");throw deny();}
 }
 return Object.freeze({list,teams,memberTeams,mutate});
}
module.exports={createTeamMemberships,verifyMemberships,revokeMemberships};
