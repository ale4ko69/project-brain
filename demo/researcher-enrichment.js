"use strict";
const slug="ai-agent-fabric";
function createManualEnrichment(db,{knowledge,researcher,clock=Date.now}={}){
 db.exec("CREATE TABLE IF NOT EXISTS demo_generated_file_notes(path TEXT PRIMARY KEY,source_ref TEXT NOT NULL,content_hash TEXT NOT NULL,summary TEXT NOT NULL,citations_json TEXT NOT NULL,provider TEXT NOT NULL,model TEXT NOT NULL,generated_at INTEGER NOT NULL)");
 function candidates(ref){
  const raw=db.prepare("SELECT path,substr(content,1,256) AS header FROM wiki_search WHERE path LIKE ? AND category=? ORDER BY path").all(slug+"/%",slug);
  return raw.flatMap(row=>{const match=/^Source ref: ([a-f0-9]{40,64})\nSHA256: ([a-f0-9]{64})\n\n/.exec(row.header||"");if(!match||match[1]!==ref)return [];return [{path:row.path,hash:match[2]}];});
 }
 function plan(){const cp=knowledge.checkpoint.get(slug);if(cp?.state!=="ready")throw Error("Approved snapshot unavailable");const rows=candidates(cp.ref);const previous=new Map(db.prepare("SELECT path,content_hash FROM demo_generated_file_notes WHERE path LIKE ?").all(slug+"/%").map(r=>[r.path,r.content_hash]));return {ref:cp.ref,changed:rows.filter(r=>previous.get(r.path)!==r.hash),unchanged:rows.filter(r=>previous.get(r.path)===r.hash).length};}
 async function enrich({approved=false,count=1,sourceAllowed=()=>false}={}){
  if(approved!==true||!sourceAllowed()||!researcher||!Number.isSafeInteger(count)||count<1||count>5)throw Error("Explicit bounded manual Researcher enrichment required");
  const p=plan(),written=[];for(const item of p.changed.slice(0,count)){
   const current=()=>sourceAllowed()&&knowledge.checkpoint.get(slug)?.state==="ready"&&knowledge.checkpoint.get(slug)?.ref===p.ref&&candidates(p.ref).some(x=>x.path===item.path&&x.hash===item.hash);
   if(!current())throw Error("Source changed");
   const result=await researcher.analyze("Create a concise technical note from this indexed source excerpt. Describe its purpose and verified behavior; mark omitted or uncertain content. Do not invent implementation details.",{operatorApproved:true,sourceAllowed:current,indexedFile:{path:item.path,ref:p.ref}});
   if(!current()||result.status!=="generated-analysis"||!result.citations.includes(item.path)||result.citations.some(x=>x!==item.path))throw Error("Generated note not grounded in approved file");
   db.prepare("INSERT INTO demo_generated_file_notes VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(path) DO UPDATE SET source_ref=excluded.source_ref,content_hash=excluded.content_hash,summary=excluded.summary,citations_json=excluded.citations_json,provider=excluded.provider,model=excluded.model,generated_at=excluded.generated_at").run(item.path,p.ref,item.hash,result.analysis,JSON.stringify(result.citations),result.provider,result.model,clock());
   written.push(item.path);
  }
  return {status:"complete",source:slug,ref:p.ref,written:written.length,remaining:Math.max(0,p.changed.length-written.length),unchanged:p.unchanged};
 }
 return {plan,enrich};
}
module.exports={createManualEnrichment};
