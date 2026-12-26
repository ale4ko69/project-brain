"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{DatabaseSync}=require("node:sqlite");
const {createNotificationOutbox,createProjectSender}=require("../demo/notifications");
const {createDemoInvitations}=require("../demo/invitations");
const owner={verified:true,role:"admin",clientId:"ai-brain",subject:"11111111-1111-4111-8111-111111111111"};
const env={DEMO_PUBLIC_ORIGIN:"https://demo.example.invalid",DEMO_ADMIN_EMAIL:"owner@example.invalid"};
test("invitation grant and notification independent; duplicate invite does not enqueue/send again",async()=>{
 const db=new DatabaseSync(":memory:");try{
 let registry,now=1700000000000,calls=0,fail=true;
 const queue=createNotificationOutbox(db,{env,getAdminSubject:()=>registry.getAdminSubject(),clock:()=>now,sender:async event=>{calls++;assert.equal(event.recipient,"guest@example.invalid");assert(event.text.includes("Daily AI request limit: 3"));assert(event.text.includes("https://demo.example.invalid"));assert(!event.text.includes("password:"));if(fail)throw Error("fixture");return "accepted-id";}});
 registry=createDemoInvitations(db,{clock:()=>now,onGrant:queue.enqueueInvitation});registry.bindIdentity({role:"admin",subject:owner.subject});
 const first=registry.create(owner,{email:"guest@example.invalid",ttlDays:7,dailyLimit:3}),again=registry.create(owner,{email:"guest@example.invalid",ttlDays:7,dailyLimit:3});
 assert(first.created);assert(!again.created);assert.equal(first.grantId,again.grantId);
 assert.equal(queue.list(owner).items.length,1);assert.equal(calls,0);
 const id="invite/"+first.grantId;assert.equal((await queue.deliver(id)).state,"failed");assert.equal(registry.lookupInvitation("guest@example.invalid").active,true);
 fail=false;assert.equal((await queue.retry(owner,id)).state,"accepted");assert.equal(calls,2);
 assert.equal((await queue.retry(owner,id)).state,"accepted");assert.equal(calls,2);assert.equal(queue.list(owner).items.length,1);
 }finally{db.close();}
});
test("anonymous access request fixed owner recipient, rate/duplicate bounds, no grant and pending when sender absent",async()=>{
 const db=new DatabaseSync(":memory:");try{
 let registry;const queue=createNotificationOutbox(db,{env,getAdminSubject:()=>registry.getAdminSubject(),sender:null,clock:()=>1700000000000});
 registry=createDemoInvitations(db,{onGrant:queue.enqueueInvitation});registry.bindIdentity({role:"admin",subject:owner.subject});
 const input={visitorEmail:"visitor@example.invalid",message:"Please invite me",requestOrigin:env.DEMO_PUBLIC_ORIGIN,requestKey:"socket-fixture"};
 assert.throws(()=>queue.requestAccess({...input,requestOrigin:"https://wrong.invalid"}));
 assert.throws(()=>queue.requestAccess({...input,honeypot:"robot"}));
 const first=queue.requestAccess(input),duplicate=queue.requestAccess(input);assert(first.created);assert(!duplicate.created);
 const item=queue.list(owner).items[0];assert.equal(item.recipient,env.DEMO_ADMIN_EMAIL);assert(item.body.includes("visitor@example.invalid"));assert.equal(item.state,"pending");assert.equal(registry.lookupInvitation("visitor@example.invalid"),null);
 assert.equal((await queue.deliver(first.id)).configured,false);
 queue.requestAccess({...input,message:"Second request"});assert.throws(()=>queue.requestAccess({...input,message:"Third request"}),/limit/);
 }finally{db.close();}
});
test("revoked invite cannot mail; dedicated Resend adapter uses injected request and stable idempotency only",async()=>{
 const db=new DatabaseSync(":memory:");try{
 let registry,calls=0;const queue=createNotificationOutbox(db,{env,getAdminSubject:()=>registry.getAdminSubject(),sender:async()=>{calls++;return "fixture";}});
 registry=createDemoInvitations(db,{onGrant:queue.enqueueInvitation});registry.bindIdentity({role:"admin",subject:owner.subject});
 const grant=registry.create(owner,{email:"guest@example.invalid"});registry.revoke(owner,"guest@example.invalid");
 assert.equal((await queue.deliver("invite/"+grant.grantId)).state,"cancelled");assert.equal(calls,0);
 assert.equal(createProjectSender(env),null);
 assert.throws(()=>createProjectSender({...env,DEMO_NOTIFICATION_ENABLED:"true",DEMO_NOTIFICATION_CONTRACT_ACK:"dedicated-project-sender",DEMO_NOTIFICATION_RESEND_API_KEY:"same",AUTH_INTROSPECT_SERVICE_TOKEN:"same",DEMO_NOTIFICATION_FROM_EMAIL:"sender@example.invalid"}),/Dedicated/);
 const sender=createProjectSender({...env,DEMO_NOTIFICATION_ENABLED:"true",DEMO_NOTIFICATION_CONTRACT_ACK:"dedicated-project-sender",DEMO_NOTIFICATION_RESEND_API_KEY:"synthetic-dedicated",DEMO_NOTIFICATION_FROM_EMAIL:"sender@example.invalid"},{request:async(url,opts)=>{assert.equal(url,"https://api.resend.com/emails");assert.equal(opts.headers["Idempotency-Key"],"invite/fixture");assert.deepEqual(JSON.parse(opts.body).to,["guest@example.invalid"]);return new Response(JSON.stringify({id:"fixture-provider-id"}));}});
 assert.equal(await sender({id:"invite/fixture",recipient:"guest@example.invalid",subject:"Fixture",text:"Fixture"}),"fixture-provider-id");
 }finally{db.close();}
});