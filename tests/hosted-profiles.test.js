"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {DatabaseSync}=require("node:sqlite");
const {createDemoProfiles}=require("../runtime/profiles");
const admin={verified:true,role:"admin",clientId:"ai-brain",subject:"11111111-1111-4111-8111-111111111111",email:"admin@example.invalid"};
const guest={verified:true,role:"demo",clientId:"ai-brain",subject:"22222222-2222-4222-8222-222222222222",email:"guest@example.invalid"};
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
