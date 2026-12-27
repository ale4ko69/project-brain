"use strict";
// Production entrypoint for same-computer standalone only. No database, files,
// fixture identity, hosted demo authorization, remote MCP listener or token issuer.
const FAILURE="Indexed knowledge is unavailable or not authorized.";
const TOKEN=/^[A-Za-z0-9_-]{43}$/;
const REV=/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const SAFE=/^[^\x00-\x1f\x7f]+$/u;
const fail=()=>({isError:true,content:[{type:"text",text:FAILURE}]});
const ok=data=>({structuredContent:data,content:[{type:"text",text:JSON.stringify(data)}]});
function parseEndpoint(value){
 if(typeof value!=="string")throw Error("Explicit local knowledge endpoint required");
 const match=/^http:\/\/127\.0\.0\.1:([1-9][0-9]{3,4})\/api\/knowledge\/v1$/.exec(value),port=match?Number(match[1]):0;
 if(port<1024||port>65535||value!==`http://127.0.0.1:${port}/api/knowledge/v1`)throw Error("Explicit local knowledge endpoint required");return value;
}
function ownKeys(value,keys){return value&&typeof value==="object"&&!Array.isArray(value)&&Object.keys(value).sort().join(",")===keys.split(",").sort().join(",");}
async function createHttpKnowledgeProxy({endpoint,credential,timeoutMs=15000,fetchImpl}={}){
 parseEndpoint(endpoint);if(typeof credential!=="string"||!TOKEN.test(credential)||!Number.isSafeInteger(timeoutMs)||timeoutMs<100||timeoutMs>60000)throw Error("Explicit scoped credential required");
 const {createProjectBrainClient}=await import("../sdk/client.mjs");const {canonicalSourcePath}=require("../shared/source-access-policy");const {wikiSearchInput,wikiPageInput}=require("./knowledge-tools");
 let token=credential,closed=false;credential=undefined;const active=new Set();
 const client=createProjectBrainClient({endpoint,getCredential:async()=>token,allowInsecureLoopback:true,fetchImpl});
 function safePath(value,slug){return typeof value==="string"&&value.length<=512&&SAFE.test(value)&&canonicalSourcePath(value)===slug;}
 async function request(callback,signal){
  if(closed||active.size>=4||signal?.aborted)throw Error("Unavailable");
  const controller=new AbortController();active.add(controller);const timeout=setTimeout(()=>controller.abort(),timeoutMs);const abort=()=>controller.abort();signal?.addEventListener("abort",abort,{once:true});if(signal?.aborted)abort();
  try{const result=await callback(controller.signal);if(closed||controller.signal.aborted||typeof token!=="string"||JSON.stringify(result).includes(token))throw Error("Unavailable");return result;}
  finally{clearTimeout(timeout);signal?.removeEventListener("abort",abort);active.delete(controller);}
 }
 async function initialize(){const caps=await request(signal=>client.capabilities({signal}));if(!ownKeys(caps,"version,readOnly,operations")||caps.version!=="1"||caps.readOnly!==true||!Array.isArray(caps.operations)||[...caps.operations].sort().join(",")!=="page,search")throw Error("Unsupported knowledge host");}
 async function wikiSearch(input,extra){
  try{const parsed=wikiSearchInput.parse(input),result=await request(signal=>client.search(parsed,{signal}),extra?.signal);
   if(!ownKeys(result,"source,revision,matches")||result.source!==parsed.source||typeof result.revision!=="string"||!REV.test(result.revision)||!Array.isArray(result.matches)||result.matches.length>(parsed.limit??8))throw Error("Unavailable");
   const matches=result.matches.map(c=>{if(!ownKeys(c,"path,title,revision,excerpt,channels")||!safePath(c.path,parsed.source)||c.revision!==result.revision||typeof c.title!=="string"||Buffer.byteLength(c.title)>2048||typeof c.excerpt!=="string"||Buffer.byteLength(c.excerpt)>8192||!Array.isArray(c.channels)||c.channels.length>3||new Set(c.channels).size!==c.channels.length||!c.channels.every(v=>["fts","vector","graph"].includes(v)))throw Error("Unavailable");return {path:c.path,title:c.title,revision:c.revision,excerpt:c.excerpt,channels:c.channels};});
   if(closed||extra?.signal?.aborted)return fail();return ok({source:result.source,revision:result.revision,matches});
  }catch{return fail();}
 }
 async function wikiPage(input,extra){
  try{const parsed=wikiPageInput.parse(input);if(!safePath(parsed.path,parsed.source))return fail();const result=await request(signal=>client.page(parsed,{signal}),extra?.signal);
   if(!ownKeys(result,"source,revision,path,text,snapshotLineStart,snapshotLineEnd,truncated")||result.source!==parsed.source||result.path!==parsed.path||result.revision!==parsed.revision||typeof result.text!=="string"||Buffer.byteLength(result.text)>65536||!Number.isSafeInteger(result.snapshotLineStart)||!Number.isSafeInteger(result.snapshotLineEnd)||result.snapshotLineStart<1||result.snapshotLineEnd<result.snapshotLineStart||typeof result.truncated!=="boolean")throw Error("Unavailable");
   if(closed||extra?.signal?.aborted)return fail();return ok({source:result.source,revision:result.revision,path:result.path,text:result.text,snapshotLineStart:result.snapshotLineStart,snapshotLineEnd:result.snapshotLineEnd,truncated:result.truncated});
  }catch{return fail();}
 }
 return Object.freeze({initialize,tools:Object.freeze({wikiSearch,wikiPage}),close(){closed=true;token=undefined;for(const controller of active)controller.abort();}});
}
async function main(){
 // Only private environment configuration; never argv, query string or MCP args.
 if(process.argv.length!==2||process.env.PROJECT_BRAIN_ALLOW_INSECURE_LOOPBACK!=="1")throw Error("Explicit local configuration required");
 const endpoint=process.env.PROJECT_BRAIN_ENDPOINT,credential=process.env.PROJECT_BRAIN_TOKEN;
 delete process.env.PROJECT_BRAIN_TOKEN;
 const {McpServer}=require("@modelcontextprotocol/sdk/server/mcp.js"),{StdioServerTransport}=require("@modelcontextprotocol/sdk/server/stdio.js"),{registerKnowledgeToolHandlers}=require("./knowledge-tools");
 const proxy=await createHttpKnowledgeProxy({endpoint,credential});
 try{
  await proxy.initialize();
  const server=new McpServer({name:"project-brain-local-knowledge",version:"0.1.0"},{maxToolInputElements:16});registerKnowledgeToolHandlers(server,proxy.tools);
  server.server.onclose=()=>proxy.close();server.server.onerror=()=>{process.stderr.write("Project Brain MCP protocol error.\n");};
  await server.connect(new StdioServerTransport());
  for(const sig of ["SIGINT","SIGTERM"])process.once(sig,()=>{proxy.close();void server.close().catch(()=>{});});
 }catch(error){proxy.close();throw error;}
}
if(require.main===module)main().catch(()=>{process.stderr.write("Project Brain MCP unavailable. Verify the local endpoint, scoped credential and locked dependencies.\n");process.exitCode=1;});
module.exports={createHttpKnowledgeProxy};
