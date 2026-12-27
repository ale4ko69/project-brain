"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),path=require("node:path"),{spawnSync}=require("node:child_process");
const root=path.resolve(__dirname,"..");
test("standalone imports the neutral handler without loading hosted startup and policy adapters",()=>{
 const child=spawnSync(process.execPath,["-e",`require("./standalone");console.log(JSON.stringify(Object.keys(require.cache).filter(p=>p.startsWith(process.cwd()+require("node:path").sep)).map(p=>require("node:path").relative(process.cwd(),p).split(require("node:path").sep).join("/"))));`],{cwd:root,encoding:"utf8",timeout:15000});
 assert.equal(child.status,0,child.stderr);
 const loaded=JSON.parse(child.stdout);
 assert(loaded.includes("runtime/http-handler.js"));
 assert(loaded.includes("runtime/auth-http.js"));
 assert(loaded.includes("runtime/shoelace-assets.json"));
 assert.deepEqual(loaded.filter(name=>name.startsWith("demo/")),[],"Standalone startup must not load hosted source modules");
 const fs=require("node:fs");
 for(const name of ["auth-http.js","shoelace-assets.json"]){
  assert(fs.statSync(path.join(root,"runtime",name)).isFile());
  assert(!fs.existsSync(path.join(root,"demo",name)));
 }
 for(const hosted of ["demo/index.js","demo/retrieval-admission.js","demo/config-env.js","demo/auth-adapter.js","demo/invitations.js","demo/source-policy.js","demo/scanner.js","demo/guest-observability.js","demo/admin-observability.js","demo/notifications.js","demo/provider-settings.js","demo/chat.js","demo/researcher.js","demo/researcher-enrichment.js"]){
  assert(!loaded.includes(hosted),"Unexpected hosted dependency: "+hosted);
 }
});
test("neutral handler requires an explicit safe source and profile-specific admission",()=>{
 const {createHandler}=require("../runtime/http-handler"),auth={method:"email-otp"};
 assert.throws(()=>createHandler({auth,knowledge:{}}),/profile and approved source/);
 assert.throws(()=>createHandler({profile:"hosted",sourceSlug:"../outside",retrievalAdmission:{},auth,knowledge:{}}),/profile and approved source/);
 assert.throws(()=>createHandler({profile:"hosted",sourceSlug:"example",retrievalAdmission:null,auth,knowledge:{}}),/profile-specific admission/);
 assert.throws(()=>createHandler({profile:"local",sourceSlug:"example",retrievalAdmission:{admit:()=>true,retryAfterSeconds:()=>1},auth,knowledge:{}}),/profile-specific admission/);
 const fs=require("node:fs");
 assert(!fs.readFileSync(path.join(root,"runtime/http-handler.js"),"utf8").includes("ai-agent-fabric"));
});
test("hosted wrapper owns fixed approved source and admission even with override options",async()=>{
 const {createHandler}=require("../demo"),seen=[];
 const handler=createHandler({profile:"local",sourceSlug:"arbitrary",retrievalAdmission:null,auth:{authenticate:async()=>({verified:true,role:"admin",subject:"fixture"})},knowledge:{search:async(slug)=>{seen.push(slug);return {status:"retrieval-only",citations:[]};}}});
 const ask=async()=>{
  let status;
  await handler({method:"POST",url:"/search",headers:{"content-type":"application/json"},async *[Symbol.asyncIterator](){yield JSON.stringify({question:"Question",mode:"retrieval"});}},{setHeader(){},writeHead(code){status=code;},end(){}});
  return status;
 };
 for(let i=0;i<10;i++)assert.equal(await ask(),200);
 assert.equal(await ask(),429);
 assert.deepEqual(seen,Array(10).fill("ai-agent-fabric"));
});
test("hosted admission keeps separate subject/project caps and reset/retry behavior",()=>{
 const {createHostedRetrievalAdmission}=require("../demo/retrieval-admission");let now=100000;
 const admission=createHostedRetrievalAdmission({clock:()=>now});
 for(const subject of ["one","two"])for(let i=0;i<10;i++)assert(admission.admit(subject));
 assert(!admission.admit("one"));assert(!admission.admit("three"));assert.equal(admission.retryAfterSeconds(),60);
 now+=59001;assert.equal(admission.retryAfterSeconds(),1);assert(!admission.admit("three"));
 now+=999;assert(admission.admit("three"));now-=1;assert(admission.admit("one"));
});

