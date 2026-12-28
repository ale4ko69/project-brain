"use strict";
const fabric="ai-agent-fabric";
const uid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function createSourcePolicy(db,{getAdminSubject,clock=Date.now,servingCheckpoint=null}={}){
 if(typeof getAdminSubject!=="function")throw Error("Admin binding required");
 db.exec("CREATE TABLE IF NOT EXISTS demo_source_acl(slug TEXT PRIMARY KEY,state TEXT NOT NULL CHECK(state IN ('active','disabled','revoked')),scope TEXT NOT NULL CHECK(scope IN ('public-demo','admin-only','team')),team_id TEXT,version INTEGER NOT NULL,changed_at INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS demo_source_teams(id TEXT PRIMARY KEY,label TEXT NOT NULL); CREATE TABLE IF NOT EXISTS demo_source_team_members(team_id TEXT NOT NULL,subject TEXT NOT NULL,PRIMARY KEY(team_id,subject))");
 // Preserve existing explicitly approved, ready public Fabric once; never reset
 // a persisted disabled/revoked policy on restart.
 const cp=db.prepare("SELECT state FROM local_knowledge_checkpoint WHERE slug=?").get(fabric);
 if(cp?.state==="ready")db.prepare("INSERT OR IGNORE INTO demo_source_acl VALUES(?,?,?,?,?,?)").run(fabric,"active","public-demo",null,1,clock());
 const record=slug=>db.prepare("SELECT slug,state,scope,team_id AS teamId,version,changed_at AS changedAt FROM demo_source_acl WHERE slug=?").get(slug)||null;
 function valid(identity){return identity?.verified===true&&identity.clientId==="ai-brain"&&uid.test(identity.subject||"")&&["admin","demo"].includes(identity.role);}
 function admin(identity){if(!valid(identity)||identity.role!=="admin"||identity.subject!==getAdminSubject())throw Error("Administrator required");}
 function admitted(identity){if(!valid(identity))return false;if(identity.role==="admin")return identity.subject===getAdminSubject();const row=db.prepare("SELECT active,expires_at FROM demo_invitations WHERE subject=? AND active=1 ORDER BY expires_at DESC LIMIT 1").get(identity.subject);return Boolean(row&&row.expires_at>clock());}
 function proof(identity,slug){if(slug!==fabric||!admitted(identity))return null;const row=record(slug);if(row?.state!=="active")return null;if(identity.role==="demo"&&row.scope!=="public-demo"&&(row.scope!=="team"||!db.prepare("SELECT 1 FROM demo_source_team_members WHERE team_id=? AND subject=?").get(row.teamId,identity.subject)))return null;return row.version;}
 function change(identity,{slug,state,scope,teamId=null,version}={}){
  admin(identity);
  if(slug!==fabric||!["active","disabled","revoked"].includes(state)||!["public-demo","admin-only","team"].includes(scope)||!Number.isSafeInteger(version))throw Error("Invalid source policy");
  if(scope==="team"?typeof teamId!=="string"||!db.prepare("SELECT 1 FROM demo_source_teams WHERE id=?").get(teamId):teamId!==null)throw Error("Invalid team");
  const current=record(slug);if(!current||current.version!==version||current.state==="revoked")throw Error("Source policy unavailable or changed");
  const cp=servingCheckpoint?servingCheckpoint():db.prepare("SELECT state FROM local_knowledge_checkpoint WHERE slug=?").get(slug);if(state==="active"&&cp?.state!=="ready")throw Error("Ready index required");
  const changed=db.prepare("UPDATE demo_source_acl SET state=?,scope=?,team_id=?,version=version+1,changed_at=? WHERE slug=? AND version=? AND state!='revoked'").run(state,scope,teamId,clock(),slug,version);if(changed.changes!==1)throw Error("Source policy changed");
  return record(slug);
 }
 function listTeams(identity){admin(identity);return db.prepare("SELECT id,label FROM demo_source_teams ORDER BY id").all().map(v=>({...v,members:db.prepare("SELECT subject FROM demo_source_team_members WHERE team_id=? ORDER BY subject").all(v.id).map(m=>m.subject)}));}
 function saveTeam(identity,{id,label}={}){admin(identity);if(!/^[a-z][a-z0-9-]{1,39}$/.test(id||"")||typeof label!=="string"||!label.trim()||label.length>80||/[\u0000-\u001f]/.test(label))throw Error("Invalid team");db.prepare("INSERT INTO demo_source_teams(id,label) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET label=excluded.label").run(id,label.trim());return listTeams(identity);}
 function membership(identity,{teamId,subject,member}={}){admin(identity);if(!uid.test(subject||"")||typeof member!=="boolean"||!db.prepare("SELECT 1 FROM demo_source_teams WHERE id=?").get(teamId))throw Error("Invalid membership");
 if(member&&!admitted({verified:true,clientId:"ai-brain",role:"demo",subject}))throw Error("Only currently admitted verified member may be assigned");
 db.exec("BEGIN IMMEDIATE");try{if(member)db.prepare("INSERT OR IGNORE INTO demo_source_team_members VALUES(?,?)").run(teamId,subject);else db.prepare("DELETE FROM demo_source_team_members WHERE team_id=? AND subject=?").run(teamId,subject);db.prepare("UPDATE demo_source_acl SET version=version+1,changed_at=? WHERE team_id=?").run(clock(),teamId);db.exec("COMMIT");}catch(e){db.exec("ROLLBACK");throw e;}return listTeams(identity);}
 function ownMembership(identity){if(!admitted(identity))throw Error("Verified admission required");const sources=[];if(proof(identity,fabric)!=null){const exists=db.prepare("SELECT 1 FROM sqlite_master WHERE type=? AND name=?").get("table","demo_source_registry");const label=exists?db.prepare("SELECT label FROM demo_source_registry WHERE slug=?").get(fabric)?.label:null;sources.push({label:label||"AI Agent Fabric"});}return {teams:db.prepare("SELECT t.id,t.label FROM demo_source_teams t JOIN demo_source_team_members m ON m.team_id=t.id WHERE m.subject=? ORDER BY t.id").all(identity.subject),sources,fabricAvailable:sources.length>0};}
 return {record,proof,admitted,change,listTeams,saveTeam,membership,ownMembership};
}
module.exports={createSourcePolicy};
