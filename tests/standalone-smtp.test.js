"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path"),net=require("node:net"),{execFileSync}=require("node:child_process");
const {startLocalWorkspace,initializeRuntime}=require("../standalone"),{bindLocalOwnerMailbox}=require("../standalone/install");
const email="owner@example.invalid",password="synthetic workspace password",secret="synthetic smtp secret";
const settings={enabled:true,host:"smtp.example.invalid",port:587,tlsMode:"starttls",sender:"notifications@example.invalid",username:"fixture-account",credential:"environment",timeoutMs:1000};
async function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"pb-standalone-smtp-"));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const checkoutDir=path.join(dir,"checkout"),runtimeDir=path.join(dir,"runtime");fs.mkdirSync(checkoutDir);
 const git=(...args)=>execFileSync("git",args,{cwd:checkoutDir,encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim();
 git("init","-q");git("config","user.name","Fixture");git("config","user.email","fixture@example.invalid");fs.writeFileSync(path.join(checkoutDir,"README.md"),"Synthetic local project architecture.");git("add",".");git("commit","-qm","fixture");
 const server=net.createServer();await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));const port=server.address().port;await new Promise(resolve=>server.close(resolve));
 const owner=initializeRuntime(runtimeDir);
 return {owner,config:{runtimeDir,origin:"http://127.0.0.1:"+port,source:{approvedSource:true,sourceRoot:checkoutDir,checkoutDir,slug:"fixture",expectedOrigin:null,ref:git("rev-parse","HEAD")},vector:{mode:"disabled"}}};
}
function client(origin){
 let csrf="",cookies=new Map();
 async function request(route,body=null,headers={}){
  const requestHeaders={...(cookies.size?{Cookie:[...cookies].map(([k,v])=>k+"="+v).join("; ")}:{}),...(body!==null?{"Content-Type":"application/json",Origin:origin,"X-AI-Brain-CSRF":csrf}:{}),...headers};
  const r=await fetch(origin+route,{method:body===null?"GET":"POST",headers:requestHeaders,redirect:"manual",...(body!==null?{body:JSON.stringify(body)}:{})});
  for(const c of r.headers.getSetCookie()){const [pair]=c.split(";"),idx=pair.indexOf("="),key=pair.slice(0,idx),value=pair.slice(idx+1);if(value)cookies.set(key,value);else cookies.delete(key);}
  const raw=await r.text(),data=r.headers.get("content-type")?.includes("application/json")?JSON.parse(raw):raw;
  if(data?.csrf&&r.ok)csrf=data.csrf;
  return {status:r.status,data,headers:r.headers};
 }
 return {request,clear(){cookies.clear();csrf="";}};
}
test("actual standalone Settings SMTP candidate code, activation/restart, OTP/password chooser and password-only authorization",{skip:process.platform==="win32"},async t=>{
 const {owner,config}=await fixture(t),env={SMTP_AUTH_PASSWORD:secret},messages=[];let accept=true;
 const options={smtpEnv:env,smtpCreateTransport:()=>({sendMail:async m=>{messages.push({to:m.to.address,code:/\b[0-9]{6}\b/.exec(m.text)[0]});if(!accept)throw Error("synthetic fail");return {accepted:[email],rejected:[]};},close(){}})};
 let workspace=await startLocalWorkspace(config,options);try{
 const c=client(config.origin),smtp="/local/settings/smtp/";
 assert.equal((await c.request(smtp+"get",{})).status,401);
 assert.equal((await c.request("/auth/local/login",{accessKey:owner.accessKey})).status,200);
 assert.equal((await c.request(smtp+"get",{})).status,401);
 assert.equal((await c.request("/auth/local/password/setup",{password})).status,200);
 assert.equal((await c.request("/auth/local/password/login",{password})).status,200);
 assert.throws(()=>bindLocalOwnerMailbox(config.runtimeDir,email),/Stop the workspace first/);
 assert.equal((await c.request(smtp+"save",{version:0,settings})).status,422);
 await workspace.close();bindLocalOwnerMailbox(config.runtimeDir,email);workspace=await startLocalWorkspace(config,options);c.clear();
 assert.equal(messages.length,0);assert.equal((await c.request("/auth/local/password/login",{password})).status,200);
 const page=await c.request("/settings");assert.equal(page.status,200);assert.match(page.data,/Verify &amp; activate/);assert.match(page.data,/smtp-settings.js/);
 assert.equal((await c.request("/local-assets/smtp-settings.js")).status,200);
 assert.equal((await c.request(smtp+"get",{},{"X-AI-Brain-CSRF":"bad"})).status,401);
 assert.equal((await c.request(smtp+"get",{},{Origin:"http://evil.invalid"})).status,403);
 const before=(await c.request(smtp+"get",{})).data;assert.equal(before.ownerEmail,email);assert.equal(before.active,null);
 const saved=await c.request(smtp+"save",{version:0,settings});assert.equal(saved.status,200);assert.equal(saved.data.version,1);assert.equal(messages.length,0);assert(!JSON.stringify(saved.data).includes(secret));
 assert.equal((await c.request(smtp+"start",{version:1,handle:"A".repeat(43)})).status,400);
 const started=await c.request(smtp+"start",{version:1});assert.equal(started.status,202);assert.equal(messages.length,1);
 assert.deepEqual(started.data,{status:"pending"});assert.match(started.headers.getSetCookie()[0],/^pb-local-smtp-test-\d+=/);
 const wrong=messages[0].code==="000000"?"000001":"000000";
 assert.equal((await c.request(smtp+"verify",{version:1,code:wrong})).status,422);
 assert.equal((await c.request(smtp+"get",{})).data.active,null);
 const active=await c.request(smtp+"verify",{version:1,code:messages[0].code});assert.equal(active.status,200);assert.equal(active.data.restartRequired,true);assert.equal(active.data.otpEnabled,false);assert.equal(active.data.clearChallenge,undefined);assert.match(active.headers.getSetCookie()[0],/Max-Age=0/);
 assert.equal((await c.request("/auth/session")).status,200);assert.deepEqual((await c.request("/auth/status")).data.methods,["local-owner-password"]);
 await workspace.close();workspace=await startLocalWorkspace(config,options);c.clear();assert.equal(messages.length,1);
 assert.deepEqual((await c.request("/auth/status")).data.methods,["local-owner-password","email-otp"]);
 assert.match((await c.request("/login")).data,/chooseOtp/);
 assert.equal((await c.request("/auth/start",{email})).status,202);assert.equal(messages.length,2);
 assert.equal((await c.request("/auth/verify",{code:messages[1].code})).status,200);
 assert.equal((await c.request("/auth/session")).data.email,email);assert.equal((await c.request("/dashboard")).status,403);assert.equal((await c.request("/local/dashboard/status",{})).status,401);assert.equal((await c.request(smtp+"get",{})).status,401);
 assert.equal((await c.request("/local/settings/get",{})).status,403);
 assert.equal((await c.request("/local/sources/available",{})).status,401);assert.equal((await c.request("/local/sources/chats/available",{})).status,401);assert.equal((await c.request("/local/sources/chat",{})).status,401);
 const otpChat=(await c.request("/auth/chats/create",{})).data.chat;assert.match(otpChat.sourceId,/^[a-f0-9-]{36}$/);assert.equal(otpChat.sourceSlug,config.source.slug);
 const otpAnswer=await c.request("/search",{question:"Orchid",mode:"retrieval",chatId:otpChat.id,requestId:require("node:crypto").randomUUID()});assert.equal(otpAnswer.status,200);
 const otpHistory=await c.request("/auth/chats/get",{id:otpChat.id});assert.equal(otpHistory.data.turns.length,1);assert.equal(otpHistory.data.turns[0].sourceRef,config.source.ref);

 assert.equal((await c.request("/auth/local/password/change",{currentPassword:password,password:"synthetic changed password"})).status,401);
 assert.equal((await c.request("/auth/local/password/login",{password})).status,200);
 assert.equal((await c.request(smtp+"get",{})).data.otpEnabled,true);
 assert.equal((await c.request(smtp+"save",{version:2,settings:{...settings,host:"new.example.invalid"}})).status,200);accept=false;
 const bad=await c.request(smtp+"start",{version:3});assert.equal(bad.status,202);assert.equal(messages.length,3);
 assert.equal((await c.request(smtp+"verify",{version:3,code:messages[2].code})).status,422);
 assert.equal((await c.request(smtp+"get",{})).data.active.host,settings.host);
 assert.equal((await c.request("/auth/session")).status,200);
 assert.equal((await c.request(smtp+"disable",{version:3})).status,200);
 assert.deepEqual((await c.request("/auth/status")).data.methods,["local-owner-password"]);
 await workspace.close();bindLocalOwnerMailbox(config.runtimeDir,"new@example.invalid");workspace=await startLocalWorkspace(config,options);c.clear();
 assert.equal((await c.request("/auth/local/password/login",{password})).status,200);
 const rebound=(await c.request(smtp+"get",{})).data;assert.equal(rebound.ownerEmail,"new@example.invalid");assert.equal(rebound.active,null);assert.equal(rebound.candidate,null);assert.equal(messages.length,3);
 }finally{await workspace.close();}
});