test("both profiles serve unchanged shared shell, auth and component assets only at fixed routes",async()=>{
 const fs=require("node:fs"),{createHandler}=require("../runtime/http-handler");
 const {LOCAL_OWNER_METHOD,LOCAL_OWNER_COOKIE}=require("../shared/local-owner-auth");
 const auth={method:LOCAL_OWNER_METHOD,cookieName:LOCAL_OWNER_COOKIE+"-8090",status:()=>({passwordSetupRequired:false}),checkRequest(){}};
 const hosted=require("../demo").createHandler({auth:{method:"email-otp"},knowledge:{}});
 const local=createHandler({profile:"local",sourceSlug:"fixture",retrievalAdmission:null,auth,knowledge:{},history:{},localWorkspace:{sourceSlug:"fixture",loginHtml:"fixture",setupHtml:"fixture",renderChat:html=>html}});
 const assets=[["shell.css","ui-shell.css","text/css"],["auth.css","ui-auth.css","text/css"],["components.js","ui-components.js","application/javascript"],["chat.js","ui-chat.js","application/javascript"],["preview.css","ui-preview.css","text/css"]];
 for(const handler of [hosted,local]){
  const get=async url=>{let status,headers,body;await handler({method:"GET",url,headers:{}},{setHeader(){},writeHead(code,values){status=code;headers=values;},end(value){body=value;}});return {status,headers,body};};
  for(const [route,file,type] of assets){
   const response=await get("/preview-assets/"+route);
   assert.equal(response.status,200);
   assert.equal(response.headers["Content-Type"],type+"; charset=utf-8");
   assert.equal(response.body,fs.readFileSync(path.join(root,"ui/assets",file),"utf8"));
   assert(!fs.existsSync(path.join(root,"demo",file)));
  }
  assert.notEqual((await get("/preview-assets/../ui/assets/ui-shell.css")).status,200);
  assert.notEqual((await get("/preview-assets/ui-shell.css")).status,200);
 }
});
test("hosted-only static routes are fixed, preserve authentication precedence, and cannot be injected locally",async()=>{
 const fs=require("node:fs"),{createHandler}=require("../runtime/http-handler"),{resolveHostedAsset}=require("../demo/browser-assets");
 const {LOCAL_OWNER_METHOD,LOCAL_OWNER_COOKIE}=require("../shared/local-owner-auth");
 const auth={method:LOCAL_OWNER_METHOD,cookieName:LOCAL_OWNER_COOKIE+"-8090",status:()=>({passwordSetupRequired:false}),checkRequest(){}};
 const localOptions={profile:"local",sourceSlug:"fixture",retrievalAdmission:null,auth,knowledge:{},history:{},localWorkspace:{sourceSlug:"fixture",loginHtml:"fixture",setupHtml:"fixture",renderChat:html=>html}};
 assert.throws(()=>createHandler({...localOptions,hostedAssetResolver:resolveHostedAsset}),/profile-specific asset resolver/);
 const local=createHandler(localOptions);
 const tokenHosted=require("../demo").createHandler({token:"a".repeat(64),knowledge:{},hostedAssetResolver:()=>{throw Error("Cannot override hosted resolver");}});
 const authHosted=require("../demo").createHandler({auth:{method:"email-otp",resume:()=>{throw Error("No session");}},knowledge:{}});
 const get=async(handler,url)=>{
  let status,body;const headers={};
  await handler({method:"GET",url,headers:{}},{setHeader(k,v){headers[k]=v;},writeHead(code,values){status=code;Object.assign(headers,values);},end(value){body=value;}});
  return {status,headers,body};
 };
 for(const [route,file] of [["preview.js","ui-preview.js"],["login.js","ui-login.js"],["admin.js","ui-admin.js"],["admin-observability.js","ui-admin-observability.js"],["demo-observability.js","ui-demo-observability.js"]]){
  const url="/preview-assets/"+route;
  const expected=fs.readFileSync(path.join(root,"demo",file),"utf8");
  for(const hosted of [tokenHosted,authHosted]){
   const response=await get(hosted,url);
   assert.equal(response.status,200);assert.equal(response.body,expected);
   assert.equal(response.headers["Content-Type"],"application/javascript; charset=utf-8");
   assert.match(response.headers["Content-Security-Policy"],/script-src 'self'/);
  }
  const denied=await get(local,url);assert.notEqual(denied.status,200);assert.notEqual(denied.body,expected);
 }
 const preview=await get(tokenHosted,"/preview");assert.equal(preview.status,200);assert.match(preview.headers["Content-Type"],/^text\/html/);
 const redirect=await get(authHosted,"/preview");assert.equal(redirect.status,302);assert.equal(redirect.headers.Location,"/login");
 for(const handler of [local,tokenHosted,authHosted])assert.equal((await get(handler,"/preview-assets/preview.css")).status,200);
 for(const url of ["/preview-assets/../demo/ui-admin.js","/preview-assets/admin.js?other","/preview-assets/%2e%2e/admin.js"])assert.equal(resolveHostedAsset(url),null);
 assert.equal(resolveHostedAsset("/preview-assets/preview.css"),null);
});
test("hosted page renderer preserves page access and temporary auth errors while local pages stay independent",async()=>{
 const {createHandler}=require("../runtime/http-handler"),{createHostedPageRenderer}=require("../demo/browser-pages");
 const {LOCAL_OWNER_METHOD,LOCAL_OWNER_COOKIE}=require("../shared/local-owner-auth");
 const get=async(handler,url)=>{
  let status,body;const headers={};
  await handler({method:"GET",url,headers:{}},{setHeader(k,v){headers[k]=v;},writeHead(code,values){status=code;Object.assign(headers,values);},end(value){body=value;}});
  return {status,headers,body};
 };
 let identity=null,unavailable=false,setupRequired=false;
 const resume=()=>{if(unavailable)throw Object.assign(Error("temporary"),{publicCode:"unavailable"});if(!identity)throw Error("No session");return {identity};};
 const auth={method:LOCAL_OWNER_METHOD,cookieName:LOCAL_OWNER_COOKIE+"-8090",status:()=>({passwordSetupRequired:setupRequired}),checkRequest(){},resume};
 const localOptions={profile:"local",sourceSlug:"fixture",retrievalAdmission:null,auth,knowledge:{},history:{},localWorkspace:{sourceSlug:"fixture",loginHtml:"local login",setupHtml:"local setup",renderChat:()=>"local chat"}};
 assert.throws(()=>createHandler({...localOptions,hostedPageRenderer:createHostedPageRenderer()}),/profile-specific page renderer/);
 const local=createHandler(localOptions),hosted=require("../demo").createHandler({auth:{method:"email-otp",resume},adminApi:{},guestObservability:{},knowledge:{},hostedPageRenderer:()=>{throw Error("Cannot override hosted renderer");}});
 assert.equal((await get(local,"/")).body,"local login");
 assert.equal((await get(local,"/preview")).headers.Location,"/login");
 assert.equal((await get(hosted,"/admin")).headers.Location,"/login");
 unavailable=true;
 for(const handler of [local,hosted]){const failure=await get(handler,"/");assert.equal(failure.status,503);assert.match(failure.body,/temporarily unavailable/);assert.equal(failure.headers["Content-Type"],"text/plain; charset=utf-8");}
 unavailable=false;identity={role:"demo"};
 assert.equal((await get(hosted,"/admin")).status,403);
 assert.equal((await get(hosted,"/dashboard")).status,200);
 assert.equal((await get(local,"/admin")).status,404);
 assert.equal((await get(local,"/")).body,"local chat");
 setupRequired=true;assert.equal((await get(local,"/")).body,"local setup");
 assert.equal((await get(local,"/login")).headers.Location,"/");
 const tokenHosted=require("../demo").createHandler({token:"a".repeat(64),knowledge:{},originalLoginPreview:true});
 assert.match((await get(tokenHosted,"/")).body,/Project Brain/);
 assert.equal((await get(tokenHosted,"/original-login")).status,200);
 assert.equal((await get(hosted,"/original-login")).status,404);
 assert.equal((await get(local,"/original-login")).status,404);
});
test("hosted admission extension preserves uniform access requests, role revalidation and local route denial",async()=>{
 const {createAuthHttp}=require("../runtime/auth-http"),{createHostedAdmissionRoutes}=require("../demo/admission-http");
 const {LOCAL_OWNER_METHOD,LOCAL_OWNER_COOKIE}=require("../shared/local-owner-auth");
 const owner={role:"admin",subject:"fixture"},guest={role:"demo",subject:"fixture-guest"};
 let identity=owner,revoked=false,calls=0,delivery=0;
 const adapter={authenticate:async()=>identity};
 const notifications={configured:true,requestAccess(){calls++;throw Error("Private failure");},list:()=>({events:[]}),retry(){delivery++;}};
 const invitations={limits:{},list:()=>[],create(){calls++;return {created:false};}};
 const sourcePolicy={proof:(_identity,slug)=>{assert.equal(slug,"fixture-source");return revoked?2:1;}};
 const guestObservability={view:async()=>{revoked=true;return {safe:"fixture"};}};
 const extension=createHostedAdmissionRoutes({invitations,notifications,sourcePolicy,guestObservability,sourceSlug:"fixture-source"});
 assert.equal(extension.matches("/auth/invitations/unknown"),false);
 const transport=createAuthHttp({adapter,hostedAdmissionRoutes:extension});
 const localAdapter={method:LOCAL_OWNER_METHOD,cookieName:LOCAL_OWNER_COOKIE+"-8090",checkRequest(){}};
 assert.throws(()=>createAuthHttp({adapter:localAdapter,hostedAdmissionRoutes:extension}),/hosted auth route adapter/);
 const local=createAuthHttp({adapter:localAdapter});
 const call=async(target,url,body="{}",method="POST",headers={})=>{
  let status,result;
  const handled=await target.handle({method,url,headers:{"content-type":"application/json",...headers},async *[Symbol.asyncIterator](){yield body;}},{writeHead(code){status=code;},end(value){result=JSON.parse(value);}});
  return {handled,status,result};
 };
 for(const body of ["{}", "not-json"]){const outcome=await call(transport,"/auth/access-request",body);assert.equal(outcome.status,202);assert.deepEqual(outcome.result,{status:"received"});}
 assert.equal(calls,1);
 assert.equal((await call(transport,"/auth/access-request","{}","GET")).status,405);
 assert.equal((await call(transport,"/auth/access-request","{}","POST",{cookie:"__Host-ai-brain-session=bad"})).status,202);
 identity=guest;
 for(const url of ["/auth/invitations/list","/auth/invitations/create","/auth/notifications/list","/auth/notifications/retry"])assert.equal((await call(transport,url)).status,403);
 assert.equal((await call(transport,"/auth/demo/observability")).status,403);
 identity=owner;
 assert.equal((await call(transport,"/auth/invitations/list")).status,200);
 assert.equal((await call(transport,"/auth/notifications/list")).status,200);
 for(const route of ["/auth/access-request","/auth/invitations/list","/auth/notifications/list","/auth/demo/observability"])assert.equal((await call(local,route)).status,404);
 assert.equal(calls,1);assert.equal(delivery,0);
});
test("fixed hosted administrator adapter rejects non-admin, changed identity, and local access",async()=>{
 const {createAuthHttp}=require("../runtime/auth-http"),{createHostedAdminRoutes}=require("../demo/admin-http");
 const {LOCAL_OWNER_METHOD,LOCAL_OWNER_COOKIE}=require("../shared/local-owner-auth");
 const owner={role:"admin",subject:"owner"},other={role:"admin",subject:"other"},guest={role:"demo",subject:"guest"};
 let responses=[owner],calls=0;
 const adapter={authenticate:async()=>responses.length>1?responses.shift():responses[0]};
 const adminApi={dashboard:async()=>({private:"fixture"}),registerSource:()=>{calls++;return {created:true};}};
 const extension=createHostedAdminRoutes({adminApi});
 const routes=["dashboard","sources/list","sources/register","sources/rename","sources/remove","sources/policy","teams/list","teams/save","teams/membership","scanner/start","scanner/status","models/list","models/select"];
 for(const route of routes)assert.equal(extension.matches("/auth/admin/"+route),true);
 for(const url of ["/auth/admin/unknown","/auth/admin/dashboard?other","/auth/admin/../dashboard"])assert.equal(extension.matches(url),false);
 const transport=createAuthHttp({adapter,hostedAdmissionRoutes:extension});
 const local=createAuthHttp({adapter:{method:LOCAL_OWNER_METHOD,cookieName:LOCAL_OWNER_COOKIE+"-8090",checkRequest(){}}});
 const call=async(target,url,method="POST")=>{let status,body;await target.handle({method,url,headers:{"content-type":"application/json"},async *[Symbol.asyncIterator](){yield "{}";}},{writeHead(code){status=code;},end(value){body=JSON.parse(value);}});return {status,body};};
 responses=[guest];assert.equal((await call(transport,"/auth/admin/sources/register")).status,403);assert.equal(calls,0);
 responses=[owner,other];assert.equal((await call(transport,"/auth/admin/sources/register")).status,401);assert.equal(calls,0);
 responses=[owner,guest];const withheld=await call(transport,"/auth/admin/dashboard");assert.equal(withheld.status,401);assert(!JSON.stringify(withheld.body).includes("private"));
 responses=[owner];assert.equal((await call(transport,"/auth/admin/dashboard")).status,200);assert.equal((await call(transport,"/auth/admin/dashboard","GET")).status,405);
 for(const route of routes)assert.equal((await call(local,"/auth/admin/"+route)).status,404);
 const hosted=require("../demo").createHandler({auth:adapter,knowledge:{},adminApi,hostedAdmissionRoutes:null});
 let status;await hosted({method:"POST",url:"/auth/admin/dashboard",headers:{}},{setHeader(){},writeHead(code){status=code;},end(){}});assert.equal(status,200);
});

