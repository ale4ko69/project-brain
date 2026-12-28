"use strict";

// The shared HTTP auth transport owns cookie/CSRF, method, origin,
// identity revalidation, bounded JSON and generic failure handling.
const paths=new Set(["/auth/access-request","/auth/notifications/list","/auth/notifications/retry","/auth/invitations/list","/auth/invitations/create","/auth/invitations/revoke","/auth/invitations/limit","/auth/demo/observability","/auth/demo/observability/weekly"]);
function createHostedAdmissionRoutes({invitations=null,notifications=null,guestObservability=null,sourcePolicy=null,sourceSlug}={}){
 if(typeof sourceSlug!=="string"||!sourceSlug)throw Error("Explicit hosted source required");
 return Object.freeze({
  matches:url=>paths.has(url),
  async handle({req,send,json,authenticateRequest,requestOrigin,requestKey}){
   if(req.url==="/auth/access-request"){
    if(!notifications)return send(503,{status:"unavailable"});
    const body=await json(req);
    const event=notifications.requestAccess({visitorEmail:body.email,message:body.message,honeypot:body.website,requestOrigin,requestKey:requestKey(req)});
    if(event.created&&notifications.configured)await notifications.deliver(event.id);
    return send(202,{status:"received"});
   }
   if(req.url.startsWith("/auth/notifications/")){
    if(!notifications)throw Error("Notifications unavailable");
    const identity=await authenticateRequest(req);
    if(identity.role!=="admin")return send(403,{error:"Administrator required"});
    if(req.url.endsWith("/list"))return send(200,notifications.list(identity));
    const body=await json(req),fresh=await authenticateRequest(req);
    if(fresh.subject!==identity.subject||fresh.role!=="admin"||typeof body.id!=="string"||body.id.length>128)throw Error("Administrator required");
    return send(200,{delivery:await notifications.retry(fresh,body.id)});
   }
   if(req.url==="/auth/demo/observability"||req.url==="/auth/demo/observability/weekly"){
    if(!guestObservability||!sourcePolicy)throw Error("Demo view unavailable");
    const identity=await authenticateRequest(req);if(identity.role!=="demo")return send(403,{error:"Demo viewer required"});
    const body=req.url.endsWith("/weekly")?await json(req):{};
    if(req.url.endsWith("/weekly")&&(Object.keys(body).join(",")!=="weekStart"||typeof body.weekStart!=="string"))return send(400,{error:"Monday UTC required"});
    const version=sourcePolicy.proof(identity,sourceSlug),result=await guestObservability.view(identity,body.weekStart);
    const fresh=await authenticateRequest(req);if(fresh.subject!==identity.subject||fresh.role!=="demo")throw Error("Demo access unavailable");
    if(sourcePolicy.proof(fresh,sourceSlug)!==version)return send(403,{error:"Demo access changed"});
    return send(200,result);
   }
   if(req.url.startsWith("/auth/invitations/")){
    if(!invitations)throw Error("Invitations unavailable");const identity=await authenticateRequest(req);if(identity.role!=="admin")return send(403,{error:"Administrator required"});
    if(req.url.endsWith("/list"))return send(200,{invitations:invitations.list(identity),limits:invitations.limits});
    const body=await json(req);const fresh=await authenticateRequest(req);if(fresh.subject!==identity.subject||fresh.role!=="admin")throw Error("Administrator required");if(req.url.endsWith("/create")){const invitation=invitations.create(fresh,body);let delivery=null;if(notifications&&invitation.grantId){const eventId="invite/"+invitation.grantId;delivery=invitation.created?await notifications.deliver(eventId):{configured:notifications.configured,state:notifications.state(eventId)?.state||"not-queued"};}return send(200,{invitation,delivery});}
    if(req.url.endsWith("/revoke"))return send(200,{revoked:invitations.revoke(fresh,body.email)});if(req.url.endsWith("/limit"))return send(200,{invitation:invitations.updateLimit(fresh,body)});
   }
   return send(405,{error:"Method not allowed"});
  },
  recover({req,send}){
   // Anonymous access requests deliberately never disclose eligibility or sender failure.
   if(req.url==="/auth/access-request")return send(202,{status:"received"});
   return false;
  }
 });
}
module.exports={createHostedAdmissionRoutes};
