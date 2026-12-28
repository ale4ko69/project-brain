"use strict";
const {createLocalResearcher}=require("./local-researcher");
const {createLocalResearchSchedule}=require("./local-research-schedule");
// Trusted integration entry point; no timers or auto startup. A future
// exclusively locked workspace must explicitly enable worker ticks. The
// dispatcher is fixed to the actual Researcher runner, never caller input.
function createScheduledResearcherRuntime({exclusiveRuntime=false,workerEnabled=false,ownerDirectory,db,auth,knowledge,source,workloads,sourceAllowed,clock=()=>new Date()}={}){
 if(exclusiveRuntime!==true||typeof workerEnabled!=="boolean")throw Error("Explicit locked workspace and worker opt-in required");
 const common={db,auth,knowledge,source,workloads,sourceAllowed,clock};
 const researcher=createLocalResearcher({...common,scheduledExecution:workerEnabled,ownerDirectory});
 const schedules=createLocalResearchSchedule({...common,ownerDirectory,exclusiveRuntime:true,workerEnabled,atomicCommitRequired:true,dispatchBusy:researcher.dispatchBusy,execute:workerEnabled?researcher.executeScheduled:null});
 // Public management only; never return the internal occurrence dispatcher
 // to the HTTP/UI layer. The scheduler holds it in its private closure.
 const {executeScheduled,...manual}=researcher;
 return Object.freeze({researcher:Object.freeze(manual),schedules});
}
module.exports={createScheduledResearcherRuntime};
