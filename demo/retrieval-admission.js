"use strict";
// Hosted demonstration limits are independent of model quotas and are
// deliberately not applied to a private local owner's workspace.
function createHostedRetrievalAdmission({clock=Date.now}={}){
 const windowMs=60000,subjectLimit=10,projectLimit=20;
 let windowStart=0,total=0;const subjects=new Map();
 function admit(subject,cost=1){
  if(!Number.isSafeInteger(cost)||cost<1||cost>2)return false;
  const now=clock();
  if(now-windowStart>=windowMs||now<windowStart){windowStart=now;total=0;subjects.clear();}
  const count=subjects.get(subject)||0;
  if(count+cost>subjectLimit||total+cost>projectLimit)return false;
  subjects.set(subject,count+cost);total+=cost;return true;
 }
 function retryAfterSeconds(){return Math.max(1,Math.ceil((windowStart+windowMs-clock())/1000));}
 return Object.freeze({admit,retryAfterSeconds});
}
module.exports={createHostedRetrievalAdmission};
