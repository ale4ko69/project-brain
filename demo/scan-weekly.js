"use strict";
const {researchWeek,currentResearchWeek}=require("../shared/research-week");
// Actual persisted manual scan events; no generation, scheduler, private IDs,
// file paths, account identifiers, or inferred quality metrics.
function scanWeekly(db,{slug,ref=null,weekStart=currentResearchWeek()}={}){
 const {start,end}=researchWeek(weekStart), counts={running:0,complete:0,failed:0,interrupted:0};
 const available=Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='demo_scan_cycles'").get());
 if(!available)return {weekStart,mode:"manual-pinned",available:false,counts:null};
 const where="slug=? AND started_at>=? AND started_at<?"+(ref===null?"":" AND ref=?");
 const args=[slug,start,end,...(ref===null?[]:[ref])];
 for(const row of db.prepare("SELECT state,count(*) AS n FROM demo_scan_cycles WHERE "+where+" GROUP BY state").all(...args))if(Object.hasOwn(counts,row.state))counts[row.state]=row.n;
 return {weekStart,mode:"manual-pinned",available:true,counts};
}
module.exports={scanWeekly};
