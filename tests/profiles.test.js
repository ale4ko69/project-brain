"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {DatabaseSync}=require("node:sqlite");
const {createDemoProfiles}=require("../runtime/profiles");
const admin={verified:true,role:"admin",clientId:"ai-brain",subject:"11111111-1111-4111-8111-111111111111",email:"admin@example.invalid"};
const guest={verified:true,role:"demo",clientId:"ai-brain",subject:"22222222-2222-4222-8222-222222222222",email:"guest@example.invalid"};
test("profile preferences persist by verified subject; cannot mutate permissions, email or another subject",()=>{
 const db=new DatabaseSync(":memory:");try{
  let p=createDemoProfiles(db);
  assert.equal(p.get(guest).response_detail_level,"standard");
  const input={first_name:"Example",last_name:"Guest",job_team_key:"backend",response_detail_level:"technical"};
  assert.equal(p.save(guest,input).displayName,"Example Guest");
  p=createDemoProfiles(db);
  assert.equal(p.get(guest).job_team_key,"backend");assert.equal(p.get(admin).job_team_key,"");
  assert.equal(p.get(guest).permission,"demo");assert.equal(p.get(guest).email,guest.email);
  assert.throws(()=>p.save(guest,{...input,permission:"admin"}));assert.throws(()=>p.save(guest,{...input,subject:admin.subject}));assert.throws(()=>p.get({...guest,verified:false}));
  assert.throws(()=>p.save(guest,{...input,response_detail_level:"anything"}));
 }finally{db.close();}
});
test("protected profile HTTP routes enforce subject, expiry and immutable permissions; no cross-account reads",async()=>{
 const {createHandler}=require("../demo/index");
 const db=new DatabaseSync(":memory:");try{
  let active=true,current=guest;
  const profiles=createDemoProfiles(db),auth={authenticate:async()=>{if(!active)throw Error("expired");return current;}};
  const handler=createHandler({auth,knowledge:{},profiles});
  async function post(url,body){let status,raw;await handler({method:"POST",url,headers:{"content-type":"application/json"},async *[Symbol.asyncIterator](){yield JSON.stringify(body);}},{setHeader(){},writeHead(code){status=code;},end(data){raw=data;}});return {status,body:JSON.parse(raw)};}
  const prefs={first_name:"Example",last_name:"Guest",job_team_key:"qa",response_detail_level:"technical"};
  assert.equal((await post("/auth/profile/save",prefs)).status,200);
  assert.equal((await post("/auth/profile/get",{})).body.profile.first_name,"Example");
  assert.notEqual((await post("/auth/profile/save",{...prefs,email:"different@example.invalid"})).status,200);
  current=admin;assert.equal((await post("/auth/profile/get",{})).body.profile.first_name,"");
  active=false;assert.equal((await post("/auth/profile/get",{})).status,401);
 }finally{db.close();}
});
test("answer style is enforced from fixed prompt enum and cannot inject provider instructions",async()=>{
 const {createChatProvider}=require("../runtime/ai-provider");let calls=0;
 const answer=createChatProvider({endpoint:"https://example.invalid/v1/chat/completions",model:"fixture",resolveSecret:()=>"fixture-secret",request:async(url,opts)=>{calls++;assert.match(JSON.parse(opts.body).messages[0].content,/engineering details/i);return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({text:"fixture",citations:["alpha/a"]})}}]}));}});
 const params={question:"fixture",evidence:[{path:"alpha/a",content:"fixture"}],runner:{role:"chat",userId:"a",model:"fixture",secretRef:"secret://fixture"},reservation:{allowed:true,role:"chat",principal:"a"}};
 await assert.rejects(()=>answer({...params,responseDetailLevel:"arbitrary"}));assert.equal(calls,0);
 await answer({...params,responseDetailLevel:"technical"});assert.equal(calls,1);
});
