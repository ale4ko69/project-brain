"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),os=require("node:os"),{spawnSync}=require("node:child_process");
const {createPublicInfo}=require("../runtime/public-info");
const project=path.resolve(__dirname,"..");
const common=["package.json","runtime/http-handler.js","runtime/public-info.js","ui/ui-chat.html","ui/assets/ui-chat.js"];
const files={
 production:["standalone/index.js","standalone/ui.js","standalone/ui-login.html","standalone/ui-login.js","standalone/ui-password-setup.html","standalone/ui-password-setup.js"],
 demo:["demo/index.js","demo/retrieval-admission.js","demo/ui-login.html","demo/ui-login.js"]
};
const env={...process.env,GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:process.platform==="win32"?"NUL":"/dev/null",GIT_AUTHOR_NAME:"Release fixture",GIT_AUTHOR_EMAIL:"fixture@example.invalid",GIT_COMMITTER_NAME:"Release fixture",GIT_COMMITTER_EMAIL:"fixture@example.invalid"};
function execute(cwd,cmd,args){const result=spawnSync(cmd,args,{cwd,env,encoding:"utf8",timeout:30000});assert.equal(result.status,0,result.stderr);return result.stdout.trim();}
for(const profile of ["production","demo"])test("actual "+profile+" source stage attests only the corresponding release profile",t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),"pb-profile-stage-"));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const checkout=path.join(root,"checkout"),remote=path.join(root,"remote.git"),output=path.join(root,"artifacts"),branch=profile==="production"?"main":"demo",target=profile+"-fixture";
 fs.mkdirSync(output);
 execute(root,"git",["init","--bare","--initial-branch="+branch,remote]);
 execute(root,"git",["clone",remote,checkout]);
 const allowlist=[...common,...files[profile]];
 for(const file of allowlist){const destination=path.join(checkout,file);fs.mkdirSync(path.dirname(destination),{recursive:true});fs.copyFileSync(path.join(project,file),destination);}
 execute(checkout,"git",["add",...allowlist]);
 execute(checkout,"git",["commit","-m","Profile provenance fixture"]);
 const commit=execute(checkout,"git",["rev-parse","HEAD"]);
 execute(checkout,"git",["push","origin",branch]);
 const config=path.join(root,"release.json");
 fs.writeFileSync(config,JSON.stringify({profile,branch,targetId:target,repository:remote,files:allowlist}));
 const stage=JSON.parse(execute(root,process.execPath,[path.join(project,"tools/release/publish-"+profile+".mjs"),"--repo",checkout,"--config",config,"--target",target,"--commit",commit,"--output",output,"--stage"]));
 const other=profile==="production"?"demo":"production",version=require("../package.json").version;
 assert.deepEqual(createPublicInfo(profile,stage.path).identity,{version,revision:commit});
 assert.deepEqual(createPublicInfo(other,stage.path).identity,{version,revision:null});
 assert(!fs.existsSync(path.join(stage.path,files[other][0])));
 assert.equal(JSON.parse(fs.readFileSync(path.join(stage.path,"stage.json"),"utf8")).activation,false);
 const tamper=path.join(stage.path,files[profile].at(-1));
 fs.appendFileSync(tamper,"tampered");
 assert.deepEqual(createPublicInfo(profile,stage.path).identity,{version,revision:null});
});
