"use strict";
const {randomUUID,createHash}=require("node:crypto"),fs=require("node:fs");
const hash=v=>createHash("sha256").update(v).digest("hex");
function linuxOwner(pid=process.pid){
 if(process.platform!=="linux"||!Number.isSafeInteger(pid)||pid<1)return null;
 try{const machine=fs.readFileSync("/etc/machine-id","utf8").trim(),boot=fs.readFileSync("/proc/sys/kernel/random/boot_id","utf8").trim();if(!machine||!boot)return null;const stat=fs.readFileSync("/proc/"+pid+"/stat","utf8"),start=stat.slice(stat.lastIndexOf(")")+2).trim().split(/\s+/)[19];if(!/^\d+$/.test(start||""))return null;const namespace=fs.readlinkSync("/proc/self/ns/pid");return {machine:hash(machine),boot:hash(boot),namespace:hash(namespace),uid:process.getuid(),pid,start};}catch{return null;}
}
function linuxOwnerStatus(owner,local){
 if(process.platform!=="linux"||!local||owner.machine!==local.machine||owner.uid!==local.uid)return "unknown";
 if(owner.boot!==local.boot)return "dead"; // Same machine, different kernel boot.
 if(owner.namespace!==local.namespace)return "unknown";
 try{const stat=fs.readFileSync("/proc/"+owner.pid+"/stat","utf8"),start=stat.slice(stat.lastIndexOf(")")+2).trim().split(/\s+/)[19];if(!/^\d+$/.test(start||""))return "unknown";return start===owner.start?"alive":"dead";}catch(e){if(e?.code!=="ENOENT")return "unknown";try{process.kill(owner.pid,0);return "unknown";}catch(probe){return probe?.code==="ESRCH"?"dead":"unknown";}}
}
function validOwner(v){return v&&/^[a-f0-9]{64}$/.test(v.machine||"")&&/^[a-f0-9]{64}$/.test(v.boot||"")&&/^[a-f0-9]{64}$/.test(v.namespace||"")&&Number.isSafeInteger(v.uid)&&v.uid>=0&&Number.isSafeInteger(v.pid)&&v.pid>0&&/^\d+$/.test(v.start||"");}

