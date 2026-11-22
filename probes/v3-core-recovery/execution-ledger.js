'use strict';
// Pure once-only step contract. Persistence and all effects are injected.
const assert=require('assert'),{digest}=require('./quiescence-plan');
const inventory=require('../../release/runtime24-core-async-trigger-inventory-20261113.json');
const timers=Object.freeze(inventory.functions.flatMap(f=>f.triggers.map(t=>Object.freeze({functionName:f.name+'Node24',triggerName:t.TriggerName,
  cron:JSON.parse(t.TriggerDesc).cron}))));
const producers=Object.freeze(['materializeIndicators','fetchDailyData','adminGateway']);
const steps=Object.freeze(['preflight','close_admin',...timers.map((_,i)=>'close_timer_'+i),'quiescence',
  ...producers.flatMap(p=>['grant_'+p,'upload_'+p,'update_'+p]),'historical_review','close_root','activate_materializer','activate_daily',
  ...timers.map((_,i)=>'open_timer_'+i),'open_admin','acceptance']);
const databaseSteps=Object.freeze(['close_admin','close_root','activate_materializer','activate_daily','open_admin']);
const readonlySteps=Object.freeze(['preflight','quiescence','historical_review','acceptance',...producers.map(p=>'grant_'+p)]);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
function ledger(applicationSha){assert(hex(applicationSha));return {application_sha256:applicationSha,phase:'READY',
  steps:Object.fromEntries(steps.map(s=>[s,{status:'PENDING',attempts:0}]))};}
function validateOrder(state,step,applicationSha){assert(state&&state.application_sha256===applicationSha&&hex(applicationSha));
  assert(state.phase==='READY'&&steps.includes(step));const row=state.steps[step];assert(row&&row.status==='PENDING'&&row.attempts===0);
  assert(steps.slice(0,steps.indexOf(step)).every(s=>state.steps[s].status==='SUCCEEDED'));return row;}
async function run({state,step,applicationSha,payload,persist,claim,submit,verify}){
  const row=validateOrder(state,step,applicationSha);assert([persist,claim,submit,verify].every(f=>typeof f==='function'));
  const sealed=JSON.parse(JSON.stringify(payload)),identity={application_sha256:applicationSha,step,payload_sha256:digest(sealed)};
  // claim MUST be an exclusive, permanent file create. A crash before/after
  // ledger persistence cannot make the same intent available to another process.
  await claim(identity);row.status='INTENT';row.attempts=1;row.payload_sha256=identity.payload_sha256;
  try{await persist(state);}catch(_){state.phase='STOPPED';throw Error('INTENT_PERSIST_FAILED_NO_SUBMISSION');}
  try{const response=await submit(sealed);const result=await verify(response);row.status='SUCCEEDED';row.result_sha256=digest(result);
    state.phase=step==='acceptance'?'COMPLETE':'READY';}
  catch(_){row.status='FAILED_OR_UNKNOWN';state.phase='STOPPED';}
  try{await persist(state);}catch(_){state.phase='STOPPED';throw Error('RESULT_PERSIST_FAILED_NO_RESUBMISSION');}
  assert(row.status==='SUCCEEDED','STOPPED_NO_RETRY');return state;
}
module.exports={timers,producers,steps,databaseSteps,readonlySteps,ledger,validateOrder,run};
