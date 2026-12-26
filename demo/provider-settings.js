"use strict";
const {normalizeConfigEnv}=require("./config-env");
const {providerBudget}=require("./provider-budget");const rolePrefixes={chat:"CHAT_AI",researcher:"RESEARCHER_AI"};
const identifier=/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/;
function createProviderSettings(db,{env={},getAdminSubject=()=>null}={}){
 env=normalizeConfigEnv(env);
 db.exec("CREATE TABLE IF NOT EXISTS demo_provider_models(role TEXT PRIMARY KEY CHECK(role IN ('chat','researcher')),model TEXT NOT NULL,version INTEGER NOT NULL)");
 function approved(role){const prefix=rolePrefixes[role];if(!prefix)throw Error("Invalid role");const enabled=env[prefix+"_ENABLED"]==="true",model=env[prefix+"_MODEL"],provider=env[prefix+"_PROVIDER"];
  if(!enabled)return {enabled:false,provider:null,models:[],defaultModel:null};
  const available=env[prefix+"_ALLOWED_MODELS_JSON"]?JSON.parse(env[prefix+"_ALLOWED_MODELS_JSON"]):[model];
  if(!Array.isArray(available)||available.length<1||available.length>16||available.some(x=>typeof x!=="string"||!identifier.test(x))||!available.includes(model)||typeof provider!=="string"||!identifier.test(provider))throw Error("Explicit approved provider models required");
  return {enabled:true,provider,models:[...new Set(available)],defaultModel:model};
 }
 // Validate both deployment-approved independent model lists at startup.
 for(const role of Object.keys(rolePrefixes))approved(role);
 function current(role){const config=approved(role);if(!config.enabled)return {...config,model:null,version:0};const row=db.prepare("SELECT model,version FROM demo_provider_models WHERE role=?").get(role);
  // A model removed from the deployment allowlist is fail closed, not fallback.
  return {...config,model:row?(config.models.includes(row.model)?row.model:null):config.defaultModel,version:row?.version||0};
 }
 function admin(identity){if(identity?.verified!==true||identity.clientId!=="ai-brain"||identity.role!=="admin"||identity.subject!==getAdminSubject())throw Error("Administrator required");}
 function inspect(identity){admin(identity);const safe=role=>{const {enabled,provider,models,model,version}=current(role),prefix=rolePrefixes[role];return {enabled,provider,models,model,version,identityMode:role==="chat"?(env.CHAT_AI_IDENTITY_MODE||"organization-managed"):"system-managed",dailyLimit:enabled?Number(env[prefix+"_DAILY_REQUESTS"]):null,budget:enabled?providerBudget(env,prefix,{maxRequests:role==="chat"?1000:100,defaultPersonal:role==="chat"?30:100}):null};};return {chat:safe("chat"),researcher:safe("researcher")};}
 function select(identity,{role,model,version}={}){
  admin(identity);const before=current(role);if(!before.enabled||!before.models.includes(model)||!Number.isSafeInteger(version)||before.version!==version)throw Error("Unapproved or stale model choice");
  db.exec("BEGIN IMMEDIATE");try{const fresh=current(role);if(fresh.version!==version)throw Error("Model settings changed");db.prepare("INSERT INTO demo_provider_models(role,model,version) VALUES(?,?,1) ON CONFLICT(role) DO UPDATE SET model=excluded.model,version=version+1").run(role,model);db.exec("COMMIT");}catch(e){db.exec("ROLLBACK");throw e;}return inspect(identity);
 }
 return {current,inspect,select};
}
module.exports={createProviderSettings};
