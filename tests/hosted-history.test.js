"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{DatabaseSync}=require("node:sqlite"),{randomUUID}=require("node:crypto");
const {createDemoHistory}=require("../runtime/history");
const {createHandler}=require("../demo");
const owner={verified:true,role:"admin",clientId:"ai-brain",subject:"11111111-1111-4111-8111-111111111111"},guest={verified:true,role:"demo",clientId:"ai-brain",subject:"22222222-2222-4222-8222-222222222222"};
const ref="a".repeat(40);
const result={status:"retrieval-only",answer:null,citations:[{path:"ai-agent-fabric/README.md",title:"Readme",ref,excerpt:"Synthetic excerpt"}],graph:[],vectorMode:"fixture"};
test("OTP history endpoints and search enforce owner chat, deduplicate completed request and revoke",async()=>{
 const db=new DatabaseSync(":memory:");try{
 const history=createDemoHistory(db,{sourceSlug:"ai-agent-fabric"}),chat=history.create(guest),other=history.create(owner);let current=guest,active=true,calls=0;
 const auth={authenticate:async()=>{if(!active)throw Error("expired");return current;}};
 const knowledge={search:async()=>{calls++;return result;}};
 const handler=createHandler({auth,knowledge,history});
 async function post(url,body){let status,raw;await handler({method:"POST",url,headers:{"content-type":"application/json"},async *[Symbol.asyncIterator](){yield JSON.stringify(body);}},{setHeader(){},writeHead(code){status=code;},end(v){raw=v;}});return {status,body:JSON.parse(raw)};}
 const requestId=randomUUID();
 assert.notEqual((await post("/search",{question:"fixture",mode:"retrieval",chatId:other.id,requestId})).status,200);assert.equal(calls,0);
 const body={question:"fixture",mode:"retrieval",chatId:chat.id,requestId};
 assert.equal((await post("/search",body)).status,200);assert.equal(calls,1);
 assert.equal((await post("/search",body)).status,200);assert.equal(calls,1);
 assert.equal((await post("/auth/chats/get",{id:chat.id})).body.turns.length,1);
 current=owner;assert.notEqual((await post("/auth/chats/get",{id:chat.id})).status,200);
 active=false;assert.equal((await post("/auth/chats/list",{})).status,401);assert.equal((await post("/search",body)).status,401);
 }finally{db.close();}
});
test("individual stored turn deletion is owner-scoped, CSRF authenticated, survives reload, leaves other turns intact",async()=>{
 const db=new DatabaseSync(":memory:");try{
 let history=createDemoHistory(db,{sourceSlug:"ai-agent-fabric"});const chat=history.create(guest),other=history.create(owner),a=randomUUID(),b=randomUUID();history.append(guest,chat.id,a,"one","retrieval",result);history.append(guest,chat.id,b,"two","retrieval",result);history.append(owner,other.id,a,"other","retrieval",result);
 let identity=owner,active=true;const auth={authenticate:async()=>{if(!active)throw Error("expired");return identity;}},handler=createHandler({auth,knowledge:{},history});
 async function post(url,body){let status,raw;await handler({method:"POST",url,headers:{"content-type":"application/json"},async *[Symbol.asyncIterator](){yield JSON.stringify(body);}},{setHeader(){},writeHead(code){status=code;},end(v){raw=v;}});return {status,body:JSON.parse(raw)};}
 assert.notEqual((await post("/auth/chats/delete-turn",{id:chat.id,requestId:a})).status,200);identity=guest;active=false;assert.equal((await post("/auth/chats/delete-turn",{id:chat.id,requestId:a})).status,401);active=true;
 assert.equal((await post("/auth/chats/delete-turn",{id:chat.id,requestId:a})).body.deleted,true);history=createDemoHistory(db,{sourceSlug:"ai-agent-fabric"});assert.deepEqual(history.read(guest,chat.id).turns.map(t=>t.requestId),[b]);assert.equal(history.read(owner,other.id).turns.length,1);assert.throws(()=>history.removeTurn(guest,chat.id,a));
 }finally{db.close();}
});
test("HTTP transcript import and batch removal enforce authenticated own chat, deny expired and cross-owner requests",async()=>{
 const db=new DatabaseSync(":memory:");try{const history=createDemoHistory(db,{sourceSlug:"ai-agent-fabric"});let identity=guest,active=false;const auth={authenticate:async()=>{if(!active)throw Error("expired");return identity;}};const handler=createHandler({auth,knowledge:{},history});
 async function post(url,body){let status,raw;await handler({method:"POST",url,headers:{"content-type":"application/json"},async *[Symbol.asyncIterator](){yield JSON.stringify(body);}},{setHeader(){},writeHead(code){status=code;},end(v){raw=v;}});return {status,body:JSON.parse(raw)};}
 const input={format:"markdown",text:"## User\nA\n## Assistant\nB\n## User\nC\n## Assistant\nD"};
 assert.equal((await post("/auth/chats/import",input)).status,401);active=true;const response=await post("/auth/chats/import",input);assert.equal(response.status,200);const id=response.body.chat.id,ids=history.read(guest,id).turns.map(t=>t.requestId);
 identity=owner;assert.notEqual((await post("/auth/chats/delete-turns",{id,requestIds:ids})).status,200);identity=guest;assert.equal((await post("/auth/chats/delete-turns",{id,requestIds:ids})).body.deleted,2);assert.equal(history.read(guest,id).turns.length,0);
 }finally{db.close();}
});
test("legacy history is bound to its original Fabric scope, never repurposed for arbitrary sources",()=>{
 const db=new DatabaseSync(":memory:");try{
  db.exec("CREATE TABLE demo_chats(id TEXT PRIMARY KEY, subject TEXT NOT NULL, title TEXT NOT NULL, pinned INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(id,subject))");
  assert.throws(()=>createDemoHistory(db,{sourceSlug:"other-project"}),/scope mismatch/);
  assert.throws(()=>createDemoHistory(db,{sourceSlug:"../invalid"}),/Invalid history source/);
  assert.throws(()=>createDemoHistory(db,{sourceSlug:"ai-agent-fabric"}),/scope mismatch/);
  assert.throws(()=>createDemoHistory(db,{sourceSlug:"other-project",legacySourceSlug:"ai-agent-fabric"}),/Invalid legacy history source scope/);
  assert.throws(()=>createDemoHistory(db,{sourceSlug:"ai-agent-fabric",legacySourceSlug:"ai-agent-fabric",relationRef:"a".repeat(40)}),/Invalid legacy history source scope/);
  assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name='demo_history_source_scope'").get(),undefined);
  const history=createDemoHistory(db,{sourceSlug:"ai-agent-fabric",legacySourceSlug:"ai-agent-fabric"});assert.equal(history.list(owner).length,0);
  assert.throws(()=>createDemoHistory(db,{sourceSlug:"other-project"}),/scope mismatch/);
 }finally{db.close();}
});



