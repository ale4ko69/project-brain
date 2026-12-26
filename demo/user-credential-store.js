"use strict";
const fs=require("node:fs"),path=require("node:path");
const {randomBytes,createCipheriv,createDecipheriv}=require("node:crypto");
const uid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function subject(identity){if(identity?.verified!==true||identity.clientId!=="ai-brain"||!["admin","demo"].includes(identity.role)||!uid.test(identity.subject||""))throw Error("Verified account required");return identity.subject.toLowerCase();}
function createUserCredentialStore({directory,encryptionKey,profileId,clock=Date.now,excludedRoots=[]}={}){
 if(typeof directory!=="string"||!path.isAbsolute(directory)||typeof profileId!=="string"||!/^[A-Za-z0-9._-]{1,64}$/.test(profileId))throw Error("Dedicated credential store configuration required");
 const key=Buffer.from(encryptionKey||"","base64");if(key.length!==32)throw Error("Dedicated 256-bit credential encryption key required");
 const actual=fs.realpathSync(directory),stat=fs.lstatSync(directory);if(!stat.isDirectory()||stat.isSymbolicLink()||process.platform!=="win32"&&(stat.mode&0o077)!==0)throw Error("Private credential directory required");
 for(const root of excludedRoots){if(!root)continue;const r=fs.existsSync(root)?fs.realpathSync(root):path.resolve(root);if(actual===r||actual.startsWith(r+path.sep))throw Error("Credential store must be outside project/data/backup tree");}
 if(path.basename(actual)!=="ai-brain-user-credentials")throw Error("Dedicated credential store directory name required");const file=id=>path.join(actual,id+".json"),aad=id=>Buffer.from("project-brain:chat:"+profileId+":"+id);
 function read(id){const location=file(id);if(!fs.existsSync(location))return null;const s=fs.lstatSync(location);if(!s.isFile()||s.isSymbolicLink()||s.size>8192||process.platform!=="win32"&&(s.mode&0o077)!==0)throw Error("Credential unavailable");const envelope=JSON.parse(fs.readFileSync(location,"utf8"));const decipher=createDecipheriv("aes-256-gcm",key,Buffer.from(envelope.iv,"base64"));decipher.setAAD(aad(id));decipher.setAuthTag(Buffer.from(envelope.tag,"base64"));const data=JSON.parse(Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext,"base64")),decipher.final()]).toString("utf8"));if(typeof data.secret!=="string"||!Number.isSafeInteger(data.expiresAt)||typeof data.version!=="string")throw Error("Credential unavailable");return data;}
 function status(identity){const id=subject(identity);const data=read(id);return {connected:Boolean(data&&data.expiresAt>clock()),expiresAt:data?.expiresAt||null,version:data?.version||null};}
 function connect(identity,{secret,ttlDays=30}={}){
  const id=subject(identity);if(typeof secret!=="string"||secret.length<8||secret.length>512||/[\s\p{Cc}]/u.test(secret)||!Number.isSafeInteger(ttlDays)||ttlDays<1||ttlDays>365)throw Error("Invalid credential");
  const location=file(id);if(fs.existsSync(location))read(id);
  const value={secret,expiresAt:clock()+ttlDays*86400000,version:randomBytes(16).toString("hex")},iv=randomBytes(12),cipher=createCipheriv("aes-256-gcm",key,iv);cipher.setAAD(aad(id));const ciphertext=Buffer.concat([cipher.update(JSON.stringify(value)),cipher.final()]);
  const temp=location+"."+randomBytes(12).toString("hex")+".tmp";
  try{fs.writeFileSync(temp,JSON.stringify({iv:iv.toString("base64"),tag:cipher.getAuthTag().toString("base64"),ciphertext:ciphertext.toString("base64")}),{flag:"wx",mode:0o600});fs.renameSync(temp,location);}finally{if(fs.existsSync(temp))fs.unlinkSync(temp);}
  return {connected:true,expiresAt:value.expiresAt};
 }
 function disconnect(identity){const id=subject(identity),location=file(id);if(fs.existsSync(location)){read(id);fs.unlinkSync(location);}return {connected:false,expiresAt:null};}
 function resolve(identity,version){const data=read(subject(identity));if(!data||data.expiresAt<=clock()||data.version!==version)throw Error("Credential unavailable or revoked");return data.secret;}
 function usable(identity,version){try{const s=status(identity);return s.connected&&s.version===version;}catch{return false;}}
 return {status,connect,disconnect,resolve,usable};
}
module.exports={createUserCredentialStore};
