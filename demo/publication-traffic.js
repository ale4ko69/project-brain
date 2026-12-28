"use strict";
// One HTTP server, one active handler generation. Requests admitted before
// pause retain their exact generation through response finish/close AND the
// handler promise settlement (including SSE, authorization and history writes).
function createPublicationTraffic(initial,{drainMs=15000}={}){
 if(typeof initial!=="function"||!Number.isSafeInteger(drainMs)||drainMs<1||drainMs>30000)throw Error("Invalid publication traffic");
 let current=initial,active=0,paused=false,listener=null;
 function handler(req,res){
  if(paused){res.writeHead(503,{"Content-Type":"application/json","Cache-Control":"no-store","Retry-After":"2","X-Content-Type-Options":"nosniff"});return res.end(JSON.stringify({error:"Source publication is switching. Retry shortly."}));}
  const admitted=current;active++;let done=false,settled=false,closed=false;
  const finish=()=>{if(done||!settled||!closed)return;done=true;active--;if(active===0)listener?.();};
  const responseDone=()=>{closed=true;res.off("finish",responseDone);res.off("close",responseDone);finish();};
  res.once("finish",responseDone);res.once("close",responseDone);
  Promise.resolve().then(()=>admitted(req,res)).catch(()=>{if(!res.headersSent)res.writeHead(500,{"Content-Type":"application/json","Cache-Control":"no-store"});if(!res.destroyed&&!res.writableEnded)res.end(JSON.stringify({error:"Request unavailable"}));}).finally(()=>{settled=true;if(res.writableFinished||res.destroyed)responseDone();finish();});
 }
 async function pause({signal=null}={}){
  if(paused||signal?.aborted)return null;paused=true;
  const drained=active===0||await new Promise(resolve=>{let done=false;const stop=ok=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener("abort",abort);listener=null;resolve(ok);};const abort=()=>stop(false),timer=setTimeout(()=>stop(false),drainMs);listener=()=>stop(true);signal?.addEventListener("abort",abort,{once:true});if(active===0)stop(true);});
  if(!drained||signal?.aborted){paused=false;return null;}
  let released=false;return Object.freeze({swap(next){if(released||!paused||active!==0||typeof next!=="function")throw Error("Publication traffic not drained");current=next;},release(){if(!released){released=true;paused=false;}}});
 }
 return Object.freeze({handler,pause,status:()=>({paused,active})});
}
module.exports={createPublicationTraffic};
