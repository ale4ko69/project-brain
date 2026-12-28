"use strict";
const {randomBytes,randomUUID,createHash}=require("node:crypto"),{readSelectedSession,readSelectedBody}=require("./selected-history-http"),{containsCredential}=require("../runtime/history");
const PREFIX="/api/knowledge/v1/group",MANAGE="/auth/local/group-api-grants/",TOKEN=/^[A-Za-z0-9_-]{43}$/,UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/,SHA=/^[a-f0-9]{64}$/,REF=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/,SLUG=/^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_ACTIVE=8,MAX_RECORDS=128;
const hash=value=>createHash("sha256").update(value).digest("hex"),tokenHash=value=>hash("project-brain/group-api-grant/v1\0"+value),fail=()=>Error("Group knowledge unavailable or not authorized");
const matches=(value,re)=>typeof value==="string"&&re.test(value),keys=(value,k)=>value&&typeof value==="object"&&!Array.isArray(value)&&Object.keys(value).sort().join(",")===k,integer=(n,min,max)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
const table=(db,name)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
function grantCounts(db,name,owner,now){
 if(!["local_api_grants","local_group_api_grants"].includes(name)||!table(db,name))return {records:0,active:0};
 return {records:db.prepare("SELECT count(*) n FROM "+name).get().n,active:db.prepare("SELECT count(*) n FROM "+name+" WHERE owner_subject=? AND owner_generation=? AND revoked_at IS NULL AND expires_at>?").get(owner.subject,owner.generationProof,now).n};
}
// Only explicitly retired records may be pruned across grant stores.
// The caller already holds the shared issuance transaction.
function pruneRetired(db,name,owner,now,limit){
 if(!["local_api_grants","local_group_api_grants"].includes(name)||!integer(limit,0,MAX_RECORDS)||!table(db,name)||!limit)return 0;
 const rows=db.prepare("SELECT id FROM "+name+" WHERE owner_subject=? AND (revoked_at IS NOT NULL OR expires_at<=? OR owner_generation<>?) ORDER BY created_at,id LIMIT ?").all(owner.subject,now,owner.generationProof,limit);
 for(const row of rows){if(name==="local_api_grants"&&table(db,"local_api_candidate_scopes"))db.prepare("DELETE FROM local_api_candidate_scopes WHERE grant_id=?").run(row.id);db.prepare("DELETE FROM "+name+" WHERE id=?").run(row.id);}return rows.length;
}
function validateGrant(db,row,binding){
 if(!row||!matches(row.id,UUID)||!matches(row.token_hash,SHA)||row.owner_subject!==binding.ownerSubject||row.workspace_identity!==binding.workspaceIdentity||!matches(row.owner_generation,SHA)||!matches(row.group_id,UUID)||!integer(row.group_version,1,Number.MAX_SAFE_INTEGER)||!matches(row.scope_digest,SHA)||!matches(row.audience,/^http:\/\/127\.0\.0\.1:[1-9][0-9]{3,4}$/)||Number(new URL(row.audience).port)<1024||Number(new URL(row.audience).port)>65535||!integer(row.created_at,0,Number.MAX_SAFE_INTEGER)||!integer(row.expires_at,row.created_at+300000,row.created_at+86400000)||row.revoked_at!==null&&!integer(row.revoked_at,row.created_at,Number.MAX_SAFE_INTEGER)||typeof row.members_json!=="string"||Buffer.byteLength(row.members_json)>8192||!db.prepare("SELECT 1 FROM local_project_groups WHERE id=? AND version>=?").get(row.group_id,row.group_version))throw fail();
 const members=JSON.parse(row.members_json);if(!Array.isArray(members)||members.length<2||members.length>8)throw fail();const ids=new Set(),slugs=new Set();
 const proof=members.map((m,i)=>{
  if(!keys(m,"indexMode,proof,ref,slug,sourceId,sourceRole,version")||!matches(m.sourceId,UUID)||!matches(m.slug,SLUG)||!matches(m.ref,REF)||!matches(m.proof,SHA)||!integer(m.version,1,Number.MAX_SAFE_INTEGER)||!["fts-only","semantic-bge","lexical-chroma"].includes(m.indexMode)||m.sourceRole!==(i===0?"main":"related")||ids.has(m.sourceId)||slugs.has(m.slug)||!db.prepare("SELECT 1 FROM local_source_registry WHERE id=? AND slug=?").get(m.sourceId,m.slug))throw fail();
  ids.add(m.sourceId);slugs.add(m.slug);return [{sourceId:m.sourceId,slug:m.slug,ref:m.ref,indexMode:m.indexMode,sourceRole:m.sourceRole},m.version,m.proof];
 });
 if(hash(JSON.stringify(["project-brain/group-scope/v1",row.owner_subject,row.owner_generation,row.group_id,row.group_version,members[0].sourceId,proof]))!==row.scope_digest)throw fail();
 return {...row,members};
}
function verifyGroupGrants(db,binding){
 if(!table(db,"local_group_api_grants"))return false;
 const rows=db.prepare("SELECT * FROM local_group_api_grants LIMIT ?").all(MAX_RECORDS+1);
 const count=table(db,"local_api_grants")?db.prepare("SELECT count(*) n FROM local_api_grants").get().n:0;
 if(rows.length+count>MAX_RECORDS)throw fail();for(const row of rows)validateGrant(db,row,binding);return true;
}
function createGroupGrantStore({db,auth,workspaceIdentity,origin,resolver,clock=Date.now}){
 const binding={ownerSubject:auth.getAdminSubject(),workspaceIdentity};
 function init(){if(table(db,"local_group_api_grants"))return;db.exec("CREATE TABLE local_group_api_grants(id TEXT PRIMARY KEY,token_hash TEXT NOT NULL UNIQUE,owner_subject TEXT NOT NULL,workspace_identity TEXT NOT NULL,owner_generation TEXT NOT NULL,group_id TEXT NOT NULL,group_version INTEGER NOT NULL,scope_digest TEXT NOT NULL,members_json TEXT NOT NULL,audience TEXT NOT NULL,created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,revoked_at INTEGER,FOREIGN KEY(group_id) REFERENCES local_project_groups(id))");}
 function rowFor(id){return table(db,"local_group_api_grants")?db.prepare("SELECT * FROM local_group_api_grants WHERE id=?").get(id):null;}
 function open(raw){
  const grant=validateGrant(db,raw,binding),rawJson=JSON.stringify(raw);
  const owner=()=>{const current=auth.currentApiGrantOwner(),fresh=rowFor(raw.id);if(!fresh||JSON.stringify(fresh)!==rawJson||current.subject!==raw.owner_subject||current.generationProof!==raw.owner_generation||raw.audience!==origin||raw.revoked_at!==null||raw.expires_at<=clock())throw fail();return current;};
  owner();return resolver.openMachine(grant,owner);
 }
 function authenticate(token){if(!matches(token,TOKEN)||!table(db,"local_group_api_grants"))throw fail();const row=db.prepare("SELECT * FROM local_group_api_grants WHERE token_hash=?").get(tokenHash(token));return open(row);}
 function list(session){const owner=auth.apiGrantOwner(session);if(!table(db,"local_group_api_grants"))return [];verifyGroupGrants(db,binding);return db.prepare("SELECT * FROM local_group_api_grants WHERE owner_subject=? ORDER BY created_at DESC,id").all(owner.subject).map(row=>{let status=row.revoked_at!==null?"revoked":row.expires_at<=clock()?"expired":"invalidated";if(status==="invalidated"){try{if(open(row).current())status="active";}catch{}}return metadata(row,status);});}
 function metadata(row,status){return {id:row.id,groupId:row.group_id,groupVersion:row.group_version,scopeDigest:row.scope_digest,createdAt:row.created_at,expiresAt:row.expires_at,status,scope:"group-knowledge:read"};}
 function issue(session,scope,ttl){
  const owner=auth.apiGrantOwner(session);if(!integer(ttl,5,1440)||!scope.verify())throw fail();const now=clock(),members=scope.internal.map(v=>({...v.public,version:v.access.version,proof:v.proof}));
  db.exec("BEGIN IMMEDIATE");try{
   init();verifyGroupGrants(db,binding);
   const other=grantCounts(db,"local_api_grants",owner,now),own=grantCounts(db,"local_group_api_grants",owner,now);
   if(other.active+own.active>=MAX_ACTIVE)throw fail();
   const remove=Math.max(0,other.records+own.records-MAX_RECORDS+1);
   if(remove){const retired=pruneRetired(db,"local_group_api_grants",owner,now,remove);if(retired+pruneRetired(db,"local_api_grants",owner,now,remove-retired)!==remove)throw fail();}
   const id=randomUUID(),credential=randomBytes(32).toString("base64url");db.prepare("INSERT INTO local_group_api_grants VALUES(?,?,?,?,?,?,?,?,?,?,?,?,NULL)").run(id,tokenHash(credential),owner.subject,workspaceIdentity,owner.generationProof,scope.scope.groupId,scope.scope.groupVersion,scope.scope.scopeDigest,JSON.stringify(members),origin,now,now+ttl*60000);
   const row=rowFor(id),fresh=auth.apiGrantOwner(session);if(fresh.subject!==owner.subject||fresh.generationProof!==owner.generationProof||!scope.verify()||!open(row).verify())throw fail();
   const result={credential,grant:metadata(row,"active")};db.exec("COMMIT");return result;
  }catch{db.exec("ROLLBACK");throw fail();}
 }
 function revoke(session,id){const owner=auth.apiGrantOwner(session),row=rowFor(id);if(!matches(id,UUID)||!row||row.owner_subject!==owner.subject)throw fail();db.prepare("UPDATE local_group_api_grants SET revoked_at=COALESCE(revoked_at,?) WHERE id=?").run(clock(),id);return {id,status:"revoked"};}
 return Object.freeze({authenticate,issue,list,revoke});
}
function createGroupApiRoutes({db,auth,workspaceIdentity,origin,groupRuntime,timeoutMs=20000}){
 const {resolver,retrieval,gate}=groupRuntime,store=createGroupGrantStore({db,auth,workspaceIdentity,origin,resolver});
 const port=Number(new URL(origin).port),host="127.0.0.1:"+port;
 const duplicate=(req,name)=>req.rawHeaders.filter((h,i)=>i%2===0&&h.toLowerCase()===name).length!==1;
 const machineGate=req=>req.socket?.remoteAddress==="127.0.0.1"&&req.socket?.localAddress==="127.0.0.1"&&req.socket?.localPort===port&&req.headers.host===host&&!duplicate(req,"host")&&!duplicate(req,"authorization")&&req.headers.origin===undefined&&req.headers.cookie===undefined&&!Object.keys(req.headers).some(k=>/^(?:forwarded|x-forwarded-.*|x-real-ip)$/i.test(k))&&(req.headers["sec-fetch-site"]===undefined||["none","same-origin"].includes(req.headers["sec-fetch-site"]));
 async function handle(req,res){
  const machine=["capabilities","search","page"].find(op=>req.url===PREFIX+"/"+op),manage=["list","scope","issue","revoke"].find(op=>req.url===MANAGE+op);if(!machine&&!manage)return false;
  function send(status,result){if(!res.destroyed&&!res.writableEnded){res.writeHead(status,{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'none'","Referrer-Policy":"no-referrer"});res.end(JSON.stringify(status===200?{ok:true,result}:{ok:false,error:{code:"unavailable",message:"Group knowledge unavailable or not authorized."}}));}return true;}
  const deny=(status=403)=>send(status);
  if(req.method!=="POST"){req.resume();return deny(405);}
  let input,token;try{if(machine){if(!machineGate(req))throw fail();const m=/^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization??"");if(!m)throw fail();token=m[1];}else{auth.checkRequest(req);input=readSelectedSession(req,auth);auth.apiGrantOwner(input);}}catch{req.resume();return deny(401);}
  if(req.headers["content-type"]!=="application/json"||req.headers["content-encoding"]!==undefined){req.resume();return deny(415);}
  const length=req.headers["content-length"];if(length!==undefined&&(!/^\d+$/.test(length)||Number(length)>8192)){req.resume();return deny(413);}
  // Revoke stays available during an in-flight query, and the request-local
  // grant fence observes it. Issue and all machine reads share the group gate.
  const release=machine||["scope","issue"].includes(manage)?gate.tryAcquire():()=>{};if(!release){req.resume();return deny(429);}
  const deadline=Date.now()+timeoutMs,controller=new AbortController(),signal=controller.signal,abort=()=>controller.abort(),timer=setTimeout(()=>{abort();deny(503);},timeoutMs);req.once("aborted",abort);res.once("close",abort);
  try{
   let body;try{body=await readSelectedBody(req,8192,signal);}catch{return deny(400);}
   if(manage){
    if(manage==="list"){if(!keys(body,""))return deny(400);return send(200,{grants:store.list(input)});}
    if(manage==="revoke"){if(!keys(body,"id")||!matches(body.id,UUID))return deny(400);return send(200,store.revoke(input,body.id));}
    if(manage==="scope"){if(!keys(body,"groupId,version")||!matches(body.groupId,UUID)||!integer(body.version,1,Number.MAX_SAFE_INTEGER))return deny(400);const scope=resolver.open(input,body.groupId,body.version);await retrieval.verifyScope(scope,signal,deadline);if(signal.aborted||Date.now()>=deadline||!scope.current())return deny(503);return send(200,{scope:scope.scope});}
    if(!keys(body,"groupId,scopeDigest,ttlMinutes,version")||!matches(body.groupId,UUID)||!matches(body.scopeDigest,SHA)||!integer(body.version,1,Number.MAX_SAFE_INTEGER)||!integer(body.ttlMinutes,5,1440))return deny(400);
    const scope=resolver.open(input,body.groupId,body.version);if(scope.scope.scopeDigest!==body.scopeDigest)return deny();
    await retrieval.verifyScope(scope,signal,deadline);if(signal.aborted||Date.now()>=deadline)return deny(503);
    return send(200,store.issue(input,scope,body.ttlMinutes));
   }
   let scope;try{scope=store.authenticate(token);}catch{return deny(401);}
   if(machine==="capabilities"){if(!keys(body,""))return deny(400);await retrieval.verifyScope(scope,signal,deadline);return send(200,{version:"1",readOnly:true,operations:["search","page"],scope:scope.scope});}
   const search=machine==="search";
   if(!keys(body,search?"groupId,question,scopeDigest,version":"groupId,path,ref,scopeDigest,sourceId,version")||body.groupId!==scope.scope.groupId||body.version!==scope.scope.groupVersion||body.scopeDigest!==scope.scope.scopeDigest||search&&(typeof body.question!=="string"||body.question.trim().length<2||body.question.length>1000||Buffer.byteLength(body.question)>4000||containsCredential(body.question))||!search&&(!matches(body.sourceId,UUID)||!matches(body.ref,REF)||typeof body.path!=="string"||body.path.length>512))return deny(403);
   const result=search?await retrieval.search(null,{...body,question:body.question.trim()},signal,deadline,scope,false):await retrieval.page(null,body,signal,deadline,scope);
   if(signal.aborted||Date.now()>=deadline||!scope.current()||JSON.stringify(result).includes(token))return deny();return send(200,result);
  }catch{return deny(signal.aborted||Date.now()>=deadline?503:403);}finally{clearTimeout(timer);req.off("aborted",abort);res.off("close",abort);release();}
 }
 return Object.freeze({handle});
}
module.exports={createGroupApiRoutes,createGroupGrantStore,verifyGroupGrants,grantCounts,pruneRetired};
