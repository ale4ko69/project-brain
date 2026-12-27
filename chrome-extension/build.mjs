import { mkdir, readFile, writeFile, lstat, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join, resolve, relative, sep, isAbsolute, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
export const PACKAGED_FILES=Object.freeze({
  'manifest.json':'chrome-extension/manifest.json',
  'connection.mjs':'chrome-extension/connection.mjs',
  'popup.html':'chrome-extension/popup.html',
  'popup.css':'chrome-extension/popup.css',
  'popup.mjs':'chrome-extension/popup.mjs',
  'sdk/client.mjs':'sdk/client.mjs',
  'shell.css':'ui/assets/ui-shell.css',
  'logo.svg':'ui/assets/project-brain.svg',
  'icon.png':'ui/assets/project-brain-favicon.png',
  'LICENSE':'LICENSE'
});
export async function externalOutputDirectory(output) {
  if(typeof output!=='string'||!output)throw Error('Explicit output directory required.');
  const desired=resolve(output);const target=join(await realpath(dirname(desired)),basename(desired));const rel=relative(await realpath(root),target);
  if(!rel||(!rel.startsWith(`..${sep}`)&&rel!=='..'&&!isAbsolute(rel)))throw Error('Use a new directory outside the checkout.');
  return target;
}
export async function build(output) {
  const target=await externalOutputDirectory(output);
  const payload=[];
  for(const name of Object.keys(PACKAGED_FILES).sort()){
    const input=join(root,PACKAGED_FILES[name]);const info=await lstat(input);
    if(!info.isFile()||info.isSymbolicLink()||info.size>1024*1024)throw Error('Unexpected source file.');
    const bytes=await readFile(input);payload.push([name,bytes,createHash('sha256').update(bytes).digest('hex')]);
  }
  const manifest=JSON.parse(payload.find(([name])=>name==='manifest.json')[1]);
  if(manifest.manifest_version!==3||!/^\d+\.\d+\.\d+$/.test(manifest.version))throw Error('Unexpected manifest.');
  // Never overwrite an existing build or caller data.
  await mkdir(target,{recursive:false});await mkdir(join(target,'sdk'));
  for(const [name,bytes] of payload)await writeFile(join(target,name),bytes,{flag:'wx'});
  await writeFile(join(target,'checksums.sha256'),payload.map(([name,,hash])=>`${hash}  ${name}`).join('\n')+'\n',{flag:'wx'});
  return {version:manifest.version,files:payload.length,output:target};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{if(process.argv.length!==4||process.argv[2]!=='--out')throw Error('Usage: node chrome-extension/build.mjs --out <new-external-directory>');console.log(JSON.stringify(await build(process.argv[3])));}
  catch{console.error('Build failed. Supply a new directory outside the checkout with an existing parent.');process.exitCode=1;}
}
