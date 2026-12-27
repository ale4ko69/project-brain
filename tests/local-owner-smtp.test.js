"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path"),net=require("node:net");
const {createLocalOwnerSmtp,normalizeSmtpSettings}=require("../shared/local-owner-smtp");
const {initializeLocalOwner,configureLocalOwnerEmail,createLocalOwnerAuth}=require("../shared/local-owner-auth");
const email="owner@example.invalid",secret="synthetic SMTP secret",env={SMTP_AUTH_PASSWORD:secret},origin="http://127.0.0.1:18080";
const settings=(changes={})=>({enabled:true,host:"smtp.example.invalid",port:587,tlsMode:"starttls",sender:"notifications@example.invalid",username:"fixture-user",credential:"environment",timeoutMs:1000,...changes});
function setup(t){const directory=fs.mkdtempSync(path.join(os.tmpdir(),"pb-owner-smtp-"));t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));return directory;}
test("SMTP disabled by default and explicit validated TLS contract; no connection on construction or inspection",()=>{
 let calls=0;const createTransport=()=>{calls++;throw Error("unexpected");};
 assert.equal(createLocalOwnerSmtp({createTransport}),null);
 const adapter=createLocalOwnerSmtp({settings:settings(),ownerEmail:email,env,createTransport});
 assert.equal(adapter.inspect().credentialConfigured,true);assert.equal(calls,0);assert(!JSON.stringify(adapter.inspect()).includes(secret));
 for(const invalid of [{host:"smtp://smtp.example.invalid"},{host:"127.0.0.1"},{host:"smtp.example.invalid:587"},{port:0},{tlsMode:"plain"},{tlsMode:"optional"},{sender:"foo@example.invalid\r\nBcc:bar@example.invalid"},{sender:"x@example.invalid,y@example.invalid"},{username:"x\n"},{credential:"CHAT_AI_API_KEY"},{password:"raw"},{timeoutMs:10001},{tls:{rejectUnauthorized:false}}])assert.throws(()=>normalizeSmtpSettings(settings(invalid)));
 assert.throws(()=>createLocalOwnerSmtp({settings:settings(),ownerEmail:email,env:{CHAT_AI_API_KEY:secret},createTransport}));
 assert.throws(()=>createLocalOwnerSmtp({settings:settings(),ownerEmail:"a@example.invalid,b@example.invalid",env,createTransport}));
 for(const [field,value] of [["username",secret],["host","SYNTHETIC-SECRET.example.invalid"],["sender","synthetic-secret@example.invalid"]]){
  const password=field==="username"?secret:"synthetic-secret";
  assert.throws(()=>createLocalOwnerSmtp({settings:settings({[field]:value}),ownerEmail:email,env:{SMTP_AUTH_PASSWORD:password},createTransport}));
 }
 assert.equal(calls,0);
});
test("both TLS modes enforce certificate validation and single bound recipient; generic errors/no OTP leakage, no retry",async()=>{
 for(const tlsMode of ["implicit","starttls"]){
  let calls=0,closed=0;const adapter=createLocalOwnerSmtp({settings:settings({tlsMode}),ownerEmail:email,env,createTransport:options=>{
   calls++;assert.equal(options.secure,tlsMode==="implicit");assert.equal(options.requireTLS,tlsMode==="starttls");assert.equal(options.ignoreTLS,false);assert.equal(options.opportunisticTLS,false);assert.deepEqual(options.tls,{minVersion:"TLSv1.2",rejectUnauthorized:true,servername:"smtp.example.invalid"});assert.equal(options.auth.pass,secret);assert.equal(options.logger,false);assert.equal(options.debug,false);assert.equal(options.maxRecipients,1);
   return {sendMail:async message=>{assert.deepEqual(message.envelope,{from:"notifications@example.invalid",to:[email]});assert.equal(message.to.address,email);assert.match(message.text,/123456/);assert.equal(message.subject,"Project Brain verification code");assert(message.signal instanceof AbortSignal);assert.equal(message.disableFileAccess,true);assert.equal(message.disableUrlAccess,true);return {accepted:[email],rejected:[]};},close(){closed++;}};
  }});
  for(const invalid of [{to:"other@example.invalid",code:"123456",expiresInSeconds:300},{to:email,code:"123456\r\n",expiresInSeconds:300},{to:email,code:"123456",expiresInSeconds:301}])await assert.rejects(()=>adapter.sendCode(invalid));
  assert.equal(calls,0);assert.equal(await adapter.sendCode({to:email,code:"123456",expiresInSeconds:300}),undefined);assert.equal(calls,1);assert.equal(closed,1);
 }
 let attempts=0;const bad=createLocalOwnerSmtp({settings:settings(),ownerEmail:email,env,createTransport:()=>({sendMail:async()=>{attempts++;throw Error("server error "+secret+" 123456");},close(){}})});
 await assert.rejects(()=>bad.sendCode({to:email,code:"123456",expiresInSeconds:300}),e=>!e.message.includes(secret)&&!e.message.includes("123456"));
 assert.equal(attempts,1);
});
test("absolute delivery deadline aborts active transport, rejects concurrent calls, no late acceptance",async()=>{
 let calls=0,closed=0,signal,resolve;const adapter=createLocalOwnerSmtp({settings:settings(),ownerEmail:email,env,createTransport:()=>({sendMail:message=>{calls++;signal=message.signal;return new Promise(r=>resolve=r);},close(){closed++;}})});
 const promise=adapter.sendCode({to:email,code:"123456",expiresInSeconds:300});
 await assert.rejects(()=>adapter.sendCode({to:email,code:"234567",expiresInSeconds:300}));
 await assert.rejects(()=>promise);assert.equal(signal.aborted,true);assert.equal(calls,1);assert.equal(closed,1);resolve({accepted:[email],rejected:[]});
});
test("private SMTP file is dedicated and owner-only, missing/symlink cannot activate or send",{skip:process.platform==="win32"},async t=>{
 const directory=setup(t),file=path.join(directory,"smtp.credential");
 const args={settings:settings({credential:"private-file"}),ownerEmail:email,credentialDirectory:directory,createTransport:()=>{throw Error("unexpected");}};
 fs.writeFileSync(file,secret+"\n",{mode:0o600});
 const adapter=createLocalOwnerSmtp(args);assert.equal(adapter.inspect().credentialConfigured,true);assert(!JSON.stringify(adapter.inspect()).includes(secret));
 fs.chmodSync(file,0o644);assert.equal(adapter.inspect().credentialConfigured,false);assert.throws(()=>createLocalOwnerSmtp(args));await assert.rejects(()=>adapter.sendCode({to:email,code:"123456",expiresInSeconds:300}));
 fs.chmodSync(file,0o600);fs.renameSync(file,file+".saved");fs.symlinkSync(file+".saved",file);assert.throws(()=>createLocalOwnerSmtp(args));
});
test("local OTP/password or bootstrap session remains independent; failed synthetic SMTP doesn't authenticate",{skip:process.platform==="win32"},async t=>{
 const directory=setup(t),owner=initializeLocalOwner({directory});configureLocalOwnerEmail({directory,email});
 let code,accept=false;const mailTransport=createLocalOwnerSmtp({settings:settings(),ownerEmail:email,env,createTransport:()=>({sendMail:async m=>{code=/\b[0-9]{6}\b/.exec(m.text)[0];if(!accept)throw Error("SMTP failure");return {accepted:[email],rejected:[]};},close(){}})});
 let now=0;const adapter=createLocalOwnerAuth({directory,origin,mailTransport,clock:()=>now}),id=c=>c.split(";")[0].split("=")[1];
 const failed=await adapter.otp.start({email,requestOrigin:origin});await assert.rejects(()=>adapter.otp.verify({handle:id(failed.cookie),code,requestOrigin:origin}));
 const bootstrap=await adapter.login({accessKey:owner.accessKey,requestOrigin:origin});assert.equal((await adapter.resume({sessionId:id(bootstrap.cookie)})).identity.subject,owner.subject);
 const password="synthetic durable password";
 await adapter.setupPassword({password,sessionId:id(bootstrap.cookie),csrf:bootstrap.csrf,requestOrigin:origin});
 const signIn=await adapter.loginPassword({password,requestOrigin:origin});
 assert.equal((await adapter.resume({sessionId:id(signIn.cookie)})).identity.subject,owner.subject);
 accept=true;now+=60000;const sent=await adapter.otp.start({email,requestOrigin:origin});
 const otp=await adapter.otp.verify({handle:id(sent.cookie),code,requestOrigin:origin});assert.equal((await adapter.resume({sessionId:id(otp.cookie)})).identity.email,email);
});
// Optional real dependency contract: a synthetic local TCP endpoint advertises
// AUTH but refuses STARTTLS. The pinned client must not transmit credentials,
// MAIL FROM, recipient or DATA. No real message is delivered.
let installed=false;try{installed=require("../shared/smtp-runtime/node_modules/nodemailer/package.json").version==="11.4.1";}catch{}
test("pinned SMTP client refuses server without STARTTLS, never sees cleartext auth",{skip:!installed},async t=>{
 const commands=[];const server=net.createServer(socket=>{
  socket.setEncoding("utf8");socket.write("220 fixture ESMTP\r\n");
  let pending="";socket.on("data",chunk=>{pending+=chunk;let index;while((index=pending.indexOf("\r\n"))>=0){const line=pending.slice(0,index);pending=pending.slice(index+2);commands.push(line);if(/^EHLO /i.test(line))socket.write("250-fixture\r\n250 AUTH PLAIN\r\n");else if(/^STARTTLS$/i.test(line))socket.write("454 TLS not available\r\n");else socket.write("500 not supported\r\n");}});
 });
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
 const adapter=createLocalOwnerSmtp({settings:settings({host:"localhost",port:server.address().port,timeoutMs:3000}),ownerEmail:email,env});
 await assert.rejects(()=>adapter.sendCode({to:email,code:"123456",expiresInSeconds:300}));
 assert(commands.some(x=>/^EHLO /i.test(x)));assert(!commands.some(x=>/^(AUTH|MAIL FROM|RCPT TO|DATA)/i.test(x)));assert(!commands.join("\n").includes(secret));
});
