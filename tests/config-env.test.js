"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{DatabaseSync}=require("node:sqlite");
const {normalizeConfigEnv,aliases}=require("../demo/config-env"),{createDemoChat}=require("../demo/chat"),{createAuthAdapter}=require("../demo/auth-adapter"),{createProviderSettings}=require("../demo/provider-settings"),{createProjectSender}=require("../demo/notifications");
test("canonical startup names win even when explicitly empty or false; 45 legacy aliases, no input mutation",()=>{
 const old={DEMO_AI_ENABLED:"true",DEMO_AI_API_KEY:"fixture-secret",DEMO_RESEARCHER_ENABLED:"true",DEMO_GUEST_DEFAULT_DAILY_REQUESTS:"3"};
 const canonical={...old,CHAT_AI_ENABLED:"false",CHAT_AI_API_KEY:"",RESEARCHER_AI_ENABLED:"false"};
 const out=normalizeConfigEnv(canonical);assert.equal(out.CHAT_AI_ENABLED,"false");assert.equal(out.CHAT_AI_API_KEY,"");assert.equal(out.RESEARCHER_AI_ENABLED,"false");assert.equal(out.DEMO_GUEST_DEFAULT_DAILY_REQUESTS,"3");assert.equal(old.CHAT_AI_ENABLED,undefined);
 assert.equal(Object.keys(aliases).length,45);assert.equal(normalizeConfigEnv({DEMO_CHROMA_URL:"fixture",CHROMA_URL:"fixture"}).CHROMA_INTERNAL_HTTP_URL,undefined);assert.equal(normalizeConfigEnv({DEMO_EMBED_URL:"fixture",EMBEDDING_SERVICE_URL:"fixture"}).EMBEDDING_INTERNAL_HTTP_URL,undefined);for(const [legacy,current] of Object.entries(aliases)){assert.equal(normalizeConfigEnv({[legacy]:"fixture"})[current],"fixture");assert.equal(normalizeConfigEnv({[legacy]:"fixture",[current]:""})[current],"");}
});
test("canonical names actually work at auth/Chat/provider/notification boundaries without enabling anything or fallback",()=>{
 const db=new DatabaseSync(":memory:");try{
 const old={DEMO_AI_ENABLED:"true",DEMO_AI_PROVIDER:"fixture",DEMO_AI_MODEL:"fixture",DEMO_AI_ENDPOINT:"https://example.invalid/v1/chat/completions",DEMO_AI_API_KEY:"fixture",DEMO_AI_POLICY_ACK:"public-fabric-only",DEMO_AI_DAILY_REQUESTS:"1"};
 const normalized=normalizeConfigEnv(old),neutral=Object.fromEntries(Object.entries(normalized).filter(([k])=>!Object.hasOwn(aliases,k)));
 const oldSettings=createProviderSettings(db,{env:old}),newSettings=createProviderSettings(db,{env:neutral});
 assert.deepEqual(oldSettings.current("chat"),newSettings.current("chat"));
 const knowledge={checkpoint:{get:()=>({state:"ready",ref:"a".repeat(40)})},search:async()=>{throw Error("Do not execute fixture");}};
 assert(createDemoChat({db,knowledge,env:neutral,request:()=>{throw Error("Do not dispatch");}}));
 assert.equal(createDemoChat({db,knowledge,env:{...old,CHAT_AI_ENABLED:"false"}}),null);
 assert.throws(()=>createDemoChat({db,knowledge,env:{...old,CHAT_AI_API_KEY:""}}),/credential/);
 assert.equal(createAuthAdapter({env:{DEMO_AUTH_CENTER_ENABLED:"true",AUTH_CENTER_ENABLED:"false"}}),null);
 assert.equal(createProjectSender({DEMO_NOTIFICATION_ENABLED:"true",NOTIFICATION_ENABLED:"false"}),null);
 assert.throws(()=>createAuthAdapter({env:{AUTH_CENTER_ENABLED:"true"}}),/contract/);
 assert.throws(()=>createProjectSender({NOTIFICATION_ENABLED:"true"}),/credential/);
 }finally{db.close();}
});

test("single canonical internal HTTP URLs configure both private services; no old URL alias, no network",()=>{
 const fs=require("node:fs"),os=require("node:os"),path=require("node:path"),{config}=require("../demo");
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"pb-config-fixture-")),data=path.join(tmp,"ai-brain-demo-runtime");fs.mkdirSync(data);
 try{const common={DATA_DIR:data,VECTOR_MODE:"bge"};
 const c=config({...common,CHROMA_INTERNAL_HTTP_URL:"http://127.0.0.1:8000",EMBEDDING_INTERNAL_HTTP_URL:"http://127.0.0.1:8092"});assert.equal(c.vector.mode,"semantic-bge-small-en-v1.5");
 assert.throws(()=>config({...common,DEMO_CHROMA_URL:"http://127.0.0.1:8000",DEMO_EMBED_URL:"http://127.0.0.1:8092"}));
 assert.throws(()=>config({...common,CHROMA_INTERNAL_HTTP_URL:"http://example.invalid/",EMBEDDING_INTERNAL_HTTP_URL:"http://127.0.0.1:8092"}),/loopback/);
 assert.throws(()=>config({...common,CHROMA_INTERNAL_HTTP_URL:"http://127.0.0.1:8000",EMBEDDING_INTERNAL_HTTP_URL:"http://example.invalid/"}),/loopback/);
 }finally{fs.rmdirSync(data);fs.rmdirSync(tmp);}
});