test("two explicit hosted public sources share admission and AI ledger, exact refs and private histories, no fallback",async()=>{
 const db=new DatabaseSync(":memory:"),otherDb=new DatabaseSync(":memory:"),fabricHistoryDb=new DatabaseSync(":memory:"),brainHistoryDb=new DatabaseSync(":memory:");
 try{
  const {createKnowledge}=require("../runtime/knowledge"),{createSourcePolicy}=require("../demo/source-policy"),{createDemoChat}=require("../demo/chat");
  const fabric="ai-agent-fabric",brain="project-brain",brainRef="b".repeat(40);
  const vector={replace:async()=>{},search:async slug=>[slug+"/README.md"],mode:"synthetic-vector"};
  const knowledge=createKnowledge(db,{vectorAdapter:vector}),brainKnowledge=createKnowledge(otherDb,{vectorAdapter:vector});
  await knowledge.index(fabric,[{relativePath:"README.md",content:"Fabric orchid fixture",hash:"a".repeat(64)}],ref);
  await brainKnowledge.index(brain,[{relativePath:"README.md",content:"Brain orchid fixture",hash:"b".repeat(64)}],brainRef);
  db.exec("CREATE TABLE demo_invitations(subject TEXT,active INTEGER,expires_at INTEGER)");
  db.prepare("INSERT INTO demo_invitations VALUES(?,1,?)").run(guest.subject,Date.now()+60000);
  const sourcePolicy=createSourcePolicy(db,{getAdminSubject:()=>owner.subject}),history=createDemoHistory(fabricHistoryDb,{sourceSlug:fabric}),legacy=history.create(guest);
  let live=true,ready=true,calls=0;
  const auth={authenticate:async()=>{if(!live)throw Error("expired");return {...guest,dailyLimit:1};}};
  const secondary={slug:brain,origin:"https://github.com/ale4ko69/project-brain.git",ref:brainRef,knowledge:brainKnowledge,historyDb:brainHistoryDb,currentProof:()=>ready?{slug:brain,ref:brainRef,version:1,vectorProof:{fixture:"isolated"}}:null};
  const env={CHAT_AI_ENABLED:"true",DEMO_AI_POLICY_ACK:"public-fabric-and-project-brain-only",CHAT_AI_DAILY_REQUESTS:"1",CHAT_AI_PROVIDER:"fixture",CHAT_AI_MODEL:"fixture",CHAT_AI_ENDPOINT:"https://example.invalid/v1/chat/completions",CHAT_AI_API_KEY:"fixture-secret"};
  const chat=createDemoChat({db,knowledge,env,enableSecondSource:true,request:async(_url,opts)=>{calls++;const prompt=JSON.parse(JSON.parse(opts.body).messages[1].content);return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({text:"Synthetic grounded answer",citations:[prompt.evidence[0].path]})}}]}));}});
  const handler=createHandler({auth,knowledge,history,sourcePolicy,chat,secondary,sourceCounts:(slug)=>({indexedFiles:1,graphNodes:1,graphEdges:0,vectorCount:1,secret:"not returned"})});
  const headers=(source,revision)=>({"x-project-brain-source":source,"x-project-brain-ref":revision});
  async function post(url,body,selection={}){let status,raw;await handler({method:"POST",url,headers:{"content-type":"application/json",...selection},async *[Symbol.asyncIterator](){yield JSON.stringify(body);}},{setHeader(){},writeHead(code){status=code;},end(v){raw=v;}});return {status,body:JSON.parse(raw)};}
  const catalogue=(await post("/auth/demo/sources/available",{})).body.sources;assert.deepEqual(catalogue.map(s=>[s.slug,s.ref]),[[fabric,ref],[brain,brainRef]]);assert.equal(catalogue[1].counts.indexedFiles,1);assert(!JSON.stringify(catalogue).includes("secret"));
  assert.equal((await post("/auth/chats/list",{})).body.chats[0].id,legacy.id);
  assert.equal((await post("/auth/chats/list",{},headers(brain,brainRef))).body.chats.length,0);
  const newChat=(await post("/auth/chats/create",{},headers(brain,brainRef))).body.chat;
  assert.notEqual(newChat.id,legacy.id);
  assert.notEqual((await post("/auth/chats/get",{id:legacy.id},headers(brain,brainRef))).status,200);
  assert.notEqual((await post("/auth/chats/get",{id:newChat.id})).status,200);
  const ask=(id,mode="retrieval")=>({question:"orchid",mode,chatId:id,requestId:randomUUID()});
  assert.notEqual((await post("/search",ask(newChat.id),headers(brain,ref))).status,200);
  assert.notEqual((await post("/search",ask(legacy.id),headers("unknown",ref))).status,200);
  assert.notEqual((await post("/source/read",{path:fabric+"/README.md",ref:brainRef},headers(brain,brainRef))).status,200);
  const a=await post("/search",ask(legacy.id,"ai"),headers(fabric,ref));assert.equal(a.status,200);assert.equal(a.body.citations[0].path,fabric+"/README.md");
  const b=await post("/search",ask(newChat.id,"ai"),headers(brain,brainRef));assert.equal(b.status,429);assert.equal(calls,1);
  const c=await post("/search",ask(newChat.id),headers(brain,brainRef));assert.equal(c.status,200);assert(c.body.citations.every(x=>x.path.startsWith(brain+"/")&&x.ref===brainRef));
  assert.equal((await post("/source/read",{path:brain+"/README.md",ref:brainRef},headers(brain,brainRef))).status,200);
  ready=false;assert.deepEqual((await post("/auth/demo/sources/available",{})).body.sources.map(s=>s.slug),[fabric]);assert.notEqual((await post("/auth/chats/list",{},headers(brain,brainRef))).status,200);assert.equal((await post("/auth/chats/list",{})).status,200);
  ready=true;live=false;assert.notEqual((await post("/auth/chats/list",{},headers(brain,brainRef))).status,200);live=true;
  // Shared subject retrieval admission, not a new quota after switching.
  for(let i=0;i<8;i++){const isBrain=i%2===0;assert.equal((await post("/search",ask(isBrain?newChat.id:legacy.id),isBrain?headers(brain,brainRef):headers(fabric,ref))).status,200);}
  assert.equal((await post("/search",ask(newChat.id),headers(brain,brainRef))).status,429);
  assert.throws(()=>createHandler({auth,knowledge,history,sourcePolicy,chat,secondary:{...secondary,historyDb:fabricHistoryDb}}),/Separate secondary history/);
 }finally{db.close();otherDb.close();fabricHistoryDb.close();brainHistoryDb.close();}
});

