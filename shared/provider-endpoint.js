"use strict";
// Only an explicit operator-approved endpoint, never a URL from retrieved
// documents/user chat. HTTP is opt-in and only exact IPv4 loopback.
function providerEndpoint(endpoint,{allowHttpLoopback=false}={}){
 if(typeof endpoint!=="string"||endpoint.length>512||/[\p{Cc}\p{Cf}\s]/u.test(endpoint))throw Error("Invalid provider endpoint");
 let url;try{url=new URL(endpoint);}catch{throw Error("Invalid provider endpoint");}
 const loopback=url.protocol==="http:"&&allowHttpLoopback===true&&/^http:\/\/127\.0\.0\.1(?::[1-9][0-9]{0,4})?\//.test(endpoint)&&url.hostname==="127.0.0.1";
 if((url.protocol!=="https:"&&!loopback)||url.username||url.password||url.search||url.hash||!url.pathname.endsWith("/chat/completions"))throw Error("An explicit HTTPS or approved loopback chat completions endpoint is required");
 return url;
}
module.exports={providerEndpoint};
