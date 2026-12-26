"use strict";
// Independent bounded literal-term FTS query for the demo only.
// User input never supplies operators, field selectors or raw SQL.
function queryLiteralTerms(text){
 if(typeof text!=="string"||text.length>1000)return "";
 const terms=[...new Set((text.match(/[\p{L}\p{N}_]{2,}/gu)||[]).map(x=>x.slice(0,80)))].slice(0,16);
 return terms.map(t=>'"'+t+'"').join(" OR ");
}
function retrieveAuthorizedWiki(db,question,scope,{limit=5,maxBytes=65536}={}){
 if(!scope||!Array.isArray(scope.permittedSourceSlugs)||typeof scope.canReadWikiRow!=="function")throw Error("Fresh scope required");
 const match=queryLiteralTerms(question),slugs=scope.permittedSourceSlugs;
 if(!match||!slugs.length)return [];
 if(slugs.length>32||slugs.some(s=>!/^[a-z0-9][a-z0-9-]{0,63}$/.test(s)))throw Error("Invalid scope");
 const filters=slugs.map(()=>"(path LIKE ?)").join(" OR ");
 const rows=db.prepare("SELECT path,title,content,teams FROM wiki_search WHERE wiki_search MATCH ? AND ("+filters+") ORDER BY rank LIMIT ?").all(match,...slugs.map(s=>s+"/%"),limit*3);
 let bytes=0;const found=[];
 for(const row of rows){const size=Buffer.byteLength(row.content||"");if(!scope.canReadWikiRow(row)||!size||bytes+size>maxBytes)continue;found.push(row);bytes+=size;if(found.length>=limit)break;}
 return found;
}
module.exports={queryLiteralTerms,retrieveAuthorizedWiki};