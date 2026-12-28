"use strict";
const {randomBytes,randomUUID,createHash}=require("node:crypto");
const PREFIX="/api/knowledge/v1";
const API_PATHS=new Set([`${PREFIX}/capabilities`,`${PREFIX}/search`,`${PREFIX}/page`]);
const OWNER_PATHS=new Set(["/auth/local/api-grants/status","/auth/local/api-grants/list","/auth/local/api-grants/issue","/auth/local/api-grants/revoke"]);
const TOKEN=/^[A-Za-z0-9_-]{43}$/;
const REF=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const ID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const EXTENSION=/^chrome-extension:\/\/[a-p]{32}$/;
const MIN_TTL=5,MAX_TTL=1440,MAX_ACTIVE=8,MAX_RECORDS=128;
const digest=token=>createHash("sha256").update("project-brain-local/api-grant\0").update(token).digest("hex");
const denied=()=>Error("Knowledge credential unavailable or access denied");
function createApiGrantStore(db,{auth,source,origin,knowledge,candidateAuthority=null,clock=Date.now}={}){
 if(typeof auth?.apiGrantOwner!=="function"||typeof auth?.currentApiGrantOwner!=="function"||typeof knowledge?.checkpoint?.get!=="function"||!source?.slug||!source?.ref)throw denied();
 db.exec(`CREATE TABLE IF NOT EXISTS local_api_grants(id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, owner_subject TEXT NOT NULL, owner_generation TEXT NOT NULL, source_slug TEXT NOT NULL, source_ref TEXT NOT NULL, audience TEXT NOT NULL, client_kind TEXT NOT NULL CHECK(client_kind IN ('sdk-cli','chrome-extension')), extension_origin TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, revoked_at INTEGER)`);
 // Kept separate so old primary-only readers cannot accidentally interpret a
 // candidate as a primary grant. Restores revoke the shared grant rows.
 db.exec("CREATE TABLE IF NOT EXISTS local_api_candidate_scopes(grant_id TEXT PRIMARY KEY, source_id TEXT NOT NULL, activation_version INTEGER NOT NULL, source_proof TEXT NOT NULL, FOREIGN KEY(grant_id) REFERENCES local_api_grants(id) ON DELETE CASCADE)");
 const all=()=>db.prepare("SELECT * FROM local_api_grants ORDER BY created_at DESC,id ASC").all();
 const candidateScope=row=>db.prepare("SELECT * FROM local_api_candidate_scopes WHERE grant_id=?").get(row.id);
 function access(row,current){
  if(!row||!current||row.owner_subject!==current.subject||row.owner_generation!==current.generationProof||row.audience!==origin||row.revoked_at!==null||row.expires_at<=clock())return null;
  const scope=candidateScope(row);
  if(scope){const selected=candidateAuthority?.authorizeMachineBinding(row,scope);return selected?{...selected,kind:"candidate"}:null;}
  const cp=knowledge.checkpoint.get(source.slug);
  if(row.source_slug!==source.slug||row.source_ref!==source.ref||cp?.state!=="ready"||cp.ref!==source.ref)return null;
  return {kind:"primary",slug:source.slug,ref:source.ref};
 }
 function valid(row,current){return Boolean(access(row,current));}
 const metadata=(row,current)=>({id:row.id,clientKind:row.client_kind,extensionOrigin:row.extension_origin,source:row.source_slug,revision:row.source_ref,scope:"knowledge:read",...(candidateScope(row)?{sourceId:candidateScope(row).source_id,indexMode:access(row,current)?.indexMode??null}:{}),createdAt:row.created_at,expiresAt:row.expires_at,status:row.revoked_at!==null?"revoked":row.expires_at<=clock()?"expired":valid(row,current)?"active":"invalidated"});
 function owner(session){const current=auth.apiGrantOwner(session);if(!current||!current.subject||!current.generationProof)throw denied();return current;}
 function issue(session,input){
  const current=owner(session),kind=input?.clientKind,extensionOrigin=input?.extensionOrigin??null,ttl=input?.ttlMinutes;
  const keys=Object.keys(input??{}).sort().join(","),candidate=keys==="clientKind,extensionOrigin,ref,sourceId,ttlMinutes";
  if(!input||(!candidate&&keys!=="clientKind,extensionOrigin,ttlMinutes")||!["sdk-cli","chrome-extension"].includes(kind)||!Number.isSafeInteger(ttl)||ttl<MIN_TTL||ttl>MAX_TTL||(kind==="chrome-extension"?!EXTENSION.test(extensionOrigin??""):extensionOrigin!==null)||candidate&&(kind!=="sdk-cli"||!ID.test(input.sourceId??"")||!REF.test(input.ref??"")))throw denied();
  const binding=candidate?candidateAuthority?.issueMachineBinding(session,input.sourceId,input.ref):null;
  if(candidate&&(!binding||binding.sourceId!==input.sourceId||binding.ref!==input.ref||binding.slug===source.slug))throw denied();
  if(!candidate){const cp=knowledge.checkpoint.get(source.slug);if(cp?.state!=="ready"||cp.ref!==source.ref)throw denied();}
  db.exec("BEGIN IMMEDIATE");try{
   const rows=all(),group=require("./group-api-grants").grantCounts(db,"local_group_api_grants",current,clock());if(rows.filter(row=>valid(row,current)).length+group.active>=MAX_ACTIVE)throw denied();
   // Keep bounded historical records, never remove currently valid credentials.
   if(rows.length+group.records>=MAX_RECORDS){const inactive=rows.filter(row=>!valid(row,current)).reverse();const removeCount=rows.length+group.records-MAX_RECORDS+1;const ownRemove=Math.min(inactive.length,removeCount);if(ownRemove<removeCount&&require("./group-api-grants").pruneRetired(db,"local_group_api_grants",current,clock(),removeCount-ownRemove)!==removeCount-ownRemove)throw denied();const removeScope=db.prepare("DELETE FROM local_api_candidate_scopes WHERE grant_id=?"),remove=db.prepare("DELETE FROM local_api_grants WHERE id=?");for(const row of inactive.slice(0,ownRemove)){removeScope.run(row.id);remove.run(row.id);}}
   const token=randomBytes(32).toString("base64url"),id=randomUUID(),now=clock(),expires=now+ttl*60000;
   db.prepare("INSERT INTO local_api_grants VALUES(?,?,?,?,?,?,?,?,?,?,?,NULL)").run(id,digest(token),current.subject,current.generationProof,binding?.slug??source.slug,binding?.ref??source.ref,origin,kind,extensionOrigin,now,expires);
   if(binding)db.prepare("INSERT INTO local_api_candidate_scopes VALUES(?,?,?,?)").run(id,binding.sourceId,binding.version,binding.sourceProof);
   const row=db.prepare("SELECT * FROM local_api_grants WHERE id=?").get(id);
   if(!valid(row,owner(session)))throw denied();
   const result={credential:token,grant:metadata(row,current)};db.exec("COMMIT");return result;
  }catch(e){db.exec("ROLLBACK");throw e;}
 }
 function availableCandidates(session){owner(session);return candidateAuthority?candidateAuthority.available(session):[];}
 function list(session){const current=owner(session);return all().filter(row=>row.owner_subject===current.subject).map(row=>metadata(row,current));}
 function revoke(session,input){const current=owner(session);if(!input||Object.keys(input).join(",")!=="id"||!ID.test(input.id??""))throw denied();const row=db.prepare("SELECT * FROM local_api_grants WHERE id=? AND owner_subject=?").get(input.id,current.subject);if(!row)throw denied();db.prepare("UPDATE local_api_grants SET revoked_at=COALESCE(revoked_at,?) WHERE id=?").run(clock(),row.id);return {id:row.id,status:"revoked"};}
 function current(){try{return auth.currentApiGrantOwner();}catch{return null;}}
 function rowFor(token){return typeof token==="string"&&TOKEN.test(token)?db.prepare("SELECT * FROM local_api_grants WHERE token_hash=?").get(digest(token)):null;}
 function authenticate(token,requestOrigin){const row=rowFor(token),identity=current();if(!valid(row,identity)|| (row.client_kind==="sdk-cli"?requestOrigin!==undefined:requestOrigin!==row.extension_origin))return null;return Object.freeze({verified:true,subject:identity.subject,clientId:row.id,role:"knowledge-reader"});}
 function resolveAccess(identity,slug){if(identity?.verified!==true||identity.role!=="knowledge-reader"||!ID.test(identity.clientId??""))return null;const row=db.prepare("SELECT * FROM local_api_grants WHERE id=?").get(identity.clientId),currentOwner=current();const selected=access(row,currentOwner);return selected&&selected.slug===slug&&identity.subject===currentOwner.subject?selected:null;}
 function authorizeSource(identity,slug){const selected=resolveAccess(identity,slug);return selected?identity.clientId+":"+selected.ref+(selected.kind==="candidate"?":"+selected.sourceId+":"+selected.version:""):null;}
 function acceptsOrigin(value){if(typeof value!=="string"||!EXTENSION.test(value))return false;const currentOwner=current();return all().some(row=>row.client_kind==="chrome-extension"&&row.extension_origin===value&&valid(row,currentOwner));}
 return Object.freeze({issue,list,revoke,authenticate,authorizeSource,resolveAccess,availableCandidates,acceptsOrigin});
}
function send(res,status,value){if(res.destroyed||res.writableEnded)return;res.writeHead(status,{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});res.end(JSON.stringify(value));}
const failure=(res,status=403)=>send(res,status,{ok:false,error:{code:"unavailable",message:"Knowledge credential unavailable or access denied."}});
function duplicate(req,name){return req.rawHeaders.filter((h,i)=>i%2===0&&h.toLowerCase()===name).length>1;}
function ownerCookie(req,name){const raw=req.headers.cookie;if(typeof raw!=="string"||raw.length>4096)throw denied();const found=raw.split(";").map(v=>v.trim()).filter(v=>v.startsWith(name+"="));if(found.length!==1)throw denied();const value=found[0].slice(name.length+1);if(!TOKEN.test(value))throw denied();return value;}
async function ownerBody(req){if(req.headers["content-type"]!=="application/json"||req.headers["content-encoding"]!==undefined)throw denied();const chunks=[];let size=0;for await(const part of req){size+=part.length;if(size>2048)throw denied();chunks.push(part);}const body=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks)));if(!body||typeof body!=="object"||Array.isArray(body))throw denied();return body;}
function createLocalApiRoutes({db,auth,knowledge,source,origin,candidateAuthority=null,ftsKnowledge=knowledge,vectorAdapter=null,clock=Date.now,loadHandler=()=>require("../api/handler").createKnowledgeHttpHandler}={}){
 const store=createApiGrantStore(db,{auth,knowledge,source,origin,candidateAuthority,clock});const port=Number(new URL(origin).port),host=`127.0.0.1:${port}`;
 // Optional locked adapter dependency. Missing package must not break preexisting UI startup.
 let createHandler;try{createHandler=loadHandler();}catch{}if(typeof createHandler!=="function")createHandler=null;
 const requests=[];let active=0;
 function gate(req){const h=req.headers,s=req.socket;return s?.remoteAddress==="127.0.0.1"&&s?.localAddress==="127.0.0.1"&&s?.localPort===port&&h.host===host&&!duplicate(req,"host")&&!duplicate(req,"origin")&&!duplicate(req,"authorization")&&!Object.keys(h).some(k=>/^(?:forwarded|x-forwarded-.*|x-real-ip)$/i.test(k))&&h.cookie===undefined;}
 async function machine(req,res){
  if(!API_PATHS.has(req.url))return false;
  try{
  if(!gate(req)||!createHandler){req.resume();failure(res);return true;}
  const requestOrigin=req.headers.origin;
  if(requestOrigin===undefined){if(req.headers["sec-fetch-site"]!==undefined&&!['none','same-origin'].includes(req.headers["sec-fetch-site"])){req.resume();failure(res);return true;}}
  else if(!store.acceptsOrigin(requestOrigin)){req.resume();failure(res);return true;}
  if(requestOrigin!==undefined){res.setHeader("Access-Control-Allow-Origin",requestOrigin);res.setHeader("Vary","Origin");}
  if(req.method==="OPTIONS"){
   const headers=String(req.headers["access-control-request-headers"]??"").toLowerCase().split(",").map(v=>v.trim()).sort();
   if(requestOrigin===undefined||req.headers["access-control-request-method"]!=="POST"||headers.join(",")!=="authorization,content-type"){req.resume();failure(res);return true;}
   res.writeHead(204,{"Access-Control-Allow-Methods":"POST","Access-Control-Allow-Headers":"Authorization, Content-Type","Cache-Control":"no-store"});res.end();return true;
  }
  const now=clock();while(requests.length&&requests[0]+60000<=now)requests.shift();if(requests.length>=120||active>=8){req.resume();failure(res,429);return true;}requests.push(now);active++;
  try{
   let principal=null;
   // Request-local source routing only after the bearer grant authenticates.
   // No global selected source and no implicit fallback to a different index.
   const selectedKnowledge=access=>access.kind==="candidate"&&access.indexMode==="fts-only"?ftsKnowledge:knowledge;
   async function checkVector(access,signal){
    if(access.kind!=="candidate"||access.indexMode==="fts-only")return;
    if(!access.vectorProof||typeof vectorAdapter?.verifyProof!=="function")throw denied();
    await vectorAdapter.verifyProof(access.slug,access.ref,access.vectorProof,{signal});
    const fresh=store.resolveAccess(principal,access.slug);
    if(signal?.aborted||!fresh||fresh.ref!==access.ref||fresh.sourceId!==access.sourceId||fresh.version!==access.version||fresh.indexMode!==access.indexMode)throw denied();
   }
   const scoped={checkpoint:{get:slug=>{const access=store.resolveAccess(principal,slug);return access?selectedKnowledge(access).checkpoint.get(slug):null;}},
    search:async(slug,query,opts)=>{const access=store.resolveAccess(principal,slug);if(!access)throw denied();if(access.kind==="primary")return knowledge.search(slug,query,opts);
     await checkVector(access,opts?.signal);const result=await selectedKnowledge(access).search(slug,query,{...opts,vectorProof:access.vectorProof??null});
     await checkVector(access,opts?.signal);if(!store.resolveAccess(principal,slug))throw denied();return require("./selected-source-http").validateSelectedRetrieval(result,access);},
    readIndexedFile:async(slug,p,ref,opts={})=>{const access=store.resolveAccess(principal,slug);if(!access||access.ref!==ref)throw denied();await checkVector(access,opts.signal);
     const result=selectedKnowledge(access).readIndexedFile(slug,p,ref);await checkVector(access,opts.signal);if(!store.resolveAccess(principal,slug))throw denied();return result;}};
   const handler=createHandler({knowledge:scoped,authenticate:async(token,{signal})=>{const identity=signal.aborted?null:store.authenticate(token,requestOrigin);if(!identity)return null;if(principal&&principal.clientId!==identity.clientId)return null;principal=identity;return identity;},authorizeSource:store.authorizeSource});await handler(req,res);
   }catch{failure(res,503);}finally{active--;}
  return true;
  }catch{req.resume();failure(res,503);return true;}
 }
 async function manage(req,res){
  if(!OWNER_PATHS.has(req.url))return false;
  if(req.method!=="POST"){req.resume();failure(res,405);return true;}
  try{auth.checkRequest(req);const session={sessionId:ownerCookie(req,auth.cookieName),csrf:req.headers["x-ai-brain-csrf"],requestOrigin:req.headers.origin};auth.apiGrantOwner(session);
   const input=await ownerBody(req);let result;
   if(req.url.endsWith("/status")){if(Object.keys(input).length)throw denied();const grants=store.list(session);result={state:!createHandler?"missing-dependency":grants.some(g=>g.status==="active")?"ready":"disabled",endpoint:origin+PREFIX,scope:"knowledge:read",source:source.slug,revision:source.ref,candidateSources:store.availableCandidates(session)};}
   else if(req.url.endsWith("/issue")){if(!createHandler){failure(res,503);return true;}result=store.issue(session,input);}
   else if(req.url.endsWith("/revoke"))result=store.revoke(session,input);
   else{if(Object.keys(input).length)throw denied();result={grants:store.list(session)};}send(res,200,{ok:true,result});
  }catch{req.resume();failure(res);}
  return true;
 }
 return Object.freeze({machine,manage,available:Boolean(createHandler)});
}
module.exports={createLocalApiRoutes,createApiGrantStore};
