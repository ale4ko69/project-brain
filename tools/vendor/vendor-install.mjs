/* Project Brain vendor assets: pinned, byte-verified source-only installation.
 * No package manager, scripts, eval, dynamic imports of downloaded files, or execution. */
import { constants } from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PREFIX = 'ui/assets/vendor/';
const MANIFEST_SHA256 = '06c37a4686119a59925edf897b1741ffc2c64c3571d123b09a60f602e498a981';
const LIMIT = 5 * 1024 * 1024;
const STATIC_URLS = Object.freeze({
  'dompurify.min.js': 'https://unpkg.com/dompurify@3.1.6/dist/purify.min.js',
  'dompurify-LICENSE.txt': 'https://unpkg.com/dompurify@3.1.6/LICENSE',
  'marked.min.js': 'https://unpkg.com/marked@15.0.12/marked.min.js',
  'marked-LICENSE.txt': 'https://unpkg.com/marked@15.0.12/LICENSE.md',
  'mermaid.min.js': 'https://unpkg.com/mermaid@10.9.8/dist/mermaid.min.js',
  'mermaid-LICENSE.txt': 'https://raw.githubusercontent.com/mermaid-js/mermaid/49c1a1c7d1faa995b07cc7224543bd0d9a7a9e70/LICENSE',
  'gridjs/gridjs.umd.js': 'https://unpkg.com/gridjs@6.2.0/dist/gridjs.umd.js',
  'gridjs/mermaid.min.css': 'https://unpkg.com/gridjs@6.2.0/dist/theme/mermaid.min.css',
  'gridjs/LICENSE': 'https://unpkg.com/gridjs@6.2.0/LICENSE',
  'shoelace/LICENSE.md': 'https://unpkg.com/@shoelace-style/shoelace@2.20.1/LICENSE.md'
});
function sri(bytes) { return 'sha256-' + createHash('sha256').update(bytes).digest('base64'); }
function expectedUrl(relative) {
  if (Object.hasOwn(STATIC_URLS, relative)) return STATIC_URLS[relative];
  if (/^shoelace\/(?:chunks\/chunk\.[A-Za-z0-9]+\.js|components\/[a-z0-9-]+\/[a-z0-9-]+(?:\.component)?\.js|themes\/[a-z0-9-]+\.css|translations\/[a-z0-9-]+\.js|utilities\/[a-z0-9-]+\.js|shoelace(?:-autoloader)?\.js)$/.test(relative))
    return 'https://unpkg.com/@shoelace-style/shoelace@2.20.1/cdn/' + relative.substring('shoelace/'.length);
  return null;
}
export function validateManifest(manifest) {
  if (!manifest || manifest.schemaVersion !== 1 || !Array.isArray(manifest.assets) || manifest.assets.length < 1 || manifest.assets.length > 100)
    throw new Error('Invalid vendor manifest schema');
  const keys = new Set();
  let total = 0;
  for (const a of manifest.assets) {
    if (!a || typeof a.path !== 'string' || !a.path.startsWith(PREFIX) || a.path.length > 180 ||
        a.path.split('/').some(s => !/^[A-Za-z0-9_.-]+$/.test(s) || s === '.' || s === '..' || s.endsWith('.') || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s)))
      throw new Error('Destination outside strict vendor allowlist');
    const key = a.path.toLowerCase();
    if (keys.has(key)) throw new Error('Duplicate vendor destination');
    keys.add(key);
    const expected = expectedUrl(a.path.substring(PREFIX.length));
    if (!expected || a.url !== expected) throw new Error('Source and destination not in pinned vendor allowlist');
    const u = new URL(a.url);
    if (u.protocol !== 'https:' || u.username || u.password || u.port || u.search || u.hash || u.href !== a.url)
      throw new Error('Invalid pinned HTTPS URL');
    if (!Number.isSafeInteger(a.bytes) || a.bytes < 1 || a.bytes > LIMIT ||
        !/^sha256-[A-Za-z0-9+/]{43}=$/.test(a.sha256) || Buffer.from(a.sha256.slice(7), 'base64').length !== 32)
      throw new Error('Invalid asset length or hash');
    total += a.bytes;
  }
  if (total > 10*1024*1024) throw new Error('Vendor asset budget exceeded');
  return manifest.assets;
}
async function statOrNull(f) {
  try { return await fs.lstat(f); } catch (err) { if (err.code === 'ENOENT') return null; throw err; }
}
function inside(root, child) {
  const relative = path.relative(root, child);
  return relative !== '' && !relative.startsWith('..'+path.sep) && relative !== '..' && !path.isAbsolute(relative);
}
async function rootDirectory(input) {
  const requested = path.resolve(input);
  const st = await fs.lstat(requested);
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('Root must be a real existing directory');
  return await fs.realpath(requested);
}
// Every existing directory is checked without following symlinks (including junctions).
// Missing paths are not created during verification. All writes are below the resolved root.
async function destination(root, asset, createDirs = false, createdDirs = []) {
  let dir = root;
  const parts = asset.path.split('/');
  for (const segment of parts.slice(0, -1)) {
    dir = path.join(dir, segment);
    if (!inside(root, dir)) throw new Error('Destination escaped root');
    let st = await statOrNull(dir);
    if (!st) {
      if (!createDirs) continue;
      try { await fs.mkdir(dir, {mode: 0o755}); createdDirs.push(dir); }
      catch (err) { if (err.code !== 'EEXIST') throw err; }
      st = await fs.lstat(dir);
    }
    if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('Unsafe vendor directory: '+asset.path);
    const real = await fs.realpath(dir);
    if (!inside(root, real) || path.relative(dir, real) !== '') throw new Error('Vendor directory is redirected');
  }
  const target = path.join(dir, parts.at(-1));
  if (!inside(root, target)) throw new Error('Destination escaped root');
  return target;
}
async function assetState(target, asset) {
  const st = await statOrNull(target);
  if (!st) return 'missing';
  if (st.isSymbolicLink() || !st.isFile()) throw new Error('Unsafe vendor file: '+asset.path);
  if (st.size !== asset.bytes) return 'mismatch';
  let flags = constants.O_RDONLY;
  // O_NOFOLLOW is supported on Linux; where unavailable we still reject symlinks above.
  if (typeof constants.O_NOFOLLOW === 'number') flags |= constants.O_NOFOLLOW;
  const fd = await fs.open(target, flags);
  try {
    const actual = await fd.stat();
    if (!actual.isFile() || actual.dev !== st.dev || actual.ino !== st.ino || actual.size !== asset.bytes) throw new Error('Vendor file identity changed');
    const content = await fd.readFile();
    return content.length === asset.bytes && sri(content) === asset.sha256 ? 'correct' : 'mismatch';
  } finally { await fd.close(); }
}
async function download(asset, file, fetchImpl) {
  const response = await fetchImpl(asset.url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(30000), headers: {'Accept':'*/*'} });
  if (response.status !== 200 || !response.body) throw new Error('Unexpected HTTP response for '+asset.path+': '+response.status);
  const reader = response.body.getReader();
  let size=0, handle;
  const hash = createHash('sha256');
  try {
    handle = await fs.open(file, 'wx', 0o644);
    while (true) {
      const {done, value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>asset.bytes)throw new Error('Vendor asset exceeded expected length: '+asset.path);
      hash.update(value);
      // writeFile on an open FileHandle continues at its current offset.
      await handle.writeFile(value);
    }
    if (size!==asset.bytes || 'sha256-'+hash.digest('base64')!==asset.sha256)
      throw new Error('Vendor integrity mismatch: '+asset.path);
    await handle.sync();
  } finally {
    try { await reader.cancel(); } catch {}
    if(handle) await handle.close();
  }
}
async function removeOwnFile(file) { try { await fs.unlink(file); } catch(err) { if(err.code !== 'ENOENT') throw err; } }

