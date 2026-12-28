"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),os=require("node:os"),net=require("node:net"),{once}=require("node:events");
const {installLocalWorkspace}=require("../standalone/install"),{startLocalWorkspace}=require("../standalone");
test("phone styles are served on every standalone settings/menu route without widening page ACL",{skip:process.platform!=="linux"},async t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),"pb-mobile-routes-")),source=path.join(base,"source"),runtime=path.join(base,"runtime");let ws;
 t.after(async()=>{try{await ws?.close();}finally{fs.rmSync(base,{recursive:true,force:true});}});
 fs.mkdirSync(source);fs.writeFileSync(path.join(source,"README.md"),"Synthetic local source");
 const server=net.createServer();server.listen(0,"127.0.0.1");await once(server,"listening");const port=server.address().port;await new Promise(r=>server.close(r));
 const answers=[source,"sample",runtime,String(port),"y","y"],installed=await installLocalWorkspace({sourceKind:"local-folder",ask:async()=>answers.shift(),write:()=>{},verifyAssets:()=>true}),origin=installed.config.origin;
 ws=await startLocalWorkspace(installed.config,{requireInstallerConfig:true,schedulerEnabled:false,workloadRequest:async()=>assert.fail("No AI request")});
 let cookie="",csrf="";
 const get=route=>fetch(origin+route,{headers:{Cookie:cookie,Connection:"close"},redirect:"manual"}),post=(route,body)=>fetch(origin+route,{method:"POST",headers:{Origin:origin,Cookie:cookie,"X-AI-Brain-CSRF":csrf,"Content-Type":"application/json",Connection:"close"},body:JSON.stringify(body)});
 async function signIn(route,body){const res=await post(route,body);assert.equal(res.status,200);cookie=res.headers.get("set-cookie").split(";")[0];csrf=(await res.json()).csrf;}
 const routes=["/dashboard","/settings","/sources","/researcher","/integrations","/teams","/users"];
 for(const route of routes)assert.notEqual((await get(route)).status,200,route+" guest");
 await signIn("/auth/local/login",{accessKey:installed.accessKey});const password="synthetic owner route password";assert.equal((await post("/auth/local/password/setup",{password})).status,200);await signIn("/auth/local/password/login",{password});
 for(const route of [...routes,"/member"]){const res=await get(route);assert.equal(res.status,200,route);const html=await res.text();assert.match(html,/name="viewport"/,route);assert.match(html,/\/local-assets\/settings\.css/,route);assert.match(html,/local-settings-content/,route);if(route!=="/member"){assert.match(html,/id="aboutDialog"/,route);assert.match(html,/outstanding notice gaps/,route);}if(route==="/integrations")assert.match(html,/\/local-assets\/integrations\.css/);}
 const sheet=await get("/local-assets/settings.css");assert.equal(sheet.status,200);assert.match(sheet.headers.get("content-type"),/text\/css/);const css=await sheet.text();assert.match(css,/@media \(max-width:760px\)/);assert.match(css,/\.local-settings-content sl-button::part\(base\)/);assert.match(css,/\.local-settings-layout\.mobile-drawer-open \.db-sidebar\{transform:translateX\(0\)/);const components=await(await get("/preview-assets/components.js")).text();assert.match(components,/local-settings-layout/);assert.match(components,/sidebar\.inert=mobile&&!open/);assert.match(components,/e\.key==="Escape"/);
 assert.match(await(await get("/local-assets/integrations.css")).text(),/\.integration-grant\{display:grid/);
 cookie="";csrf="";assert.equal((await get("/member")).status,200);
});
