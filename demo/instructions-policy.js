"use strict";
// Personal language/tone/format preference only. Kept separately from
// authentication, authorization, source scope and fixed model instructions.
function validateInstructions(value){
 if(typeof value!=="string")throw Error("Instructions must be text");
 const text=value.replace(/\r\n?/g,"\n").trim();
 if([...text].length>1000||Buffer.byteLength(text,"utf8")>1200||/[\p{Cc}\p{Cf}]/u.test(text.replace(/[\n\t]/g,"")))throw Error("Instructions exceed safe text limit");
 if(/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\b(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|AIza[A-Za-z0-9_-]{30,})\b/i.test(text))throw Error("Do not include credentials in instructions");
 return text;
}
module.exports={validateInstructions};
