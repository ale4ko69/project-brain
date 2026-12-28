"use strict";
const {randomBytes,randomUUID,createHash}=require("node:crypto"),{hashPassword,verifyPassword,validateNewPassword,validatePasswordRecord}=require("../shared/local-owner-password"),{containsCredential}=require("../runtime/history");
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/,SHA=/^[a-f0-9]{64}$/,TOKEN=/^[A-Za-z0-9_-]{43}$/,HANDLE=/^[a-z][a-z0-9_-]{2,31}$/,MAX=128,SESSION_MS=7200000;
const deny=()=>Error("Member account unavailable or access denied");
const table=(db,name)=>Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
const hash=(domain,value)=>createHash("sha256").update("project-brain/member/"+domain+"\0").update(value).digest("hex");
const token=()=>randomBytes(32).toString("base64url");
const keys=(v,k)=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).sort().join(",")===k;
function label(v){if(typeof v!=="string")throw deny();const s=v.trim().normalize("NFC");if(!s||s.length>80||/[\u0000-\u001f\u007f]/u.test(s)||containsCredential(s))throw deny();return s;}
const validTime=v=>Number.isSafeInteger(v)&&v>=0;
function verifyMemberBindings(db,{ownerSubject,workspaceIdentity}){
 if(!UUID.test(ownerSubject??"")||!SHA.test(workspaceIdentity??""))throw deny();const a=table(db,"local_member_meta"),b=table(db,"local_members");if(!a&&!b)return false;if(a!==b)throw deny();
 const meta=db.prepare("SELECT * FROM local_member_meta").all();if(meta.length!==1||meta[0].singleton!==1||meta[0].format!==1||meta[0].owner_subject!==ownerSubject||meta[0].workspace_identity!==workspaceIdentity)throw deny();
 const rows=db.prepare("SELECT * FROM local_members LIMIT ?").all(MAX+1);if(rows.length>MAX)throw deny();const handles=new Set();
 for(const r of rows){if(!UUID.test(r.id??"")||!HANDLE.test(r.handle??"")||handles.has(r.handle)||label(r.label)!==r.label||!["invited","active","disabled"].includes(r.state)||!Number.isSafeInteger(r.version)||r.version<1||!validTime(r.created_at)||!validTime(r.updated_at)||r.updated_at<r.created_at||!SHA.test(r.generation??""))throw deny();handles.add(r.handle);
  if(r.password_json!==null&&!validatePasswordRecord(JSON.parse(r.password_json)))throw deny();
  if(r.state==="invited"){if(r.password_json!==null||!SHA.test(r.invite_hash??"")||!SHA.test(r.invite_owner??"")||!validTime(r.invite_expires)||r.invite_expires<r.created_at)throw deny();}
  else if(r.invite_hash!==null||r.invite_owner!==null||r.invite_expires!==null||r.state==="active"&&r.password_json===null)throw deny();
 }
 return true;
}
function revokeRestoredMembers(db,now){if(table(db,"local_members")){for(const row of db.prepare("SELECT id,version,updated_at FROM local_members WHERE state!='disabled'").all()){if(row.version>=Number.MAX_SAFE_INTEGER)throw deny();db.prepare("UPDATE local_members SET state='disabled',invite_hash=NULL,invite_owner=NULL,invite_expires=NULL,generation=?,version=version+1,updated_at=? WHERE id=?").run(randomBytes(32).toString("hex"),Math.max(now,row.updated_at),row.id);}}}
const publicRow=r=>({id:r.id,handle:r.handle,label:r.label,state:r.state,version:r.version,createdAt:r.created_at,updatedAt:r.updated_at,inviteExpiresAt:r.invite_expires,access:"none"});
function createLocalMembers(db,{auth,ownerSubject,workspaceIdentity,origin,clock=Date.now}={}){
 const binding={ownerSubject,workspaceIdentity},sessions=new Map(),attempts=[],cookieName="pb-local-member-"+new URL(origin).port;
 const cookie=(value,maxAge)=>cookieName+"="+value+"; Path=/local/member; HttpOnly; SameSite=Strict; Max-Age="+maxAge;
 const currentOwner=()=>auth.currentApiGrantOwner();
 function init(){if(verifyMemberBindings(db,binding))return;db.exec("CREATE TABLE local_member_meta(singleton INTEGER PRIMARY KEY CHECK(singleton=1),format INTEGER NOT NULL CHECK(format=1),owner_subject TEXT NOT NULL,workspace_identity TEXT NOT NULL); CREATE TABLE local_members(id TEXT PRIMARY KEY,handle TEXT NOT NULL UNIQUE,label TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('invited','active','disabled')),version INTEGER NOT NULL,generation TEXT NOT NULL,password_json TEXT,invite_hash TEXT UNIQUE,invite_owner TEXT,invite_expires INTEGER,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL)");db.prepare("INSERT INTO local_member_meta VALUES(1,1,?,?)").run(ownerSubject,workspaceIdentity);}
 const row=id=>verifyMemberBindings(db,binding)?db.prepare("SELECT * FROM local_members WHERE id=?").get(id):null;
 function list(){return verifyMemberBindings(db,binding)?db.prepare("SELECT * FROM local_members ORDER BY handle").all().map(publicRow):[];}
 function tx(fn){db.exec("BEGIN IMMEDIATE");try{const result=fn();db.exec("COMMIT");return result;}catch(e){db.exec("ROLLBACK");throw deny();}}
 function manage(action,input,authorized){
  if(!authorized())throw deny();
  return tx(()=>{init();if(!authorized())throw deny();let out;
   if(action==="invite"){
    if(!keys(input,"handle,label,ttlMinutes")||!HANDLE.test(input.handle??"")||!Number.isSafeInteger(input.ttlMinutes)||input.ttlMinutes<5||input.ttlMinutes>1440||list().length>=MAX)throw deny();
    const id=randomUUID(),invite=token(),now=clock(),owner=currentOwner();if(owner.subject!==ownerSubject)throw deny();
    db.prepare("INSERT INTO local_members VALUES(?,?,?,'invited',1,?,NULL,?,?,?,?,?)").run(id,input.handle,label(input.label),randomBytes(32).toString("hex"),hash("invite",invite),owner.generationProof,now+input.ttlMinutes*60000,now,now);
    out={member:publicRow(row(id)),invite};
   }else if(action==="disable"){
    if(!keys(input,"id,version")||!UUID.test(input.id??"")||!Number.isSafeInteger(input.version))throw deny();
    const old=row(input.id);if(!old||old.state==="disabled"||old.version!==input.version||old.version>=Number.MAX_SAFE_INTEGER)throw deny();
    db.prepare("UPDATE local_members SET state='disabled',version=version+1,generation=?,invite_hash=NULL,invite_owner=NULL,invite_expires=NULL,updated_at=? WHERE id=?").run(randomBytes(32).toString("hex"),Math.max(clock(),old.updated_at),old.id);require("./team-memberships").revokeMemberships(db,clock(),{memberId:old.id});out={member:publicRow(row(old.id))};
   }else throw deny();
   if(!authorized())throw deny();return out;
  });
 }
 function attempt(){const now=clock();while(attempts.length&&attempts[0]+60000<=now)attempts.shift();if(attempts.length>=8)throw deny();attempts.push(now);}
 function issueSession(r){const now=clock();for(const [k,s] of sessions)if(s.expires<=now)sessions.delete(k);if(sessions.size>=32)throw deny();const raw=token(),csrf=token(),owner=currentOwner();sessions.set(hash("session",raw),{id:r.id,generation:r.generation,ownerGeneration:owner.generationProof,csrf,expires:now+SESSION_MS});return {member:publicRow(r),csrf,cookie:cookie(raw,SESSION_MS/1000)};}
 async function enroll(input){
  attempt();if(!keys(input,"invite,password")||!TOKEN.test(input.invite??"")||!validateNewPassword(input.password)||!verifyMemberBindings(db,binding))throw deny();
  const digest=hash("invite",input.invite),r=db.prepare("SELECT * FROM local_members WHERE invite_hash=?").get(digest),owner=currentOwner();
  if(!r||r.state!=="invited"||r.invite_expires<=clock()||r.invite_owner!==owner.generationProof)throw deny();
  const password=await hashPassword(input.password);
  const active=tx(()=>{const fresh=row(r.id),current=currentOwner();if(!fresh||fresh.state!=="invited"||fresh.generation!==r.generation||fresh.version!==r.version||fresh.invite_hash!==digest||fresh.invite_expires<=clock()||fresh.invite_owner!==current.generationProof)throw deny();
   if(db.prepare("UPDATE local_members SET state='active',version=version+1,generation=?,password_json=?,invite_hash=NULL,invite_owner=NULL,invite_expires=NULL,updated_at=? WHERE id=? AND state='invited' AND version=?").run(randomBytes(32).toString("hex"),JSON.stringify(password),Math.max(clock(),fresh.updated_at),fresh.id,fresh.version).changes!==1)throw deny();return row(fresh.id);});
  return {member:publicRow(active)}; // enrollment never implicitly signs in
 }
 const dummy={algorithm:"scrypt",N:131072,r:8,p:1,salt:randomBytes(32).toString("hex"),digest:randomBytes(32).toString("hex")};
 async function login(input){
  attempt();if(!keys(input,"handle,password")||!HANDLE.test(input.handle??"")||!validateNewPassword(input.password))throw deny();
  const r=verifyMemberBindings(db,binding)?db.prepare("SELECT * FROM local_members WHERE handle=?").get(input.handle):null;
  const good=await verifyPassword(input.password,r?.state==="active"&&r.password_json?JSON.parse(r.password_json):dummy),fresh=r?row(r.id):null;
  if(!good||r?.state!=="active"||fresh?.state!=="active"||fresh.generation!==r.generation||fresh.password_json!==r.password_json)throw deny();return issueSession(fresh);
 }
 function session(raw,csrf,write=false){if(!TOKEN.test(raw??""))throw deny();const id=hash("session",raw),s=sessions.get(id),r=s?row(s.id):null;let owner;try{owner=currentOwner();}catch{}
  if(!s||s.expires<=clock()||r?.state!=="active"||r.generation!==s.generation||owner?.generationProof!==s.ownerGeneration||write&&s.csrf!==csrf){if(s&&(!r||r.state!=="active"||r.generation!==s.generation||s.expires<=clock()||owner?.generationProof!==s.ownerGeneration))sessions.delete(id);throw deny();}
  return {id,member:publicRow(r),csrf:s.csrf};
 }
 function logout(raw,csrf){const s=session(raw,csrf,true);sessions.delete(s.id);return cookie("",0);}
 return Object.freeze({list,manage,enroll,login,session,logout,cookieName});
}
module.exports={createLocalMembers,verifyMemberBindings,revokeRestoredMembers};
