import { mkdtemp, mkdir, readFile, writeFile, rm, unlink, rmdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { build, externalOutputDirectory, PACKAGED_FILES } from './build.mjs';
const script=join(dirname(fileURLToPath(import.meta.url)),'zip-package.py');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
export async function buildZip(output,{python=process.platform==='win32'?'python':'python3'}={}){
  if(typeof python!=='string'||!python||python.startsWith('-'))throw Error('Explicit Python executable required.');
  const target=await externalOutputDirectory(output);
  // Validate/create a new output folder only; never overwrite prior artifacts.
  const temp=await mkdtemp(join(tmpdir(),'pb-chrome-archive-'));let ownOutput=false,created=[];
  try{
    const staging=join(temp,'unpacked');const {version}=await build(staging);
    const filename=`project-brain-chrome-extension-${version}.zip`;
    const members=[...Object.keys(PACKAGED_FILES),'checksums.sha256'].sort();
    const files=[];
    for(const name of members){const bytes=await readFile(join(staging,name));files.push({path:name,size:bytes.length,sha256:hash(bytes)});}
    // Build and verify in private disposable staging before publishing local files.
    const temporaryArchive=join(temp,filename);
    const result=spawnSync(python,['-I',script,staging,temporaryArchive,...members],{encoding:'utf8',timeout:30000,maxBuffer:65536,windowsHide:true});
    if(result.error||result.status!==0)throw Error('Python ZIP packaging failed.');
    const archive=await readFile(temporaryArchive);const digest=hash(archive);
    const manifest={schemaVersion:1,artifactType:'chrome-extension-unpacked-zip',version,archive:{filename,size:archive.length,sha256:digest},files};
    await mkdir(target,{mode:0o700});ownOutput=true;
    await writeFile(join(target,filename),archive,{flag:'wx'});created.push(filename);
    await writeFile(join(target,`${filename}.sha256`),`${digest}  ${filename}\n`,{flag:'wx'});created.push(`${filename}.sha256`);
    await writeFile(join(target,'artifact-manifest.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});created.push('artifact-manifest.json');
    return {output:target,...manifest};
  }catch(error){if(ownOutput){for(const name of created)try{await unlink(join(target,name));}catch{}try{await rmdir(target);}catch{}}throw error;}
  finally{await rm(temp,{recursive:true,force:true});}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    const args=process.argv.slice(2);const options={};
    for(let i=0;i<args.length;i+=2){const key=args[i],value=args[i+1];if(!['--out','--python'].includes(key)||!value||Object.hasOwn(options,key))throw Error('Invalid arguments');options[key]=value;}
    if(!options['--out'])throw Error('Output directory required');
    const result=await buildZip(options['--out'],{python:options['--python']});
    console.log(JSON.stringify({version:result.version,output:result.output,archive:result.archive,files:result.files.length}));
  }catch{console.error('ZIP build failed. Use a new external output directory and a working Python 3 executable.');process.exitCode=1;}
}