test("secondary startup requires exact private artifact, source DB and strict vector proof; disabled or failed leaves primary untouched",async t=>{
 const fs=require("node:fs"),os=require("node:os"),path=require("node:path"),{createHash}=require("node:crypto"),{createKnowledge}=require("../runtime/knowledge"),{sourceManifest,storageDigest}=require("../shared/local-index-manifest"),{loadSecondaryRuntime}=require("../demo/secondary-runtime");
 const hash=b=>createHash("sha256").update(b).digest("hex"),root=fs.mkdtempSync(path.join(os.tmpdir(),"pb-secondary-start-")),dir=path.join(root,"stage");
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));fs.mkdirSync(dir,{mode:0o700});const file=path.join(dir,"knowledge.sqlite"),artifact=path.join(dir,"source-proof.json");
 const slug="project-brain",revision="a".repeat(40),namespace="pb-local-"+"1".repeat(16),content="Synthetic orchid public document.",files=[{relativePath:"README.md",content,hash:hash(content)}],pin={ref:revision,manifestDigest:sourceManifest(slug,files).digest,fileCount:1};
 const db=new DatabaseSync(file),vectorProof={version:1,namespace,slug,ref:revision,mode:"semantic-bge-small-en-v1.5",model:"Xenova/bge-small-en-v1.5",dimensions:384,chunkSize:1200,chunkStride:1000,count:1,snapshotDigest:"b".repeat(64),collectionIdentityHash:"c".repeat(64),bodyContract:"semantic-body-v2",artifactDigest:"d".repeat(64)};
 const vector={versionedSnapshot:true,bodyOnlySemantic:true,mode:vectorProof.mode,replace:async()=>{},search:async()=>[slug+"/README.md"]};
 const k=createKnowledge(db,{atomicLocal:true,vectorAdapter:vector});await k.index(slug,files,revision);const digest=storageDigest(db,slug);db.close();fs.chmodSync(file,0o600);
 const bytes=fs.readFileSync(file),proof={schemaVersion:1,source:slug,ref:revision,origin:"https://github.com/ale4ko69/project-brain.git",manifestDigest:pin.manifestDigest,storageDigest:digest,fileCount:1,namespace,vectorProof,db:{name:"knowledge.sqlite",bytes:bytes.length,sha256:hash(bytes)}};
 const proofBytes=Buffer.from(JSON.stringify(proof));fs.writeFileSync(artifact,proofBytes,{mode:0o600});
 const env={DEMO_SECONDARY_SOURCE_ENABLED:"true",AUTH_CENTER_ENABLED:"true",DEMO_SECONDARY_SOURCE_DIR:dir,DEMO_SECONDARY_SOURCE_REF:revision,DEMO_SECONDARY_SOURCE_PROOF_SHA256:hash(proofBytes),EMBEDDING_INTERNAL_HTTP_URL:"http://127.0.0.1:8092",CHROMA_INTERNAL_HTTP_URL:"http://127.0.0.1:8000"};
 let verified=0,failVector=false;
 const embeddingFactory=(_url,options)=>{assert.equal(options.strictArtifact,true);return {health:async()=>{},artifactDigest:vectorProof.artifactDigest};};
 const vectorFactory=(_url,options)=>{assert.equal(options.namespace,namespace);return {...vector,verifySnapshot:async(s,r,pages)=>{verified++;assert.equal(s,slug);assert.equal(r,revision);assert.deepEqual(pages,[{path:slug+"/README.md",content}]);if(failVector)throw Error("fixture mismatch");return vectorProof;}};};
 const options={env,root,pin,embeddingFactory,vectorFactory};
 assert.equal(await loadSecondaryRuntime({...options,env:{...env,DEMO_SECONDARY_SOURCE_ENABLED:"false"}}),null);assert.equal(verified,0);
 assert.equal(await loadSecondaryRuntime({...options,env:{...env,DEMO_SECONDARY_SOURCE_PROOF_SHA256:"e".repeat(64)}}),null);assert.equal(verified,0);
 failVector=true;assert.equal(await loadSecondaryRuntime(options),null);assert.equal(verified,1);assert(!fs.readdirSync(root).some(n=>n.endsWith(".sqlite")));
 failVector=false;const opened=await loadSecondaryRuntime(options);assert(opened,"verified startup must be available");try{
  assert.deepEqual(opened.counts,{indexedFiles:1,graphNodes:1,graphEdges:0,vectorCount:1});assert.equal(opened.currentProof().ref,revision);assert.equal(opened.knowledge.readIndexedFile(slug,slug+"/README.md",revision).ref,revision);
  const result=await opened.knowledge.search(slug,"orchid");assert.equal(result.retrievalStatus.vector,"ready");assert.equal(result.retrievalStatus.graph,"ready");assert.equal(result.citations[0].ref,revision);
  assert.deepEqual(fs.readFileSync(file),bytes);fs.appendFileSync(artifact," ");assert.equal(opened.currentProof(),null);
 }finally{opened.close();}
});
