"use strict";
const {test} = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const {createHash} = require("node:crypto");
const {createPublicInfo} = require("../runtime/public-info");
const project = path.resolve(__dirname, "..");
const version = require("../package.json").version;
const placeholder = '<div class="db-release-version" id="deployedVersion" hidden aria-label="Deployed version"></div>';

const sharedFiles=["package.json","runtime/http-handler.js","runtime/public-info.js","ui/ui-chat.html","ui/assets/ui-chat.js"];
const profileFiles={
  production:["standalone/index.js","standalone/ui.js","standalone/ui-login.html","standalone/ui-login.js","standalone/ui-password-setup.html","standalone/ui-password-setup.js"],
  demo:["demo/index.js","demo/retrieval-admission.js","demo/ui-login.html","demo/ui-login.js"]
};
for(const profile of ["production"])test(profile+" release identity requires only its own profile files, rejects missing or tampered content and wrong profile",t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"pb-public-info-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const files=[...sharedFiles,...profileFiles[profile]].map(relative=>{
    const content=relative==="package.json"?fs.readFileSync(path.join(project,relative)):Buffer.from("Synthetic release content: "+relative+"\n");
    fs.mkdirSync(path.dirname(path.join(root,relative)),{recursive:true});
    fs.writeFileSync(path.join(root,relative),content);
    return {path:relative,bytes:content.length,sha256:createHash("sha256").update(content).digest("hex")};
  });
  const identity=()=>createPublicInfo(profile,root).identity;
  assert.throws(()=>createPublicInfo(undefined,root),/Explicit release identity profile/);
  assert.deepEqual(identity(),{version,revision:null});
  const stage={format:1,profile,branch:profile==="production"?"main":"demo",commit:"a".repeat(40),activation:false,targetId:"PRIVATE",files};
  const write=()=>fs.writeFileSync(path.join(root,"stage.json"),JSON.stringify(stage));
  write();
  const info=createPublicInfo(profile,root);
  assert.deepEqual(info.identity,{version,revision:stage.commit});
  assert.match(info.renderShell(placeholder),/aaaaaaaaaaaa/);
  assert(!info.route("/about").body.includes("PRIVATE"));
  const other=profile==="production"?"demo":"production";
  assert(!fs.existsSync(path.join(root,profileFiles[other][0])),"other profile files are genuinely absent");
  assert.deepEqual(createPublicInfo(other,root).identity,{version,revision:null});
  const entry=stage.files.pop();write();
  assert.deepEqual(identity(),{version,revision:null});
  stage.files.push(entry);write();
  fs.appendFileSync(path.join(root,entry.path),"tampered");
  assert.deepEqual(identity(),{version,revision:null});
  fs.writeFileSync(path.join(root,entry.path),entry.path==="package.json"?fs.readFileSync(path.join(project,entry.path)):Buffer.from("Synthetic release content: "+entry.path+"\n"));
  assert.deepEqual(identity(),{version,revision:stage.commit});
  if(profile==="demo"){
    const relative="demo/retrieval-admission.js";
    fs.appendFileSync(path.join(root,relative),"tampered");
    assert.deepEqual(identity(),{version,revision:null});
  }
});


test("About keeps MIT visible and third-party links in a default-closed native disclosure",()=>{
 const info=createPublicInfo("production",project);
 const routes=[info.route("/about").body, info.renderShell('<body><div id="chatLayout">'+placeholder+'</div></body>'),info.renderShell('<body><div class="db-layout local-settings-layout">'+placeholder+'</div></body>')];
 for(const html of routes){
  const disclosure=html.match(/<details class="about-notices"><summary>Third-party notices &amp; libraries<\/summary>([\s\S]*?)<\/details>/);
  assert(disclosure,"native disclosure must have no open attribute");
  assert.match(html.slice(0,disclosure.index),/href="\/about\/license"/);
  for(const link of ["/about/third-party","/about/third-party-dependencies","/about/notices/dompurify","/about/notices/marked","/about/notices/mermaid","/about/notices/gridjs","/about/notices/shoelace"]){
   assert(disclosure[1].includes('href="'+link+'"'),link);
   assert.equal(info.route(link).status,200);
  }
  assert.match(html,/outstanding notice gaps/);
 }
});
