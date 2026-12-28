"use strict";
// Optional pinned parser. No source execution, config discovery, module load,
// transpilation or filesystem resolution from indexed source.
const VERSION="7.28.5",MAX=600;
function getParser(){
 if(process.env.PROJECT_BRAIN_JS_AST_ENABLED!=="true")return null;
 const pkg=require("../shared/graph-runtime/node_modules/@babel/parser/package.json");
 if(pkg.version!==VERSION)throw Error("Approved optional JS AST parser version required");
 return require("../shared/graph-runtime/node_modules/@babel/parser").parse;
}
function mode(file){return /\.[cm]?tsx?$/.test(file)?(file.endsWith("tsx")?"tsx":"ts"):file.endsWith("jsx")?"jsx":file.endsWith("cjs")?"cjs":"js";}
function nodes(root){
 const out=[],stack=[root];
 while(stack.length){const n=stack.pop();if(!n||typeof n.type!=="string")continue;out.push(n);if(out.length>100000)throw Error("JS AST node limit");
  for(const [k,v] of Object.entries(n)){if(["loc","extra","comments","leadingComments","trailingComments","innerComments","tokens","errors"].includes(k))continue;if(Array.isArray(v)){for(const child of v)if(child?.type)stack.push(child);}else if(v?.type)stack.push(v);}
 }
 return out;
}
const named=n=>n?.type==="Identifier"&&/^[A-Za-z_][A-Za-z0-9_]{0,179}$/.test(n.name);
const fn=n=>["FunctionDeclaration","FunctionExpression","ArrowFunctionExpression","ObjectMethod","ClassMethod","ClassPrivateMethod"].includes(n?.type);
function extract(parse,content,extension){
 const skipped={parsed:false,exports:[],calls:[],observed:0,dynamic:0,unresolved:0};
 if(Buffer.byteLength(content)>256*1024)return skipped;
 try{
  const ast=parse(content,{sourceType:extension==="cjs"?"commonjs":"unambiguous",plugins:[...(["ts","tsx"].includes(extension)?["typescript"]:[]),...(["jsx","tsx"].includes(extension)?["jsx"]:[])],errorRecovery:false,attachComment:false});
  const all=nodes(ast.program),bindings=new Map(),declarations=[],exports=[];
  let ambiguous=false;
  const bind=(name,entry)=>{if(!named(name)){ambiguous=true;return;}if(bindings.has(name.name)){ambiguous=true;return;}bindings.set(name.name,entry);};
  for(const stmt of ast.program.body){
   const exported=stmt.type==="ExportNamedDeclaration"&&stmt.exportKind!=="type",d=exported?stmt.declaration:stmt;
   if(!d){if(stmt.source||stmt.specifiers?.length)ambiguous=true;continue;}
   if(d.type==="FunctionDeclaration"&&d.body&&named(d.id)){const e={name:d.id.name,line:d.id.loc.start.line,exported};bind(d.id,e);declarations.push({entry:e,body:d.body,params:d.params});if(exported)exports.push(e);}
   else if(d.type==="VariableDeclaration")for(const v of d.declarations){const callable=d.kind==="const"&&v.init?.type==="ArrowFunctionExpression"&&named(v.id),e=callable?{name:v.id.name,line:v.id.loc.start.line,exported}:null;bind(v.id,e);if(e){declarations.push({entry:e,body:v.init.body,params:v.init.params});if(exported)exports.push(e);}}
   else if(d.type==="ImportDeclaration")for(const spec of d.specifiers){const valid=d.importKind!=="type"&&spec.importKind!=="type"&&spec.type==="ImportSpecifier"&&named(spec.imported)&&typeof d.source.value==="string"&&/^\.\.?\//.test(d.source.value)&&d.source.value.length<=512;bind(spec.local,valid?{name:spec.imported.name,module:d.source.value}:null);}
   else if(["ClassDeclaration","TSInterfaceDeclaration","TSTypeAliasDeclaration","TSEnumDeclaration","TSDeclareFunction","TSModuleDeclaration"].includes(d.type))bind(d.id,null);
   else if(!["ExpressionStatement","EmptyStatement"].includes(d.type))ambiguous=true;
  }
  const unsafe=ambiguous||all.some(n=>n.type==="WithStatement"||n.type==="CallExpression"&&n.callee?.name==="eval"||n.type==="AssignmentExpression"||n.type==="UpdateExpression"||n.type==="ForInStatement"||n.type==="ForOfStatement");
  const calls=[];let observed=0,dynamic=0,unresolved=0;
  for(const caller of declarations){
   const inside=nodes(caller.body),shadow=new Set(caller.params.filter(named).map(p=>p.name));
   const unclear=unsafe||caller.params.some(p=>!named(p))||inside.some(n=>fn(n)||["VariableDeclaration","ClassDeclaration","CatchClause","TSModuleDeclaration"].includes(n.type));
   for(const n of inside){
    if(!["CallExpression","OptionalCallExpression"].includes(n.type))continue;
    observed++;if(observed>MAX)throw Error("JS AST call limit");
    if(n.type!=="CallExpression"||n.optional||!named(n.callee)){dynamic++;continue;}
    const target=bindings.get(n.callee.name);
    if(unclear||shadow.has(n.callee.name)||!target){unresolved++;continue;}
    calls.push({sourceSymbol:caller.entry.name,sourceLine:caller.entry.line,line:n.callee.loc.start.line,column:n.callee.loc.start.column,target});
   }
  }
  if(unsafe)exports.length=0;
  return {parsed:true,exports,calls,observed,dynamic,unresolved};
 }catch{return skipped;}
}
function valid(value,lines){
 const line=n=>Number.isSafeInteger(n)&&n>=1&&n<=lines,name=n=>typeof n==="string"&&/^[A-Za-z_][A-Za-z0-9_]{0,179}$/.test(n),target=t=>t&&name(t.name)&&(t.module===undefined?line(t.line)&&typeof t.exported==="boolean":typeof t.module==="string"&&/^\.\.?\//.test(t.module)&&t.module.length<=512);
 return value&&typeof value.parsed==="boolean"&&Array.isArray(value.exports)&&value.exports.length<=MAX&&value.exports.every(x=>target(x)&&x.module===undefined&&x.exported)&&Array.isArray(value.calls)&&value.calls.length<=MAX&&value.calls.every(x=>name(x.sourceSymbol)&&line(x.sourceLine)&&line(x.line)&&Number.isSafeInteger(x.column)&&x.column>=0&&x.column<=262144&&target(x.target))&&["observed","unresolved","dynamic"].every(k=>Number.isSafeInteger(value[k])&&value[k]>=0&&value[k]<=MAX)&&value.observed===value.dynamic+value.unresolved+value.calls.length&&(value.parsed||value.observed===0&&value.exports.length===0);
}
module.exports={VERSION,getParser,mode,extract,valid};
