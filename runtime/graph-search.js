"use strict";
// Independent name/path/symbol retrieval derived only from the exact ready
// approved SQLite snapshot. Python declarations are parsed, never executed.
// JS/TS declarations are conservative syntax matches, not a full call graph.
const path=require("node:path"),{spawnSync}=require("node:child_process"),{createHash}=require("node:crypto");
const {canonicalSourcePath}=require("../shared/source-access-policy"),jsAst=require("./graph-js-ast");
const MAX_FILES=1000,MAX_BYTES=8*1024*1024,MAX_ENTRIES=24000;
const STOP=new Set("a an and are as at be by can could do does for from had has have how in is it of on or should that the their this to was were what when where which who why will with would you your about explain describe show tell does work works function file code source module project system please difference into uses using and also как что почему для это где какие какой какова ли где работает этого между".split(" "));
function words(v){return String(v||"").replace(/([a-z0-9])([A-Z])/g,"$1 $2").split(/[^\p{L}\p{N}]+/u).map(x=>x.toLowerCase()).filter(x=>x.length>=2&&x.length<=80);}
function terms(v){return [...new Set(words(v).filter(w=>!STOP.has(w)))].slice(0,16);}
function body(row,ref){if(typeof row?.content!=="string"||!row.content.startsWith("Source ref: "+ref+"\nSHA256: "))return null;const i=row.content.indexOf("\n\n");return i>=0?row.content.slice(i+2):null;}
function jsSymbols(content){const result=[];const lines=content.split("\n");for(let i=0;i<lines.length;i++){const line=lines[i];const m=/^\s*(?:(?:export|default|declare|abstract|async|public|private|protected|static)\s+)*(function\*?|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)\b/.exec(line)||/^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^;]*\)|[A-Za-z_$][\w$]*)\s*=>/.exec(line);if(m){result.push({name:m[2]||m[1],kind:m[2]?m[1]:"arrow-function",line:i+1,end:i+1});if(result.length>300)throw Error("JS declaration limit exceeded");}}return result;}
// A deliberately narrow declaration grammar, not a TypeScript parser. Only
// files containing simple top-level class/interface declarations are eligible.
// Unsupported lexical forms (including templates, regex, generics, JSX) give
// no relationship evidence. Never evaluate source or resolve external names.
function tsDeclarations(content){
 const skipped={eligible:false,relations:[],observed:0,unresolved:0},tokens=[];
 if(content.length>256*1024)return skipped;
 let at=0,line=1,column=0;
 function consume(raw){const parts=raw.split("\n");line+=parts.length-1;column=parts.length>1?parts.at(-1).length:column+raw.length;at+=raw.length;}
 while(at<content.length){
  const rest=content.slice(at),space=/^[ \t\r\n]+/.exec(rest);
  if(space){consume(space[0]);continue;}
  if(rest.startsWith("//")){consume(rest.match(/^[^\n]*/)[0]);continue;}
  if(rest.startsWith("/*")){const end=rest.indexOf("*/",2);if(end<0)return skipped;consume(rest.slice(0,end+2));continue;}
  const quote=rest[0];
  if(quote==="'"||quote==='"'){
   let end=1;while(end<rest.length&&rest[end]!==quote){if(rest[end]==="\n"||rest[end]==="\r"||rest[end]==="\\")return skipped;end++;}
   if(end>=rest.length)return skipped;tokens.push({v:"<string>",line,column});consume(rest.slice(0,end+1));
  }else{
   const name=/^[A-Za-z_][A-Za-z0-9_]{0,179}(?![A-Za-z0-9_$])/.exec(rest),number=/^[0-9]+/.exec(rest);
   const raw=name?.[0]||number?.[0]||(/^[{}()[\],;:=?.+*!&|%^-]/.test(rest)?rest[0]:null);
   if(!raw)return skipped;tokens.push({v:raw,line,column});consume(raw);
  }
  if(tokens.length>20000)return skipped;
 }
 const ident=t=>t&&/^[A-Za-z_][A-Za-z0-9_]{0,179}$/.test(t.v)&&!new Set("class interface implements extends export default abstract declare namespace module type enum function const let var import from as private protected public static constructor new return this super if else for while switch case break continue do try catch finally throw await yield null true false void typeof any unknown never number boolean string symbol object undefined readonly keyof infer satisfies in".split(" ")).has(t.v);
 let i=0;const declarations=new Map(),candidates=[];
 while(i<tokens.length){
  if(tokens[i].v===";"){i++;continue;}
  if(tokens[i].v==="export")i++;
  const kind=tokens[i++]?.v,name=tokens[i++];
  if(!["class","interface"].includes(kind)||!ident(name)||declarations.has(name.v))return skipped;
  declarations.set(name.v,{kind,line:name.line});
  if(kind==="class"&&tokens[i]?.v==="implements"){
   i++;
   for(;;){const target=tokens[i++];if(!ident(target))return skipped;candidates.push({sourceSymbol:name.v,sourceLine:name.line,line:target.line,column:target.column,targetSymbol:target.v});if(candidates.length>600)return skipped;if(tokens[i]?.v!==",")break;i++;}
  }
  if(tokens[i++]?.v!=="{")return skipped;
  const stack=["}"],pairs={"{":"}","(":")","[":"]"};
  while(stack.length&&i<tokens.length){const v=tokens[i++].v;if(Object.hasOwn(pairs,v))stack.push(pairs[v]);else if(["}",")","]"].includes(v)&&stack.pop()!==v)return skipped;}
  if(stack.length)return skipped;
 }
 const relations=[];let unresolved=0;
 for(const candidate of candidates){const target=declarations.get(candidate.targetSymbol);if(target?.kind!=="interface"){unresolved++;continue;}relations.push({...candidate,targetLine:target.line});}
 return {eligible:true,relations,observed:candidates.length,unresolved};
}
// Relative imports are syntax descriptors; their targets are resolved against
// the current approved path universe, never cached from an earlier revision.
function jsImports(content){
 const pattern=/(?:\b(?:import|export)\s+[^;\n]*?\bfrom\s*|\bimport\s*|\brequire\s*\(\s*)["'](\.[^"'\n]+)["']/g;
 return [...content.matchAll(pattern)].map(m=>m[1]);
}
function resolveJsImports(rows,importsFor){
 const names=new Set(rows.map(r=>r.path)),edges=[];
 for(const row of rows)for(const specifier of importsFor(row)){
  const base=path.posix.normalize(path.posix.join(path.posix.dirname(row.path),specifier));
  if(base.startsWith("../"))continue;
  const resolved=[base,...[".js",".mjs",".cjs",".ts",".tsx",".jsx","/index.js","/index.ts"].map(e=>base+e)].find(x=>names.has(x));
  if(resolved)edges.push({source:row.path,target:resolved});
 }
 return edges;
}
function parsePython(rows,{relations=false}={}){
 if(!rows.length)return new Map();
 const command=process.platform==="win32"?"python":"python3";
 const response=spawnSync(command,[path.join(__dirname,"graph-symbols.py"),...(relations?["--relations"]:[])],{input:JSON.stringify(rows.map(r=>({path:r.path,content:r.body}))),encoding:"utf8",timeout:10000,maxBuffer:8*1024*1024,windowsHide:true});
 if(response.status!==0||response.error)throw Error("Python AST parser unavailable");
 const data=JSON.parse(response.stdout);if(!Array.isArray(data)||data.length!==rows.length)throw Error("Invalid Python parser response");
 return new Map(data.map(r=>[r.path,r]));
}
// Local-only, derived parser output cache. Version is bumped whenever syntax
// extraction/descriptor semantics change. Python interpreter version is included
// because AST grammar differs by runtime. No path, ref, or resolved edge in key.
const digest=v=>createHash("sha256").update(v).digest("hex");
const parserVersion="graph-descriptors-v1";
function pythonVersion(){
 const result=spawnSync(process.platform==="win32"?"python":"python3",["--version"],{encoding:"utf8",timeout:3000,maxBuffer:1024,windowsHide:true});
 if(result.status!==0||result.error)throw Error("Python AST parser unavailable");
 const version=(result.stdout||result.stderr||"").trim();
 if(!/^Python \d+\.\d+\.\d+(?:[a-z0-9.+-]*)$/.test(version))throw Error("Python AST parser version unavailable");
 return version;
}
function validDescriptor(value,kind,body){
 if(!value||typeof value!=="object"||typeof value.parsed!=="boolean"||!Array.isArray(value.symbols)||!Array.isArray(value.imports)||value.symbols.length>300||value.imports.length>MAX_BYTES)return false;
 const lines=body.split("\n").length;
 if(!value.symbols.every(x=>x&&typeof x.name==="string"&&x.name.length>0&&typeof x.kind==="string"&&Number.isSafeInteger(x.line)&&x.line>=1&&x.line<=lines&&Number.isSafeInteger(x.end)&&x.end>=x.line&&x.end<=lines))return false;
 if(kind==="js"||kind==="ts"){
  const basic=value.parsed&&value.imports.every(x=>typeof x==="string"&&x.startsWith(".")&&x.length<=MAX_BYTES);
  if(kind==="js")return basic;
  const t=value.ts,vline=n=>Number.isSafeInteger(n)&&n>=1&&n<=lines,vname=n=>typeof n==="string"&&/^[A-Za-z_][A-Za-z0-9_]{0,179}$/.test(n);
  return basic&&t&&typeof t.eligible==="boolean"&&Array.isArray(t.relations)&&t.relations.length<=600&&Number.isSafeInteger(t.observed)&&t.observed>=0&&t.observed<=600&&Number.isSafeInteger(t.unresolved)&&t.unresolved>=0&&t.observed===t.unresolved+t.relations.length&&(t.eligible||t.observed===0)&&t.relations.every(r=>r&&vname(r.sourceSymbol)&&vname(r.targetSymbol)&&vline(r.sourceLine)&&vline(r.line)&&vline(r.targetLine)&&Number.isSafeInteger(r.column)&&r.column>=0&&r.column<=MAX_BYTES);
 }
 const validLine=n=>Number.isSafeInteger(n)&&n>=1&&n<=lines,validName=n=>typeof n==="string"&&n.length>0&&n.length<=180,validKind=k=>["class","function","async-function"].includes(k),validExport=x=>x&&validName(x.name)&&validKind(x.kind)&&validLine(x.line),validTarget=x=>validExport(x)||Boolean(x&&validName(x.name)&&typeof x.module==="string"&&x.module.length<=180&&Number.isSafeInteger(x.level)&&x.level>0&&validLine(x.line));
 const coverage=value.relationCoverage;
 return value.imports.length<=300&&value.imports.every(x=>x&&typeof x.module==="string"&&Number.isSafeInteger(x.level)&&x.level>=0&&validLine(x.line))&&Array.isArray(value.exports)&&value.exports.length<=300&&value.exports.every(validExport)&&Array.isArray(value.relations)&&value.relations.length<=600&&value.relations.every(x=>x&&["python-static-call","python-static-inheritance"].includes(x.kind)&&validName(x.sourceSymbol)&&validLine(x.sourceLine)&&validLine(x.line)&&Number.isSafeInteger(x.column)&&x.column>=0&&validTarget(x.target))&&coverage&&["calls","inheritance","dynamic","unresolved"].every(k=>Number.isSafeInteger(coverage[k])&&coverage[k]>=0)&&coverage.calls+coverage.inheritance===coverage.dynamic+coverage.unresolved+value.relations.length;
}
function createLocalGraphParseCache(db){
 const astEnabled=process.env.PROJECT_BRAIN_JS_AST_ENABLED==="true";
 db.exec("CREATE TABLE IF NOT EXISTS local_graph_parse_cache(slug TEXT NOT NULL,parser TEXT NOT NULL,body_hash TEXT NOT NULL,payload TEXT NOT NULL,payload_hash TEXT NOT NULL,PRIMARY KEY(slug,parser,body_hash)); CREATE TABLE IF NOT EXISTS local_graph_parse_stats(slug TEXT PRIMARY KEY,ref TEXT NOT NULL,parsed INTEGER NOT NULL,reused INTEGER NOT NULL,skipped INTEGER NOT NULL)");
 function prepare(slug,ref,files){
  if(!db.isTransaction)throw Error("Local graph cache requires publication transaction");
  const rows=files.map(f=>({path:f.relativePath,body:f.content})),kind=r=>r.path.endsWith(".py")?"py":/\.[cm]?ts$/.test(r.path)?"ts":/\.[cm]?[jt]sx?$/.test(r.path)?"js":null;
  const pyVersion=rows.some(r=>kind(r)==="py")?pythonVersion():null;
  const versions={js:parserVersion+":js",ts:"graph-ts-declarations-v1",py:"graph-descriptors-v2:py:"+pyVersion};
  const groups=new Map(),byPath=new Map(),currentKeys=new Set(),astParser=astEnabled?jsAst.getParser():null;
  for(const r of rows){
   const k=kind(r);if(!k)continue;
   const parser=versions[k]+(astParser&&k!=="py"?":babel-"+jsAst.VERSION+":v1:"+jsAst.mode(r.path):""),bodyHash=digest(r.body),key=parser+"|"+bodyHash;
   if(!groups.has(key))groups.set(key,{...r,k,parser,bodyHash,paths:[]});groups.get(key).paths.push(r.path);
  }
  const lookup=db.prepare("SELECT payload,payload_hash FROM local_graph_parse_cache WHERE slug=? AND parser=? AND body_hash=?"),put=db.prepare("INSERT INTO local_graph_parse_cache VALUES(?,?,?,?,?) ON CONFLICT(slug,parser,body_hash) DO UPDATE SET payload=excluded.payload,payload_hash=excluded.payload_hash");
  let parsed=0,reused=0,skipped=0;const missingPy=[];
  function accept(g,value,fromCache){
   if(!validDescriptor(value,g.k,g.body)||astParser&&g.k!=="py"&&!jsAst.valid(value.ast,g.body.split("\n").length))throw Error("Invalid graph parser descriptors");
   for(const name of g.paths)byPath.set(slug+"/"+name,value);
   if(fromCache){reused+=g.paths.length;currentKeys.add(g.parser+"|"+g.bodyHash);return;}
   parsed++;reused+=g.paths.length-1;
   // A failed AST parse may be a temporary resource failure. Do not persist
   // it as a reusable result; the next approved publication tries it again.
   if(!value.parsed){skipped+=g.paths.length;return;}
   const payload=JSON.stringify(value);put.run(slug,g.parser,g.bodyHash,payload,digest(payload));currentKeys.add(g.parser+"|"+g.bodyHash);
  }
  for(const g of groups.values()){
   const row=lookup.get(slug,g.parser,g.bodyHash);let cached=null;
   if(row&&digest(row.payload)===row.payload_hash)try{const value=JSON.parse(row.payload);if(value.parsed&&validDescriptor(value,g.k,g.body)&&(!astParser||g.k==="py"||jsAst.valid(value.ast,g.body.split("\n").length)&&value.ast.parsed))cached=value;}catch{}
   if(cached){accept(g,cached,true);continue;}
   if(g.k==="py")missingPy.push(g);else accept(g,{parsed:true,symbols:jsSymbols(g.body),imports:jsImports(g.body),...(g.k==="ts"?{ts:tsDeclarations(g.body)}:{}),...(astParser?{ast:jsAst.extract(astParser,g.body,jsAst.mode(g.path))}:{})},false);
  }
  const py=parsePython(missingPy,{relations:true});
  for(const g of missingPy){const value=py.get(g.path);if(!value)throw Error("Python parser output missing");accept(g,{parsed:value.parsed,symbols:value.symbols,imports:value.imports,exports:value.exports,relations:value.relations,relationCoverage:value.relationCoverage},false);}
  // Bound storage to the current published set of unique successful bodies.
  // Obsolete derivative cache entries are not prior revision snapshots.
  const remove=db.prepare("DELETE FROM local_graph_parse_cache WHERE slug=? AND parser=? AND body_hash=?");
  for(const row of db.prepare("SELECT parser,body_hash FROM local_graph_parse_cache WHERE slug=?").all(slug))if(!currentKeys.has(row.parser+"|"+row.body_hash))remove.run(slug,row.parser,row.body_hash);
  db.prepare("INSERT INTO local_graph_parse_stats VALUES(?,?,?,?,?) ON CONFLICT(slug) DO UPDATE SET ref=excluded.ref,parsed=excluded.parsed,reused=excluded.reused,skipped=excluded.skipped").run(slug,ref,parsed,reused,skipped);
  const edges=resolveJsImports(rows,r=>byPath.get(slug+"/"+r.path)&&["js","ts"].includes(kind(r))?byPath.get(slug+"/"+r.path).imports:[]).map(e=>({source:slug+"/"+e.source,target:slug+"/"+e.target}));
  return {descriptors:byPath,edges};
 }
 return {prepare,astEnabled,status:(slug,ref)=>db.prepare("SELECT parsed,reused,skipped FROM local_graph_parse_stats WHERE slug=? AND ref=?").get(slug,ref)||null};
}
function relativeModule(row,module,level,allPaths){
 const tail=module.replace(/\./g,"/");
 if(!tail||!/^[A-Za-z0-9_]+(?:\/[A-Za-z0-9_]+)*$/.test(tail))return null;
 const candidates=[];
 if(level>0){let dir=path.posix.dirname(row.path);for(let i=1;i<level;i++)dir=path.posix.dirname(dir);const base=path.posix.join(dir,tail);candidates.push(base+".py",base+"/__init__.py");}
 else for(const f of allPaths){if(f.endsWith("/"+tail+".py")||f.endsWith("/"+tail+"/__init__.py"))candidates.push(f);}
 const valid=[...new Set(candidates.filter(f=>allPaths.has(f)&&canonicalSourcePath(f)===canonicalSourcePath(row.path)))];return valid.length===1?valid[0]:null;
}
function resolvePythonRelations(ready,descriptors,paths){
 const edges=[],coverage={calls:0,inheritance:0,dynamic:0,unresolved:0,resolved:0};
 for(const row of ready){
  if(!row.path.endsWith(".py"))continue;
  const value=descriptors.get(row.path);
  if(!value)throw Error("Missing local Python descriptors");
  for(const key of ["calls","inheritance","dynamic","unresolved"])coverage[key]+=value.relationCoverage[key];
  for(const rel of value.relations){
   const source=value.symbols.find(x=>x.name===rel.sourceSymbol&&x.line===rel.sourceLine);
   let targetPath=row.path;
   if(rel.target.module){const directoryDepth=row.path.split("/").length-2;targetPath=rel.target.level<=directoryDepth?relativeModule(row,rel.target.module,rel.target.level,paths):null;}
   const target=targetPath&&descriptors.get(targetPath)?.exports?.filter(x=>x.name===rel.target.name);
   if(!source||!target||target.length!==1||rel.kind==="python-static-inheritance"&&target[0].kind!=="class"||!paths.has(targetPath)){coverage.unresolved++;continue;}
   edges.push({source:row.path,sourceSymbol:rel.sourceSymbol,sourceLine:rel.sourceLine,line:rel.line,column:rel.column,target:targetPath,targetSymbol:target[0].name,targetLine:target[0].line,kind:rel.kind});
   coverage.resolved++;
   if(edges.length>MAX_ENTRIES)throw Error("Local Python relation limit");
  }
 }
 return {edges,coverage};
}
function resolveTsRelations(ready,descriptors){
 const edges=[],coverage={eligible:0,skipped:0,observed:0,unresolved:0,resolved:0};
 for(const row of ready){
  if(!/\.[cm]?tsx?$/.test(row.path))continue;
  const data=descriptors.get(row.path)?.ts;
  if(!data?.eligible){coverage.skipped++;continue;}
  coverage.eligible++;coverage.observed+=data.observed;coverage.unresolved+=data.unresolved;
  for(const relation of data.relations){edges.push({source:row.path,target:row.path,kind:"typescript-declared-implements",...relation});coverage.resolved++;if(edges.length>MAX_ENTRIES)throw Error("Local TS relationship limit");}
 }
 return {edges,coverage};
}
function resolveJsAstRelations(ready,descriptors,paths){
 const edges=[],coverage={parsed:0,skipped:0,observed:0,dynamic:0,unresolved:0,resolved:0};let enabled=false;
 for(const r of ready){
  if(!/\.[cm]?[jt]sx?$/.test(r.path))continue;
  const a=descriptors.get(r.path)?.ast;if(!a)continue;enabled=true;
  if(!a.parsed){coverage.skipped++;continue;}
  coverage.parsed++;for(const k of ["observed","dynamic","unresolved"])coverage[k]+=a[k];
  for(const rel of a.calls){
   let target=r.path,targetLine=rel.target.line;
   if(rel.target.module){
    const base=path.posix.normalize(path.posix.join(path.posix.dirname(r.path),rel.target.module));
    const candidates=[base,...[".js",".mjs",".cjs",".ts",".mts",".cts",".tsx",".jsx","/index.js","/index.ts"].map(e=>base+e)].filter(p=>paths.has(p)&&canonicalSourcePath(p)===canonicalSourcePath(r.path));
    if(candidates.length!==1){coverage.unresolved++;continue;}
    target=candidates[0];const found=descriptors.get(target)?.ast?.exports.filter(x=>x.name===rel.target.name);if(found?.length!==1){coverage.unresolved++;continue;}targetLine=found[0].line;
   }
   edges.push({source:r.path,sourceSymbol:rel.sourceSymbol,sourceLine:rel.sourceLine,line:rel.line,column:rel.column,target,targetSymbol:rel.target.name,targetLine,kind:"js-static-named-call"});coverage.resolved++;
   if(edges.length>MAX_ENTRIES)throw Error("Local JS AST relation limit");
  }
 }
 return {enabled,edges,coverage};
}
function createGraphSearch(db,{localRelations=false}={}){
 db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS demo_graph_search USING fts5(slug UNINDEXED,ref UNINDEXED,file_path UNINDEXED,name,kind UNINDEXED,signature,terms,line UNINDEXED,end_line UNINDEXED); CREATE TABLE IF NOT EXISTS demo_graph_search_state(slug TEXT PRIMARY KEY,ref TEXT NOT NULL,entries INTEGER NOT NULL,python_parsed INTEGER NOT NULL,python_skipped INTEGER NOT NULL,files INTEGER NOT NULL,version INTEGER NOT NULL CHECK(version=1)); CREATE TABLE IF NOT EXISTS demo_graph_search_edges(slug TEXT NOT NULL,ref TEXT NOT NULL,source TEXT NOT NULL,target TEXT NOT NULL,kind TEXT NOT NULL,PRIMARY KEY(slug,ref,source,target,kind));");
 if(localRelations)db.exec("CREATE TABLE IF NOT EXISTS local_graph_symbol_relations(slug TEXT NOT NULL,ref TEXT NOT NULL,source TEXT NOT NULL,source_symbol TEXT NOT NULL,source_line INTEGER NOT NULL,line INTEGER NOT NULL,column_no INTEGER NOT NULL,target TEXT NOT NULL,target_symbol TEXT NOT NULL,target_line INTEGER NOT NULL,kind TEXT NOT NULL,PRIMARY KEY(slug,ref,source,source_symbol,source_line,line,column_no,target,target_symbol,target_line,kind)); CREATE TABLE IF NOT EXISTS local_graph_symbol_relation_stats(slug TEXT PRIMARY KEY,ref TEXT NOT NULL,calls INTEGER NOT NULL,inheritance INTEGER NOT NULL,dynamic INTEGER NOT NULL,unresolved INTEGER NOT NULL,resolved INTEGER NOT NULL)");
 if(localRelations)db.exec("CREATE TABLE IF NOT EXISTS local_graph_ts_relation_stats(slug TEXT PRIMARY KEY,ref TEXT NOT NULL,eligible INTEGER NOT NULL,skipped INTEGER NOT NULL,observed INTEGER NOT NULL,unresolved INTEGER NOT NULL,resolved INTEGER NOT NULL)");
 if(localRelations)db.exec("CREATE TABLE IF NOT EXISTS local_graph_js_ast_stats(slug TEXT PRIMARY KEY,ref TEXT NOT NULL,parsed INTEGER NOT NULL,skipped INTEGER NOT NULL,observed INTEGER NOT NULL,dynamic INTEGER NOT NULL,unresolved INTEGER NOT NULL,resolved INTEGER NOT NULL)");
 function jsAstCoverage(slug,ref){return localRelations?db.prepare("SELECT parsed,skipped,observed,dynamic,unresolved,resolved FROM local_graph_js_ast_stats WHERE slug=? AND ref=?").get(slug,ref)||null:null;}
 function tsCoverage(slug,ref){return localRelations?db.prepare("SELECT eligible,skipped,observed,unresolved,resolved FROM local_graph_ts_relation_stats WHERE slug=? AND ref=?").get(slug,ref)||null:null;}
 function relationCoverage(slug,ref){return localRelations?db.prepare("SELECT calls,inheritance,dynamic,unresolved,resolved FROM local_graph_symbol_relation_stats WHERE slug=? AND ref=?").get(slug,ref)||null:null;}
 function ensure(slug,ref,scope,{transactionManaged=false,materialize=null,localDescriptors=null}={}){
  if(typeof transactionManaged!=="boolean"||transactionManaged&&db.isTransaction!==true||materialize!==null&&typeof materialize!=="function")throw Error("Explicit caller transaction required");
  const prior=db.prepare("SELECT * FROM demo_graph_search_state WHERE slug=?").get(slug);
  if(prior?.ref===ref&&prior.version===1&&prior.entries===db.prepare("SELECT count(*) n FROM demo_graph_search WHERE slug=? AND ref=?").get(slug,ref).n){
   if(!localRelations||relationCoverage(slug,ref)&&(!localDescriptors||tsCoverage(slug,ref)&&(![...localDescriptors.values()].some(d=>d.ast)||jsAstCoverage(slug,ref))))return prior;
  }
  if(localRelations&&!localDescriptors)throw Error("Local graph requires approved publication");
  const rows=db.prepare("SELECT w.path,w.title,w.content,w.teams FROM demo_graph_nodes n JOIN wiki_search w ON w.path=n.file_path WHERE n.slug=? ORDER BY w.path LIMIT ?").all(slug,MAX_FILES+1);
  if(!rows.length||rows.length>MAX_FILES)throw Error("Graph snapshot file count outside bound");
  let bytes=0;const ready=[];
  for(const r of rows){if(!scope.canReadWikiRow(r)||canonicalSourcePath(r.path)!==slug)continue;const row=materialize?materialize(r):r;const content=body(row,ref);if(content===null)throw Error("Stale graph source content");bytes+=Buffer.byteLength(content);if(bytes>MAX_BYTES)throw Error("Graph snapshot byte bound");ready.push({...r,body:content});}
  const paths=new Set(ready.map(r=>r.path));if(!paths.size)throw Error("Graph snapshot unavailable");
  const py=localDescriptors||parsePython(ready.filter(r=>r.path.endsWith(".py")));
  const records=[],edges=[];let pythonParsed=0,pythonSkipped=0;
  for(const r of ready){
   const filename=r.path.split("/").pop();const lines=r.body.split("\n");
   records.push({file:r.path,name:filename,kind:"file",signature:"",terms:words(r.path).join(" "),line:0,end:0});
   let symbols=[];const parsed=r.path.endsWith(".py")?py.get(r.path):null;
   if(parsed){if(parsed.parsed)pythonParsed++;else pythonSkipped++;symbols=parsed.symbols||[];for(const imp of parsed.imports||[]){const target=relativeModule(r,imp.module,imp.level,paths);if(target&&target!==r.path)edges.push({source:r.path,target,kind:"python-import"});}}
   else if(/\.[cm]?[jt]sx?$/.test(r.path))symbols=localDescriptors?localDescriptors.get(r.path).symbols:jsSymbols(r.body);
   for(const item of symbols){if(typeof item.name!=="string"||!item.name||item.name.length>180||!Number.isSafeInteger(item.line)||item.line<1||item.line>lines.length)continue;
    const signature=lines[item.line-1].trim().slice(0,240);records.push({file:r.path,name:item.name,kind:item.kind,signature,terms:words(item.name+" "+r.path).join(" "),line:item.line,end:Number.isSafeInteger(item.end)?Math.min(lines.length,item.end):item.line});if(records.length>MAX_ENTRIES)throw Error("Graph entry limit");}
  }
  const staticRelations=localRelations?resolvePythonRelations(ready,localDescriptors,paths):null,tsRelations=localRelations?resolveTsRelations(ready,localDescriptors):null,astRelations=localRelations?resolveJsAstRelations(ready,localDescriptors,paths):null;
  // Existing verified JS relative-import edges retained; no inferred JS calls.
  for(const e of db.prepare("SELECT source,target FROM demo_graph_edges WHERE slug=? LIMIT 5000").all(slug))if(paths.has(e.source)&&paths.has(e.target))edges.push({...e,kind:"relative-js-import"});
  if(!transactionManaged)db.exec("BEGIN IMMEDIATE");try{
   db.prepare("DELETE FROM demo_graph_search WHERE slug=?").run(slug);db.prepare("DELETE FROM demo_graph_search_edges WHERE slug=?").run(slug);
   const ins=db.prepare("INSERT INTO demo_graph_search(slug,ref,file_path,name,kind,signature,terms,line,end_line) VALUES(?,?,?,?,?,?,?,?,?)");
   for(const r of records)ins.run(slug,ref,r.file,r.name,r.kind,r.signature,r.terms,r.line,r.end);
   const add=db.prepare("INSERT OR IGNORE INTO demo_graph_search_edges VALUES(?,?,?,?,?)");for(const e of edges)add.run(slug,ref,e.source,e.target,e.kind);
   if(staticRelations){
    db.prepare("DELETE FROM local_graph_symbol_relations WHERE slug=?").run(slug);
    const addRel=db.prepare("INSERT OR IGNORE INTO local_graph_symbol_relations VALUES(?,?,?,?,?,?,?,?,?,?,?)");
    for(const r of [...staticRelations.edges,...tsRelations.edges,...astRelations.edges])addRel.run(slug,ref,r.source,r.sourceSymbol,r.sourceLine,r.line,r.column,r.target,r.targetSymbol,r.targetLine,r.kind);
    db.prepare("DELETE FROM local_graph_js_ast_stats WHERE slug=?").run(slug);
    if(astRelations.enabled){const a=astRelations.coverage;db.prepare("INSERT INTO local_graph_js_ast_stats VALUES(?,?,?,?,?,?,?,?)").run(slug,ref,a.parsed,a.skipped,a.observed,a.dynamic,a.unresolved,a.resolved);}
    const t=tsRelations.coverage;
    db.prepare("INSERT INTO local_graph_ts_relation_stats VALUES(?,?,?,?,?,?,?) ON CONFLICT(slug) DO UPDATE SET ref=excluded.ref,eligible=excluded.eligible,skipped=excluded.skipped,observed=excluded.observed,unresolved=excluded.unresolved,resolved=excluded.resolved").run(slug,ref,t.eligible,t.skipped,t.observed,t.unresolved,t.resolved);
    const c=staticRelations.coverage;
    db.prepare("INSERT INTO local_graph_symbol_relation_stats VALUES(?,?,?,?,?,?,?) ON CONFLICT(slug) DO UPDATE SET ref=excluded.ref,calls=excluded.calls,inheritance=excluded.inheritance,dynamic=excluded.dynamic,unresolved=excluded.unresolved,resolved=excluded.resolved").run(slug,ref,c.calls,c.inheritance,c.dynamic,c.unresolved,c.resolved);
   }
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
 function symbolRelationsForPaths(slug,ref,paths,canRead){
  if(!localRelations||!relationCoverage(slug,ref))return [];
  const set=new Set(paths),out=[],seen=new Set();
  for(const p of set)for(const e of db.prepare("SELECT source,source_symbol AS sourceSymbol,source_line AS sourceLine,line,column_no AS \"column\",target,target_symbol AS targetSymbol,target_line AS targetLine,kind FROM local_graph_symbol_relations WHERE slug=? AND ref=? AND (source=? OR target=?) ORDER BY source,source_line,line,column_no,target,target_line,kind LIMIT 30").all(slug,ref,p,p)){
   const key=JSON.stringify(e);if(set.has(e.source)&&set.has(e.target)&&canRead(e.source)&&canRead(e.target)&&!seen.has(key)){seen.add(key);out.push(e);if(out.length>=30)return out;}
  }
  return out;
 }
 return {search,edgesForPaths,symbolRelationsForPaths,relationCoverage,tsCoverage,jsAstCoverage,reconcile:ensure};
}
function excerpt(row,ref,match,max=2000){const text=body(row,ref);if(text===null)return null;if(!match?.line)return row.content.slice(0,max);
 const lines=text.split("\n"),start=Math.max(0,match.line-4),end=Math.min(lines.length,Math.max(match.line+12,match.endLine||0),start+26);const prefix="Source ref: "+ref+"\nMatched source line "+match.line+" (bounded excerpt)\n\n";return prefix+lines.slice(start,end).join("\n").slice(0,max-prefix.length);}
module.exports={createGraphSearch,createLocalGraphParseCache,jsImports,resolveJsImports,body,excerpt,terms};