test("local six-cell OTP entry distributes paste, supports keyboard, and never reads/submits clipboard without explicit action",async()=>{
 const vm=require("node:vm"),root=path.join(__dirname,"../standalone"),html=fs.readFileSync(path.join(root,"ui-login.html"),"utf8"),js=fs.readFileSync(path.join(root,"ui-login.js"),"utf8");
 assert.equal((html.match(/class="otp-cell"/g)||[]).length,6);
 assert.match(html,/id="localOtpCode1"[^>]+autocomplete="one-time-code"/);
 assert.match(html,/id="localOtpPaste"[^>]*>Paste verification code/);
 const elements=new Map(),make=id=>({id,value:"",textContent:"",hidden:false,disabled:false,dataset:{},events:{},addEventListener(name,fn){this.events[name]=fn;},focus(){focused=id;},querySelector(selector){return element(id+selector);}});
 let focused,reads=0,clipboard="123456",denied=true;
 function element(id){if(!elements.has(id))elements.set(id,make(id));return elements.get(id);}
 for(const id of ["localMethodChooser","localOtpStart","localOtpVerify","otpClipboardHint"])element(id).hidden=true;
 const calls=[],navigations=[];
 const fetch=async(url,options)=>{calls.push({url,options});return {ok:true,status:200,json:async()=>url==="/auth/status"?{status:"available",method:"local-owner-password",methods:["local-owner-password","email-otp"]}:url==="/auth/verify"?{status:"authenticated"}:{status:"pending"}};};
 vm.runInNewContext(js,{document:{getElementById:element},navigator:{clipboard:{async readText(){reads++;if(denied)throw Error("permission denied");return clipboard;}}},fetch,location:{replace:url=>navigations.push(url)}});
 const tick=()=>new Promise(resolve=>setImmediate(resolve));
 await tick();assert.equal(reads,0);assert.equal(element("localMethodChooser").hidden,false);
 element("chooseOtp").events.click();element("localEmail").value=email;element("localOtpStart").events.submit({preventDefault(){}});await tick();
 assert.equal(reads,0);assert.equal(element("localOtpVerify").hidden,false);assert.equal(focused,"localOtpCode1");
 const cells=Array.from({length:6},(_,i)=>element("localOtpCode"+(i+1))),values=()=>cells.map(c=>c.value).join("");
 cells[2].events.paste({preventDefault(){},clipboardData:{getData:()=>"654321"}});assert.equal(values(),"654321");assert.equal(focused,"localOtpCode6");
 assert.equal(calls.filter(c=>c.url==="/auth/verify").length,0);
 cells[5].value="";cells[5].events.keydown({key:"Backspace",preventDefault(){}});assert.equal(cells[4].value,"");assert.equal(focused,"localOtpCode5");
 cells[4].events.keydown({key:"ArrowLeft",preventDefault(){}});assert.equal(focused,"localOtpCode4");
 cells[3].events.keydown({key:"ArrowRight",preventDefault(){}});assert.equal(focused,"localOtpCode5");
 cells[4].value="2";cells[4].events.input();assert.equal(focused,"localOtpCode6");cells[5].value="1";cells[5].events.input();
 const before=values();await element("localOtpPaste").events.click();assert.equal(reads,1);assert.equal(values(),before);assert.match(element("otpClipboardHint").textContent,/denied or unavailable/);assert.equal(element("otpClipboardHint").hidden,false);
 denied=false;clipboard="code 123456";await element("localOtpPaste").events.click();assert.equal(values(),before);assert.match(element("otpClipboardHint").textContent,/No six-digit/);
 clipboard=" 123456\n";await element("localOtpPaste").events.click();assert.equal(values(),"123456");assert.match(element("otpClipboardHint").textContent,/Select Sign in/);assert.equal(calls.filter(c=>c.url==="/auth/verify").length,0);
 await element("localOtpVerify").events.submit({preventDefault(){}});assert.equal(calls.filter(c=>c.url==="/auth/verify").length,1);assert.deepEqual(JSON.parse(calls.at(-1).options.body),{code:"123456"});assert.deepEqual(navigations,["/"]);
});
