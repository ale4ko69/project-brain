"use strict";
const fs=require("node:fs"),path=require("node:path");

// Hosted-only static resources. Exact routes map to fixed sibling files;
// request paths are never appended to a filesystem path.
const hostedAssets=new Map([
 ["/preview",["ui-preview.html","text/html"]],
 ["/preview-assets/preview.js",["ui-preview.js","application/javascript"]],
 ["/preview-assets/login.js",["ui-login.js","application/javascript"]],
 ["/preview-assets/admin.js",["ui-admin.js","application/javascript"]],
 ["/preview-assets/admin-observability.js",["ui-admin-observability.js","application/javascript"]],
 ["/preview-assets/demo-observability.js",["ui-demo-observability.js","application/javascript"]]
]);
function resolveHostedAsset(url){
 const asset=hostedAssets.get(url);
 if(!asset)return null;
 const [name,type]=asset;
 return Object.freeze({type,read:()=>fs.readFileSync(path.join(__dirname,name),"utf8")});
}
module.exports={resolveHostedAsset};
