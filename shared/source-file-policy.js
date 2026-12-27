"use strict";
const path=require("node:path");
const INCLUDED_EXTENSIONS=new Set([".md",".txt",".js",".mjs",".cjs",".ts",".tsx",".jsx",".py",".json",".yml",".yaml",".java",".go",".rs",".cs",".c",".cpp",".h",".sql",".html",".css"]);
const EXCLUDED_EXTENSIONS=new Set([".pem",".key",".pfx",".db",".sqlite",".zip",".gz",".tar",".log",".png",".jpg",".pdf"]);
const EXCLUDED_FILE_NAMES=new Set([".env",".env.dev",".env.local","package-lock.json","yarn.lock","pnpm-lock.yaml"]);
const EXCLUDED_DIRS=new Set([".git","node_modules","vendor","dist","build","coverage","__pycache__","runtime","cache"]);
const SENSITIVE_TEXT=/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|gh[pousr]_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9_-]{20,}|AIza[A-Za-z0-9_-]{30,}|AKIA[A-Z0-9]{16}/;

// Shared allowlist for operator-approved source material. This is a content filter,
// not a substitute for source access policy, approval or a comprehensive DLP scan.
function indexableSourcePath(relative){
 if(typeof relative!=="string"||!relative||relative.includes("\\")||/[\x00-\x1f\x7f:]/.test(relative))return false;
 const parts=relative.split("/");
 if(parts.some(part=>!part||part.startsWith(".")||EXCLUDED_DIRS.has(part)))return false;
 const name=parts[parts.length-1],ext=path.posix.extname(name).toLowerCase();
 return !EXCLUDED_FILE_NAMES.has(name)&&INCLUDED_EXTENSIONS.has(ext)&&!EXCLUDED_EXTENSIONS.has(ext);
}
function decodeApprovedSourceText(raw){
 let content;try{content=new TextDecoder("utf-8",{fatal:true}).decode(raw);}catch{return null;}
 return content&&!content.includes("\0")&&!SENSITIVE_TEXT.test(content)?content:null;
}
module.exports={INCLUDED_EXTENSIONS,EXCLUDED_EXTENSIONS,EXCLUDED_FILE_NAMES,EXCLUDED_DIRS,SENSITIVE_TEXT,indexableSourcePath,decodeApprovedSourceText};