test("hosted authenticated chat displays one fixed approved source and authorized ready revision only",async()=>{
 const {createHandler}=require("../demo");
 let role="demo",granted=true,state="ready",revision="a".repeat(40),checks=0;
 const auth={method:"email-otp",resume:async({sessionId})=>{if(sessionId!=="S".repeat(43))throw Error("denied");return {identity:{verified:true,role,subject:"fixture",email:"fixture@example.invalid"}};},authenticate:async()=>({verified:true,role,subject:"fixture"})};
 const knowledge={checkpoint:{get(slug){assert.equal(slug,"ai-agent-fabric");checks++;return {state,ref:revision,privatePath:"/private/fixture"};}}};
 const sourcePolicy={proof(identity,slug){assert.equal(identity.role,role);assert.equal(slug,"ai-agent-fabric");return granted?1:null;}};
 const handler=createHandler({auth,knowledge,sourcePolicy,sourceSlug:"forged-override"});
 const call=async(url,{session=true,method="GET"}={})=>{
  let status,body;const headers={};
  await handler({method,url,headers:session?{cookie:"__Host-ai-brain-session="+"S".repeat(43)}:{},async *[Symbol.asyncIterator](){yield "{}";}},{setHeader(k,v){headers[k]=v;},writeHead(code,values){status=code;Object.assign(headers,values);},end(value){body=value;}});
  return {status,body,headers};
 };
 const assertFixed=html=>{
  assert.match(html,/<sl-select id="hostedSourcePicker"[^>]* disabled><sl-option value="fabric">AI Agent Fabric<\/sl-option><\/sl-select>/);
  assert(!html.includes('id="localSourcePicker"'));
  assert(!html.includes("forged-override"));
  assert(!html.includes("/private/fixture"));
 };
 const login=await call("/",{session:false});assert(!login.body.includes('id="hostedSourcePicker"'));assert.equal(checks,0);
 for(const r of ["demo","admin"]){role=r;const chat=await call("/");assert.equal(chat.status,200);assertFixed(chat.body);assert(chat.body.includes("Pinned revision: "+revision));}
 revision="b".repeat(64);const refreshed=await call("/preview");assertFixed(refreshed.body);assert(refreshed.body.includes("Pinned revision: "+revision));
 granted=false;const denied=await call("/");assertFixed(denied.body);assert(denied.body.includes("Pinned revision unavailable"));assert(!denied.body.includes(revision));assert.equal(checks,3);
 granted=true;state="building";assert((await call("/")).body.includes("Pinned revision unavailable"));
 state="ready";revision='<script>alert(1)</script>';const invalid=await call("/");assert(invalid.body.includes("Pinned revision unavailable"));assert(!invalid.body.includes(revision));
 for(const url of ["/local/sources/chats/available","/local/sources/chat","/local/sources/page"])assert.notEqual((await call(url,{method:"POST"})).status,200);
});

