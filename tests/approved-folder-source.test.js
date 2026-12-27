"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path"),{createHash}=require("node:crypto");
const {loadApprovedFolderSource}=require("../shared/approved-folder-source");
const linux=process.platform==="linux"&&fs.existsSync("/proc/self/fd");
const hash=value=>createHash("sha256").update(value).digest("hex");
function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),"pb-approved-folder-"));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const sourceRoot=path.join(root,"sources");fs.mkdirSync(sourceRoot);function folder(parent,slug){const folderDir=path.join(sourceRoot,parent,"same-name");fs.mkdirSync(folderDir,{recursive:true});return {approvedSource:true,slug,sourceRoot,folderDir};}return{root,sourceRoot,folder};}
function write(dir,name,value){const file=path.join(dir,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,value);return file;}
const options={skip:!linux&&"Linux descriptor-relative filesystem support required"};
test("approved same-basename folders have stable independent source IDs and deterministic content manifests",options,async t=>{
 const {folder}=fixture(t),a=folder("first","alpha-docs"),b=folder("second","beta-docs");
 for(const source of [a,b]){write(source.folderDir,"zeta.txt","same text\n");write(source.folderDir,"nested/Guide.md","same guide\n");write(source.folderDir,"README.md","same introduction\n");}
 const one=await loadApprovedFolderSource(a),two=await loadApprovedFolderSource(b),again=await loadApprovedFolderSource({...a,expectedBinding:one.binding});
 assert.equal(one.slug,"alpha-docs");assert.equal(two.slug,"beta-docs");assert.notDeepEqual(one.binding,two.binding);assert.equal(one.ref,two.ref);assert.deepEqual(one,again);assert.match(one.ref,/^[a-f0-9]{64}$/);
 assert.deepEqual(one.manifest.map(v=>v.relativePath),["README.md","nested/Guide.md","zeta.txt"]);assert.deepEqual(one.manifest.map(v=>v.hash),one.files.map(v=>hash(v.content)));assert.equal(one.manifest[0].bytes,Buffer.byteLength(one.files[0].content));
 assert(Object.isFrozen(one)&&Object.isFrozen(one.files)&&Object.isFrozen(one.files[0])&&Object.isFrozen(one.manifest)&&Object.isFrozen(one.binding));assert(!JSON.stringify(one).includes(a.folderDir));
 // Existing index contract receives these exact slug/ref/files without any
 // database or registry writes from the loader.
 assert.deepEqual(Object.keys(one.files[0]).sort(),["content","hash","relativePath"]);
});
test("strict hidden/private/credential, binary, oversized, symlink and hardlink exclusions",options,async t=>{
 const {root,folder}=fixture(t),source=folder("first","docs"),dir=source.folderDir;
 for(const [name,text] of [["README.md","approved markdown"],["guide/Architecture.MD","approved guide"],["code/main.py","print('synthetic')"],[".env","hidden marker"],[".hidden/README.md","hidden marker"],["Node_Modules/reference.txt","dependency marker"],["private/reference.md","private marker"],["Credentials/reference.md","private marker"],["secrets.json","secret path marker"],["api-key.txt","secret path marker"],["runtime/reference.txt","private marker"],["backups/reference.txt","private marker"],["data/reference.txt","private marker"],["archive.pdf","unsupported marker"],["key.pem","unsupported marker"],["package-lock.json","unsupported marker"],["secret-looking.md","not read by filename filter"],["settings.md","password = 'synthetic-private-password'"],["auth.md","Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123456789"],["token-note.md","ghp_"+"A".repeat(35)],["basic-auth.md","https://fixture:syntheticpassword@example.invalid/"],["jwt.md","eyJabcdefghijk.abcdefghijk.abcdefghijk"],["binary.txt",Buffer.from([0xff,0xfe])],["nul.txt",Buffer.from([65,0,66])],["huge.md","x".repeat(200)]])write(dir,name,text);
 const outside=write(root,"outside.md","OUTSIDE_SYNTHETIC_MARKER");fs.symlinkSync(outside,path.join(dir,"outside-link.md"));fs.symlinkSync(root,path.join(dir,"outside-dir"));fs.linkSync(outside,path.join(dir,"outside-hardlink.md"));
 const snapshot=await loadApprovedFolderSource(source,{maxBytes:128});assert.deepEqual(snapshot.files.map(f=>f.relativePath),["README.md","code/main.py","guide/Architecture.MD"]);assert(snapshot.skipped>=20);assert(!JSON.stringify(snapshot).includes("OUTSIDE_SYNTHETIC_MARKER"));assert(!JSON.stringify(snapshot).includes("synthetic-private-password"));
 // Excluded content changes do not change the indexed candidate revision.
 write(dir,"private/reference.md","different private marker");const again=await loadApprovedFolderSource({...source,expectedBinding:snapshot.binding},{maxBytes:128});assert.equal(again.ref,snapshot.ref);
});
test("added, edited, deleted and renamed files change exact manifest/ref; prior snapshot remains immutable",options,async t=>{
 const {folder}=fixture(t),source=folder("first","docs"),dir=source.folderDir;write(dir,"README.md","original");write(dir,"old.md","same bytes");
 const initial=await loadApprovedFolderSource(source),descriptor=Object.freeze({...source,expectedBinding:initial.binding});const original=JSON.stringify(initial);
 write(dir,"new.md","new file");write(dir,"README.md","changed");fs.renameSync(path.join(dir,"old.md"),path.join(dir,"renamed.md"));const second=await loadApprovedFolderSource(descriptor);assert.notEqual(second.ref,initial.ref);assert.deepEqual(second.manifest.map(f=>f.relativePath),["README.md","new.md","renamed.md"]);assert.equal(second.manifest.find(v=>v.relativePath==="renamed.md").hash,initial.manifest.find(v=>v.relativePath==="old.md").hash);
 fs.unlinkSync(path.join(dir,"new.md"));const third=await loadApprovedFolderSource(descriptor);assert.notEqual(third.ref,second.ref);assert.deepEqual(third.manifest.map(f=>f.relativePath),["README.md","renamed.md"]);assert.equal(JSON.stringify(initial),original);assert.deepEqual(fs.readdirSync(dir).sort(),["README.md","renamed.md"]);
});
test("explicit approval, canonical root containment and immutable root binding; root symlink/replacement denied",options,async t=>{
 const {root,sourceRoot,folder}=fixture(t),source=folder("first","docs");write(source.folderDir,"README.md","safe");
 for(const invalid of [{...source,approvedSource:false},{...source,slug:"../escape"},{...source,sourceRoot:"/"},{...source,folderDir:"/tmp"},{...source,folderDir:"relative"},{...source,folderDir:source.folderDir+"/.."},{...source,expectedBinding:{folderInode:"bad"}}])await assert.rejects(()=>loadApprovedFolderSource(invalid),/Explicit approved/);
 const hidden=path.join(sourceRoot,".hidden","docs");fs.mkdirSync(hidden,{recursive:true});write(hidden,"README.md","hidden marker");await assert.rejects(()=>loadApprovedFolderSource({...source,sourceRoot:hidden,folderDir:hidden}),/Explicit approved/);const privateDir=path.join(sourceRoot,"private","docs");fs.mkdirSync(privateDir,{recursive:true});write(privateDir,"README.md","private marker");await assert.rejects(()=>loadApprovedFolderSource({...source,folderDir:privateDir}),/Explicit approved/);const outside=path.join(root,"outside");fs.mkdirSync(outside);write(outside,"README.md","outside marker");const link=path.join(sourceRoot,"linked");fs.symlinkSync(outside,link);await assert.rejects(()=>loadApprovedFolderSource({...source,folderDir:link}),/Canonical approved/);
 await assert.rejects(()=>loadApprovedFolderSource({...source,folderDir:path.join(sourceRoot,"nonexistent")}),e=>!/nonexistent|\/tmp\//.test(e.message)&&/unavailable/.test(e.message));
 const first=await loadApprovedFolderSource(source);const old=source.folderDir+"-old";fs.renameSync(source.folderDir,old);fs.mkdirSync(source.folderDir);write(source.folderDir,"README.md","replacement");await assert.rejects(()=>loadApprovedFolderSource({...source,expectedBinding:first.binding}),/binding changed/);assert.equal(first.files[0].content,"safe");
});
test("concurrent dirty scan, revocation and every scan budget fail closed; no prior descriptor writes",options,async t=>{
 const {folder}=fixture(t),source=folder("first","docs"),dir=source.folderDir;write(dir,"README.md","initial");const previous=await loadApprovedFolderSource(source);const descriptor=Object.freeze({...source,expectedBinding:previous.binding});const serialized=JSON.stringify(descriptor);
 let calls=0;await assert.rejects(()=>loadApprovedFolderSource(descriptor,{allowed:()=>{if(++calls===5)write(dir,"README.md","changed during scan");return true;}}),/changed during scan/);assert.equal(previous.files[0].content,"initial");assert.equal(JSON.stringify(descriptor),serialized);
 calls=0;await assert.rejects(()=>loadApprovedFolderSource(descriptor,{allowed:()=>++calls<5}),/Source disabled/);
 write(dir,"second.md","another file");for(const limit of [{maxFiles:1},{maxTotalBytes:1},{maxScanBytes:1},{maxEntries:1}])await assert.rejects(()=>loadApprovedFolderSource(descriptor,limit),/budget/);
 write(dir,"a/b/c.md","deep");await assert.rejects(()=>loadApprovedFolderSource(descriptor,{maxDepth:1}),/depth budget/);
 const empty=folder("empty","empty-docs");write(empty.folderDir,".env","ignored");await assert.rejects(()=>loadApprovedFolderSource(empty),/No indexable files/);
 assert.equal(JSON.stringify(descriptor),serialized);assert.deepEqual(fs.readdirSync(dir).sort(),["README.md","a","second.md"]);
});
test("directory replaced by symlink during traversal cannot read outside; ambiguous case collisions denied",options,async t=>{
 const {root,folder}=fixture(t),source=folder("first","docs"),dir=source.folderDir;write(dir,"README.md","safe");write(dir,"nested/Guide.md","safe nested");const outside=path.join(root,"outside");fs.mkdirSync(outside);write(outside,"Guide.md","outside marker");
 let calls=0;await assert.rejects(()=>loadApprovedFolderSource(source,{allowed:()=>{if(++calls===5){fs.renameSync(path.join(dir,"nested"),path.join(root,"displaced"));fs.symlinkSync(outside,path.join(dir,"nested"));}return true;}}),/changed during scan/);
 const snapshot=await loadApprovedFolderSource(source);assert.deepEqual(snapshot.files.map(v=>v.relativePath),["README.md"]);assert(!JSON.stringify(snapshot).includes("outside marker"));
 write(dir,"readme.md","ambiguous");await assert.rejects(()=>loadApprovedFolderSource(source),/case-colliding/);
});

test("canonical ancestor sibling churn does not invalidate approved folder; scanned directory metadata race still fails",options,async t=>{
 const {root,folder}=fixture(t),source=folder("first","docs"),dir=source.folderDir;write(dir,"README.md","stable approved evidence");write(dir,"nested/Guide.md","nested evidence");
 const original=fs.openSync;let ancestorChurn=0,sourceChurn=0;
 try{
  // Deterministically perform a real unrelated sibling creation between the
  // ancestor's lstat and fstat. This reproduces concurrent /tmp churn without
  // scheduling races or modifying anything outside the disposable fixture.
  fs.openSync=function(file,flags,...rest){const fd=original.call(fs,file,flags,...rest);if(typeof file==="string"&&file.startsWith("/proc/self/fd/")&&path.basename(file)===path.basename(root)&&(flags&fs.constants.O_DIRECTORY)){const marker=path.join(root,`sibling-${++ancestorChurn}`);fs.writeFileSync(marker,"unrelated fixture");fs.utimesSync(root,1000+ancestorChurn,1000+ancestorChurn);}return fd;};
  const first=await loadApprovedFolderSource(source),second=await loadApprovedFolderSource({...source,expectedBinding:first.binding});assert.equal(first.ref,second.ref);assert(ancestorChurn>=4);assert.equal(first.files.length,2);
  // The same mutation inside a directory being enumerated is still a strict
  // consistency failure, not mistaken for harmless ancestor churn.
  fs.openSync=function(file,flags,...rest){const fd=original.call(fs,file,flags,...rest);if(typeof file==="string"&&file.startsWith("/proc/self/fd/")&&path.basename(file)==="nested"&&(flags&fs.constants.O_DIRECTORY)){fs.writeFileSync(path.join(dir,"nested",`changed-${++sourceChurn}.txt`),"changed during scan");fs.utimesSync(path.join(dir,"nested"),2000,2000);}return fd;};
  await assert.rejects(()=>loadApprovedFolderSource(source),/changed during scan/);assert(sourceChurn>0);assert.equal(first.files.length,2);
 }finally{fs.openSync=original;}
});