// Tests inject a mock fetch and small pinned-path manifest; the production CLI additionally
// authenticates the whole fixed 85-entry manifest before calling this function.
export async function installVendor({root,manifest,verifyOnly=false,fetchImpl=globalThis.fetch}) {
  const assets=validateManifest(manifest);
  const base=await rootDirectory(root);
  const missing=[], mismatch=[];
  let correct=0;
  for (const asset of assets) {
    const target=await destination(base,asset);
    const state=await assetState(target,asset);
    if (state==='correct') correct++;
    else if (state==='missing') missing.push(asset);
    else mismatch.push(asset.path);
  }
  if (verifyOnly) return {total:assets.length,correct,missing:missing.map(a=>a.path),mismatch,installed:0};
  // Never overwrite a pre-existing unknown/mismatched file. The installer is intentionally
  // not a repair tool. A caller can review/move incorrect files explicitly and retry.
  if (mismatch.length) throw new Error('Existing vendor content differs; no files changed: '+mismatch.join(', '));
  if (!missing.length) return {total:assets.length,correct,missing:[],mismatch:[],installed:0};

  // Staging under the explicit root uses the same filesystem as the destination, enabling
  // atomic no-overwrite hard-links. All bytes are verified before *any* destination linkage.
  const stage=await fs.mkdtemp(path.join(base,'.vendor-stage-'));
  if(!inside(base,stage))throw new Error('Invalid staging directory');
  const staged=missing.map((asset,index)=>({asset,file:path.join(stage,String(index))}));
  const linked=[],createdDirs=[];
  try {
    for(let offset=0;offset<staged.length;offset+=4) {
      const batch=await Promise.allSettled(staged.slice(offset,offset+4).map(({asset,file})=>download(asset,file,fetchImpl)));
      const failed=batch.find(r=>r.status==='rejected');
      if(failed)throw failed.reason;
    }
    for(const {asset,file} of staged) {
      const target=await destination(base,asset,true,createdDirs);
      const state=await assetState(target,asset);
      if(state==='correct'){correct++;continue;}
      if(state==='mismatch')throw new Error('Vendor destination changed during download');
      try {
        await fs.link(file,target);  // atomic fail-if-exists; never rename over existing
        linked.push({target,file});
      } catch(err) {
        if(err.code==='EEXIST' && await assetState(target,asset)==='correct'){correct++;continue;}
        throw err;
      }
    }
    return {total:assets.length,correct,missing:[],mismatch:[],installed:linked.length};
  } catch(err) {
    // Roll back only links created by this invocation, and only if inode still matches.
    for(const entry of linked.reverse()) {
      const [a,b]=await Promise.all([statOrNull(entry.target),statOrNull(entry.file)]);
      if(a?.isFile() && b?.isFile() && a.dev===b.dev && a.ino===b.ino)await removeOwnFile(entry.target);
    }
    for(const dir of createdDirs.reverse()) {
      try { await fs.rmdir(dir); } catch(e) { if(!['ENOENT','ENOTEMPTY','EEXIST'].includes(e.code)) throw e; }
    }
    throw err;
  } finally {
    for(const {file} of staged)await removeOwnFile(file);
    await fs.rmdir(stage);
  }
}

async function cli() {
  const args=process.argv.slice(2);
  let root=null, verifyOnly=false;
  for(let i=0;i<args.length;i++) {
    if(args[i]==='--root' && root===null && args[i+1] && !args[i+1].startsWith('--')) root=args[++i];
    else if(args[i]==='--verify-only' && !verifyOnly) verifyOnly=true;
    else throw new Error('Usage: node vendor-install.mjs --root <existing-project-dir> [--verify-only]');
  }
  if(!root)throw new Error('An explicit --root directory is required');
  const manifestBytes=await fs.readFile(new URL('./vendor-manifest.json',import.meta.url));
  const hash=createHash('sha256').update(manifestBytes).digest('hex');
  if(hash!==MANIFEST_SHA256)throw new Error('Manifest hash mismatch; use verified installer + manifest pair');
  const manifest=JSON.parse(manifestBytes);
  if(manifest.assets.length!==85)throw new Error('Manifest is incomplete');
  const result=await installVendor({root,manifest,verifyOnly});
  console.log(JSON.stringify(result,null,2));
  if(result.missing.length||result.mismatch.length)process.exitCode=2;
}
if(process.argv[1] && import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href)
  cli().catch(err=>{console.error(err.message);process.exitCode=1;});
