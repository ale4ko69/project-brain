"use strict";

// Hosted-only administrator actions. The shared authentication transport
// supplies the same bounded JSON parser, CSRF/session recheck and sender.
const paths=new Set(["/auth/admin/dashboard","/auth/admin/sources/list","/auth/admin/sources/register","/auth/admin/sources/rename","/auth/admin/sources/remove","/auth/admin/sources/policy","/auth/admin/teams/list","/auth/admin/teams/save","/auth/admin/teams/membership","/auth/admin/scanner/start","/auth/admin/scanner/verify","/auth/admin/scanner/status","/auth/admin/scanner/weekly","/auth/admin/models/list","/auth/admin/models/select"]);
function createHostedAdminRoutes({adminApi=null,providerSettings=null,scanner=null,sourcePolicy=null}={}){
 return Object.freeze({
  matches:url=>paths.has(url),
  async handle({req,send,json,authenticateRequest}){
   if(!paths.has(req.url))return send(404,{error:"Not found"});
   if(req.url.startsWith("/auth/admin/")){
    if(!adminApi)throw Error("Administration unavailable");
    const identity=await authenticateRequest(req);
    if(identity.role!=="admin")return send(403,{error:"Administrator required"});
    let result;
    if(req.url==="/auth/admin/dashboard")result=await adminApi.dashboard(identity);
    else if(req.url.startsWith("/auth/admin/models/")){if(!providerSettings)throw Error("Provider settings unavailable");if(req.url.endsWith("/list"))result=providerSettings.inspect(identity);else {const body=await json(req),fresh=await authenticateRequest(req);if(fresh.subject!==identity.subject||fresh.role!=="admin")throw Error("Administrator required");result=providerSettings.select(fresh,body);}}
    else if(req.url.startsWith("/auth/admin/scanner/")){if(!scanner)throw Error("Scanner unavailable");if(req.url.endsWith("/status"))result=scanner.status(identity);else if(req.url.endsWith("/verify")){const body=await json(req);if(Object.keys(body).sort().join(",")!=="approved,ref,slug"||body.approved!==true)return send(400,{error:"Explicit exact source approval required"});const fresh=await authenticateRequest(req);if(fresh.subject!==identity.subject||fresh.role!=="admin")throw Error("Administrator required");result=scanner.verify(fresh,body);}else if(req.url.endsWith("/weekly")){const body=await json(req);if(Object.keys(body).join(",")!=="weekStart"||typeof body.weekStart!=="string")return send(400,{error:"Monday UTC required"});const fresh=await authenticateRequest(req);if(fresh.subject!==identity.subject||fresh.role!=="admin")throw Error("Administrator required");result=scanner.weekly(fresh,body.weekStart);}else {await json(req);const fresh=await authenticateRequest(req);if(fresh.subject!==identity.subject||fresh.role!=="admin")throw Error("Administrator required");result=scanner.start(fresh);}}
    else if(req.url==="/auth/admin/sources/policy"||req.url.startsWith("/auth/admin/teams/")){
     if(!sourcePolicy)throw Error("Source policy unavailable");
     if(req.url.endsWith("/list"))result={teams:sourcePolicy.listTeams(identity)};
     else {const body=await json(req),fresh=await authenticateRequest(req);if(fresh.subject!==identity.subject||fresh.role!=="admin")throw Error("Administrator required");
      if(req.url.endsWith("/policy")){sourcePolicy.change(fresh,body);result=adminApi.listSources(fresh);}
      else if(req.url.endsWith("/save"))result={teams:sourcePolicy.saveTeam(fresh,body)};
      else if(req.url.endsWith("/membership"))result={teams:sourcePolicy.membership(fresh,body)};
      else return send(404,{error:"Not found"});
     }
    }
    else if(req.url==="/auth/admin/sources/list")result=adminApi.listSources(identity);
    else if(req.url==="/auth/admin/sources/register"){const body=await json(req),fresh=await authenticateRequest(req);if(fresh.subject!==identity.subject||fresh.role!=="admin")throw Error("Administrator required");result=adminApi.registerSource(fresh,body);}
    else if(req.url==="/auth/admin/sources/rename"){const body=await json(req),fresh=await authenticateRequest(req);if(fresh.subject!==identity.subject||fresh.role!=="admin")throw Error("Administrator required");result=adminApi.renameSource(fresh,body);}
    else if(req.url==="/auth/admin/sources/remove"){const body=await json(req),fresh=await authenticateRequest(req);if(fresh.subject!==identity.subject||fresh.role!=="admin")throw Error("Administrator required");result=adminApi.removeSource(fresh,body);}else return send(404,{error:"Not found"});
    const fresh=await authenticateRequest(req);
    if(fresh.subject!==identity.subject||fresh.role!=="admin")throw Error("Administrator required");
    return send(200,result);
   }
   return send(405,{error:"Method not allowed"});
  },
  recover(){return false;}
 });
}
module.exports={createHostedAdminRoutes};
