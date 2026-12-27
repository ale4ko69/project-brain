'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const path = require('node:path');
const { createServer } = require('node:http');
const { DatabaseSync } = require('node:sqlite');
const { createHash } = require('node:crypto');
const { createKnowledge } = require('../../runtime/knowledge');
const { createKnowledgeHttpHandler, PREFIX } = require('../../api/handler');
const CLI = path.resolve(__dirname,'../project-brain.mjs');
const TOKEN = 'fixture-cli-token-only';
const REVISION = 'a'.repeat(40);
const env = { ...process.env }; delete env.PROJECT_BRAIN_TOKEN; delete env.PROJECT_BRAIN_ENDPOINT;
function run(args, {config = {}, input = ''} = {}) {
  return new Promise((resolve,reject) => {
    const child = spawn(process.execPath,[CLI,...args],{env:{...env,...config},stdio:['pipe','pipe','pipe']});
    let stdout='', stderr=''; const timer = setTimeout(()=>{child.kill(); reject(Error('CLI did not terminate'));},5000);
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data',s=>stdout+=s); child.stderr.on('data',s=>stderr+=s);
    child.once('error',e=>{clearTimeout(timer);reject(e);}); child.once('close',code=>{clearTimeout(timer);resolve({code,stdout,stderr});});
    child.stdin.on('error',()=>{}); if (input !== null) child.stdin.end(input);
  });
}
const file = (relativePath, content) => ({relativePath,content,hash:createHash('sha256').update(content).digest('hex')});
async function fixture(t, change=()=>{}) {
  const db = new DatabaseSync(':memory:');
  const knowledge = createKnowledge(db,{vectorAdapter:{async replace(){},async search(){return[];},mode:'test'}});
  await knowledge.index('sample-docs',[file('README.md','Oranges are synthetic Project Brain evidence.')],REVISION);
  await knowledge.index('private-docs',[file('README.md','Oranges private marker.')],'b'.repeat(40));
  const state = { calls:0, allowed:true };
  const options = {knowledge, authenticate:async token => token === TOKEN ? {verified:true,subject:'fixture-cli',clientId:'test-client'} : null,
    authorizeSource:async (identity,source) => state.allowed && identity.subject === 'fixture-cli' && source === 'sample-docs' ? 1 : null};
  change(options,state);
  const handler=createKnowledgeHttpHandler(options); const server=createServer((req,res)=>{state.calls++;handler(req,res);});
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(async()=>{await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});db.close();});
  return {state,config:{PROJECT_BRAIN_ENDPOINT:`http://127.0.0.1:${server.address().port}${PREFIX}`,PROJECT_BRAIN_TOKEN:TOKEN}};
}
function success(r) { assert.equal(r.code,0,r.stderr);assert.equal(r.stderr,'');assert.doesNotMatch(r.stdout,new RegExp(TOKEN));return JSON.parse(r.stdout); }
function failure(r, code, status, exit=1) { assert.equal(r.code,exit);assert.equal(r.stdout,'');assert.deepEqual(JSON.parse(r.stderr),{error:{code,status}});assert.doesNotMatch(r.stderr,new RegExp(TOKEN)); }
const local=['--allow-insecure-loopback'];
test('CLI help is executable without credentials or network',async()=>{const r=await run(['--help']);assert.equal(r.code,0);assert.match(r.stdout,/capabilities/);assert.match(r.stdout,/--token-stdin/);assert.equal(r.stderr,'');});
test('real CLI subprocess handshake, search and citation page with env credentials',async t=>{
  const {state,config}=await fixture(t);
  const caps=success(await run(['capabilities',...local],{config}));assert.deepEqual(caps,{version:'1',readOnly:true,operations:['search','page']});
  const hits=success(await run(['search','--source','sample-docs','--query','Oranges','--limit','1',...local],{config}));
  assert.equal(hits.revision,REVISION);assert.equal(hits.matches.length,1);assert.match(hits.matches[0].excerpt,/Oranges/);
  const page=success(await run(['page','--source',hits.source,'--path',hits.matches[0].path,'--revision',hits.revision,...local],{config}));
  assert.match(page.text,/synthetic Project Brain/);assert.equal(page.revision,REVISION);assert.equal(state.calls,3);
});
test('CLI accepts bounded stdin credential and explicit endpoint without token argv',async t=>{
  const {config}=await fixture(t);
  const caps=success(await run(['capabilities','--endpoint',config.PROJECT_BRAIN_ENDPOINT,'--token-stdin',...local],{input:TOKEN+'\r\n'}));assert.equal(caps.readOnly,true);
  failure(await run(['capabilities','--token-stdin',...local],{config,input:TOKEN}), 'ambiguous_credential',0,2);
  failure(await run(['capabilities','--endpoint',config.PROJECT_BRAIN_ENDPOINT,'--token-stdin',...local],{input:'x'.repeat(4092)}),'credential_required',0,2);
});
test('CLI preserves API denial: other source, stale revision, invalid credential and revoked grant',async t=>{
  const {state,config}=await fixture(t);
  failure(await run(['search','--source','private-docs','--query','Oranges',...local],{config}),'unavailable',403);
  const hits=success(await run(['search','--source','sample-docs','--query','Oranges',...local],{config}));
  failure(await run(['page','--source','sample-docs','--path',hits.matches[0].path,'--revision','b'.repeat(40),...local],{config}),'unavailable',403);
  failure(await run(['capabilities',...local],{config:{...config,PROJECT_BRAIN_TOKEN:'wrong-token'}}),'unauthorized',401);
  state.allowed=false;failure(await run(['search','--source','sample-docs','--query','Oranges',...local],{config}),'unavailable',403);
});
test('CLI rejects token argv, unconfigured or insecure endpoints and invalid flags before network',async t=>{
  const {state,config}=await fixture(t);
  failure(await run(['capabilities','--token',TOKEN,...local],{config}),'invalid_arguments',0,2);
  failure(await run(['capabilities'],{config}),'invalid_endpoint',0,2);
  failure(await run(['capabilities','--endpoint','http://example.invalid/api/knowledge/v1',...local],{config}),'invalid_endpoint',0,2);
  failure(await run(['capabilities','--endpoint',`${config.PROJECT_BRAIN_ENDPOINT}?token=${TOKEN}`,...local],{config}),'invalid_endpoint',0,2);
  failure(await run(['capabilities',...local],{config:{PROJECT_BRAIN_ENDPOINT:config.PROJECT_BRAIN_ENDPOINT}}),'credential_required',0,2);
  failure(await run(['capabilities']),'invalid_arguments',0,2);
  failure(await run(['search','--source','sample-docs','--query','Oranges','--limit','9',...local],{config}),'invalid_arguments',0,2);
  assert.equal(state.calls,0);
});
test('CLI total timeout terminates request with fixed error and no evidence',async t=>{
  const server=createServer((_req,_res)=>{});server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  failure(await run(['capabilities','--endpoint',`http://127.0.0.1:${server.address().port}${PREFIX}`,'--timeout-ms','150',...local],{input:TOKEN,config:{PROJECT_BRAIN_TOKEN:TOKEN}}),'timeout',0,124);
});
test('CLI deadline also covers waiting for stdin credential',async t=>{
  const {state,config}=await fixture(t);
  failure(await run(['capabilities','--endpoint',config.PROJECT_BRAIN_ENDPOINT,'--token-stdin','--timeout-ms','100',...local],{input:null}),'timeout',0,124);assert.equal(state.calls,0);
});
test('CLI suppresses credential echo in a misconfigured response',async t=>{
  const server=createServer((req,res)=>{req.resume();res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({ok:true,result:{value:TOKEN}}));});server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  failure(await run(['capabilities','--endpoint',`http://127.0.0.1:${server.address().port}${PREFIX}`,...local],{config:{PROJECT_BRAIN_TOKEN:TOKEN}}),'unavailable',0);
});
