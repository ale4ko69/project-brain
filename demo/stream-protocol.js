"use strict";
// Real provider SSE. No raw token is exposed: each complete section must carry
// exact authorized source paths, pass bounded parsing, and pass current ACL.
function section(value,paths){
 if(!value||typeof value.text!=="string"||!value.text.trim()||value.text.length>6000||!Array.isArray(value.citations)||!value.citations.length||value.citations.length>8||value.citations.some(p=>typeof p!=="string"||!paths.has(p)))throw Error("Invalid grounded section");
 return {text:value.text,citations:[...new Set(value.citations)]};
}
function readySections(raw,paths){
 const start=/^\s*\{\s*"sections"\s*:\s*\[/.exec(raw);if(!start)return [];
 const result=[];let pos=start[0].length;
 while(pos<raw.length){
  while(/[\s,]/.test(raw[pos]||"")&&pos<raw.length)pos++;
  if(raw[pos]==="]"||pos===raw.length)break;if(raw[pos]!=="{")throw Error("Malformed grounded section");
  const begin=pos;let depth=0,inString=false,escaped=false;
  for(;pos<raw.length;pos++){
   const ch=raw[pos];
   if(inString){if(escaped)escaped=false;else if(ch==="\\")escaped=true;else if(ch==='"')inString=false;continue;}
   if(ch==='"'){inString=true;continue;}if(ch==="{")depth++;else if(ch==="}"){depth--;if(depth===0)break;}
  }
  if(depth!==0||inString||pos===raw.length)break;
  result.push(section(JSON.parse(raw.slice(begin,pos+1)),paths));if(result.length>6)throw Error("Too many answer sections");pos++;
 }
 return result;
}
async function readGroundedSse(response,{paths,authorize,onSection,signal}){
 if(!response.ok||!String(response.headers.get("content-type")).includes("text/event-stream")||!response.body)throw Error("Expected provider event stream");
 const reader=response.body.getReader(),decode=new TextDecoder();let pending="",raw="",sent=0,emitted=[],done=false,usage=null,finish=null;
 const stop=()=>{void reader.cancel().catch(()=>{});};
 signal?.addEventListener("abort",stop,{once:true});
 try{
  // Raw chunks remain private and bounded; only complete, validated sections cross the authorization boundary.
  while(!done){if(signal?.aborted)throw Error("Stream authorization revoked");
   const chunk=await reader.read();if(signal?.aborted)throw Error("Stream authorization revoked");if(chunk.done)break;pending+=decode.decode(chunk.value,{stream:true});if(pending.length>65536)throw Error("Stream event too large");
   let end;while((end=pending.indexOf("\n"))>=0){const line=pending.slice(0,end).trim();pending=pending.slice(end+1);if(!line.startsWith("data:"))continue;const payload=line.slice(5).trim();if(payload==="[DONE]"){done=true;break;}const event=JSON.parse(payload);if(event.error)throw Error("Provider stream failed");if(event.usage)usage=event.usage;
    const choice=event.choices?.[0];if(choice?.finish_reason)finish=choice.finish_reason;const text=choice?.delta?.content;if(text==null)continue;if(typeof text!=="string")throw Error("Invalid stream chunk");raw+=text;if(raw.length>19000)throw Error("Stream response too large");
    const sections=readySections(raw,paths);while(sent<sections.length){if(signal?.aborted||authorize&&await authorize()!==true)throw Error("Stream authorization revoked");if(sections.slice(0,sent+1).map(s=>s.text).join("\n\n").length>16000)throw Error("Stream response too large");await onSection(sections[sent],sent);emitted.push(sections[sent]);sent++;}
   }
  }
  if(signal?.aborted||!done||finish!=="stop"||!Number.isSafeInteger(usage?.prompt_tokens)||usage.prompt_tokens<0||!Number.isSafeInteger(usage?.completion_tokens)||usage.completion_tokens<0)throw Error("Incomplete provider stream");
  const parsed=JSON.parse(raw);if(!Array.isArray(parsed.sections)||!parsed.sections.length||parsed.sections.length>6||parsed.sections.length!==sent)throw Error("Incomplete grounded sections");
  const sections=parsed.sections.map(s=>section(s,paths));if(JSON.stringify(sections)!==JSON.stringify(emitted))throw Error("Stream final sections changed");return {parsed:{text:sections.map(s=>s.text).join("\n\n"),citations:[...new Set(sections.flatMap(s=>s.citations))],relatedQuestions:parsed.relatedQuestions},usage};
 }catch(e){e.streamUsage=usage;throw e;}finally{signal?.removeEventListener("abort",stop);void reader.cancel().catch(()=>{});}
}
module.exports={readGroundedSse,readySections};
