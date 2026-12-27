"use strict";
const fs=require("node:fs"),path=require("node:path"),{createHash}=require("node:crypto"),{crc32}=require("node:zlib");
const root=fs.realpathSync(path.resolve(__dirname,".."));
const hash=b=>createHash("sha256").update(b).digest("hex");
const exact=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const MAX_ARCHIVE=12*1024*1024;
function privateRead(directory,name,max){
 if(!/^[A-Za-z0-9._-]+$/.test(name)||name==="."||name==="..")throw Error("Invalid artifact filename");
 const fd=fs.openSync(path.join(directory,name),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 try{const info=fs.fstatSync(fd);if(!info.isFile()||info.uid!==process.getuid()||info.nlink!==1||(info.mode&0o022)!==0||info.size<1||info.size>max)throw Error("Invalid artifact file");const bytes=Buffer.alloc(info.size);let offset=0;while(offset<bytes.length){const count=fs.readSync(fd,bytes,offset,bytes.length-offset,null);if(!count)throw Error("Artifact changed");offset+=count;}if(fs.fstatSync(fd).size!==info.size||fs.readSync(fd,Buffer.alloc(1),0,1,null)!==0)throw Error("Artifact changed");return bytes;}finally{fs.closeSync(fd);}
}
function readPrivateDirectory(runtimeDir){
 const directory=path.join(runtimeDir,"chrome-extension-release"),stat=fs.lstatSync(directory);
 if(!stat.isDirectory()||stat.isSymbolicLink()||stat.uid!==process.getuid()||(stat.mode&0o077)!==0||fs.realpathSync(directory)!==directory)throw Error("Private artifact directory required");
 return directory;
}
async function expectedMembers(){
 const {PACKAGED_FILES}=await import("../chrome-extension/build.mjs");const members=[];
 for(const name of Object.keys(PACKAGED_FILES).sort()){
  const source=path.join(root,PACKAGED_FILES[name]),stat=fs.lstatSync(source);
  if(!stat.isFile()||stat.isSymbolicLink()||fs.realpathSync(source)!==source||stat.size>1024*1024)throw Error("Unexpected approved source");
  const bytes=fs.readFileSync(source);members.push({name,bytes});
 }
 const manifest=JSON.parse(members.find(v=>v.name==="manifest.json").bytes);
 if(manifest.manifest_version!==3||!/^\d+\.\d+\.\d+$/.test(manifest.version))throw Error("Unexpected extension version");
 const checksums=Buffer.from(members.map(v=>`${hash(v.bytes)}  ${v.name}`).join("\n")+"\n");members.push({name:"checksums.sha256",bytes:checksums});members.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
 return {version:manifest.version,members};
}
// Verify exact deterministic stored ZIP structure, CRC, members, bytes and offsets.
// No extraction, execution, arbitrary filenames or generated download fallback.
function verifyStoredZip(archive,members){
 const bad=()=>{throw Error("Archive does not match approved build");};
 if(archive.length<22)bad();const end=archive.length-22;
 if(archive.readUInt32LE(end)!==0x06054b50||archive.readUInt16LE(end+4)!==0||archive.readUInt16LE(end+6)!==0||archive.readUInt16LE(end+8)!==members.length||archive.readUInt16LE(end+10)!==members.length||archive.readUInt16LE(end+20)!==0)bad();
 const centralStart=archive.readUInt32LE(end+16),centralSize=archive.readUInt32LE(end+12);if(centralStart+centralSize!==end||centralStart>=end)bad();
 let offset=0,central=centralStart;
 for(const {name,bytes} of members){const file=Buffer.from(name),crc=crc32(bytes),size=bytes.length,n=file.length;
  if(offset+30+n+size>centralStart||central+46+n>end)bad();
  const local=archive.subarray(offset,offset+30),c=archive.subarray(central,central+46);
  if(local.readUInt32LE(0)!==0x04034b50||local.readUInt16LE(4)!==20||local.readUInt16LE(6)!==0||local.readUInt16LE(8)!==0||local.readUInt16LE(10)!==0||local.readUInt16LE(12)!==33||local.readUInt32LE(14)!==crc||local.readUInt32LE(18)!==size||local.readUInt32LE(22)!==size||local.readUInt16LE(26)!==n||local.readUInt16LE(28)!==0)bad();
  if(!archive.subarray(offset+30,offset+30+n).equals(file)||!archive.subarray(offset+30+n,offset+30+n+size).equals(bytes))bad();
  if(c.readUInt32LE(0)!==0x02014b50||c.readUInt16LE(4)!==0x0314||c.readUInt16LE(6)!==20||c.readUInt16LE(8)!==0||c.readUInt16LE(10)!==0||c.readUInt16LE(12)!==0||c.readUInt16LE(14)!==33||c.readUInt32LE(16)!==crc||c.readUInt32LE(20)!==size||c.readUInt32LE(24)!==size||c.readUInt16LE(28)!==n||c.readUInt16LE(30)!==0||c.readUInt16LE(32)!==0||c.readUInt16LE(34)!==0||c.readUInt16LE(36)!==0||c.readUInt32LE(38)!==0x81a40000||c.readUInt32LE(42)!==offset||!archive.subarray(central+46,central+46+n).equals(file))bad();
  offset+=30+n+size;central+=46+n;
 }
 if(offset!==centralStart||central!==end)bad();
}
const quotePosix=value=>"'"+value.replaceAll("'","'\\''")+"'";
function createIntegrationArtifact(runtimeDir){
 const buildCommand="umask 077; node chrome-extension/build-zip.mjs --out "+quotePosix(path.join(runtimeDir,"chrome-extension-release"));
 async function inspect(){
  let version=null;try{
   const expected=await expectedMembers();version=expected.version;const filename=`project-brain-chrome-extension-${version}.zip`,sidecar=filename+".sha256",directory=readPrivateDirectory(runtimeDir);
   if(!exact(fs.readdirSync(directory).sort(),[filename,sidecar,"artifact-manifest.json"].sort()))throw Error("Unexpected artifact directory contents");
   const archive=privateRead(directory,filename,MAX_ARCHIVE),checksum=privateRead(directory,sidecar,512),manifestBytes=privateRead(directory,"artifact-manifest.json",16384),digest=hash(archive);
   const expectedManifest={schemaVersion:1,artifactType:"chrome-extension-unpacked-zip",version,archive:{filename,size:archive.length,sha256:digest},files:expected.members.map(({name,bytes})=>({path:name,size:bytes.length,sha256:hash(bytes)}))};
   if(!manifestBytes.equals(Buffer.from(JSON.stringify(expectedManifest,null,2)+"\n"))||checksum.toString("utf8")!==`${digest}  ${filename}\n`)throw Error("Artifact manifest or checksum mismatch");
   verifyStoredZip(archive,expected.members);
   return {status:{state:"ready",version,filename,size:archive.length,sha256:digest,downloads:[filename,sidecar,"artifact-manifest.json"],buildCommand},files:new Map([[filename,{bytes:archive,type:"application/zip"}],[sidecar,{bytes:checksum,type:"text/plain; charset=utf-8"}],["artifact-manifest.json",{bytes:manifestBytes,type:"application/json; charset=utf-8"}]])};
  }catch(error){return {status:{state:error?.code==="ENOENT"?"missing":"invalid",version,buildCommand},files:new Map()};}
 }
 return {async status(){return (await inspect()).status;},async download(name){return (await inspect()).files.get(name)||null;}};
}
module.exports={createIntegrationArtifact,verifyStoredZip};
