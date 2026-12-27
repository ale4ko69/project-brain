"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {createAuthAdapter}=require("../demo/auth-adapter");
const subject="12345678-1234-1234-1234-123456789abc",challengeId="abcdefab-1234-1234-1234-123456789abc";
const authToken="A".repeat(43),now=Date.parse("2026-01-01T00:00:00Z");
const env={DEMO_AUTH_CENTER_ENABLED:"true",DEMO_AUTH_CENTER_CONTRACT_ACK:"ai-brain-dedicated-client-verified",AUTH_BASE_URL:"https://auth.example.invalid",AUTH_INTROSPECT_BASE_URL:"https://auth.example.invalid",DEMO_PUBLIC_ORIGIN:"https://demo.example.invalid",AUTH_ISSUER:"fixture-issuer",AUTH_INTROSPECT_SERVICE_TOKEN:"x".repeat(32),DEMO_ADMIN_EMAIL:"owner@example.invalid"};
const origin=env.DEMO_PUBLIC_ORIGIN;
function value(cookie){return cookie.split(";")[0].split("=")[1];}
function fixture({verifiedEmail=env.DEMO_ADMIN_EMAIL,clientId="ai-brain",active=true,lookupInvitation=()=>null}={}){
 const calls=[];let revoked=false;
 const request=async(url,opts)=>{
  const path=new URL(url).pathname,body=JSON.parse(opts.body);calls.push(path);assert(path.startsWith("/ai-brain/v1/auth/"));
  assert.equal(opts.headers["X-Auth-Client"],"ai-brain");assert.equal(opts.headers.Authorization,"Bearer "+env.AUTH_INTROSPECT_SERVICE_TOKEN);assert.equal(opts.redirect,"error");
  let payload;
  if(path.endsWith("/challenges")){assert.equal(body.mode,"signup");payload={challengeId,expiresAt:new Date(now+600000).toISOString()};}
  else if(path.endsWith("/resend")){payload={challengeId,expiresAt:new Date(now+600000).toISOString()};}
  else if(path.endsWith("/verify")){assert.equal(body.code,"123456");payload={accountId:subject,email:verifiedEmail,token:authToken,expiresAt:now+3600000};}
  else if(path.endsWith("/introspect")){assert.equal(body.token,authToken);assert.equal(opts.headers.Authorization,"Bearer "+env.AUTH_INTROSPECT_SERVICE_TOKEN);payload={active:active&&!revoked,accountId:subject,clientId,audience:clientId,issuer:env.AUTH_ISSUER,expiresAt:now+3600000,owner:true};}
  else throw Error("Unexpected fixture path");
  return new Response(JSON.stringify(payload),{status:200});
 };
 return {adapter:createAuthAdapter({env,request,lookupInvitation,clock:()=>now}),calls,revoke:()=>{revoked=true;}};
}
test("Auth adapter disabled by default; dedicated contract required",()=>{
 assert.equal(createAuthAdapter({env:{}}),null);
 assert.throws(()=>createAuthAdapter({env:{...env,DEMO_AUTH_CENTER_CONTRACT_ACK:""},lookupInvitation:()=>null}),/not verified/);
});
test("OTP verified identity, fresh project introspection, admin mapping, secure session cookie CSRF",async()=>{
 const {adapter,calls,revoke}=fixture();
 await assert.rejects(()=>adapter.start({email:env.DEMO_ADMIN_EMAIL,requestOrigin:"https://wrong.invalid",requestKey:"fixture"}));assert.equal(calls.length,0);
 await assert.rejects(()=>adapter.start({email:"unknown@example.invalid",requestOrigin:origin,requestKey:"fixture"}));assert.equal(calls.length,0);
 const challenge=await adapter.start({email:env.DEMO_ADMIN_EMAIL,requestOrigin:origin,requestKey:"fixture"});
 assert(challenge.cookie.includes("HttpOnly; Secure; SameSite=Strict"));
 const session=await adapter.verify({handle:value(challenge.cookie),code:"123456",requestOrigin:origin});
 assert.equal(session.role,"admin");assert(!JSON.stringify(session).includes(authToken));assert(session.cookie.includes("HttpOnly; Secure; SameSite=Strict"));
 await assert.rejects(()=>adapter.verify({handle:value(challenge.cookie),code:"123456",requestOrigin:origin}));
 await assert.rejects(()=>adapter.authenticate({sessionId:value(session.cookie),csrf:"B".repeat(43),requestOrigin:origin}));
 const identity=await adapter.authenticate({sessionId:value(session.cookie),csrf:session.csrf,requestOrigin:origin});
 assert.equal(identity.subject,subject);assert.equal(identity.role,"admin");
 revoke();await assert.rejects(()=>adapter.authenticate({sessionId:value(session.cookie),csrf:session.csrf,requestOrigin:origin}));
});
test("wrong project audience and OTP email mismatch fail closed",async()=>{
 for(const f of [fixture({clientId:"tripday"}),fixture({verifiedEmail:"other@example.invalid"})]){
  const challenge=await f.adapter.start({email:env.DEMO_ADMIN_EMAIL,requestOrigin:origin,requestKey:"fixture"});
  await assert.rejects(()=>f.adapter.verify({handle:value(challenge.cookie),code:"123456",requestOrigin:origin}));
 }
});
test("invited user never gets admin from upstream owner flag, revocation enforced on authenticate",async()=>{
 let allowed=true;const email="guest@example.invalid";
 const {adapter}=fixture({verifiedEmail:email,lookupInvitation:e=>e===email&&allowed?{active:true,expiresAt:now+3600000}:null});
 const challenge=await adapter.start({email,requestOrigin:origin,requestKey:"fixture"});
 const session=await adapter.verify({handle:value(challenge.cookie),code:"123456",requestOrigin:origin});
 assert.equal(session.role,"demo");allowed=false;
 await assert.rejects(()=>adapter.authenticate({sessionId:value(session.cookie),csrf:session.csrf,requestOrigin:origin}));
});
test("HTTP auth routes disabled by default; uniform pending response under injected adapter",async()=>{
 const {createAuthHttp}=require("../runtime/auth-http");
 const request=async(handler,url,body={})=>{
  let status,raw,headers;
  const req={method:"POST",url,headers:{"content-type":"application/json","origin":origin},socket:{remoteAddress:"fixture"},async *[Symbol.asyncIterator](){yield JSON.stringify(body);}};
  const handled=await handler.handle(req,{writeHead(code,h){status=code;headers=h;},end(v){raw=v;}});
  return {handled,status,headers,body:raw?JSON.parse(raw):null};
 };
 const disabled=createAuthHttp();
 assert.equal((await request(disabled,"/auth/start",{email:"foo@example.invalid"})).status,503);
 assert.equal((await request(disabled,"/search")).handled,false);
 const active=createAuthHttp({adapter:{start:async()=>{throw Error("ineligible");}}});
 const pending=await request(active,"/auth/start",{email:"foo@example.invalid"});
 assert.equal(pending.status,202);assert.deepEqual(pending.body,{status:"pending"});
});
test("persisted admin and invite bindings: invite-only roles, revoke, cap and restart",()=>{
 const {DatabaseSync}=require("node:sqlite"),{createDemoInvitations}=require("../demo/invitations");
 const db=new DatabaseSync(":memory:");try{
 let registry=createDemoInvitations(db,{clock:()=>now});
 registry.bindIdentity({role:"admin",email:"owner@example.invalid",subject});
 const admin={verified:true,role:"admin",clientId:"ai-brain",subject};
 const guestSubject="aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",guestEmail="guest@example.invalid";
 assert.throws(()=>registry.create({...admin,role:"demo"},{email:guestEmail}),/Administrator/);
 assert.equal(registry.create(admin,{email:guestEmail,ttlDays:7,dailyLimit:2}).dailyLimit,2);
 registry.bindIdentity({role:"demo",email:guestEmail,subject:guestSubject});
 registry=createDemoInvitations(db,{clock:()=>now});
 assert.equal(registry.getAdminSubject(),subject);
 assert.equal(registry.lookupInvitation(guestEmail).subject,guestSubject);
 assert.throws(()=>registry.bindIdentity({role:"demo",email:guestEmail,subject}),/unavailable/);
 registry.revoke(admin,guestEmail);
 assert.equal(registry.lookupInvitation(guestEmail).active,false);
 }finally{db.close();}
});
test("enabled Auth HTTP handler cannot bypass cookie+CSRF via old demo bearer",async()=>{
 const {createHandler}=require("../demo");
 let searches=0;
 const auth={authenticate:async args=>{
  if(args.sessionId!=="S".repeat(43)||args.csrf!=="C".repeat(43)||args.requestOrigin!==origin)throw Error("denied");
  return {verified:true,role:"demo",subject,dailyLimit:2,clientId:"ai-brain"};
 }};
 const knowledge={search:async()=>{searches++;return {status:"retrieval-only",citations:[]};}};
 const handler=createHandler({token:"a".repeat(64),knowledge,auth});
 async function request(headers){
  let status,raw;await handler({method:"POST",url:"/search",headers:{"content-type":"application/json",...headers},async *[Symbol.asyncIterator](){yield '{"question":"fixture"}';}},{setHeader(){},writeHead(code){status=code;},end(v){raw=v;}});
  return {status,body:JSON.parse(raw)};
 }
 assert.equal((await request({authorization:"Bearer "+"a".repeat(64)})).status,401);
 const cookie="__Host-ai-brain-session="+"S".repeat(43);
 assert.equal((await request({cookie,origin})).status,401);
 assert.equal((await request({cookie,origin,"x-ai-brain-csrf":"C".repeat(43)})).status,200);
 assert.equal(searches,1);
});
test("dedicated bearer and prefix also required on admitted resend",async()=>{
 const {adapter,calls}=fixture();
 const challenge=await adapter.start({email:env.DEMO_ADMIN_EMAIL,requestOrigin:origin,requestKey:"fixture"});
 await adapter.resend({handle:value(challenge.cookie),requestOrigin:origin});
 assert(calls.some(p=>p.endsWith("/resend")));
});
test("OTP page routing: unauthenticated login, protected original chat, separate admin, no bearer bypass",async()=>{
 const {createHandler}=require("../demo");
 let role="demo";
 const auth={resume:async({sessionId})=>{if(sessionId!=="S".repeat(43))throw Error("denied");return {identity:{verified:true,role,subject,email:"fixture@example.invalid",dailyLimit:2},csrf:"C".repeat(43)};}};
 const handler=createHandler({auth,knowledge:{search:()=>{throw Error("No retrieval");}}});
 async function get(url,headers={}){
  let status,raw,outputHeaders={};await handler({method:"GET",url,headers},{setHeader(k,v){outputHeaders[k]=v;},writeHead(code,h){status=code;Object.assign(outputHeaders,h);},end(v){raw=v;}});
  return {status,raw,headers:outputHeaders};
 }
 const login=await get("/");assert.equal(login.status,200);assert(login.raw.includes("login-container"));assert(login.raw.includes("Email Authentication"));assert(login.raw.includes("GitHub (not configured)"));assert(!login.raw.includes("Temporary access token"));assert(!login.raw.includes('id="chatLayout"'));
 assert.equal((await get("/preview",{authorization:"Bearer "+"a".repeat(64)})).headers.Location,"/login");
 assert.equal((await get("/admin")).headers.Location,"/login");
 const cookie="__Host-ai-brain-session="+"S".repeat(43);
 const chat=await get("/",{cookie});assert.equal(chat.status,200);assert(chat.raw.includes('id="chatLayout"'));assert(chat.raw.includes('id="chatComposerForm"'));assert(!chat.raw.includes("Temporary access token"));assert(!chat.raw.includes("Private demo preview"));assert(!chat.raw.includes('id="otpPanel"'));
 assert.equal((await get("/admin",{cookie})).status,403);
 assert.equal((await get("/auth/session",{cookie,"sec-fetch-site":"cross-site"})).status,401);
 const bootstrap=await get("/auth/session",{cookie,"sec-fetch-site":"same-origin"});assert.equal(bootstrap.status,200);assert.equal(JSON.parse(bootstrap.raw).csrf,"C".repeat(43));
 role="admin";const admin=await get("/admin",{cookie});assert.equal(admin.status,200);assert(admin.raw.includes("Create invitation"));
});
test("original GitHub visual snapshot private opt-in only; no scripts; OTP login method switch markup",async()=>{
 const {createHandler}=require("../demo");
 const get=async(handler,url)=>{let status,raw,headers={};await handler({method:"GET",url,headers:{}},{setHeader(k,v){headers[k]=v;},writeHead(code,h){status=code;Object.assign(headers,h);},end(v){raw=v;}});return {status,raw,headers};};
 const common={token:"a".repeat(64),knowledge:{}};
 assert.equal((await get(createHandler(common),"/original-login")).status,404);
 const snapshot=await get(createHandler({...common,originalLoginPreview:true}),"/original-login");
 assert.equal(snapshot.status,200);assert(snapshot.raw.includes("Sign in with GitHub"));assert.equal((snapshot.raw.match(/<script\b/g)||[]).length,0);assert(snapshot.headers["Content-Security-Policy"].includes("form-action 'none'"));
 const auth={resume:async()=>{throw Error("denied");}};
 const active=createHandler({...common,auth,originalLoginPreview:true});
 assert.equal((await get(active,"/original-login")).status,404);
 const login=await get(active,"/");
 assert(login.raw.includes('id="methodEmail" type="button" role="tab" aria-selected="true"'));
 assert(login.raw.includes('id="githubMethod" role="tabpanel" aria-labelledby="methodGithub" hidden'));
 assert(login.raw.includes('id="btnGithub" disabled aria-disabled="true"'));
});
test("admin page shares original chat shell, styles and sidebar collapse",async()=>{
 const fs=require("node:fs"),vm=require("node:vm"),path=require("node:path");
 const read=name=>fs.readFileSync(path.join(__dirname,name==="ui-chat.html"?"../ui":name==="ui-chat.js"?"../ui/assets":"../demo",name),"utf8");
 const chat=read("ui-chat.html"),admin=read("ui-admin.html");
 const aside=s=>s.match(/<aside[\s\S]*?<\/aside>/)[0].replace(' aria-current="page"',"");
 const header=s=>s.match(/<div class="db-topbar chat-header">[\s\S]*?<div class="db-topbar-actions chat-header-actions">[\s\S]*?<\/div>\s*<\/div>/)[0].replace('id="chatHeaderTitle">Invitations','id="chatHeaderTitle">Chat').replace(' aria-current="page"','').replace(' style="visibility:hidden" aria-hidden="true" inert','');
 const chatSidebar=aside(chat);assert(chatSidebar.includes('id="chatAnswerMode"'));assert(chatSidebar.includes('id="collapsedModeButton"'));assert(!chat.slice(chat.indexOf('<main class="chat-main">'),chat.indexOf('</main>')).includes('id="chatAnswerMode"'));const commonChatSidebar=chatSidebar.replace(/<div class="chat-mode-picker sidebar-mode-picker">[\s\S]*?<div class="response-detail-current" hidden>/,'<div class="response-detail-current">');assert.equal(aside(admin),commonChatSidebar);assert.equal(header(admin),header(chat));
 assert.deepEqual(admin.match(/<link[^>]*>/g).filter(x=>!x.includes("gridjs.css")&&!x.includes("researcher-settings.css")),chat.match(/<link[^>]*>/g));assert(admin.includes("/preview-assets/gridjs.css"));
 assert(admin.includes('id="chatLayout"'));assert(admin.includes('id="sidebarToggle"'));assert(admin.includes('src="/preview-assets/chat.js"'));assert(admin.includes('src="/preview-assets/admin.js"'));assert(!admin.includes('id="chatComposerForm"'));
 const stored=new Map([["ai-brain.sidebar-collapsed","true"]]),events=new Map(),classes=new Set();
 const elements={};
 function element(id){if(elements[id])return elements[id];return elements[id]={textContent:"",hidden:false,childNodes:[],classList:{contains:x=>classes.has(x),toggle:(x,state)=>{if(state===undefined)state=!classes.has(x);state?classes.add(x):classes.delete(x);return state;}},setAttribute(){},addEventListener(type,fn){events.set(id+":"+type,fn);}};}
 const doc={getElementById:id=>["chatMessages","chatInput","btnSend","chatComposerForm"].includes(id)?null:element(id)};
 const fixture={status:"authenticated",csrf:"C".repeat(43),role:"admin",displayName:"Alex Example"};
 const context={document:doc,window:{},sessionStorage:{getItem:k=>stored.get(k),setItem:(k,v)=>stored.set(k,v)},fetch:async()=>({ok:true,json:async()=>fixture}),location:{replace(){throw Error("unexpected redirect");},assign(){}}};
 vm.runInNewContext(read("ui-chat.js"),context);
 await context.window.AIBrainShell.ready;
 assert.equal(classes.has("is-collapsed"),true);assert.equal(elements.userAvatarInitials.textContent,"AE");assert.equal(elements.adminNav.hidden,false);
 events.get("sidebarToggle:click")();assert.equal(classes.has("is-collapsed"),false);assert.equal(stored.get("ai-brain.sidebar-collapsed"),"false");
});
test("original Quick Hints and Help are available with public Fabric prompts; admin search hidden without layout changes",()=>{
 const fs=require("node:fs"),path=require("node:path");
 const read=n=>fs.readFileSync(path.join(__dirname,n==="ui-chat.html"?"../ui":n==="ui-chat.js"?"../ui/assets":"../demo",n),"utf8");
 const chat=read("ui-chat.html"),admin=read("ui-admin.html"),js=read("ui-chat.js");
 assert(chat.includes('id="btnQuickHints" aria-expanded="false"'));
 assert(!chat.includes('id="btnQuickHints" disabled'));
 assert(chat.includes("release pinning"));assert(chat.includes("Socrates"));
 const hint="Show how this project handles a user request as a Mermaid workflow diagram.";
 assert.equal(chat.split('<button type="button" class="quick-hint-item">'+hint+"</button>").length-1,1);
 assert(chat.includes('id="helpNav" href="/#help"'));
 assert(admin.includes('class="chat-header-search" style="visibility:hidden" aria-hidden="true" inert'));
 assert(!chat.includes('class="chat-header-search" style="visibility:hidden"'));
 assert(js.includes('input.value=item.textContent.trim()'));
 assert(js.includes('"Source: "+sources.join'));
});
test("source viewer HTTP route requires OTP session and CSRF, checks ref after authorization",async()=>{
 const {createHandler}=require("../demo");const cookie="__Host-ai-brain-session="+"S".repeat(43),ref="a".repeat(40);let reads=0;
 const identity={verified:true,role:"demo",subject,dailyLimit:2,clientId:"ai-brain"};
 const auth={authenticate:async args=>{if(args.sessionId!=="S".repeat(43)||args.csrf!=="C".repeat(43)||args.requestOrigin!==origin)throw Error("denied");return identity;}};
 const knowledge={checkpoint:{get:()=>({state:"ready",ref})},readIndexedFile:(slug,p,r)=>{reads++;if(slug!=="ai-agent-fabric"||p!=="ai-agent-fabric/README.md"||r!==ref)throw Error("denied");return {path:p,ref:r,text:"fixture"};}};
 const handler=createHandler({auth,knowledge});
 async function request(headers,path="ai-agent-fabric/README.md"){
  let status,raw;await handler({method:"POST",url:"/source/read",headers:{"content-type":"application/json",...headers},async *[Symbol.asyncIterator](){yield JSON.stringify({path,ref});}},{setHeader(){},writeHead(code){status=code;},end(v){raw=v;}});
  return {status,body:JSON.parse(raw)};
 }
 assert.equal((await request({})).status,401);assert.equal(reads,0);
 assert.equal((await request({cookie,origin})).status,401);assert.equal(reads,0);
 const headers={cookie,origin,"x-ai-brain-csrf":"C".repeat(43)};
 assert.equal((await request(headers,"../private")).status,404);assert.equal((await request(headers)).status,200);
});
test("profile and Help dialogs do not fabricate editable identity or append help into conversation",()=>{
 const fs=require("node:fs"),path=require("node:path"),read=n=>fs.readFileSync(path.join(__dirname,n==="ui-chat.html"?"../ui":n==="ui-chat.js"?"../ui/assets":"../demo",n),"utf8");
 const html=read("ui-chat.html"),js=read("ui-chat.js");
 assert(html.includes('id="profileDialog"'));assert(html.includes('id="profileAnswerMode"'));assert(html.includes("AI answer (not configured)"));
 assert(html.includes('id="helpDialog"'));assert(js.includes('async function showHelp(){const dialog=el("helpDialog");if(dialog){await customElements.whenDefined("sl-dialog");if(!dialog.open)dialog.show();}}'));
 assert(html.includes('id="sourceViewer"'));assert(js.includes('text.textContent=String(result.text||"")'));
});
test("Project Brain uses one new neutral logo and compatible favicon across public pages",async()=>{
 const fs=require("node:fs"),path=require("node:path"),read=n=>fs.readFileSync(path.join(__dirname,n==="ui-chat.html"?"../ui":n==="ui-chat.js"?"../ui/assets":"../demo",n),"utf8");
 for(const name of ["ui-chat.html","ui-admin.html","ui-dashboard.html","ui-researcher.html","ui-researcher-stats.html","ui-login.html","ui-preview.html"]){
  const html=read(name);assert(html.includes("Project Brain"));assert(html.includes("/preview-assets/project-brain.svg"));assert(html.includes("/preview-assets/project-brain-favicon.svg"));assert(!html.includes("/preview-assets/man-brain.png"));assert(!html.includes("/preview-assets/favicon.png"));
 }
 const logo=fs.readFileSync(path.join(__dirname,"../ui/assets/project-brain.svg"),"utf8");
 assert.equal(logo,fs.readFileSync(path.join(__dirname,"../ui/assets/project-brain-favicon.svg"),"utf8"));
 assert.equal((logo.match(/<circle/g)||[]).length,4);
 const png=fs.readFileSync(path.join(__dirname,"../ui/assets/project-brain-favicon.png"));assert.equal(png.readUInt32BE(16),64);assert.equal(png.readUInt32BE(20),64);
 const {createHandler}=require("../demo"),handler=createHandler({token:"a".repeat(64),knowledge:{}});
 async function get(url){let status,raw,headers;await handler({method:"GET",url,headers:{}},{setHeader(){},writeHead(code,h){status=code;headers=h;},end(v){raw=v;}});return {status,raw,headers};}
 const svg=await get("/preview-assets/project-brain.svg");assert.equal(svg.status,200);assert(svg.headers["Content-Type"].startsWith("image/svg+xml"));
 const fallback=await get("/preview-assets/project-brain-favicon.png");assert.equal(fallback.status,200);assert(Buffer.isBuffer(fallback.raw));assert.equal((await get("/preview-assets/man-brain.png")).status,401);
});
test("email OTP UI six accessible cells, full paste and strict digits, disabled GitHub",()=>{
 const {otpDigits,distributeOtp,collectOtp}=require("../demo/ui-login");
 assert.equal(otpDigits("12-34 56"),"123456");assert.equal(otpDigits("abc"),"");
 const values=distributeOtp(["","","","","",""],0,"123456");assert.deepEqual(values,["1","2","3","4","5","6"]);assert.equal(collectOtp(values),"123456");assert.equal(collectOtp(["1","2","","4","5","6"]),null);
 const fs=require("node:fs"),path=require("node:path");const html=fs.readFileSync(path.join(__dirname,"../demo/ui-login.html"),"utf8"),js=fs.readFileSync(path.join(__dirname,"../demo/ui-login.js"),"utf8");
 assert.equal((html.match(/class="otp-cell"/g)||[]).length,6);
 assert(html.includes('autocomplete="one-time-code"'));assert(html.includes('Explore what Project Brain can do with a real open-source project.'));assert(html.includes('loginSignInHeading'));assert(html.includes('loginDemoHeading'));assert(html.includes('linkedin.com/in/alexey-kagansky-047143178/'));
 assert(html.includes('id="methodGithub" type="button" role="tab" aria-selected="false" disabled'));
 assert(js.includes('if(digits.length===6)start=0'));assert(js.includes('collectOtp(values())'));
});
test("original Shoelace components have strict static closure and hoisted source select",async()=>{
 const fs=require("node:fs"),path=require("node:path"),root=path.join(__dirname,"../ui/assets/vendor/shoelace"),allowed=require("../runtime/shoelace-assets.json");
 for(const file of allowed){assert(fs.existsSync(path.join(root,file)));assert(!file.includes(".."));}
 assert(allowed.includes("components/select/select.js"));assert(allowed.includes("components/dialog/dialog.js"));assert(allowed.includes("themes/dark.css"));
 const source=fs.readFileSync(path.join(__dirname,"../demo/ui-researcher.html"),"utf8"),chat=fs.readFileSync(path.join(__dirname,"../ui/ui-chat.html"),"utf8");
 assert(source.includes('<sl-select id="sourceSelect"'));assert(source.includes('hoist disabled'));assert(!source.includes('<select id="sourceSelect"'));
 assert(chat.includes('<sl-dialog id="profileDialog"'));assert(chat.includes('<sl-dialog id="helpDialog"'));assert(chat.includes('<sl-dialog id="sourceViewer"'));
 const {createHandler}=require("../demo"),handler=createHandler({token:"a".repeat(64),knowledge:{}});
 async function get(url){let status;await handler({method:"GET",url,headers:{}},{setHeader(){},writeHead(code){status=code;},end(){}});return status;}
 assert.equal(await get("/preview-assets/shoelace/components/select/select.js"),200);
 assert.equal(await get("/preview-assets/shoelace/../../demo/index.js"),404);
 assert.equal(await get("/preview-assets/shoelace/unknown.js"),404);
});
test("already signed-in guest expiry blocks next search, file viewer and chat history even if central token active",async()=>{
 const {createAuthAdapter}=require("../demo/auth-adapter"),{createHandler}=require("../demo");let time=now,protectedCalls=0;
 const guestEmail="guest@example.invalid";
 const request=async(url,opts)=>{const p=new URL(url).pathname;let data;
  if(p.endsWith("/challenges"))data={challengeId,expiresAt:new Date(now+600000).toISOString()};
  else if(p.endsWith("/verify"))data={accountId:subject,email:guestEmail,token:authToken,expiresAt:now+3600000};
  else data={active:true,accountId:subject,clientId:"ai-brain",audience:"ai-brain",issuer:env.AUTH_ISSUER,expiresAt:now+3600000};
  return new Response(JSON.stringify(data));};
 const auth=createAuthAdapter({env,request,clock:()=>time,lookupInvitation:()=>({active:true,expiresAt:now+60000,dailyLimit:2})});
 const challenge=await auth.start({email:guestEmail,requestOrigin:origin,requestKey:"fixture"});const session=await auth.verify({handle:value(challenge.cookie),code:"123456",requestOrigin:origin});
 const handler=createHandler({auth,knowledge:{search(){protectedCalls++;},readIndexedFile(){protectedCalls++;}},history:{list(){protectedCalls++;}}});
 time=now+60001;
 async function post(url,body){let status;await handler({method:"POST",url,headers:{"content-type":"application/json",cookie:"__Host-ai-brain-session="+value(session.cookie),origin,"x-ai-brain-csrf":session.csrf},async *[Symbol.asyncIterator](){yield JSON.stringify(body);}},{setHeader(){},writeHead(code){status=code;},end(){}});return status;}
 assert.equal(await post("/search",{question:"fixture"}),401);assert.equal(await post("/source/read",{path:"ai-agent-fabric/a",ref:"a".repeat(40)}),401);assert.equal(await post("/auth/chats/list",{}),401);assert.equal(protectedCalls,0);
});test("OTP diagnostics classify failure phase without code, identity, token or response data",async()=>{
 const events=[];let verifyStatus=400;
 const adapter=createAuthAdapter({env,lookupInvitation:()=>null,clock:()=>now,diagnostic:e=>events.push(e),request:async(url,opts)=>{
  const path=new URL(url).pathname;
  if(path.endsWith("/challenges"))return new Response(JSON.stringify({challengeId,expiresAt:new Date(now+600000).toISOString()}));
  if(path.endsWith("/verify"))return verifyStatus===200?new Response(JSON.stringify({accountId:subject,email:env.DEMO_ADMIN_EMAIL,token:authToken,expiresAt:now+3600000})):new Response("arbitrary threat detail",{status:verifyStatus});
  if(path.endsWith("/introspect"))return new Response(JSON.stringify({active:true,accountId:subject,clientId:"ai-brain",audience:"ai-brain",issuer:env.AUTH_ISSUER,expiresAt:now+3600000}));
  throw Error("Unexpected fixture");
 }});
 const c=await adapter.start({email:env.DEMO_ADMIN_EMAIL,requestOrigin:origin,requestKey:"fixture"});
 await assert.rejects(()=>adapter.verify({handle:value(c.cookie),code:"123456",requestOrigin:origin}));
 assert.deepEqual(events[0],{event:"otp-start",phase:"pending"});assert.deepEqual(events[1],{event:"otp-verify",phase:"central-verify",upstreamStatus:400});
 verifyStatus=200;assert.equal((await adapter.verify({handle:value(c.cookie),code:"123456",requestOrigin:origin})).role,"admin");
 assert.deepEqual(events[2],{event:"otp-verify",phase:"authenticated"});
 assert(!JSON.stringify(events).includes("123456"));assert(!JSON.stringify(events).includes(authToken));assert(!JSON.stringify(events).includes(env.DEMO_ADMIN_EMAIL));assert(!JSON.stringify(events).includes("arbitrary threat detail"));
});
test("resend switches remote challenge, refreshes cookie TTL, and verifies only current code",async()=>{
 let time=now,activeId=challengeId;const secondId="abcdefab-1234-1234-1234-123456789abd",events=[];
 const adapter=createAuthAdapter({env,lookupInvitation:()=>null,clock:()=>time,diagnostic:e=>events.push(e),request:async(url,opts)=>{
   const path=new URL(url).pathname,body=JSON.parse(opts.body);
   if(path.endsWith("/challenges"))return new Response(JSON.stringify({challengeId:activeId,expiresAt:new Date(time+600000).toISOString()}));
   if(path.endsWith("/resend")){assert(path.includes(challengeId));activeId=secondId;return new Response(JSON.stringify({challengeId:activeId,expiresAt:new Date(time+600000).toISOString()}));}
   if(path.endsWith("/verify")){assert(path.includes(secondId));if(body.code!=="654321")return new Response("",{status:400});return new Response(JSON.stringify({accountId:subject,email:env.DEMO_ADMIN_EMAIL,token:authToken,expiresAt:time+3600000}));}
   if(path.endsWith("/introspect"))return new Response(JSON.stringify({active:true,accountId:subject,clientId:"ai-brain",audience:"ai-brain",issuer:env.AUTH_ISSUER,expiresAt:time+3600000}));
   throw Error("Unexpected fixture");
 }});
 const c=await adapter.start({email:env.DEMO_ADMIN_EMAIL,requestOrigin:origin,requestKey:"fixture"});
 time+=540000;const resent=await adapter.resend({handle:value(c.cookie),requestOrigin:origin});assert.equal(value(resent.cookie),value(c.cookie));assert(resent.cookie.includes("Max-Age=600"));
 time+=120000;await assert.rejects(()=>adapter.verify({handle:value(c.cookie),code:"123456",requestOrigin:origin}),e=>e.publicCode==="not-verified");
 assert.equal((await adapter.verify({handle:value(resent.cookie),code:"654321",requestOrigin:origin})).role,"admin");
 assert(events.every(e=>Object.keys(e).every(k=>["event","phase","upstreamStatus","transport"].includes(k))));
});


