"use strict";
// One opt-in local worker. No interval overlap, startup auto-dispatch, or
// retries: every tick is scheduled only after the previous tick settles.
// The schedule runtime owns durable approval, dedupe and quota enforcement.
function createResearcherWorker({enabled=false,schedules,indexQueue=null,pollMs=30000,setTimer=setTimeout,clearTimer=clearTimeout,clock=()=>new Date()}={}){
 if(typeof enabled!=="boolean"||typeof schedules?.tick!=="function"||!Number.isSafeInteger(pollMs)||pollMs<1000||pollMs>300000||typeof setTimer!=="function"||typeof clearTimer!=="function")throw Error("Invalid local Researcher worker configuration");
 const canRun=()=>enabled||Boolean(indexQueue?.hasWork());
 let started=false,stopping=false,timer=null,active=null,controller=null,lastTick=null,lastCheckedAt=null;
 const status=()=>({enabled,indexingEnabled:Boolean(indexQueue),indexingPending:Boolean(indexQueue?.hasWork()),state:!enabled?"disabled":stopping?(active?"stopping":"stopped"):!started?"not-started":active?"running":"waiting",lastTick,lastCheckedAt,pollMs});
 function schedule(){
  if(!canRun()||!started||stopping||timer!==null||active)return;
  timer=setTimer(()=>{timer=null;return run();},indexQueue?.initialDue?.()?Math.min(1000,pollMs):pollMs);
 }
 async function run(){
  if(!canRun()||!started||stopping||active)return;
  controller=new AbortController();
  const task=Promise.resolve().then(async()=>{if(indexQueue?.hasWork()){const result=await indexQueue.tick({signal:controller.signal});if(result.status!=="idle")return result;}return enabled?schedules.tick({signal:controller.signal}):{status:"idle"};});
  active=task;
  try{
   const result=await task;
   lastTick=["disabled","idle","busy","recovery-required","blocked","skipped","complete","failed","cancelled","stopped"].includes(result?.status)?result.status:"unavailable";
  }catch{lastTick="unavailable";}
  finally{lastCheckedAt=clock().getTime();active=null;controller=null;schedule();}
 }
 function start(){if(started||stopping)return;started=true;schedule();}
 function wake(){if(!started||stopping||active)return;if(timer!==null){clearTimer(timer);timer=null;}schedule();}
 async function stop(){
  stopping=true;
  if(timer!==null){clearTimer(timer);timer=null;}
  controller?.abort();
  // Never close the workspace database until the in-flight tick has settled,
  // including its ledger/artifact/occurrence transaction and recovery state.
  if(active)try{await active;}catch{}
 }
 return Object.freeze({start,stop,status,wake});
}
module.exports={createResearcherWorker};
