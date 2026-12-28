"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),{researchWeek,currentResearchWeek}=require("../shared/research-week");
test("strict Monday UTC and half-open week",()=>{
 const range=researchWeek("2026-12-28");assert.equal(range.start,Date.parse("2026-12-28T00:00:00Z"));assert.equal(range.end,Date.parse("2027-01-04T00:00:00Z"));
 assert.equal(currentResearchWeek(Date.parse("2027-01-03T23:59:59Z")),"2026-12-28");
 for(const bad of ["2026-12-29","2026-02-30","2026-12-28T00:00:00Z",null])assert.throws(()=>researchWeek(bad),{code:"INVALID_WEEK"});
});
