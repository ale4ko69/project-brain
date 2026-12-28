"use strict";
const {DatabaseSync}=require("node:sqlite");
const {createHash}=require("node:crypto");
const {updateWikiIndex}=require("../researcher/src/pipeline/incremental-wiki-index");
const {retrieveAuthorizedWiki}=require("./fts");const {createGraphSearch,createLocalGraphParseCache,jsImports,resolveJsImports,body,excerpt}=require("./graph-search");
const {createKnowledgeCheckpoint}=require("../shared/knowledge-checkpoint");
const {sourceManifest,createLocalIndexManifest,materializer}=require("../shared/local-index-manifest");
const {createSourceAccessPolicy}=require("../shared/source-access-policy");
// Dedicated demo database, never the original production schema or baseline DB.
// Module graph: relative JS/TS import/require relationships only; not a call graph.
function lexicalVector(text){
 const vector=Array(256).fill(0);
 for(const word of text.toLowerCase().match(/[\p{L}\p{N}_-]{2,}/gu)||[]){
  const hash=createHash("sha256").update(word).digest();
  vector[hash.readUInt16BE(0)%256]+=hash[2]&1?1:-1;
 }
 const norm=Math.hypot(...vector);if(!norm)vector[0]=1;
 return norm?vector.map(v=>v/norm):vector;
}
function prepareSnapshot(slug,files,ref,{skipEdges=false}={}){
 if(!Array.isArray(files)||files.length>1000||files.reduce((n,f)=>n+Buffer.byteLength(f.content),0)>8*1024*1024)throw Error("Demo source budget exceeded; no partial index");
 const nodes=files.map(f=>({id:slug+"/"+f.relativePath,file_path:slug+"/"+f.relativePath}));
 const edges=skipEdges?[]:resolveJsImports(files.map(f=>({path:f.relativePath,body:f.content})),r=>/\.[cm]?[jt]sx?$/.test(r.path)?jsImports(r.body):[]).map(e=>({source:slug+"/"+e.source,target:slug+"/"+e.target}));
 const pages=files.map(f=>({path:slug+"/"+f.relativePath,title:f.relativePath,category:slug,teams:",demo,",content:"Source ref: "+ref+"\nSHA256: "+f.hash+"\n\n"+f.content}));
 return {pages,nodes,edges};
}
function createKnowledge(db,{vectorAdapter,vectorDisabled=false,atomicLocal=false,repinTransaction=null,initialPublication=null}={}){
 if(typeof vectorDisabled!=="boolean"||vectorDisabled&&vectorAdapter||typeof atomicLocal!=="boolean"||atomicLocal&&!vectorDisabled&&vectorAdapter?.versionedSnapshot!==true)throw Error("Local atomic indexing requires an immutable versioned vector adapter or disabled vectors");
 db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS wiki_search USING fts5(path,title,category,content,teams UNINDEXED); CREATE TABLE IF NOT EXISTS wiki_page_hashes (path TEXT PRIMARY KEY,hash TEXT NOT NULL); CREATE TABLE IF NOT EXISTS demo_graph_nodes(id TEXT PRIMARY KEY,slug TEXT NOT NULL,file_path TEXT NOT NULL); CREATE TABLE IF NOT EXISTS demo_graph_edges(slug TEXT NOT NULL,source TEXT NOT NULL,target TEXT NOT NULL,PRIMARY KEY(slug,source,target));");
 if(repinTransaction!==null&&(!atomicLocal||(!vectorDisabled&&(typeof repinTransaction.verifyPrior!=="function"||typeof repinTransaction.verifyStaged!=="function"))||typeof repinTransaction.bindLease!=="function"||typeof repinTransaction.publish!=="function"))throw Error("Private atomic repin transaction required");
 if(initialPublication!==null&&(!atomicLocal||repinTransaction||typeof initialPublication.guard!=="function"||typeof initialPublication.staged!=="function"||typeof initialPublication.publish!=="function"))throw Error("Private initial publication required");
 const checkpoint=createKnowledgeCheckpoint(db),graphSearch=createGraphSearch(db,{localRelations:atomicLocal}),manifestStore=atomicLocal?createLocalIndexManifest(db):null,parseCache=atomicLocal?createLocalGraphParseCache(db):null;
 function scope(slug){return createSourceAccessPolicy({principalId:"demo-reviewer",teamKeys:["demo"],sources:checkpoint.readySources([{slug,enabled:true,teamKeys:["demo"]}])});}
 function replaceGraph(slug,snapshot,{transactionManaged=false}={}){
  if(transactionManaged&&!db.isTransaction)throw Error("Explicit caller transaction required");
  if(!transactionManaged)db.exec("BEGIN IMMEDIATE");
  try{
   db.prepare("DELETE FROM demo_graph_search_state WHERE slug=?").run(slug);db.prepare("DELETE FROM demo_graph_search WHERE slug=?").run(slug);db.prepare("DELETE FROM demo_graph_search_edges WHERE slug=?").run(slug);db.prepare("DELETE FROM demo_graph_edges WHERE slug=?").run(slug);db.prepare("DELETE FROM demo_graph_nodes WHERE slug=?").run(slug);
   for(const n of snapshot.nodes)db.prepare("INSERT INTO demo_graph_nodes VALUES(?,?,?)").run(n.id,slug,n.file_path);
   for(const e of snapshot.edges)db.prepare("INSERT OR IGNORE INTO demo_graph_edges VALUES(?,?,?)").run(slug,e.source,e.target);
   if(!transactionManaged)db.exec("COMMIT");
  }catch(e){if(!transactionManaged)db.exec("ROLLBACK");throw e;}
 }
 async function index(slug,files,ref,{signal=null,authorize=()=>true}={}){
  const guard=()=>{if(signal?.aborted||authorize()!==true)throw Error("Index stage approval changed");};guard();
  const snapshot=prepareSnapshot(slug,files,ref,{skipEdges:atomicLocal});
  if(!vectorAdapter&&!vectorDisabled)throw Error("Private Chroma adapter required");
  if(atomicLocal){
   const manifest=sourceManifest(slug,files),wikiPages=snapshot.pages.map((page,i)=>({...page,content:files[i].content})),candidateMaterialize=materializer(slug,ref,manifest.entries);
   return checkpoint.publishLocal({slug,ref,...(repinTransaction?{onLease:repinTransaction.bindLease}:{}),
    stage:async({previous})=>{
     if(initialPublication){if(previous||initialPublication.guard({slug,ref,manifest})!==true)throw Error("Initial source approval changed");}
     manifestStore.assertSameRef(slug,ref,manifest);
     if(!vectorDisabled){
      let previousPages=null,previousProof=null;
      if((vectorAdapter.bodyOnlySemantic===true||repinTransaction)&&previous?.ref&&previous.ref!==ref){
       const materialize=manifestStore.publishedMaterializer(slug,previous.ref),state=manifestStore.status(slug);
       if(materialize&&state?.ref===previous.ref){
        const rows=db.prepare("SELECT path,title,content,teams,category FROM wiki_search WHERE path LIKE ? ORDER BY path LIMIT 1001").all(slug+"/%");
        const approved=rows.map(row=>materialize(row));if(approved.length===state.fileCount&&approved.every(Boolean))previousPages=vectorAdapter.bodyOnlySemantic===true?approved.map(row=>({...row,content:body(row,previous.ref)})):approved;
       }
      }
      if(repinTransaction){if(!previousPages||!previous?.ref)throw Error("Approved prior indexed snapshot required");previousProof=await repinTransaction.verifyPrior({slug,ref:previous.ref,pages:previousPages});if(!previousProof)throw Error("Verified prior vector proof required");}
      if(vectorAdapter.bodyOnlySemantic===true)await vectorAdapter.replace(slug,ref,wikiPages,{previousRef:previousPages?previous.ref:null,previousPages,previousProof,signal,authorize});
      else await vectorAdapter.replace(slug,ref,snapshot.pages,{signal,authorize});
      guard();if(repinTransaction)await repinTransaction.verifyStaged({slug,ref,pages:vectorAdapter.bodyOnlySemantic===true?wikiPages:snapshot.pages});
     }
     if(initialPublication){await initialPublication.staged({slug,ref,pages:vectorAdapter?.bodyOnlySemantic===true?wikiPages:snapshot.pages});if(initialPublication.guard({slug,ref,manifest})!==true)throw Error("Initial source approval changed");}
     return {ref,complete:true};
    },
    publish:({previous})=>{guard();
     if(initialPublication&&(previous||initialPublication.guard({slug,ref,manifest})!==true))throw Error("Initial source approval changed");
     // Reuse a verified identical SQLite snapshot; vector stage has independently
     // verified or rebuilt the exact immutable collection for this source/ref.
     if(!repinTransaction&&previous?.ref===ref&&graphSearch.relationCoverage(slug,ref)&&graphSearch.tsCoverage(slug,ref)&&(!parseCache.astEnabled||!files.some(f=>/\.[cm]?[jt]sx?$/.test(f.relativePath))||graphSearch.jsAstCoverage(slug,ref))&&manifestStore.canReuse(slug,ref,manifest))return {ref,complete:true};
     const ftsDelta=updateWikiIndex(db,slug,wikiPages,{complete:true,transactionManaged:true,verifyExisting:true});
     const parsed=parseCache.prepare(slug,ref,files);
     replaceGraph(slug,{...snapshot,edges:parsed.edges},{transactionManaged:true});
     // Candidate scope comes from the explicit approved source, not from the
     // still-current old checkpoint. It is used only inside the publication tx.
     const candidateScope=createSourceAccessPolicy({principalId:"local-owner",teamKeys:["demo"],sources:[{slug,enabled:true,teamKeys:["demo"]}]});
     graphSearch.reconcile(slug,ref,candidateScope,{transactionManaged:true,materialize:candidateMaterialize,localDescriptors:parsed.descriptors});
     manifestStore.publish(slug,ref,manifest,previous?.ref,ftsDelta);
     if(initialPublication){const result=initialPublication.publish({slug,ref,manifest});if(result?.then||!db.isTransaction)throw Error("Invalid private initial publication");}
     if(repinTransaction){const result=repinTransaction.publish({slug,ref,manifest,previous});if(result?.then||!db.isTransaction)throw Error("Invalid private repin publication");}
     return {ref,complete:true};
    }
   });
  }
  return checkpoint.reconcile({slug,ref,snapshot:[snapshot],vectorDisabled,stores:{
   wiki:async()=>{updateWikiIndex(db,slug,snapshot.pages,{complete:true});return {ref,complete:true};},
   graph:async()=>{replaceGraph(slug,snapshot);return {ref,complete:true};},
   ...(vectorDisabled?{}:{vector:async()=>{await vectorAdapter.replace(slug,ref,snapshot.pages,{signal,authorize});return {ref,complete:true};}})
  }});
 }
 async function search(slug,question,{authorized=()=>true,signal=null,vectorProof=null}={}){
  const revision=checkpoint.get(slug)?.ref;
  const unavailable=()=>({status:"unavailable",citations:[],graph:[],answer:null});
  const before=scope(slug);if(signal?.aborted||!before.permittedSourceSlugs.length||!await authorized()||signal?.aborted)return unavailable();
  const materialize=atomicLocal?manifestStore.publishedMaterializer(slug,revision):null;
  if(atomicLocal&&!materialize)return unavailable();
  const rows=retrieveAuthorizedWiki(db,question,before,{limit:8,maxBytes:65536,materialize}).filter(r=>body(r,revision)!==null);
  let hits=[],vectorStatus=vectorDisabled?"unavailable":"ready";if(!vectorDisabled)try{hits=await vectorAdapter.search(slug,question,revision,{signal,...(vectorProof!==null?{proof:vectorProof}:{})});}catch{vectorStatus="unavailable";}
  const final=scope(slug);if(signal?.aborted||!final.permittedSourceSlugs.length||checkpoint.get(slug)?.ref!==revision||!await authorized()||signal?.aborted)return unavailable();
  const cache=new Map();const read=p=>{if(typeof p!=="string"||!final.canReadPath(p)||!p.startsWith(slug+"/"))return null;if(cache.has(p))return cache.get(p);const raw=db.prepare("SELECT path,title,content,teams FROM wiki_search WHERE path=?").get(p);const row=raw&&final.canReadWikiRow(raw)?materialize?materialize(raw):raw:null;const usable=row&&body(row,revision)!==null?row:null;cache.set(p,usable);return usable;};
  const candidates=new Map(),lists={fts:[],vector:[],graph:[]};
  function add(p,channel,match=null){const row=read(p);if(!row)return;let c=candidates.get(p);if(!c){c={row,ranks:{},match:null};candidates.set(p,c);}if(c.ranks[channel]==null){lists[channel].push(p);c.ranks[channel]=lists[channel].length;}if(match&&!c.match)c.match=match;}
  for(const r of rows)add(r.path,"fts");
  for(const p of Array.isArray(hits)?hits.slice(0,30):[])add(p,"vector");
  let gs={status:"unavailable",matches:[],edges:[]};
  try{gs=graphSearch.search(slug,revision,question,final,p=>Boolean(read(p)),{materialize});for(const m of gs.matches)add(m.path,"graph",m);}catch{/* Honest degraded retrieval, never fabricated graph evidence. */}
  if(signal?.aborted||checkpoint.get(slug)?.state!=="ready"||checkpoint.get(slug)?.ref!==revision)return unavailable();
  const picked=[],seen=new Set();
  function take(p){if(p&&picked.length<8&&!seen.has(p)&&candidates.has(p)){seen.add(p);picked.push(p);}}
  // Preserve strongest independent channel candidates, with reserved graph-only room.
  take(lists.fts[0]);take(lists.vector.find(p=>!seen.has(p)));
  take(lists.graph.find(p=>!seen.has(p)&&candidates.get(p).match?.depth===0&&!candidates.get(p).ranks.fts&&!candidates.get(p).ranks.vector)||lists.graph.find(p=>!seen.has(p)&&candidates.get(p).match?.depth===0));
  take(lists.graph.find(p=>!seen.has(p)&&candidates.get(p).match?.depth===0&&!candidates.get(p).ranks.fts&&!candidates.get(p).ranks.vector));
  const ranked=[...candidates.entries()].sort((a,b)=>Object.values(b[1].ranks).reduce((n,r)=>n+1/(30+r),0)-Object.values(a[1].ranks).reduce((n,r)=>n+1/(30+r),0)||a[0].localeCompare(b[0]));
  for(const [p] of ranked)take(p);
  const citations=picked.map(p=>{const c=candidates.get(p),m=c.match;const snippet=excerpt(c.row,revision,m,2000);return {path:p,title:c.row.title,excerpt:snippet,ref:revision,channels:Object.keys(c.ranks),...(m?.line?{symbol:{name:m.name,kind:m.kind,line:m.line}}:{})};}).filter(c=>typeof c.excerpt==="string");
  let graph=[];if(gs.status==="ready")graph=graphSearch.edgesForPaths(slug,revision,citations.map(c=>c.path),p=>Boolean(read(p)));
  const graphContext={symbols:citations.filter(c=>c.symbol).slice(0,6).map(c=>({path:c.path,...c.symbol})),relations:graph.slice(0,8)};
  if(signal?.aborted||checkpoint.get(slug)?.state!=="ready"||checkpoint.get(slug)?.ref!==revision||!await authorized()||signal?.aborted)return unavailable();
  return {status:"retrieval-only",answer:null,citations,graph,graphContext,...(atomicLocal?{symbolRelations:gs.status==="ready"?graphSearch.symbolRelationsForPaths(slug,revision,citations.map(c=>c.path),p=>Boolean(read(p))).map(r=>({...r,ref:revision})):[],symbolRelationCoverage:gs.status==="ready"?graphSearch.relationCoverage(slug,revision):null,tsRelationCoverage:gs.status==="ready"?graphSearch.tsCoverage(slug,revision):null,jsAstCoverage:gs.status==="ready"?graphSearch.jsAstCoverage(slug,revision):null}:{}),retrievalSources:lists,retrievalStatus:{fts:"ready",vector:vectorStatus,graph:gs.status},vectorMode:vectorDisabled?"disabled (FTS and graph only)":vectorAdapter.mode||"injected"};
 }
 function readIndexedFile(slug,requestedPath,ref){
  const state=checkpoint.get(slug);
  if(state?.state!=="ready"||typeof ref!=="string"||state.ref!==ref||typeof requestedPath!=="string"||requestedPath.length>512)throw Error("Indexed source unavailable");
  const permitted=scope(slug);
  if(!permitted.canReadPath(requestedPath))throw Error("Indexed source unavailable");
  const raw=db.prepare("SELECT path,title,content,teams FROM wiki_search WHERE path=?").get(requestedPath);
  if(!raw||!permitted.canReadWikiRow(raw))throw Error("Indexed source unavailable");
  const materialize=atomicLocal?manifestStore.publishedMaterializer(slug,ref):null,row=atomicLocal?materialize?.(raw):raw;
  if(!row||typeof row.content!=="string"||body(row,ref)===null)throw Error("Indexed source unavailable");
  // Read only the stored approved snapshot; no filesystem, Git or external read.
  const cap=64*1024;let text=row.content;
  if(Buffer.byteLength(text,"utf8")>cap){let end=Math.min(text.length,cap);while(Buffer.byteLength(text.slice(0,end),"utf8")>cap)end=Math.floor(end*.9);text=text.slice(0,end);}
  return {path:row.path,title:row.title,ref,text,truncated:text.length!==row.content.length,snapshotLineStart:1,snapshotLineEnd:text.split("\n").length,kind:"indexed-snapshot"};
 }
 return {index,search,checkpoint,readIndexedFile,...(atomicLocal?{indexManifest:slug=>{const status=manifestStore.status(slug);return status?{...status,graphParse:parseCache.status(slug,status.ref)}:null;}}:{})};
}
module.exports={createKnowledge,prepareSnapshot,lexicalVector};