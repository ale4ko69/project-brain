"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const {navigationEntries,renderNavigation,MARKER}=require("../runtime/navigation"),{createPublicInfo}=require("../runtime/public-info");
const root=path.resolve(__dirname,"..");
function menu(html){return html.match(/<ul class="app-header-menu" id="adminMenu"[^>]*>(.*?)<\/ul>/s)?.[1]??"";}
function links(html){return [...menu(html).matchAll(/<a id="[^"]+" href="([^"]+)"[^>]*>/g)].map(x=>x[1]);}
const local=["/","/dashboard","/sources","/settings","/researcher","/teams","/users","/integrations","/#instructions","/#help","/about"];
test("global shared component lists only real role routes, retains canonical order and active page",()=>{
 assert.deepEqual(navigationEntries({kind:"local-owner"}).map(x=>x.href),local);
 assert.deepEqual(navigationEntries({kind:"local-otp"}).map(x=>x.href),["/","/#instructions","/#help","/about"]);
 assert.deepEqual(navigationEntries({kind:"member"}),[]);
 assert.deepEqual(navigationEntries({kind:"hosted-admin",observability:true}).map(x=>x.href),["/","/dashboard","/researcher","/researcher-stats","/admin","/#instructions","/#help","/about"]);
 assert.deepEqual(navigationEntries({kind:"hosted-guest",observability:true}).map(x=>x.href),["/","/dashboard","/researcher","/researcher-stats","/#instructions","/#help","/about"]);
 assert.deepEqual(navigationEntries({kind:"hosted-guest"}).map(x=>x.href),["/","/#instructions","/#help","/about"]);
 for(const route of local.slice(0,8)){
  const html=renderNavigation({kind:"local-owner",route});assert.deepEqual(links(html),local);assert.equal((menu(html).match(/aria-current="page"/g)||[]).length,1);assert(menu(html).includes('href="'+route+'" aria-current="page"'));assert.equal(html.includes('id="chatActionsMenu"'),route==="/");
  assert(!menu(html).includes("Download current chat"));assert(!menu(html).includes("Import chat"));
 }
 assert(!renderNavigation({kind:"member",route:"/member"}));
});
test("every application template uses one shared marker and authorized role rendering, not duplicate menus",()=>{
 const apps=[['/','ui/ui-chat.html'],...["dashboard","settings","sources","researcher","teams","users","integrations"].map(x=>['/'+x,'standalone/ui-'+x+'.html'])],info=createPublicInfo("production");
 for(const [route,file] of apps){const template=fs.readFileSync(path.join(root,file),"utf8");assert.equal(template.split(MARKER).length,2,file);assert(!template.includes('id="adminMenu"'),file);const rendered=info.renderShell(template,{kind:"local-owner",route});assert.deepEqual(links(rendered),local,file);assert.equal((rendered.match(/id="adminMenu"/g)||[]).length,1,file);assert(rendered.includes('/preview-assets/navigation.js'),file);assert(!info.renderShell(template).includes('id="adminMenu"'),file);}
 for(const name of ["ui-login.html","ui-password-setup.html","ui-member.html"]){const rendered=info.renderShell(fs.readFileSync(path.join(root,"standalone",name),"utf8"));assert(!rendered.includes('id="adminMenu"'));assert(!rendered.includes('/preview-assets/navigation.js'));}
});
if(fs.existsSync(path.join(root,"demo/index.js")))test("hosted server enforces guest/admin visibility and identical top menu on every actual page",async()=>{
 const {createHandler}=require("../demo/index");
 const base={verified:true,email:"fixture@example.invalid",clientId:"ai-brain",subject:"11111111-1111-4111-8111-111111111111",dailyLimit:3};let identity={...base,role:"admin"};
 const auth={resume:async()=>({identity,csrf:"C".repeat(43)}),authenticate:async()=>identity};
 const handler=createHandler({auth,knowledge:{},adminApi:{},guestObservability:{},sourcePolicy:{proof:()=>1}});
 async function get(url){let status,raw;await handler({method:"GET",url,headers:{}},{setHeader(){},writeHead(code){status=code;},end(v){raw=v;}});return {status,raw};}
 for(const role of ["admin","demo"]){identity={...base,role};const expected=navigationEntries({kind:role==="admin"?"hosted-admin":"hosted-guest",observability:true}).map(x=>x.href);
  for(const url of ["/","/dashboard","/researcher","/researcher-stats",...(role==="admin"?["/admin"]:[])]){const page=await get(url);assert.equal(page.status,200,url);assert.deepEqual(links(page.raw),expected,url);assert.equal((menu(page.raw).match(/aria-current="page"/g)||[]).length,1,url);assert.equal(page.raw.includes('id="chatActionsMenu"'),url==="/");if(role==="demo")assert(!page.raw.includes('id="adminNav"'));}
  if(role==="demo")assert.equal((await get("/admin")).status,403);
 }
 assert.equal((await get("/preview-assets/navigation.js")).status,200);
});
