"use strict";
const {randomBytes,scrypt,timingSafeEqual}=require("node:crypto");
const {promisify}=require("node:util");
const derive=promisify(scrypt);
const N=131072,r=8,p=1,maxmem=160*1024*1024;
const SALT=/^[a-f0-9]{64}$/,HASH=/^[a-f0-9]{64}$/;
let busy=false;
const deny=()=>Object.assign(Error("Authentication unavailable or access denied"),{code:"AUTH_DENIED"});
function validateNewPassword(value){
 if(typeof value!=="string"||!value.isWellFormed()||Buffer.byteLength(value)>512||/\p{Cc}/u.test(value))return false;
 const length=Array.from(value).length;
 return length>=15&&length<=128;
}
function validatePasswordRecord(record){
 return !!record&&typeof record==="object"&&Object.keys(record).sort().join(",")==="N,algorithm,digest,p,r,salt"&&
  record.algorithm==="scrypt"&&record.N===N&&record.r===r&&record.p===p&&typeof record.salt==="string"&&SALT.test(record.salt)&&typeof record.digest==="string"&&HASH.test(record.digest);
}
async function kdf(password,salt){
 // One in-flight memory-hard operation across adapters in this process;
 // never queue unbounded requests or trust stored cost parameters.
 if(!validateNewPassword(password)||busy)throw deny();
 busy=true;
 try{return await derive(password,Buffer.from(salt,"hex"),32,{N,r,p,maxmem});}
 finally{busy=false;}
}
async function hashPassword(password){
 const salt=randomBytes(32).toString("hex"),result=await kdf(password,salt);
 try{return {algorithm:"scrypt",N,r,p,salt,digest:result.toString("hex")};}
 finally{result.fill(0);}
}
async function verifyPassword(password,record){
 if(!validatePasswordRecord(record)||!validateNewPassword(password))return false;
 const result=await kdf(password,record.salt);
 try{return timingSafeEqual(result,Buffer.from(record.digest,"hex"));}
 finally{result.fill(0);}
}
module.exports={validateNewPassword,validatePasswordRecord,hashPassword,verifyPassword};
