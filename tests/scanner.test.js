"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{DatabaseSync}=require("node:sqlite");
const {createKnowledge}=require("../runtime/knowledge"),{createPinnedScanner}=require("../demo/scanner");
const owner={verified:true,role:"admin",clientId:"ai-brain",subject:"11111111-1111-4111-8111-111111111111"},guest={...owner,role:"demo"};
const ref="a".repeat(40),slug="ai-agent-fabric";
test("pinned manual scanner disabled by default and independently opt-in; real synthetic index and durable cycles",async()=>{
 const db=new DatabaseSync(":memory:");try{
  let vectors=0,calls=0,state="active";
  const knowledge=createKnowledge(db,{vectorAdapter:{replace:async()=>{vectors++},search:async()=>[]}});
  const run=async ({allowed})=>{calls++;assert(allowed());const result=await knowledge.index(slug,[{relativePath:"main.js",content:"const b=require('./b')",hash:"one"},{relativePath:"b.js",content:"module.exports={}",hash:"two"}],ref);return {status:result.state,ref,indexedFiles:2};};
  const opts={getAdminSubject:()=>owner.subject,sourcePolicy:{record:()=>({state})},run,ref};
  let scanner=createPinnedScanner(db,opts);assert.equal(scanner.status(owner).configured,false);assert.throws(()=>scanner.start(owner));assert.equal(calls,0);
  scanner=createPinnedScanner(db,{...opts,configured:true});assert.throws(()=>scanner.start(guest));const ticket=scanner.start(owner);assert.equal(ticket.state,"running");assert.throws(()=>scanner.start(owner));await scanner.wait();
  assert.equal(calls,1);assert.equal(vectors,1);assert.equal(scanner.status(owner).cycles[0].state,"complete");
  assert.equal(db.prepare("SELECT count(*) n FROM wiki_search").get().n,2);assert.equal(db.prepare("SELECT count(*) n FROM demo_graph_edges").get().n,1);
  state="revoked";assert.throws(()=>scanner.start(owner));assert.equal(calls,1);
 }finally{db.close();}
});
test("revocation while scanner is running withholds completed cycle; restart marks abandoned cycle interrupted",async()=>{
 const db=new DatabaseSync(":memory:");try{
 let state="active";const opts={getAdminSubject:()=>owner.subject,sourcePolicy:{record:()=>({state})},configured:true,ref,run:async()=>{state="revoked";return {status:"ready",ref,indexedFiles:1}}};
 let scanner=createPinnedScanner(db,opts);scanner.start(owner);await scanner.wait();assert.equal(scanner.status(owner).cycles[0].state,"failed");
 db.prepare("INSERT INTO demo_scan_cycles VALUES(?,?,?,?,?,NULL,NULL)").run("fixture-abandoned",slug,ref,"running",Date.now());
 scanner=createPinnedScanner(db,opts);assert.equal(scanner.status(owner).cycles.find(c=>c.id==="fixture-abandoned").state,"interrupted");
 }finally{db.close();}
});
