"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),{createHash}=require("node:crypto");
const {loadReviewedRuntimePolicy,verifyReviewedRuntimeBlob}=require("../shared/reviewed-public-runtime"),{loadApprovedGitSource}=require("../shared/approved-git-source"),{indexableSourcePath}=require("../shared/source-file-policy");
const ref="e6c3011ee4e6b769d3a705350a99e98cc509b88f",origin="https://github.com/ale4ko69/project-brain.git";
const sha=raw=>createHash("sha256").update(raw).digest("hex"),blob=raw=>createHash("sha1").update("blob "+raw.length+"\0").update(raw).digest("hex");
function fixture(text="export const answer = 42;\n",relativePath="runtime/reviewed.js"){
 const raw=Buffer.from(text),oid=blob(raw),entry={path:relativePath,oid,sha256:sha(raw),bytes:raw.length},actual={mode:"100644",type:"blob",oid,relativePath,raw};return {entry,actual};
}
test("reviewed public runtime policy is exact source-bound, not a global runtime exemption",async()=>{
 const policy=loadReviewedRuntimePolicy({slug:"project-brain",expectedOrigin:origin,ref});assert.equal(policy.files.size,17);assert.equal(policy.manifest.files,202);
 assert(!indexableSourcePath("runtime/knowledge.js"));assert(!policy.files.has("runtime/auth-http.js"));assert(!policy.files.has("runtime/shoelace-assets.json"));
 for(const descriptor of [{slug:"another",expectedOrigin:origin,ref},{slug:"project-brain",expectedOrigin:null,ref},{slug:"project-brain",expectedOrigin:origin,ref:"a".repeat(40)}])assert.throws(()=>loadReviewedRuntimePolicy(descriptor),/manifest mismatch/);
 await assert.rejects(loadApprovedGitSource({approvedSource:true,slug:"project-brain",sourceRoot:"/not-a-real-dir",checkoutDir:"/not-a-real-dir",expectedOrigin:origin,ref:"a".repeat(40)},{reviewedRuntime:true}),/manifest mismatch/);
});
test("reviewed regular tracked code verifies exact bytes and rejects changed path/oid/hash/mode/content",()=>{
 const {entry,actual}=fixture();assert.equal(verifyReviewedRuntimeBlob(entry,actual),"export const answer = 42;\n");
 for(const changed of [{...actual,mode:"120000"},{...actual,mode:"100755"},{...actual,type:"tree"},{...actual,oid:"a".repeat(40)},{...actual,relativePath:"runtime/other.js"},{...actual,raw:Buffer.from("export const answer = 43;\n")},{...actual,raw:Buffer.alloc(1)}])assert.throws(()=>verifyReviewedRuntimeBlob(entry,changed),/manifest mismatch/);
 for(const path of ["runtime/.env","runtime/config.json","runtime/state.db","runtime/nested/file.js","other/runtime/reviewed.js"]){const f=fixture("synthetic safe text",path);assert.throws(()=>verifyReviewedRuntimeBlob(f.entry,f.actual),/manifest mismatch/);}
 const secret=fixture("const synthetic = 'sk-"+"x".repeat(32)+"';"),strong=fixture("password: synthetic-fixture-secret");
 assert.throws(()=>verifyReviewedRuntimeBlob(secret.entry,secret.actual),/manifest mismatch/);assert.throws(()=>verifyReviewedRuntimeBlob(strong.entry,strong.actual),/manifest mismatch/);
});
