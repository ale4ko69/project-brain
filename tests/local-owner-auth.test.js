"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path"),http=require("node:http");
const {DatabaseSync}=require("node:sqlite");
const {initializeLocalOwner,rotateLocalOwnerKey,createLocalOwnerAuth,LOCAL_OWNER_COOKIE}=require("../shared/local-owner-auth");
const {createAuthHttp}=require("../runtime/auth-http"),{createDemoProfiles}=require("../runtime/profiles"),{createDemoHistory}=require("../runtime/history");
const posix=process.platform!=="win32"&&typeof process.getuid==="function";
const origin="http://127.0.0.1:18080";
const idFrom=cookie=>cookie.split(";")[0].split("=")[1];
const setup=t=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),"pb-local-owner-"));
 t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));return directory;
};
test("explicit private bootstrap creates one stable owner, never default/empty/raw persisted key",{skip:!posix},t=>{
 const directory=setup(t),state=path.join(directory,"local-owner.json");
 assert.throws(()=>createLocalOwnerAuth({directory,origin}));
 const owner=initializeLocalOwner({directory});
 assert.match(owner.accessKey,/^[A-Za-z0-9_-]{43}$/);
 const text=fs.readFileSync(state,"utf8");
 assert(!text.includes(owner.accessKey));assert.equal(JSON.parse(text).subject,owner.subject);
 assert.equal(fs.statSync(state).mode&0o077,0);
 assert.throws(()=>initializeLocalOwner({directory}));assert.equal(fs.readFileSync(state,"utf8"),text);
 const adapter=createLocalOwnerAuth({directory,origin});
 assert.equal(adapter.getAdminSubject(),owner.subject);
 for(const bad of ["http://localhost:18080","http://0.0.0.0:18080","http://127.0.0.1","http://127.0.0.1:18080/","https://127.0.0.1:18080","http://127.0.0.1:80","http://127.0.0.1:018080"])assert.throws(()=>createLocalOwnerAuth({directory,origin:bad}));
 fs.chmodSync(state,0o644);assert.throws(()=>createLocalOwnerAuth({directory,origin}));fs.chmodSync(state,0o600);
 fs.chmodSync(directory,0o755);assert.throws(()=>createLocalOwnerAuth({directory,origin}));fs.chmodSync(directory,0o700);
 const linked=path.join(directory,"owner.link");fs.linkSync(state,linked);assert.throws(()=>createLocalOwnerAuth({directory,origin}));fs.unlinkSync(linked);
 fs.renameSync(state,linked);fs.symlinkSync(linked,state);assert.throws(()=>createLocalOwnerAuth({directory,origin}));
});
test("stable local owner identity, CSRF, expiry, restart and rotation revoke all previous keys/sessions",{skip:!posix},async t=>{
 const directory=setup(t),owner=initializeLocalOwner({directory});let now=1000;
 const adapter=createLocalOwnerAuth({directory,origin,clock:()=>now});
 await assert.rejects(()=>adapter.login({accessKey:"wrong",requestOrigin:origin}));
 await assert.rejects(()=>adapter.login({accessKey:owner.accessKey,requestOrigin:"http://example.invalid"}));
 const result=await adapter.login({accessKey:owner.accessKey,requestOrigin:origin});
 const sessionId=idFrom(result.cookie),csrf=result.csrf;
 assert(result.cookie.startsWith(LOCAL_OWNER_COOKIE+"-18080="));assert.match(result.cookie,/HttpOnly; SameSite=Strict/);
 assert(!result.cookie.includes(owner.accessKey));assert.equal((await adapter.resume({sessionId})).csrf,csrf);
 const identity=await adapter.authenticate({sessionId,csrf,requestOrigin:origin});
 assert.deepEqual({subject:identity.subject,role:identity.role,verified:identity.verified,provider:identity.identityProvider,email:identity.email},{subject:owner.subject,role:"admin",verified:true,provider:"local-owner",email:null});
 await assert.rejects(()=>adapter.authenticate({sessionId,csrf:"A".repeat(43),requestOrigin:origin}));
 await assert.rejects(()=>adapter.authenticate({sessionId,csrf,requestOrigin:"http://127.0.0.1:18081"}));
 const reopened=createLocalOwnerAuth({directory,origin,clock:()=>now});
 await assert.rejects(()=>reopened.resume({sessionId}));assert.equal(reopened.getAdminSubject(),owner.subject);
 const second=await adapter.login({accessKey:owner.accessKey,requestOrigin:origin,sessionId});
 await assert.rejects(()=>adapter.resume({sessionId}));const secondId=idFrom(second.cookie);
 const third=await reopened.login({accessKey:owner.accessKey,requestOrigin:origin});
 const rotated=rotateLocalOwnerKey({directory});
 assert.equal(rotated.subject,owner.subject);assert.notEqual(rotated.accessKey,owner.accessKey);
 await assert.rejects(()=>adapter.resume({sessionId:secondId}));await assert.rejects(()=>reopened.resume({sessionId:idFrom(third.cookie)}));
 await assert.rejects(()=>adapter.login({accessKey:owner.accessKey,requestOrigin:origin}));
 const newSession=await adapter.login({accessKey:rotated.accessKey,requestOrigin:origin});
 now=newSession.expiresAt;await assert.rejects(()=>adapter.resume({sessionId:idFrom(newSession.cookie)}));
});
test("fails closed when owner state disappears or becomes invalid; bounded login rate and session count",{skip:!posix},async t=>{
 const directory=setup(t),owner=initializeLocalOwner({directory});let now=0;
 const adapter=createLocalOwnerAuth({directory,origin,clock:()=>now});
 for(let i=0;i<8;i++)await assert.rejects(()=>adapter.login({accessKey:"A".repeat(43),requestOrigin:origin}));
 await assert.rejects(()=>adapter.login({accessKey:owner.accessKey,requestOrigin:origin}));
 const sessions=[];for(let i=0;i<16;i++){now+=60000;sessions.push(await adapter.login({accessKey:owner.accessKey,requestOrigin:origin}));}
 now+=60000;await assert.rejects(()=>adapter.login({accessKey:owner.accessKey,requestOrigin:origin}));
 await adapter.logout({sessionId:idFrom(sessions[0].cookie),csrf:sessions[0].csrf,requestOrigin:origin});
 await assert.rejects(()=>adapter.resume({sessionId:idFrom(sessions[0].cookie)}));
 await adapter.login({accessKey:owner.accessKey,requestOrigin:origin});
 const rotated=rotateLocalOwnerKey({directory});const next=await adapter.login({accessKey:rotated.accessKey,requestOrigin:origin});
 await assert.rejects(()=>adapter.resume({sessionId:idFrom(sessions[1].cookie)}));
 const state=path.join(directory,"local-owner.json");fs.writeFileSync(state,"{}",{mode:0o600});
 await assert.rejects(()=>adapter.resume({sessionId:idFrom(next.cookie)}));
 await assert.rejects(()=>adapter.login({accessKey:owner.accessKey,requestOrigin:origin}));
 assert.throws(()=>initializeLocalOwner({directory}));assert.equal(fs.readFileSync(state,"utf8"),"{}");
});
test("real direct loopback HTTP login/session/logout, owner-scoped history/profile, no hosted capabilities or rebinding",{skip:!posix},async t=>{
 const directory=setup(t),owner=initializeLocalOwner({directory}),db=new DatabaseSync(":memory:");t.after(()=>db.close());
 let auth;const server=http.createServer(async(req,res)=>{try{if(!await auth.handle(req,res)){res.writeHead(404);res.end();}}catch{res.writeHead(500);res.end();}});
 await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});t.after(()=>new Promise(resolve=>server.close(resolve)));
 const port=server.address().port,localOrigin="http://127.0.0.1:"+port,adapter=createLocalOwnerAuth({directory,origin:localOrigin});
 auth=createAuthHttp({adapter,history:createDemoHistory(db,{sourceSlug:"local-project"}),profiles:createDemoProfiles(db)});
 const get=(route,headers={})=>request("GET",route,null,headers);
 const post=(route,body={},headers={})=>request("POST",route,body,{origin:localOrigin,"content-type":"application/json",...headers});
 function request(method,route,body,headers){
  return new Promise((resolve,reject)=>{const req=http.request({hostname:"127.0.0.1",port,path:route,method,headers},res=>{let raw="";res.setEncoding("utf8");res.on("data",x=>raw+=x);res.on("end",()=>resolve({code:res.statusCode,headers:res.headers,body:raw?JSON.parse(raw):null}));});req.on("error",reject);req.end(body===null?undefined:JSON.stringify(body));});
 }
 assert.equal((await get("/auth/status")).body.method,"local-owner-key");
 assert.equal((await get("/auth/session")).code,401);
 for(const headers of [{host:"rebind.example.invalid:"+port},{origin:"http://evil.example.invalid"},{"x-forwarded-for":"127.0.0.1"},{"sec-fetch-site":"cross-site"},{"sec-fetch-site":"same-site"},{"origin":undefined}]){
  if(headers.origin===undefined&&Object.hasOwn(headers,"origin")){assert.equal((await request("POST","/auth/local/login",{accessKey:owner.accessKey},{"content-type":"application/json"})).code,403);continue;}
  assert.equal((await post("/auth/local/login",{accessKey:owner.accessKey},headers)).code,403);
 }
 assert.equal((await post("/auth/local/login",{accessKey:"bad"})).code,401);
 assert.equal((await post("/auth/local/login",{accessKey:owner.accessKey,role:"admin"})).code,401);
 const login=await post("/auth/local/login",{accessKey:owner.accessKey});
 assert.equal(login.code,200);assert(!JSON.stringify(login.body).includes(owner.accessKey));assert(login.headers["set-cookie"][0].startsWith(LOCAL_OWNER_COOKIE+"-"+port+"="));
 assert.equal(login.headers["cache-control"],"no-store");assert.equal(login.headers["access-control-allow-origin"],undefined);
 const cookie=login.headers["set-cookie"][0].split(";")[0],csrf=login.body.csrf,headers={cookie,"x-ai-brain-csrf":csrf};
 const session=await get("/auth/session",{cookie});assert.equal(session.code,200);assert.equal(session.body.displayName,"Local owner");assert.equal(session.body.email,null);
 assert.equal((await get("/auth/session",{cookie:"__Host-ai-brain-session="+idFrom(cookie)})).code,401);
 assert.equal((await post("/auth/chats/list",{},{cookie})).code,401);
 assert.equal((await post("/auth/chats/list",{},{...headers,"x-ai-brain-csrf":"A".repeat(43)})).code,401);
 assert.equal((await post("/auth/profile/get",{},headers)).body.profile.displayName,"Local owner");
 const newChat=await post("/auth/chats/create",{},headers);assert.equal(newChat.code,200);
 const list=await post("/auth/chats/list",{},headers);assert.equal(list.code,200);assert.equal(list.body.chats[0].id,newChat.body.chat.id);
 for(const route of ["/auth/start","/auth/verify","/auth/access-request","/auth/invitations/list","/auth/notifications/list","/auth/demo/observability"])assert.equal((await post(route,{},headers)).code,404);
 assert.equal((await post("/auth/logout",{},{cookie})).code,401);
 const logout=await post("/auth/logout",{},headers);assert.equal(logout.code,200);assert.match(logout.headers["set-cookie"][0],/Max-Age=0/);
 assert.equal((await get("/auth/session",{cookie})).code,401);
 assert.throws(()=>adapter.checkRequest({method:"POST",headers:{host:"127.0.0.1:"+port,origin:localOrigin},socket:{remoteAddress:"192.0.2.1",localAddress:"127.0.0.1",localPort:port}}));
});
test("hosted auth rejects local route and never treats local cookie as hosted session",async()=>{
 let resumeCalls=0;
 const adapter={resume:async({sessionId})=>{resumeCalls++;assert.equal(sessionId,undefined);throw Error("denied");}};
 const auth=createAuthHttp({adapter});
 async function req(method,url,headers={}){
  let code,raw;await auth.handle({method,url,headers,async *[Symbol.asyncIterator](){yield "{}";}},{writeHead:(c)=>code=c,end:v=>raw=v});return {code,body:JSON.parse(raw)};
 }
 assert.equal((await req("GET","/auth/status")).body.method,"email-otp");
 assert.equal((await req("POST","/auth/local/login")).code,404);
 assert.equal((await req("GET","/auth/session",{cookie:LOCAL_OWNER_COOKIE+"-18080="+ "A".repeat(43)})).code,401);
 assert.equal(resumeCalls,1);
});
