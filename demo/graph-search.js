"use strict";
// Independent name/path/symbol retrieval derived only from the exact ready
// approved SQLite snapshot. Python declarations are parsed, never executed.
// JS/TS declarations are conservative syntax matches, not a full call graph.
const path=require("node:path"),{spawnSync}=require("node:child_process");
const {canonicalSourcePath}=require("../shared/source-access-policy");
const MAX_FILES=1000,MAX_BYTES=8*1024*1024,MAX_ENTRIES=24000;
const STOP=new Set("a an and are as at be by can could do does for from had has have how in is it of on or should that the their this to was were what when where which who why will with would you your about explain describe show tell does work works function file code source module project system please difference into uses using and also как что почему для это где какие какой какова ли где работает этого между".split(" "));
function words(v){return String(v||"").replace(/([a-z0-9])([A-Z])/g,"$1 $2").split(/[^\p{L}\p{N}]+/u).map(x=>x.toLowerCase()).filter(x=>x.length>=2&&x.length<=80);}
function terms(v){return [...new Set(words(v).filter(w=>!STOP.has(w)))].slice(0,16);}
function body(row,ref){if(typeof row?.content!=="string"||!row.content.startsWith("Source ref: "+ref+"\nSHA256: "))return null;const i=row.content.indexOf("\n\n");return i>=0?row.content.slice(i+2):null;}
function jsSymbols(content){const result=[];const lines=content.split("\n");for(let i=0;i<lines.length;i++){const line=lines[i];const m=/^\s*(?:(?:export|default|declare|abstract|async|public|private|protected|static)\s+)*(function\*?|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)\b/.exec(line)||/^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^;]*\)|[A-Za-z_$][\w$]*)\s*=>/.exec(line);if(m){result.push({name:m[2]||m[1],kind:m[2]?m[1]:"arrow-function",line:i+1,end:i+1});if(result.length>300)throw Error("JS declaration limit exceeded");}}return result;}
function parsePython(rows){
 if(!rows.length)return new Map();
 const command=process.platform==="win32"?"python":"python3";
 const response=spawnSync(command,[path.join(__dirname,"graph-symbols.py")],{input:JSON.stringify(rows.map(r=>({path:r.path,content:r.body}))),encoding:"utf8",timeout:10000,maxBuffer:8*1024*1024,windowsHide:true});
 if(response.status!==0||response.error)throw Error("Python AST parser unavailable");
 const data=JSON.parse(response.stdout);if(!Array.isArray(data)||data.length!==rows.length)throw Error("Invalid Python parser response");
 return new Map(data.map(r=>[r.path,r]));
}
function relativeModule(row,module,level,allPaths){
 const tail=module.replace(/\./g,"/");
 if(!tail||!/^[A-Za-z0-9_]+(?:\/[A-Za-z0-9_]+)*$/.test(tail))return null;
 const candidates=[];
 if(level>0){let dir=path.posix.dirname(row.path);for(let i=1;i<level;i++)dir=path.posix.dirname(dir);const base=path.posix.join(dir,tail);candidates.push(base+".py",base+"/__init__.py");}
 else for(const f of allPaths){if(f.endsWith("/"+tail+".py")||f.endsWith("/"+tail+"/__init__.py"))candidates.push(f);}
 const valid=[...new Set(candidates.filter(f=>allPaths.has(f)&&canonicalSourcePath(f)===canonicalSourcePath(row.path)))];return valid.length===1?valid[0]:null;
}
function createGraphSearch(db){
 db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS demo_graph_search USING fts5(slug UNINDEXED,ref UNINDEXED,file_path UNINDEXED,name,kind UNINDEXED,signature,terms,line UNINDEXED,end_line UNINDEXED); CREATE TABLE IF NOT EXISTS demo_graph_search_state(slug TEXT PRIMARY KEY,ref TEXT NOT NULL,entries INTEGER NOT NULL,python_parsed INTEGER NOT NULL,python_skipped INTEGER NOT NULL,files INTEGER NOT NULL,version INTEGER NOT NULL CHECK(version=1)); CREATE TABLE IF NOT EXISTS demo_graph_search_edges(slug TEXT NOT NULL,ref TEXT NOT NULL,source TEXT NOT NULL,target TEXT NOT NULL,kind TEXT NOT NULL,PRIMARY KEY(slug,ref,source,target,kind));");
 function ensure(slug,ref,scope,{transactionManaged=false,materialize=null}={}){
  if(typeof transactionManaged!=="boolean"||transactionManaged&&db.isTransaction!==true||materialize!==null&&typeof materialize!=="function")throw Error("Explicit caller transaction required");
  const prior=db.prepare("SELECT * FROM demo_graph_search_state WHERE slug=?").get(slug);
  if(prior?.ref===ref&&prior.version===1&&prior.entries===db.prepare("SELECT count(*) n FROM demo_graph_search WHERE slug=? AND ref=?").get(slug,ref).n)return prior;
  const rows=db.prepare("SELECT w.path,w.title,w.content,w.teams FROM demo_graph_nodes n JOIN wiki_search w ON w.path=n.file_path WHERE n.slug=? ORDER BY w.path LIMIT ?").all(slug,MAX_FILES+1);
  if(!rows.length||rows.length>MAX_FILES)throw Error("Graph snapshot file count outside bound");
  let bytes=0;const ready=[];
  for(const r of rows){if(!scope.canReadWikiRow(r)||canonicalSourcePath(r.path)!==slug)continue;const row=materialize?materialize(r):r;const content=body(row,ref);if(content===null)throw Error("Stale graph source content");bytes+=Buffer.byteLength(content);if(bytes>MAX_BYTES)throw Error("Graph snapshot byte bound");ready.push({...r,body:content});}
  const paths=new Set(ready.map(r=>r.path));if(!paths.size)throw Error("Graph snapshot unavailable");
  const py=parsePython(ready.filter(r=>r.path.endsWith(".py")));
  const records=[],edges=[];let pythonParsed=0,pythonSkipped=0;
  for(const r of ready){
   const filename=r.path.split("/").pop();const lines=r.body.split("\n");
   records.push({file:r.path,name:filename,kind:"file",signature:"",terms:words(r.path).join(" "),line:0,end:0});
   let symbols=[];const parsed=py.get(r.path);
   if(parsed){if(parsed.parsed)pythonParsed++;else pythonSkipped++;symbols=parsed.symbols||[];for(const imp of parsed.imports||[]){const target=relativeModule(r,imp.module,imp.level,paths);if(target&&target!==r.path)edges.push({source:r.path,target,kind:"python-import"});}}
   else if(/\.[cm]?[jt]sx?$/.test(r.path))symbols=jsSymbols(r.body);
   for(const item of symbols){if(typeof item.name!=="string"||!item.name||item.name.length>180||!Number.isSafeInteger(item.line)||item.line<1||item.line>lines.length)continue;
    const signature=lines[item.line-1].trim().slice(0,240);records.push({file:r.path,name:item.name,kind:item.kind,signature,terms:words(item.name+" "+r.path).join(" "),line:item.line,end:Number.isSafeInteger(item.end)?Math.min(lines.length,item.end):item.line});if(records.length>MAX_ENTRIES)throw Error("Graph entry limit");}
  }
  // Existing verified JS relative-import edges retained; no inferred calls.
  for(const e of db.prepare("SELECT source,target FROM demo_graph_edges WHERE slug=? LIMIT 5000").all(slug))if(paths.has(e.source)&&paths.has(e.target))edges.push({...e,kind:"relative-js-import"});
  if(!transactionManaged)db.exec("BEGIN IMMEDIATE");try{
   db.prepare("DELETE FROM demo_graph_search WHERE slug=?").run(slug);db.prepare("DELETE FROM demo_graph_search_edges WHERE slug=?").run(slug);
   const ins=db.prepare("INSERT INTO demo_graph_search(slug,ref,file_path,name,kind,signature,terms,line,end_line) VALUES(?,?,?,?,?,?,?,?,?)");
   for(const r of records)ins.run(slug,ref,r.file,r.name,r.kind,r.signature,r.terms,r.line,r.end);
   const add=db.prepare("INSERT OR IGNORE INTO demo_graph_search_edges VALUES(?,?,?,?,?)");for(const e of edges)add.run(slug,ref,e.source,e.target,e.kind);
   db.prepare("INSERT INTO demo_graph_search_state VALUES(?,?,?,?,?,?,1) ON CONFLICT(slug) DO UPDATE SET ref=excluded.ref,entries=excluded.entries,python_parsed=excluded.python_parsed,python_skipped=excluded.python_skipped,files=excluded.files,version=excluded.version").run(slug,ref,records.length,pythonParsed,pythonSkipped,ready.length);if(!transactionManaged)db.exec("COMMIT");
  }catch(e){if(!transactionManaged)db.exec("ROLLBACK");throw e;}
  return db.prepare("SELECT * FROM demo_graph_search_state WHERE slug=?").get(slug);
 }
 function search(slug,ref,question,scope,canRead,{materialize=null}={}){
  const state=ensure(slug,ref,scope,{materialize}),query=terms(question);
  if(!query.length)return {status:"ready",matches:[],edges:[],coverage:state};
  const expr=query.map(q=>'"'+q+'"').join(" OR ");
  const raw=db.prepare("SELECT file_path path,name,kind,signature,line,end_line FROM demo_graph_search WHERE demo_graph_search MATCH ? AND slug=? AND ref=? ORDER BY rank LIMIT 100").all(expr,slug,ref);
  const scored=raw.filter(r=>canRead(r.path)).map(r=>{
   const names=new Set(words(r.name)),paths=new Set(words(r.path)),overlap=query.filter(q=>names.has(q)).length,filepath=query.filter(q=>paths.has(q)).length;
   const actualCode=r.path.includes("/src/")?3:0,fixturePenalty=r.path.includes("/tests/fixtures/")?6:0;const score=overlap*4+filepath+(r.kind==="file"?0:2)+actualCode-fixturePenalty;return {...r,line:Number(r.line)||0,endLine:Number(r.end_line)||0,score};
  }).filter(r=>r.score>0).sort((a,b)=>b.score-a.score||Number(a.kind==="file")-Number(b.kind==="file")||a.path.localeCompare(b.path)||a.line-b.line);
  const matches=[],seen=new Set();for(const row of scored){if(seen.has(row.path))continue;seen.add(row.path);matches.push({...row,depth:0});if(matches.length>=8)break;}
  const edges=[];const candidatePaths=new Set(matches.map(r=>r.path));
  for(const m of [...matches]) {
   const rel=db.prepare("SELECT source,target,kind FROM demo_graph_search_edges WHERE slug=? AND ref=? AND (source=? OR target=?) ORDER BY source,target LIMIT 6").all(slug,ref,m.path,m.path);
   let expanded=0;for(const e of rel){if(!canRead(e.source)||!canRead(e.target))continue;edges.push(e);const other=e.source===m.path?e.target:e.source;if(!candidatePaths.has(other)&&expanded<2&&matches.length<12){candidatePaths.add(other);matches.push({path:other,kind:"related-file",name:other.split("/").pop(),line:0,endLine:0,signature:"",depth:1,score:Math.max(1,m.score-2)});expanded++;}}
  }
  return {status:"ready",matches,edges,coverage:state};
 }
 function edgesForPaths(slug,ref,paths,canRead){const set=new Set(paths),out=[],seen=new Set();for(const p of set){for(const e of db.prepare("SELECT source,target,kind FROM demo_graph_search_edges WHERE slug=? AND ref=? AND (source=? OR target=?) ORDER BY source,target LIMIT 12").all(slug,ref,p,p)){const k=e.source+"|"+e.target+"|"+e.kind;if(set.has(e.source)&&set.has(e.target)&&canRead(e.source)&&canRead(e.target)&&!seen.has(k)){seen.add(k);out.push(e);if(out.length>=30)return out;}}}return out;}
 return {search,edgesForPaths,reconcile:ensure};
}
function excerpt(row,ref,match,max=2000){const text=body(row,ref);if(text===null)return null;if(!match?.line)return row.content.slice(0,max);
 const lines=text.split("\n"),start=Math.max(0,match.line-4),end=Math.min(lines.length,Math.max(match.line+12,match.endLine||0),start+26);const prefix="Source ref: "+ref+"\nMatched source line "+match.line+" (bounded excerpt)\n\n";return prefix+lines.slice(start,end).join("\n").slice(0,max-prefix.length);}
module.exports={createGraphSearch,body,excerpt,terms};
