"use strict";
const {randomUUID}=require("node:crypto");
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const emailPattern=/^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function createDemoInvitations(db,{clock=()=>Date.now(),onGrant=null,defaultDailyLimit=30,maxDailyLimit=100}={}){
 if(!Number.isSafeInteger(defaultDailyLimit)||!Number.isSafeInteger(maxDailyLimit)||defaultDailyLimit<1||defaultDailyLimit>maxDailyLimit||maxDailyLimit>300)throw Error("Invalid invitation limit policy");
 db.exec("CREATE TABLE IF NOT EXISTS demo_invitations (email TEXT PRIMARY KEY, subject TEXT, active INTEGER NOT NULL CHECK(active IN (0,1)), expires_at INTEGER NOT NULL, daily_limit INTEGER NOT NULL CHECK(daily_limit BETWEEN 1 AND 300),grant_id TEXT); CREATE TABLE IF NOT EXISTS demo_admin_binding (id INTEGER PRIMARY KEY CHECK(id=1),subject TEXT NOT NULL)");
 if(!db.prepare("PRAGMA table_info(demo_invitations)").all().some(col=>col.name==="grant_id"))db.exec("ALTER TABLE demo_invitations ADD COLUMN grant_id TEXT");
 const schema=db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='demo_invitations'").get()?.sql||"";if(/daily_limit\s+BETWEEN\s+1\s+AND\s+10\b/i.test(schema)){db.exec("BEGIN IMMEDIATE");try{db.exec("CREATE TABLE demo_invitations_v2(email TEXT PRIMARY KEY,subject TEXT,active INTEGER NOT NULL CHECK(active IN(0,1)),expires_at INTEGER NOT NULL,daily_limit INTEGER NOT NULL CHECK(daily_limit BETWEEN 1 AND 300),grant_id TEXT); INSERT INTO demo_invitations_v2 SELECT email,subject,active,expires_at,daily_limit,grant_id FROM demo_invitations; DROP TABLE demo_invitations; ALTER TABLE demo_invitations_v2 RENAME TO demo_invitations");db.exec("COMMIT");}catch(e){db.exec("ROLLBACK");throw e;}}
 function verifiedEmail(value){
  const email=typeof value==="string"?value.trim().toLowerCase():"";
  if(email.length>254||!emailPattern.test(email))throw Error("Invalid email");
  return email;
 }
 function lookupInvitation(value){
  const email=verifiedEmail(value),row=db.prepare("SELECT email,subject,active,expires_at,daily_limit,grant_id FROM demo_invitations WHERE email=?").get(email);
  return row?{email:row.email,subject:row.subject,active:row.active===1,expiresAt:row.expires_at,dailyLimit:row.daily_limit,grantId:row.grant_id}:null;
 }
 function requireAdmin(identity){if(identity?.verified!==true||identity.role!=="admin"||identity.clientId!=="ai-brain"||!uuid.test(identity.subject)||getAdminSubject()!==identity.subject)throw Error("Administrator required");}
 function getAdminSubject(){return db.prepare("SELECT subject FROM demo_admin_binding WHERE id=1").get()?.subject||null;}
 // Only invoked after server-verified OTP email and matching introspection.
 function bindIdentity({email,subject,role}){
  if(!uuid.test(subject))throw Error("Invalid verified subject");
  db.exec("BEGIN IMMEDIATE");
  try{
   if(role==="admin"){
    const previous=getAdminSubject();if(previous&&previous!==subject)throw Error("Admin subject mismatch");
    db.prepare("INSERT OR IGNORE INTO demo_admin_binding VALUES(1,?)").run(subject);
   }else if(role==="demo"){
    const row=lookupInvitation(email);if(!row||!row.active||row.expiresAt<=clock()||(row.subject&&row.subject!==subject))throw Error("Invitation unavailable");
    db.prepare("UPDATE demo_invitations SET subject=? WHERE email=?").run(subject,row.email);
   }else throw Error("Unknown project role");
   db.exec("COMMIT");return true;
  }catch(e){db.exec("ROLLBACK");throw e;}
 }
 function create(identity,{email,ttlDays=7,dailyLimit=defaultDailyLimit}={}){
  requireAdmin(identity);email=verifiedEmail(email);
  if(!Number.isSafeInteger(ttlDays)||ttlDays<1||ttlDays>30||!Number.isSafeInteger(dailyLimit)||dailyLimit<1||dailyLimit>maxDailyLimit)throw Error("Invalid invitation limits");
  db.exec("BEGIN IMMEDIATE");
  try{
   const existing=lookupInvitation(email);if(existing&&existing.active&&existing.expiresAt>clock()){db.exec("COMMIT");return {...existing,created:false};}
   // Reinvite extends access only, never changes existing subject binding.
   const grantId=randomUUID();
   db.prepare("INSERT INTO demo_invitations(email,subject,active,expires_at,daily_limit,grant_id) VALUES(?,NULL,1,?,?,?) ON CONFLICT(email) DO UPDATE SET active=1,expires_at=excluded.expires_at,daily_limit=excluded.daily_limit,grant_id=excluded.grant_id").run(email,clock()+ttlDays*86400000,dailyLimit,grantId);
   const grant=lookupInvitation(email);if(onGrant)onGrant(grant);db.exec("COMMIT");
   return {...grant,created:true};
  }catch(error){db.exec("ROLLBACK");throw error;}
 }
 function updateLimit(identity,{email,dailyLimit}={}){requireAdmin(identity);email=verifiedEmail(email);if(!Number.isSafeInteger(dailyLimit)||dailyLimit<1||dailyLimit>maxDailyLimit)throw Error("Invalid invitation limit");const row=lookupInvitation(email);if(!row||!row.active||row.expiresAt<=clock())throw Error("Invitation unavailable");db.prepare("UPDATE demo_invitations SET daily_limit=? WHERE email=? AND active=1 AND expires_at>?").run(dailyLimit,email,clock());return lookupInvitation(email);}
 function revoke(identity,email){requireAdmin(identity);db.prepare("UPDATE demo_invitations SET active=0 WHERE email=?").run(verifiedEmail(email));return true;}
 function list(identity){requireAdmin(identity);return db.prepare("SELECT email,subject,active,expires_at,daily_limit,grant_id FROM demo_invitations ORDER BY email LIMIT 500").all().map(row=>({email:row.email,subject:row.subject,active:row.active===1,expiresAt:row.expires_at,dailyLimit:row.daily_limit,grantId:row.grant_id}));}
 return {lookupInvitation,bindIdentity,getAdminSubject,create,revoke,list,updateLimit,limits:{defaultDailyLimit,maxDailyLimit}};
}
module.exports={createDemoInvitations};