"use strict";
const {normalizeConfigEnv}=require("./config-env");
const {randomUUID,createHash}=require("node:crypto");
const {safeText}=require("../runtime/history");
const emailRe=/^[^\s@<>\r\n]+@[^\s@<>\r\n]+\.[^\s@<>\r\n]+$/;
function email(value){const v=typeof value==="string"?value.trim().toLowerCase():"";if(v.length>254||!emailRe.test(v))throw Error("Invalid email");return v;}
function origin(value){const u=new URL(value);if(u.protocol!=="https:"||u.username||u.password||u.pathname!=="/"||u.search||u.hash)throw Error("HTTPS project origin required");return u.origin;}
function hash(value){return createHash("sha256").update(value).digest("hex");}
function createProjectSender(env,{request=fetch}={}){
 env=normalizeConfigEnv(env);
 if(env.NOTIFICATION_ENABLED!=="true")return null;
 if(env.NOTIFICATION_CONTRACT_ACK!=="dedicated-project-sender"||!env.NOTIFICATION_RESEND_API_KEY||env.NOTIFICATION_RESEND_API_KEY===env.AUTH_INTROSPECT_SERVICE_TOKEN)throw Error("Dedicated project send-only credential required");
 const from=email(env.NOTIFICATION_FROM_EMAIL),key=env.NOTIFICATION_RESEND_API_KEY;
 if(/[\r\n]/.test(key))throw Error("Invalid project credential");
 return async event=>{
  const response=await request("https://api.resend.com/emails",{method:"POST",headers:{"Authorization":"Bearer "+key,"Content-Type":"application/json","Idempotency-Key":event.id},redirect:"error",signal:AbortSignal.timeout(10000),body:JSON.stringify({from,to:[email(event.recipient)],subject:event.subject,text:event.text})});
  if(!response.ok)throw Error("Notification sender unavailable");
  const result=await response.json();if(typeof result.id!=="string"||!result.id||result.id.length>128)throw Error("Invalid notification acknowledgement");return result.id;
 };
}
function createNotificationOutbox(db,{env={},getAdminSubject,request=fetch,clock=()=>Date.now(),sender=undefined}={}){
 env=normalizeConfigEnv(env);
 const projectOrigin=origin(env.APP_PUBLIC_ORIGIN),owner=email(env.ADMIN_EMAIL);
 const send=sender===undefined?createProjectSender(env,{request}):sender;
 if(send!==null&&typeof send!=="function")throw Error("Invalid notification sender");
 db.exec("CREATE TABLE IF NOT EXISTS demo_notification_outbox(id TEXT PRIMARY KEY,kind TEXT NOT NULL CHECK(kind IN ('invite','access-request')),grant_id TEXT,recipient TEXT NOT NULL,subject TEXT NOT NULL,body TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('pending','sending','accepted','failed','unknown','cancelled')),created_at INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,first_attempt INTEGER,last_attempt INTEGER,provider_message_id TEXT); CREATE TABLE IF NOT EXISTS demo_access_rate(rate_key TEXT PRIMARY KEY,count INTEGER NOT NULL,expires_at INTEGER NOT NULL)");
 function admin(identity){if(identity?.verified!==true||identity.role!=="admin"||identity.clientId!=="ai-brain"||identity.subject!==getAdminSubject())throw Error("Administrator required");}
 function enqueue(event){
  db.prepare("INSERT OR IGNORE INTO demo_notification_outbox(id,kind,grant_id,recipient,subject,body,state,created_at) VALUES(?,?,?,?,?,?,?,?)").run(event.id,event.kind,event.grantId||null,email(event.recipient),event.subject,event.text,"pending",clock());
  return event.id;
 }
 // Called within the same SQLite transaction that persists a new invitation grant.
 function enqueueInvitation(grant){
  if(typeof grant.grantId!=="string"||!Number.isSafeInteger(grant.expiresAt)||!Number.isSafeInteger(grant.dailyLimit))throw Error("Invalid invitation event");
  const recipient=email(grant.email),id="invite/"+grant.grantId;
  const text="You have been granted access to Project Brain until "+new Date(grant.expiresAt).toISOString()+" (UTC).\nDaily AI request limit: "+grant.dailyLimit+".\n\nOpen "+projectOrigin+" and select Email OTP. Enter your invited email address and the verification code you receive. No password or reusable token is included in this message.\n";
  return enqueue({id,kind:"invite",grantId:grant.grantId,recipient,subject:"Project Brain invitation",text});
 }
 function bump(key,max,window){
  const now=clock(),v=db.prepare("SELECT count,expires_at FROM demo_access_rate WHERE rate_key=?").get(key);
  if(v&&v.expires_at>now&&v.count>=max)throw Error("Request limit");
  db.prepare("INSERT INTO demo_access_rate VALUES(?,?,?) ON CONFLICT(rate_key) DO UPDATE SET count=excluded.count,expires_at=excluded.expires_at").run(key,v&&v.expires_at>now?v.count+1:1,v&&v.expires_at>now?v.expires_at:now+window);
 }
 function requestAccess({visitorEmail,message,honeypot,requestOrigin,requestKey}={}){
  if(requestOrigin!==projectOrigin||typeof requestKey!=="string"||!requestKey||requestKey.length>128||honeypot)throw Error("Invalid access request");
  const visitor=email(visitorEmail);
  if(typeof message!=="string"||!message.trim()||message.length>500||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(message))throw Error("Invalid message");
  const text=safeText(message.trim(),500),now=clock();
  const id="access/"+hash(visitor+"\0"+text+"\0"+Math.floor(now/600000));
  db.exec("BEGIN IMMEDIATE");
  try{
   const previous=db.prepare("SELECT id FROM demo_notification_outbox WHERE id=?").get(id);
   if(previous){db.exec("COMMIT");return {id,created:false};}
   db.prepare("DELETE FROM demo_access_rate WHERE expires_at<=?").run(now);
   bump("global",20,86400000);bump("ip:"+hash(requestKey),5,3600000);bump("email:"+hash(visitor),2,86400000);
   const count=db.prepare("SELECT count(*) n FROM demo_notification_outbox WHERE kind='access-request' AND state IN ('pending','failed','sending','unknown')").get().n;if(count>=200)throw Error("Request backlog");
   enqueue({id,kind:"access-request",recipient:owner,subject:"Project Brain access request",text:"Visitor email: "+visitor+"\nRequest:\n"+text+"\n\nNo access has been granted. Review manually in Invitations."});
   db.exec("COMMIT");return {id,created:true};
  }catch(e){db.exec("ROLLBACK");throw e;}
 }
 function state(id){const row=db.prepare("SELECT id,kind,state,attempts,provider_message_id FROM demo_notification_outbox WHERE id=?").get(id);return row?{id:row.id,kind:row.kind,state:row.state,attempts:row.attempts,providerAccepted:Boolean(row.provider_message_id)}:null;}
 function inviteAllowed(row){
  if(row.kind!=="invite")return true;
  const grant=db.prepare("SELECT email,active,expires_at FROM demo_invitations WHERE grant_id=?").get(row.grant_id);
  return grant?.active===1&&grant.expires_at>clock()&&grant.email===row.recipient;
 }
 async function deliver(id){
  if(!send)return {configured:false,state:state(id)?.state||"unavailable"};
  const now=clock();let row;
  db.exec("BEGIN IMMEDIATE");
  try{
   row=db.prepare("SELECT * FROM demo_notification_outbox WHERE id=?").get(id);
   if(!row){db.exec("COMMIT");return {configured:true,state:"unavailable"};}
   if(["accepted","cancelled","unknown"].includes(row.state)){db.exec("COMMIT");return {configured:true,state:row.state};}
   if(!inviteAllowed(row)){db.prepare("UPDATE demo_notification_outbox SET state='cancelled' WHERE id=?").run(id);db.exec("COMMIT");return {configured:true,state:"cancelled"};}
   if(row.attempts>=3||row.first_attempt!=null&&now-row.first_attempt>23*3600000){db.prepare("UPDATE demo_notification_outbox SET state='unknown' WHERE id=?").run(id);db.exec("COMMIT");return {configured:true,state:"unknown"};}
   if(row.state==="sending"&&now-row.last_attempt<60000){db.exec("COMMIT");return {configured:true,state:"sending"};}
   db.prepare("UPDATE demo_notification_outbox SET state='sending',attempts=attempts+1,first_attempt=COALESCE(first_attempt,?),last_attempt=? WHERE id=?").run(now,now,id);
   db.exec("COMMIT");
  }catch(e){db.exec("ROLLBACK");throw e;}
  try{
   const providerId=await send({id:row.id,recipient:row.recipient,subject:row.subject,text:row.body});
   db.prepare("UPDATE demo_notification_outbox SET state='accepted',provider_message_id=? WHERE id=? AND state='sending'").run(providerId,id);return {configured:true,state:"accepted"};
  }catch{db.prepare("UPDATE demo_notification_outbox SET state='failed' WHERE id=? AND state='sending'").run(id);return {configured:true,state:"failed"};}
 }
 function list(identity){admin(identity);return {configured:Boolean(send),items:db.prepare("SELECT id,kind,recipient,subject,body,state,created_at,attempts FROM demo_notification_outbox ORDER BY created_at DESC LIMIT 100").all().map(v=>({...v,createdAt:v.created_at}))};}
 async function retry(identity,id){admin(identity);return deliver(id);}
 return {enqueueInvitation,requestAccess,deliver,list,retry,state,configured:Boolean(send)};
}
module.exports={createNotificationOutbox,createProjectSender};