test("AI answer defaults when available; explicit retrieval choice remains and fallback is labeled",()=>{
 const js=require("node:fs").readFileSync(require("node:path").join(__dirname,"../ui/assets/ui-chat.js"),"utf8");
 const match=js.match(/try\{const saved=sessionStorage\.getItem\("ai-brain\.answer-mode"\);answerMode=aiAvailable&&\(localWorkspace\?saved==="ai":saved!=="retrieval"\)\?"ai":"retrieval";\}catch\{answerMode=aiAvailable&&!localWorkspace\?"ai":"retrieval";\}/);
 assert(match);const choose=(aiAvailable,saved,localWorkspace=false)=>{let answerMode="retrieval";const sessionStorage={getItem:()=>saved};eval(match[0]);return answerMode;};
 assert.equal(choose(true,null),"ai");assert.equal(choose(true,"retrieval"),"retrieval");assert.equal(choose(false,"ai"),"retrieval");assert.equal(choose(true,null,true),"retrieval");assert.equal(choose(true,"ai",true),"ai");assert.equal(choose(true,"retrieval",true),"retrieval");assert.equal(choose(false,"ai",true),"retrieval");assert(js.includes("AI provider unavailable. Showing knowledge retrieval instead."));assert(js.includes("AI allowance exhausted. Showing knowledge retrieval instead."));
});
test("current-chat Markdown download preserves raw safe answer and citation paths",()=>{const {chatMarkdown}=require("../ui/assets/ui-chat");const markdown=chatMarkdown({chat:{title:"Fixture"},turns:[{question:"How?",result:{answer:"**Grounded**",citations:[{path:"ai-agent-fabric/README.md"}]}}]});assert.match(markdown,/## Question\n\nHow\?/);assert(markdown.includes("**Grounded**"));assert(markdown.includes("- ai-agent-fabric/README.md"));});

test("static Python Sources panel renders distinct typed labels, coverage and only exact citation-scoped source viewer actions",()=>{
 const {renderSymbolRelations}=require("../ui/assets/ui-chat"),ref="a".repeat(40),a="fixture/src/a.py",b="fixture/src/b.py",citations=[{path:a,ref},{path:b,ref},{path:"fixture/src/stale.py",ref:"b".repeat(40)}];
 const fact={source:a,sourceSymbol:"caller",sourceLine:1,line:2,column:4,target:b,targetSymbol:"target",targetLine:1,kind:"python-static-call",ref};
 const inheritance={...fact,sourceSymbol:"Child",targetSymbol:"Parent",kind:"python-static-inheritance",line:6};
 const makeNode=(tag,cls,text)=>({tag,cls,text,children:[],append(...items){this.children.push(...items);},addEventListener(type,fn){assert.equal(type,"click");this.click=fn;}}),opened=[];
 const result={symbolRelations:[fact,inheritance,{...fact,target:"other/private.py"},{...fact,target:"fixture/src/stale.py"},{...fact,kind:"python-import"},{...fact,sourceSymbol:"<script>bad</script>"}],symbolRelationCoverage:{calls:3,inheritance:1,resolved:2,unresolved:1,dynamic:1}};
 const panel=renderSymbolRelations(result,citations,makeNode,c=>opened.push(c));
 const nodes=n=>[n,...n.children.flatMap(nodes)],all=nodes(panel),text=all.map(n=>n.text||"").join("\n");
 assert.match(text,/Static Python symbol relationships \(2\)/);assert.match(text,/Static call: caller → target/);assert.match(text,/Static inheritance: Child → Parent/);assert.match(text,/2 resolved, 1 unresolved, 1 dynamic/);
 assert(!text.includes("other/private")&&!text.includes("stale.py")&&!text.includes("<script>"));assert(!text.includes("Indexed import relationships"));
 const buttons=all.filter(n=>n.tag==="button");assert.equal(buttons.length,4);buttons[0].click();buttons[1].click();assert.deepEqual(opened,[{path:a,ref,codeLine:2},{path:b,ref,codeLine:1}]);
 const noFacts=renderSymbolRelations({...result,symbolRelations:[]},citations,makeNode,()=>{});assert(nodes(noFacts).some(n=>/No resolved static Python relationship/.test(n.text||"")));
 assert.equal(renderSymbolRelations({graph:[{source:a,target:b,kind:"python-import"}]},citations,makeNode,()=>{}),null);
});