// A synchronous transaction serializes reservations across SQLite connections.
// Token reservations use a conservative UTF-8 bound and output max, NOT actual
// provider billing or a monetary limit. Each attempt is charged, no refund.
function createWorkloadLedger(db,{clock=()=>new Date(),limits,leaseOwner=linuxOwner(),ownerStatus=linuxOwnerStatus}={}){
 const localOwner=validOwner(leaseOwner)?leaseOwner:null;
 const roles=["chat","researcher"];
 if(!limits||roles.some(role=>{
  const x=limits[role];if(!x||["perPrincipal","perDeployment","maxInputBytes","maxConcurrent"].some(k=>!Number.isSafeInteger(x[k])||x[k]<1))return true;
  const tokenKeys=["maxInputTokens","maxOutputTokens","maxDailyTokens"];return tokenKeys.some(k=>x[k]!=null)&&tokenKeys.some(k=>!Number.isSafeInteger(x[k])||x[k]<1);
 }))throw new Error("Explicit independent limits required");
 db.exec("CREATE TABLE IF NOT EXISTS local_workload_ledger (id TEXT PRIMARY KEY,day TEXT NOT NULL,role TEXT NOT NULL,principal TEXT NOT NULL,input_bytes INTEGER NOT NULL,status TEXT NOT NULL CHECK(status IN ('reserved','complete','failed')),input_token_bound INTEGER,output_token_bound INTEGER,provider TEXT,model TEXT,actual_input_tokens INTEGER,actual_output_tokens INTEGER,cached_input_tokens INTEGER); CREATE INDEX IF NOT EXISTS local_workload_ledger_role_day ON local_workload_ledger(role,day,principal,status)");
 const columns=db.prepare("PRAGMA table_info(local_workload_ledger)").all().map(x=>x.name);if(!columns.includes("input_token_bound"))db.exec("ALTER TABLE local_workload_ledger ADD COLUMN input_token_bound INTEGER");if(!columns.includes("output_token_bound"))db.exec("ALTER TABLE local_workload_ledger ADD COLUMN output_token_bound INTEGER");for(const [name,type] of [["provider","TEXT"],["model","TEXT"],["actual_input_tokens","INTEGER"],["actual_output_tokens","INTEGER"],["cached_input_tokens","INTEGER"]])if(!columns.includes(name))db.exec("ALTER TABLE local_workload_ledger ADD COLUMN "+name+" "+type);
 db.exec("CREATE TABLE IF NOT EXISTS local_workload_leases (id TEXT PRIMARY KEY,machine TEXT NOT NULL,boot TEXT NOT NULL,namespace TEXT NOT NULL,uid INTEGER NOT NULL,pid INTEGER NOT NULL,start TEXT NOT NULL)");
 function recoverLocked(){
  if(!localOwner)return 0;let recovered=0;
  const rows=db.prepare("SELECT l.id,l.machine,l.boot,l.namespace,l.uid,l.pid,l.start FROM local_workload_leases l JOIN local_workload_ledger w ON w.id=l.id WHERE w.status='reserved'").all();
  for(const item of rows){if(!validOwner(item)||item.machine!==localOwner.machine)continue;let state;try{state=ownerStatus(item,localOwner);}catch{state="unknown";}if(state!=="dead")continue;const changed=db.prepare("UPDATE local_workload_ledger SET status='failed' WHERE id=? AND status='reserved' AND actual_input_tokens IS NULL AND actual_output_tokens IS NULL").run(item.id).changes;if(changed){db.prepare("DELETE FROM local_workload_leases WHERE id=?").run(item.id);recovered++;}}
  return recovered;
 }
 function recoverAbandoned(){if(!localOwner)return 0;db.exec("BEGIN IMMEDIATE");try{const n=recoverLocked();db.exec("COMMIT");return n;}catch(e){db.exec("ROLLBACK");throw e;}}
 recoverAbandoned();
 function stats(role,principal,principalLimit=null,principalExempt=false){
  const lim=limits[role],day=clock().toISOString().slice(0,10);
  const global=db.prepare("SELECT count(*) n FROM local_workload_ledger WHERE role=? AND day=?").get(role,day).n;
  const personal=db.prepare("SELECT count(*) n FROM local_workload_ledger WHERE role=? AND day=? AND principal=?").get(role,day,principal).n;
  const active=db.prepare("SELECT count(*) n FROM local_workload_ledger WHERE role=? AND status='reserved'").get(role).n;
  const tokens=lim.maxDailyTokens==null?null:db.prepare("SELECT COALESCE(sum(COALESCE(input_token_bound,?)+COALESCE(output_token_bound,?)),0) n FROM local_workload_ledger WHERE role=? AND day=?").get(lim.maxInputTokens,lim.maxOutputTokens,role,day).n;
  return {global,personal,active,tokens,remaining:Math.max(0,Math.min(lim.perDeployment-global,principalExempt?lim.perDeployment:Math.min(lim.perPrincipal,principalLimit??lim.perPrincipal)-personal)),tokenRemaining:tokens==null?null:Math.max(0,lim.maxDailyTokens-tokens)};
 }
 function reserve({role,userId,runner,questionChars=0,evidenceBytes=0,principalLimit=null,principalExempt=false,inputTokenBound=null}){
  if(!roles.includes(role)||!runner||runner.role!==role||!Number.isSafeInteger(questionChars)||questionChars<0||!Number.isSafeInteger(evidenceBytes)||evidenceBytes<0)throw new Error("Invalid reservation");
  if(role==="chat"&&(!userId||runner.userId!==userId)||role==="researcher"&&(userId!=null||runner.userId!=null))throw new Error("Invalid workload attribution");
  const principal=role==="researcher"?"system":userId,day=clock().toISOString().slice(0,10),lim=limits[role],bytes=questionChars*4+evidenceBytes;
  if(principalExempt!==false&&(role!=="chat"||principalExempt!==true))throw Error("Invalid principal exemption");if(principalLimit!==null&&(!Number.isSafeInteger(principalLimit)||principalLimit<1))throw new Error("Invalid principal limit");
  if(bytes>lim.maxInputBytes)return {allowed:false,reason:"input-limit"};
  if(lim.maxDailyTokens!=null&&(!Number.isSafeInteger(inputTokenBound)||inputTokenBound<1||inputTokenBound>lim.maxInputTokens))return {allowed:false,reason:"input-token-limit"};
  db.exec("BEGIN IMMEDIATE");try{
   recoverLocked();const s=stats(role,principal,principalLimit,principalExempt);
   if(s.remaining<=0||s.active>=lim.maxConcurrent||lim.maxDailyTokens!=null&&s.tokenRemaining<inputTokenBound+lim.maxOutputTokens){db.exec("COMMIT");return {allowed:false,reason:"quota-or-concurrency"};}
   const id=randomUUID();
   db.prepare("INSERT INTO local_workload_ledger(id,day,role,principal,input_bytes,status,input_token_bound,output_token_bound,provider,model) VALUES(?,?,?,?,?,?,?,?,?,?)").run(id,day,role,principal,bytes,"reserved",lim.maxDailyTokens==null?null:inputTokenBound,lim.maxDailyTokens==null?null:lim.maxOutputTokens,typeof runner.provider==="string"?runner.provider:null,typeof runner.model==="string"?runner.model:null);
   if(localOwner)db.prepare("INSERT INTO local_workload_leases VALUES(?,?,?,?,?,?,?)").run(id,localOwner.machine,localOwner.boot,localOwner.namespace,localOwner.uid,localOwner.pid,localOwner.start);
   db.exec("COMMIT");return {allowed:true,id,role,principal,...(lim.maxDailyTokens==null?{}:{inputTokenBound,outputTokenBound:lim.maxOutputTokens})};
  }catch(e){db.exec("ROLLBACK");throw e;}
 }
 function remaining(role,{userId,principalLimit=null,principalExempt=false}={}){if(!roles.includes(role)||role==="chat"&&!userId||role==="researcher"&&userId!=null||principalExempt!==false&&(role!=="chat"||principalExempt!==true))throw Error("Invalid budget subject");recoverAbandoned();const s=stats(role,role==="researcher"?"system":userId,principalLimit,principalExempt);const reset=clock();const resetAt=Date.UTC(reset.getUTCFullYear(),reset.getUTCMonth(),reset.getUTCDate()+1);return {requests:s.remaining,personalUsed:s.personal,personalLimit:principalExempt?null:Math.min(limits[role].perPrincipal,principalLimit??limits[role].perPrincipal),resetAt,concurrencyAvailable:s.active<limits[role].maxConcurrent,tokenBudgetAvailable:s.tokenRemaining==null||s.tokenRemaining>=limits[role].maxOutputTokens+1};}
 function finalize(reservation,status,usage=null){if(!reservation||!reservation.allowed||!["complete","failed"].includes(status))throw new Error("Invalid reservation finalization");const actual=usage&&Number.isSafeInteger(usage.input)&&usage.input>=0&&Number.isSafeInteger(usage.output)&&usage.output>=0?usage:null;db.exec("BEGIN IMMEDIATE");try{const row=db.prepare("UPDATE local_workload_ledger SET status=?,actual_input_tokens=?,actual_output_tokens=?,cached_input_tokens=? WHERE id=? AND role=? AND principal=? AND status='reserved'").run(status,actual?.input??null,actual?.output??null,actual&&Number.isSafeInteger(actual.cachedInput)&&actual.cachedInput>=0&&actual.cachedInput<=actual.input?actual.cachedInput:null,reservation.id,reservation.role,reservation.principal);if(row.changes)db.prepare("DELETE FROM local_workload_leases WHERE id=?").run(reservation.id);db.exec("COMMIT");return row.changes===1||row.changes===1n;}catch(e){db.exec("ROLLBACK");throw e;}}
 return {reserve,finalize,remaining,recoverAbandoned};
}
module.exports={createWorkloadLedger};
