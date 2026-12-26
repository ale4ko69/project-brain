import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {installVendor,validateManifest} from './vendor-install.mjs';

const digest=b=>'sha256-'+createHash('sha256').update(b).digest('base64');
const asset=(relative,url,text)=>({path:'ui/assets/vendor/'+relative,url,bytes:Buffer.byteLength(text),sha256:digest(text)});
const a=asset('marked.min.js','https://unpkg.com/marked@15.0.12/marked.min.js','verified-marked');
const b=asset('dompurify.min.js','https://unpkg.com/dompurify@3.1.6/dist/purify.min.js','verified-purify');
const manifest=(...assets)=>({schemaVersion:1,assets});
let root;
async function fixture(t) {
  const base=await fs.realpath(os.tmpdir());
  const dir=await fs.mkdtemp(path.join(base,'pb-vendor-fixture-'));
  t.after(async()=>{
    const real=await fs.realpath(dir);
    assert.equal(path.dirname(real),base);
    assert.ok(path.basename(real).startsWith('pb-vendor-fixture-'));
    await fs.rm(real,{recursive:true,force:true});
  });
  return dir;
}
function response(text){return new Response(text,{status:200});}
test('strict manifest rejects traversal, duplicate, wrong host, mutable URL, and wrong sizes',()=>{
 for(const altered of [
  {...a,path:'ui/assets/vendor/../escape'},
  {...a,path:'ui/assets/vendor/marked.min.js:stream'},
  {...a,url:'https://evil.example/marked.min.js'},
  {...a,url:a.url.replace('@15.0.12','@latest')},
  {...a,bytes:0},
  {...a,sha256:'sha256-bad'}
 ])assert.throws(()=>validateManifest(manifest(altered)));
 assert.throws(()=>validateManifest(manifest(a,a)));
 assert.deepEqual(validateManifest(manifest(a)),[a]);
});
test('verified install and correct local file skip; verify-only never fetches',async t=>{
 const root=await fixture(t);
 const calls=[];
 const fetchImpl=async(url,options)=>{
  calls.push(url);
  assert.equal(options.redirect,'error');
  return response('verified-marked');
 };
 const uninstalled=await installVendor({root,manifest:manifest(a),verifyOnly:true,fetchImpl:()=>{throw Error('network forbidden');}});
 assert.equal(uninstalled.missing.length,1);
 assert.deepEqual(await fs.readdir(root),[]);
 assert.equal((await installVendor({root,manifest:manifest(a),fetchImpl})).installed,1);
 assert.equal(await fs.readFile(path.join(root,...a.path.split('/')),'utf8'),'verified-marked');
 assert.equal((await installVendor({root,manifest:manifest(a),fetchImpl})).correct,1);
 assert.equal((await installVendor({root,manifest:manifest(a),verifyOnly:true,fetchImpl:()=>{throw Error('network forbidden');}})).correct,1);
 assert.equal(calls.length,1);
 assert.deepEqual(await fs.readdir(root),['ui']);
});
test('same-size digest mismatch or oversized response writes no destinations, removes stage',async t=>{
 for(const contents of ['invalid-purify!','excessively-long-purify-response']){
  const root=await fixture(t);
  await assert.rejects(installVendor({root,manifest:manifest(a,b),fetchImpl:async url=>response(url===a.url?'verified-marked':contents)}),/integrity mismatch|exceeded expected length/);
  assert.deepEqual(await fs.readdir(root),[]);
 }
});
test('pre-existing mismatch must never be replaced even if a good download exists',async t=>{
 const root=await fixture(t);
 const target=path.join(root,...a.path.split('/'));
 await fs.mkdir(path.dirname(target),{recursive:true});
 await fs.writeFile(target,'unrecognized original bytes');
 let calls=0;
 await assert.rejects(installVendor({root,manifest:manifest(a,b),fetchImpl:async()=>{calls++;return response('verified-marked');}}),/Existing vendor content differs/);
 assert.equal(calls,0);
 assert.equal(await fs.readFile(target,'utf8'),'unrecognized original bytes');
 assert.equal((await installVendor({root,manifest:manifest(a,b),verifyOnly:true})).mismatch.length,1);
});
test('reject non-200 / redirect response and leave no destinations',async t=>{
 const root=await fixture(t);
 await assert.rejects(installVendor({root,manifest:manifest(a),fetchImpl:async()=>new Response(null,{status:302,headers:{location:'https://elsewhere.invalid'}})}),/Unexpected HTTP/);
 assert.deepEqual(await fs.readdir(root),[]);
});
test('reject directory reparse/symlink without accessing target',async t=>{
 const root=await fixture(t),outside=await fixture(t);
 await fs.mkdir(path.join(root,'ui'));
 try {await fs.symlink(outside,path.join(root,'ui','assets'),process.platform==='win32'?'junction':'dir');}
 catch(err){if(['EPERM','EACCES','ENOSYS'].includes(err.code)){t.skip('symlink unavailable');return;}throw err;}
 await assert.rejects(installVendor({root,manifest:manifest(a),fetchImpl:()=>{throw Error('network forbidden');}}),/Unsafe vendor directory/);
 assert.deepEqual(await fs.readdir(outside),[]);
 await fs.unlink(path.join(root,'ui','assets'));
});
