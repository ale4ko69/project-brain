"use strict";const {validateInstructions}=require("../demo/instructions-policy");
const subjectPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const teams=new Set(["","fullstack","backend","support","product_manager","devops","automation","qa"]);
const levels=new Set(["simple","standard","technical"]);
function own(identity){
 if(identity?.verified!==true||identity.clientId!=="ai-brain"||!["admin","demo"].includes(identity.role)||!subjectPattern.test(identity.subject||""))throw Error("Verified account required");
 return identity.subject;
}
function name(value){
 if(typeof value!=="string"||value.length>80||/[\p{Cc}\p{Cf}]/u.test(value)||! /^[\p{L}\p{M} .'-]*$/u.test(value))throw Error("Invalid profile name");
 return value.trim();
}
function createDemoProfiles(db){
 db.exec("CREATE TABLE IF NOT EXISTS demo_profiles(subject TEXT PRIMARY KEY,first_name TEXT NOT NULL,last_name TEXT NOT NULL,job_team_key TEXT NOT NULL,response_detail_level TEXT NOT NULL); CREATE TABLE IF NOT EXISTS demo_system_instructions(subject TEXT PRIMARY KEY,instructions TEXT NOT NULL)");
 function get(identity){
  const key=own(identity);
  const values=db.prepare("SELECT first_name,last_name,job_team_key,response_detail_level FROM demo_profiles WHERE subject=?").get(key)||{first_name:"",last_name:"",job_team_key:"",response_detail_level:"standard"};
  return {...values,email:identity.email,permission:identity.role,invitation:identity.role==="demo"?{expiresAt:identity.invitationExpiresAt??null,dailyLimit:identity.dailyLimit??null}:null,displayName:[values.first_name,values.last_name].filter(Boolean).join(" ")||identity.displayName||identity.email};
 }
 function save(identity,input){
  const key=own(identity);
  if(!input||Object.keys(input).some(k=>!["first_name","last_name","job_team_key","response_detail_level"].includes(k))||!teams.has(input.job_team_key)||!levels.has(input.response_detail_level))throw Error("Invalid profile preferences");
  // Job team is a personal preference, never a membership or authorization grant.
  db.prepare("INSERT INTO demo_profiles(subject,first_name,last_name,job_team_key,response_detail_level) VALUES(?,?,?,?,?) ON CONFLICT(subject) DO UPDATE SET first_name=excluded.first_name,last_name=excluded.last_name,job_team_key=excluded.job_team_key,response_detail_level=excluded.response_detail_level").run(key,name(input.first_name),name(input.last_name),input.job_team_key,input.response_detail_level);
  return get(identity);
 }
 function getInstructions(identity){const subject=own(identity);return db.prepare("SELECT instructions FROM demo_system_instructions WHERE subject=?").get(subject)?.instructions||"";}
 function saveInstructions(identity,input){const subject=own(identity);if(!input||Object.keys(input).length!==1||!Object.hasOwn(input,"instructions"))throw Error("Invalid instruction preference");const text=validateInstructions(input.instructions);if(!text)db.prepare("DELETE FROM demo_system_instructions WHERE subject=?").run(subject);else db.prepare("INSERT INTO demo_system_instructions VALUES(?,?) ON CONFLICT(subject) DO UPDATE SET instructions=excluded.instructions").run(subject,text);return text;}
 return {get,save,getInstructions,saveInstructions};
}
module.exports={createDemoProfiles};
