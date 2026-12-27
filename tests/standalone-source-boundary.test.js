"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const root=path.resolve(__dirname,".."),scripts=require("../package.json").scripts;
const {createHandler}=require("../runtime/http-handler");
const {LOCAL_OWNER_METHOD,LOCAL_OWNER_COOKIE}=require("../shared/local-owner-auth");
test("standalone source and profile-specific hosted branch remain structurally separate",()=>{
 if(scripts["start:demo"]){
  assert(!scripts.start);assert(fs.statSync(path.join(root,"demo/index.js")).isFile());
 }else{
  assert.equal(scripts.start,"node standalone/index.js serve");
  assert(!fs.existsSync(path.join(root,"demo"))||fs.readdirSync(path.join(root,"demo")).length===0);
  const example=fs.readFileSync(path.join(root,".env.example"),"utf8");
  assert(!example.includes("DEMO_"));assert(!example.includes("AUTH_CENTER_"));
 }
});
test("local rendering, shared assets, About and owner route denials do not need hosted source",async()=>{
 let identity=null;
 const auth={method:LOCAL_OWNER_METHOD,cookieName:LOCAL_OWNER_COOKIE+"-8090",status:()=>({passwordSetupRequired:false}),checkRequest(){},resume(){if(!identity)throw Error("No session");return {identity};},authenticate(){if(!identity)throw Error("Denied");return identity;}};
 const handler=createHandler({profile:"local",sourceSlug:"fixture",retrievalAdmission:null,auth,knowledge:{},history:{},localWorkspace:{sourceSlug:"fixture",loginHtml:"local login",setupHtml:"local setup",renderChat:html=>html}});
 async function get(url,method="GET"){let status,body,headers={};await handler({method,url,headers:{}},{setHeader(k,v){headers[k]=v;},writeHead(code,h){status=code;Object.assign(headers,h);},end(value){body=value;}});return {status,body,headers};}
 assert.equal((await get("/")).body,"local login");
 const about=await get("/about");assert.equal(about.status,200);assert.match(about.body,/Version|Package version/);
 for(const [route,file] of [["chat.js","ui-chat.js"],["preview.css","ui-preview.css"],["components.js","ui-components.js"],["shell.css","ui-shell.css"],["auth.css","ui-auth.css"]]){
  const response=await get("/preview-assets/"+route);assert.equal(response.status,200);assert.equal(response.body,fs.readFileSync(path.join(root,"ui/assets",file),"utf8"));
 }
 for(const route of ["/auth/invitations/list","/auth/admin/dashboard","/auth/notifications/list","/auth/demo/observability"])assert.equal((await get(route,"POST")).status,404);
 assert.notEqual((await get("/preview-assets/admin.js")).status,200);
 identity={role:"admin",subject:"fixture"};
 const chat=await get("/");assert.equal(chat.status,200);assert.match(chat.body,/chatLayout/);
});
