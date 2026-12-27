"use strict";
// Only private transcript text is imported; metadata, sources, identities and
// permissions are never accepted from an imported file. No network or AI.
const maxImportBytes=65536;
function parseChatImport(text,format){
 if(typeof text!=="string"||Buffer.byteLength(text)>maxImportBytes||!text.trim()||!["markdown","json"].includes(format))throw Error("Invalid transcript file");
 let title="Imported chat",messages=[];
 if(format==="json"){
  const raw=JSON.parse(text);if(!raw||typeof raw!=="object"||Array.isArray(raw))throw Error("Invalid transcript");
  const permitted=["title","chat","messages","exportedAt","version","format"];if(Object.keys(raw).some(k=>!permitted.includes(k)))throw Error("Unsupported transcript metadata");
  title=typeof raw.title==="string"?raw.title:typeof raw.chat?.title==="string"?raw.chat.title:title;
  if(!Array.isArray(raw.messages))throw Error("Invalid transcript messages");
  for(const message of raw.messages){if(!message||typeof message!=="object"||!["user","assistant"].includes(message.role)||typeof message.content!=="string")throw Error("Invalid transcript role or text");messages.push({role:message.role,content:message.content});}
 }else{
  const lines=text.replace(/\r\n?/g,"\n").split("\n");let fence=null,role=null,parts=[],sourceSection=false;
  const flush=()=>{if(role){messages.push({role,content:parts.join("\n").trim()});}parts=[];};
  for(const line of lines){
   const fm=/^\s{0,3}(`{3,}|~{3,})/.exec(line);if(fm){if(!fence)fence=fm[1][0];else if(fence===fm[1][0])fence=null;if(role&&!sourceSection)parts.push(line);continue;}
   if(!fence){
    const header=/^##\s+(User|Question|Assistant|Answer)\s*$/i.exec(line);if(header){flush();role=/^(user|question)$/i.test(header[1])?"user":"assistant";sourceSection=false;continue;}
    if(/^###\s+Sources\s*$/i.test(line)){sourceSection=true;continue;}
    if(!role){const t=/^#\s+(.+)$/.exec(line);if(t&&!/Chat Export$/i.test(t[1]))title=t[1];const legacy=/^<!--\s*title:\s*(.*?)\s*-->$/.exec(line);if(legacy)title=legacy[1];continue;}
   }
   if(role&&!sourceSection)parts.push(line);
  }
  if(fence)throw Error("Unterminated code fence");flush();
 }
 if(messages.length<2||messages.length>100||messages.length%2!==0)throw Error("Complete question/answer pairs required");
 const clean=value=>value.replace(/<!--[\s\S]*?-->/g,"").replace(/\bhttps?:\/\/[^\s<>"')]+/gi,"[link omitted]").trim();
 const turns=[];for(let i=0;i<messages.length;i+=2){const q=messages[i],a=messages[i+1];if(q.role!=="user"||a.role!=="assistant")throw Error("Complete question/answer pairs required");const question=clean(q.content),answer=clean(a.content);if(!question||question.length>1000||!answer||answer.length>16000)throw Error("Transcript message exceeds bounds");turns.push({question,answer});}
 return {title:clean(title).slice(0,80)||"Imported chat",turns};
}
module.exports={parseChatImport,maxImportBytes};