test("history import and replay authorization bind the explicit server-approved source, never a fallback",async()=>{
 const {createAuthHttp}=require("../runtime/auth-http");
 const identity={subject:"owner",role:"admin"},adapter={authenticate:async()=>identity};
 const proofCalls=[];let allow=true,denySecond=false,reads=0,imports=0;
 const sourcePolicy={proof(_identity,slug){assert.equal(slug,"approved-fixture");proofCalls.push(slug);return allow&&!(denySecond&&proofCalls.length===2)?1:null;}};
 const history={read(){reads++;return {chat:{id:"fixture"}};},importTranscript(){imports++;return {id:"fixture"};}};
 for(const sourceSlug of [undefined,"../outside","two/slugs"])assert.throws(()=>createAuthHttp({adapter,sourcePolicy,sourceSlug}),/approved source scope/);
 const transport=createAuthHttp({adapter,sourcePolicy,sourceSlug:"approved-fixture",history});
 const post=async(url,body)=>{let status;await transport.handle({method:"POST",url,headers:{"content-type":"application/json"},async *[Symbol.asyncIterator](){yield JSON.stringify(body);}},{writeHead(code){status=code;},end(){}});return status;};
 assert.equal(await post("/auth/chats/get",{id:"fixture"}),200);assert.equal(reads,1);
 assert.equal(await post("/auth/chats/import",{format:"markdown",text:"fixture"}),200);assert.equal(imports,1);
 allow=false;assert.equal(await post("/auth/chats/get",{id:"fixture"}),403);assert.equal(await post("/auth/chats/import",{format:"markdown",text:"fixture"}),403);assert.equal(reads,1);assert.equal(imports,1);
 allow=true;denySecond=true;proofCalls.length=0;assert.equal(await post("/auth/chats/import",{format:"markdown",text:"fixture"}),401);assert.equal(imports,1);
});
