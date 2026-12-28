"use strict";
const invalidWeek=()=>Object.assign(Error("INVALID_WEEK"),{code:"INVALID_WEEK"});
// Monday UTC, half-open [start,end) interval; no locale-dependent parsing.
function researchWeek(weekStart){
 if(typeof weekStart!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(weekStart))throw invalidWeek();
 const start=Date.parse(weekStart+"T00:00:00.000Z"),date=new Date(start);
 if(!Number.isSafeInteger(start)||start<0||date.getUTCDay()!==1||date.toISOString().slice(0,10)!==weekStart)throw invalidWeek();
 return {start,end:start+7*86400000};
}
function currentResearchWeek(now=Date.now()){
 const date=new Date(now);
 if(!Number.isSafeInteger(date.getTime())||date.getTime()<0)throw invalidWeek();
 date.setUTCHours(0,0,0,0);date.setUTCDate(date.getUTCDate()-(date.getUTCDay()+6)%7);
 const weekStart=date.toISOString().slice(0,10);researchWeek(weekStart);return weekStart;
}
module.exports={researchWeek,currentResearchWeek};
