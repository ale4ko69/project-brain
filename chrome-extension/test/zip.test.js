'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {mkdtemp,readFile,rm,mkdir,writeFile,readdir,symlink}=require('node:fs/promises');
const {tmpdir}=require('node:os');
const {join,resolve}=require('node:path');
const {createHash}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const python=process.platform==='win32'?'python':'python3';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const helper=resolve(__dirname,'../zip-package.py');
async function temp(t){const root=await mkdtemp(join(tmpdir(),'pb-zip-test-'));t.after(()=>rm(root,{recursive:true,force:true}));return root;}
function py(args){return spawnSync(python,['-I',...args],{encoding:'utf8',timeout:30000,maxBuffer:65536});}
test('ZIP is byte-identical twice; manifest and checksum verified; extraction equals unpacked build',async t=>{
 const root=await temp(t);const {buildZip}=await import('../build-zip.mjs');const {build,PACKAGED_FILES}=await import('../build.mjs');
 const a=await buildZip(join(root,'a'),{python});const b=await buildZip(join(root,'b'),{python});
 assert.equal(a.archive.filename,`project-brain-chrome-extension-${a.version}.zip`);assert.deepEqual(a.archive,b.archive);assert.deepEqual(a.files,b.files);
 const zip=join(a.output,a.archive.filename);const bytes=await readFile(zip);assert.deepEqual(bytes,await readFile(join(b.output,b.archive.filename)));assert.equal(hash(bytes),a.archive.sha256);assert.equal(bytes.length,a.archive.size);
 const manifest=await readFile(join(a.output,'artifact-manifest.json'));assert.deepEqual(manifest,await readFile(join(b.output,'artifact-manifest.json')));const parsed=JSON.parse(manifest);assert.equal(parsed.schemaVersion,1);assert.deepEqual(parsed.archive,a.archive);assert.deepEqual(parsed.files,a.files);
 const sum=await readFile(join(a.output,`${a.archive.filename}.sha256`),'utf8');assert.equal(sum,`${a.archive.sha256}  ${a.archive.filename}\n`);assert.equal(sum,await readFile(join(b.output,`${b.archive.filename}.sha256`),'utf8'));
 const expected=[...Object.keys(PACKAGED_FILES),'checksums.sha256'].sort();assert.deepEqual(parsed.files.map(f=>f.path),expected);assert.deepEqual((await readdir(a.output)).sort(),['artifact-manifest.json',a.archive.filename,`${a.archive.filename}.sha256`].sort());
 const extracted=join(root,'extracted');await mkdir(extracted);const result=py(['-c',`import sys,json,zipfile,stat\nfrom pathlib import Path\nwith zipfile.ZipFile(sys.argv[1]) as z:\n assert z.testzip() is None\n assert all(i.date_time==(1980,1,1,0,0,0) and i.compress_type==zipfile.ZIP_STORED and stat.S_ISREG(i.external_attr>>16) for i in z.infolist())\n assert z.namelist()==json.loads(sys.argv[3])\n z.extractall(sys.argv[2])`,zip,extracted,JSON.stringify(expected)]);assert.equal(result.status,0,result.stderr);
 const unpacked=join(root,'unpacked');await build(unpacked);
 for(const record of parsed.files){const content=await readFile(join(extracted,record.path));assert.equal(hash(content),record.sha256);assert.equal(content.length,record.size);assert.deepEqual(content,await readFile(join(unpacked,record.path)));}
 const extension=JSON.parse(await readFile(join(extracted,'manifest.json')));assert.equal(extension.manifest_version,3);assert.equal(extension.version,a.version);
});
test('packager rejects traversal, absolute, case collision, unexpected files and symlinks',async t=>{
 const root=await temp(t);const staging=join(root,'stage');await mkdir(staging);await writeFile(join(staging,'safe.txt'),'synthetic');
 const output=join(root,'unsafe.zip');
 for(const list of [['../safe.txt'],['/safe.txt'],['C:/safe.txt'],['safe.txt','SAFE.TXT'],['safe.txt','missing.txt']]){const r=py([helper,staging,output,...list]);assert.notEqual(r.status,0);}
 await writeFile(join(staging,'extra.txt'),'unapproved synthetic');assert.notEqual(py([helper,staging,output,'safe.txt']).status,0);
 if(process.platform!=='win32'){await rm(join(staging,'extra.txt'));await symlink(join(staging,'safe.txt'),join(staging,'link.txt'));assert.notEqual(py([helper,staging,output,'safe.txt','link.txt']).status,0);}
 assert.deepEqual((await readdir(root)).sort(),['stage']);
});
test('refuse overwrite and in-repo output; no partial result after invalid Python executable',async t=>{
 const root=await temp(t);const {buildZip}=await import('../build-zip.mjs');const target=join(root,'existing');await mkdir(target);await writeFile(join(target,'keep.txt'),'untouched');
 await assert.rejects(buildZip(target,{python}));assert.equal(await readFile(join(target,'keep.txt'),'utf8'),'untouched');assert.deepEqual(await readdir(target),['keep.txt']);
 await assert.rejects(buildZip(resolve(__dirname,'inside'),{python}));
 await assert.rejects(buildZip(join(root,'failed'),{python:join(root,'missing-python')}));assert.deepEqual(await readdir(root),['existing']);
});
