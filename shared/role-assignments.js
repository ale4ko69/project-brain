"use strict";

// Role assignments contain identifiers and secure-store references only, not credentials.
// The user-managed chat secret is resolved for the authenticated user by a future adapter.
function validateRef(value,label) {
  if(typeof value!=="string" || !/^secret:\/\/[a-zA-Z0-9][a-zA-Z0-9/_-]{0,119}$/.test(value) ||
     value.split("/").includes("..")) throw new Error(label+": a safe opaque secret reference is required");
  return value;
}
function text(value,label) {
  if(typeof value!=="string" || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,119}$/.test(value)) throw new Error(label+": invalid identifier");
  return value;
}
function validateRoleAssignment(role,input) {
  if(!["chat","researcher"].includes(role)) throw new Error("Unknown workload");
  if(input==null) return null; // not assigned, cannot dispatch
  if(typeof input!=="object" || Array.isArray(input)) throw new Error(role+": assignment object required");
  const allowed = role==="chat" ? ["user-managed","organization-managed"] : ["system-managed","organization-managed"];
  const mode=input.mode;
  if(!allowed.includes(mode)) throw new Error(role+": invalid identity mode");
  const allowedKeys=new Set(["mode","provider","model","secretRef","budget"]);
  if(Object.keys(input).some(key=>!allowedKeys.has(key))) throw new Error(role+": unsupported/secret-bearing setting");
  const provider=text(input.provider,role+" provider"),model=text(input.model,role+" model");
  if(!Number.isSafeInteger(input.budget) || input.budget<0) throw new Error(role+": independent nonnegative integer budget required");
  const secretRef=mode==="user-managed" ? null : validateRef(input.secretRef,role+" secretRef");
  if(mode==="user-managed" && input.secretRef!=null) throw new Error("Chat user-managed credentials must be resolved per user");
  return Object.freeze({role,mode,provider,model,secretRef,budget:input.budget});
}
function validateRoleAssignments(input={}) {
  if(!input || typeof input!=="object" || Object.keys(input).some(k=>!["chat","researcher"].includes(k))) throw new Error("Only chat and researcher role assignments are accepted");
  return Object.freeze({chat:validateRoleAssignment("chat",input.chat),researcher:validateRoleAssignment("researcher",input.researcher)});
}
function requireRoleAssignment(assignments,role,{userId,userSecretRef}={}) {
  const assignment=assignments[role];
  if(!assignment || assignment.role!==role) throw new Error(role+": not configured");
  if(assignment.budget===0) throw new Error(role+": budget unavailable");
  if(role==="chat") {
    if(typeof userId!=="string" || !userId.trim()) throw new Error("Chat requires authenticated user attribution");
    if(assignment.mode==="user-managed") return Object.freeze({...assignment,userId,secretRef:validateRef(userSecretRef,"user secretRef")});
    if(userSecretRef!=null) throw new Error("Organization-managed chat does not borrow personal credentials");
    return Object.freeze({...assignment,userId});
  }
  if(userSecretRef!=null || userId!=null) throw new Error("Researcher must not borrow interactive identity");
  return assignment;
}
module.exports={validateRoleAssignments,validateRoleAssignment,requireRoleAssignment};
