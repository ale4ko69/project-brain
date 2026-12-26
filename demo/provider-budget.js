"use strict";
function bounded(env,key,fallback,min,max){const raw=env[key],value=raw==null||raw===""?fallback:Number(raw);if(!Number.isSafeInteger(value)||value<min||value>max)throw Error("Invalid bounded provider policy: "+key);return value;}
function providerBudget(env,prefix,{maxRequests=1000,defaultPersonal=30}={}){
 const requests=bounded(env,prefix+"_DAILY_REQUESTS",null,1,maxRequests);
 const perPrincipal=bounded(env,prefix+"_PER_PRINCIPAL_DAILY_REQUESTS",Math.min(requests,defaultPersonal),1,300);
 const maxInputTokens=bounded(env,prefix+"_MAX_INPUT_TOKENS",24000,512,64000);
 const maxOutputTokens=bounded(env,prefix+"_MAX_OUTPUT_TOKENS",512,64,4096);
 const maxDailyTokens=bounded(env,prefix+"_DAILY_TOKEN_CAP",requests*(maxInputTokens+maxOutputTokens),64,100000000);
 return {perDeployment:requests,perPrincipal,maxInputBytes:24000,maxConcurrent:1,maxInputTokens,maxOutputTokens,maxDailyTokens};
}
module.exports={providerBudget};
