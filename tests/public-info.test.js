"use strict";
const {test} = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const {createHash} = require("node:crypto");
const {createPublicInfo} = require("../runtime/public-info");
const {createHandler} = require("../demo");
const project = path.resolve(__dirname, "..");
const version = require("../package.json").version;
const placeholder = '<div class="db-release-version" id="deployedVersion" hidden aria-label="Deployed version"></div>';

const sharedFiles=["package.json","runtime/http-handler.js","runtime/public-info.js","ui/ui-chat.html","ui/assets/ui-chat.js"];
const profileFiles={
  production:["standalone/index.js","standalone/ui.js","standalone/ui-login.html","standalone/ui-login.js","standalone/ui-password-setup.html","standalone/ui-password-setup.js"],
  demo:["demo/index.js","demo/retrieval-admission.js","demo/ui-login.html","demo/ui-login.js"]
};
for(const profile of ["production","demo"])test(profile+" release identity requires only its own profile files, rejects missing or tampered content and wrong profile",t=>{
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
function request(handler,url,{method="GET",headers={}}={}) {
  let status,raw,outputHeaders={};
  return handler({method,url,headers},{setHeader(k,v){outputHeaders[k]=v;},writeHead(code,h){status=code;Object.assign(outputHeaders,h);},end(v){raw=v;}}).then(()=>({status,raw,headers:outputHeaders}));
}
test("public About documents do not consult authentication, and private routes stay protected", async () => {
  let calls=0;
  const auth={resume:async()=>{calls++;throw Error("denied");}};
  const handler=createHandler({auth,knowledge:{}});
  const about=await request(handler,"/about");
  assert.equal(about.status,200);
  assert.equal(calls,0);
  assert(about.raw.includes(version));
  assert(!about.raw.includes("<script"));
  assert(about.headers["Content-Security-Policy"].includes("default-src 'none'"));
  const paths=["/about/license","/about/third-party","/about/third-party-dependencies","/about/notices/dompurify","/about/notices/marked","/about/notices/mermaid","/about/notices/gridjs","/about/notices/shoelace"];
  for(const url of paths){
    assert(about.raw.includes('href="'+url+'"'));
    const notice=await request(handler,url);
    assert.equal(notice.status,200);
    assert.match(notice.headers["Content-Type"],/^text\/plain/);
  }
  assert.equal(calls,0);
  for(const url of ["/about/../package.json","/about/%2e%2e/.env","/about/license?x=1","/about/notices/private"]){
    assert.notEqual((await request(handler,url)).status,200);
  }
  assert.notEqual((await request(handler,"/about",{method:"POST"})).status,200);
  assert.equal((await request(handler,"/admin")).headers.Location,"/login");
  const login=await request(handler,"/login");
  assert.equal(login.status,200);
  assert(login.raw.includes("Version "+version));
  assert(login.raw.includes('href="/about"'));
});
test("authenticated chat and admin show version and About", async()=>{
  const subject="fixture";
  const auth={resume:async({sessionId})=>{
    if(sessionId!=="S".repeat(43))throw Error("denied");
    return {identity:{verified:true,role:"admin",subject,email:"fixture@example.invalid",dailyLimit:2},csrf:"C".repeat(43)};
  }};
  const handler=createHandler({auth,knowledge:{}});
  for(const url of ["/","/admin"]){
    const page=await request(handler,url,{headers:{cookie:"__Host-ai-brain-session="+"S".repeat(43)}});
    assert.equal(page.status,200);
    assert(page.raw.includes("Version "+version));
    assert(page.raw.includes('id="aboutNav" href="/about"'));
  }
});
