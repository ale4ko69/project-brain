"use strict";
const fs=require("node:fs"),path=require("node:path"),{createHash}=require("node:crypto");
const {inside}=require("../shared/project-layout");
const {loadApprovedGitSource}=require("../shared/approved-git-source");
const {loadApprovedFolderSource}=require("../shared/approved-folder-source");
const SLUG=/^[a-z0-9][a-z0-9-]{0,63}$/;
const GIT_KEYS="approvedSource,checkoutDir,expectedOrigin,ref,slug,sourceRoot";
const FOLDER_KEYS="approvedSource,expectedBinding,folderDir,kind,ref,slug,sourceRoot";
const BINDING_KEYS=["folderDevice","folderInode","rootDevice","rootInode"];
function canonicalDirectory(value){if(typeof value!=="string"||!path.isAbsolute(value)||path.resolve(value)!==value||fs.realpathSync(value)!==value||!fs.lstatSync(value).isDirectory())throw Error("Canonical absolute directory required");return value;}
function bindingValid(binding){return binding&&typeof binding==="object"&&!Array.isArray(binding)&&Object.keys(binding).sort().join(",")===BINDING_KEYS.join(",")&&BINDING_KEYS.every(key=>typeof binding[key]==="string"&&/^\d{1,30}$/.test(binding[key]));}
function sourceKind(source){return source?.kind==="local-folder"?"local-folder":"git";}
function validateLocalSource(source,runtimeDir){
 if(!source||typeof source!=="object"||Array.isArray(source)||source.approvedSource!==true||typeof source.slug!=="string"||!SLUG.test(source.slug))throw Error("Explicit approved source descriptor required");
 const kind=sourceKind(source),keys=Object.keys(source).sort().join(",");
 if(kind==="git"){
  if(keys!==GIT_KEYS||typeof source.ref!=="string"||! /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(source.ref))throw Error("Explicit approved Git source descriptor required");
  if(source.expectedOrigin!==null&&(typeof source.expectedOrigin!=="string"||!source.expectedOrigin.startsWith("https://")||source.expectedOrigin.includes("@")||source.expectedOrigin.includes("?")||source.expectedOrigin.includes("#")))throw Error("Explicit local null origin or credential-free HTTPS origin required");
 }else if(keys!==FOLDER_KEYS||typeof source.ref!=="string"||!/^[a-f0-9]{64}$/.test(source.ref)||!bindingValid(source.expectedBinding))throw Error("Explicit approved local folder, full content revision and persistent binding required");
 const root=canonicalDirectory(source.sourceRoot),directory=canonicalDirectory(kind==="git"?source.checkoutDir:source.folderDir);
 if(!inside(root,directory)||inside(root,runtimeDir)||inside(runtimeDir,root))throw Error("Separate approved source and runtime directories required");
 return kind==="git"?Object.freeze({...source}):Object.freeze({...source,expectedBinding:Object.freeze({...source.expectedBinding})});
}
async function loadPinnedLocalSource(source){
 if(sourceKind(source)==="git")return loadApprovedGitSource(source);
 // Never silently repin mutable folder content. The future explicit
 // incremental publication workflow must approve a new complete candidate.
 const snapshot=await loadApprovedFolderSource(source);
 if(snapshot.ref!==source.ref)throw Object.assign(Error("Approved local folder content revision changed; explicit repinning required"),{code:"LOCAL_FOLDER_REVISION_CHANGED"});
 return snapshot;
}
function workspaceSourceIdentity(source){
 // Keep legacy Git identity input byte-for-byte compatible with existing
 // workspace.json hashes. New folder kind uses a separate domain and binding.
 if(sourceKind(source)==="git")return [source.slug,source.sourceRoot,source.checkoutDir,source.expectedOrigin];
 return ["local-folder-v1",source.slug,source.sourceRoot,source.folderDir,...BINDING_KEYS.map(key=>source.expectedBinding[key])];
}
function workspaceBindingIdentity(config,ownerSubject){const {source,vector}=config;return createHash("sha256").update(JSON.stringify([...workspaceSourceIdentity(source),ownerSubject,vector.mode,vector.url??null,...(vector.mode==="semantic-bge"?[vector.embeddingUrl]:[])])).digest("hex");}
module.exports={validateLocalSource,loadPinnedLocalSource,workspaceSourceIdentity,workspaceBindingIdentity,sourceKind};
