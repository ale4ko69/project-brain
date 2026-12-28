"use strict";
const fs=require("node:fs"),path=require("node:path"),{createAuthHttp}=require("../runtime/auth-http"),{createPublicInfo}=require("../runtime/public-info"),{createIntegrationArtifact}=require("./integration-artifact");
const html=fs.readFileSync(path.join(__dirname,"ui-integrations.html"),"utf8"),script=fs.readFileSync(path.join(__dirname,"ui-integrations.js"),"utf8"),css=fs.readFileSync(path.join(__dirname,"ui-integrations.css"),"utf8");
const PATHS=new Set(["/integrations","/local/integrations/get","/local-assets/integrations.js","/local-assets/integrations.css"]),DOWNLOAD="/local/integrations/download/";
const publicInfo=createPublicInfo("production");
function createIntegrations({auth,runtimeDir,origin}={}){
 const security=createAuthHttp({adapter:auth}),artifact=createIntegrationArtifact(runtimeDir);
 const durable=identity=>auth.status().passwordSetupRequired===false&&identity?.verified===true&&identity.role==="admin"&&identity.clientId==="ai-brain"&&identity.identityProvider==="local-owner"&&identity.subject===auth.getAdminSubject();
 async function handle(req,res){
  if(!PATHS.has(req.url)&&!req.url.startsWith(DOWNLOAD))return false;
  res.setHeader("Cache-Control","no-store");res.setHeader("X-Content-Type-Options","nosniff");res.setHeader("Referrer-Policy","no-referrer");res.setHeader("Content-Security-Policy","default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  function send(status,body,type="application/json; charset=utf-8"){res.writeHead(status,{"Content-Type":type});res.end(type.startsWith("application/json")?JSON.stringify(body):body);return true;}
  try{auth.checkRequest(req);}catch{return send(403,{error:"Local access required"});}
  if(req.method==="GET"&&req.url==="/local-assets/integrations.js")return send(200,script,"application/javascript; charset=utf-8");
  if(req.method==="GET"&&req.url==="/local-assets/integrations.css")return send(200,css,"text/css; charset=utf-8");
  if(req.method==="GET"&&req.url==="/integrations"){
   try{const resumed=await security.resumeRequest(req);if(durable(resumed.identity))return send(200,publicInfo.renderShell(html,{kind:"local-owner",route:req.url}),"text/html; charset=utf-8");}catch{}
   res.writeHead(302,{Location:"/"});res.end();return true;
  }
  if(req.method==="GET"&&req.url.startsWith(DOWNLOAD)){
   try{
    const before=await security.resumeRequest(req);if(!durable(before.identity))return send(403,{error:"Owner access required"});
    const name=req.url.slice(DOWNLOAD.length);if(!/^(?:project-brain-chrome-extension-\d+\.\d+\.\d+\.zip(?:\.sha256)?|artifact-manifest\.json)$/.test(name))return send(404,{error:"Artifact unavailable"});
    const file=await artifact.download(name);if(!file)return send(404,{error:"Verified artifact unavailable"});
    const fresh=await security.resumeRequest(req);if(!durable(fresh.identity)||fresh.identity.subject!==before.identity.subject)return send(403,{error:"Owner access required"});
    res.writeHead(200,{"Content-Type":file.type,"Content-Disposition":`attachment; filename="${name}"`,"Content-Length":file.bytes.length});res.end(file.bytes);return true;
   }catch{return send(403,{error:"Owner access required"});}
  }
  if(req.method!=="POST"||req.url!=="/local/integrations/get")return send(405,{error:"Method not allowed"});
  try{
   const before=await security.authenticateRequest(req);if(!durable(before))return send(403,{error:"Owner access required"});
   if(req.headers["content-type"]!=="application/json"||req.headers["content-encoding"]!==undefined)return send(400,{error:"Invalid request"});
   let data="";for await(const chunk of req){data+=chunk;if(Buffer.byteLength(data)>256)throw Error("Invalid request");}const parsed=JSON.parse(data);if(!parsed||typeof parsed!=="object"||Array.isArray(parsed)||Object.keys(parsed).length)return send(400,{error:"Invalid request"});
   const status=await artifact.status();const fresh=await security.authenticateRequest(req);if(!durable(fresh)||fresh.subject!==before.subject)return send(403,{error:"Owner access required"});
   return send(200,{endpoint:origin+"/api/knowledge/v1",group:{endpoint:origin+"/api/knowledge/v1/group",configurationExample:{mcpServers:{"project-brain-group":{command:"node",args:[path.resolve(__dirname,"../mcp/group-stdio.js")],env:{PROJECT_BRAIN_ENDPOINT:origin+"/api/knowledge/v1/group",PROJECT_BRAIN_ALLOW_INSECURE_LOOPBACK:"1"}}}}},chrome:status,mcp:{state:"local-stdio",transport:"stdio",runtimeMounted:false,remoteEnabled:false,configurationExample:{mcpServers:{"project-brain-local":{command:"node",args:[path.resolve(__dirname,"../mcp/local-stdio.js")],env:{PROJECT_BRAIN_ENDPOINT:origin+"/api/knowledge/v1",PROJECT_BRAIN_ALLOW_INSECURE_LOOPBACK:"1"}}}}}});
  }catch{return send(403,{error:"Owner access required"});}
 }
 return {handle};
}
module.exports={createIntegrations};
