"use strict";
const fs=require("node:fs"),path=require("node:path");

// Fixed hosted page selection. The neutral transport performs shared origin,
// headers and authentication handling before invoking this renderer.
function createHostedPageRenderer({auth,adminApi,guestObservability,originalLoginPreview=false}={}){
 return async({req,res,send:writeResponse,publicInfo,authHttp})=>{
  const send=(...args)=>{writeResponse(...args);return true;};
  if(req.method==="GET"&&req.url==="/original-login"){
   if(auth||!originalLoginPreview)return send(404,{error:"Not found"});
   res.setHeader("Content-Security-Policy","default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; form-action 'none'");
   try{return send(200,publicInfo.renderShell(fs.readFileSync(path.join(__dirname,"ui-original-login.html"),"utf8")),"text/html");}catch{return send(503,{error:"Visual preview unavailable"});}
  }
  if(req.method==="GET"&&auth&&["/","/login","/preview","/admin","/dashboard","/researcher","/researcher-stats"].includes(req.url)){
   let identity=null;try{identity=(await authHttp.resumeRequest(req)).identity;}catch(e){if(e?.publicCode==="unavailable")return send(503,"Authentication service temporarily unavailable. Please reload this page to retry.","text/plain");}
   const redirect=location=>{res.writeHead(302,{Location:location,"Cache-Control":"no-store"});res.end();return true;};
   if(req.url==="/preview"&&!identity)return redirect("/login");
   const adminPage=["/admin","/dashboard","/researcher","/researcher-stats"].includes(req.url);
   if(adminPage&&!identity)return redirect("/login");
   if(req.url==="/admin"&&identity.role!=="admin")return send(403,{error:"Administrator required"});if(adminPage&&identity.role==="demo"&&!guestObservability)return send(503,{error:"Demo view unavailable"});
   if(req.url==="/login"&&identity)return redirect("/");
   const pageMap={"/admin":"ui-admin.html","/dashboard":"ui-dashboard.html","/researcher":"ui-researcher.html","/researcher-stats":"ui-researcher-stats.html"};
   if(adminPage&&req.url!=="/admin"&&!adminApi)return send(503,{error:"Administration unavailable"});
   const guestPages={"/dashboard":"ui-demo-dashboard.html","/researcher":"ui-demo-researcher.html","/researcher-stats":"ui-demo-stats.html"};const file=(identity?.role==="demo"?guestPages[req.url]:null)||pageMap[req.url]||(identity?"../ui/ui-chat.html":"ui-login.html");
   res.setHeader("Content-Security-Policy","default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' data:; frame-ancestors 'none'; form-action 'none'");
   try{const html=fs.readFileSync(path.join(__dirname,file),"utf8");return send(200,publicInfo.renderShell(html),"text/html");}
   catch{return send(503,{error:"Interface unavailable"});}
  }
  if(req.method==="GET"&&req.url==="/"){if(auth){res.writeHead(302,{Location:"/preview","Cache-Control":"no-store"});res.end();return true;}return send(200,publicInfo.renderShell(HTML),"text/html");}
  return false;
 };
}
const HTML='<!doctype html><html lang="en"><meta charset="utf-8"><title>Project Brain</title><link rel="icon" href="/preview-assets/project-brain-favicon.svg" type="image/svg+xml"><style>body{font:16px system-ui;max-width:850px;margin:40px auto;padding:0 20px}input{padding:8px;margin:5px;width:70%}pre{white-space:pre-wrap;background:#eee;padding:12px}</style><h1>Project Brain</h1><div class="db-release-version" id="deployedVersion" hidden aria-label="Deployed version"></div><p>Single approved source; retrieval-only unless an administrator explicitly configures AI Chat. Answers include source citations.</p><label>Temporary access token <input id="token" type="password" autocomplete="off"></label><br><label>Search question <input id="question" maxlength="1000"></label><button id="go">Search</button><pre id="out"></pre><script>document.getElementById("go").onclick=async()=>{const out=document.getElementById("out");out.textContent="SearchingÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬Ãƒâ€šÃ‚Â¦";try{const response=await fetch("/search",{method:"POST",headers:{"Content-Type":"application/json","Authorization":"Bearer "+document.getElementById("token").value},body:JSON.stringify({question:document.getElementById("question").value})});out.textContent=JSON.stringify(await response.json(),null,2);}catch{out.textContent="Unavailable";}};</script></html>';
module.exports={createHostedPageRenderer};
