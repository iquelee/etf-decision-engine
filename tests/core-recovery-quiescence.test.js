'use strict';
const assert=require('assert'),p=require('../probes/v3-core-recovery/quiescence-plan');
const copy=x=>JSON.parse(JSON.stringify(x)),cutoff='2026-11-21T14:00:00.000Z';
const rows=p.producers.map((producer,i)=>({producer,functionName:producer+'Node24',functionId:'lam-fixture'+i,runtime:'Nodejs24.11',status:'Active',
  timeout_seconds:producer==='fetchFundamentalNews'?540:producer==='extractFundamental'?180:['fetchRealtimeData','adminGateway'].includes(producer)?60:120,
  init_timeout_seconds:65,async:{RequestId:'fixture:'+i,AsyncTriggerConfig:{MsgTTL:21600,RetryConfig:[
    {ErrorCode:['default'],RetryNum:2,RetryInterval:60},{ErrorCode:['432'],RetryNum:-1,RetryInterval:60}]}}}));
const value=p.plan(rows,cutoff);assert.equal(value.wait_seconds,65415);assert.equal(value.earliest_entry_only_seconds,22265);
assert.equal(value.not_before,'2026-11-22T08:10:15.000Z');assert.equal(value.platform_quiescence_proven,false);
assert.equal(value.activation_authorized,false);
const timers=require('../release/runtime24-core-async-trigger-inventory-20261113.json').functions.flatMap(f=>f.triggers.flatMap(t=>
  [f.name,f.name+'Node24'].map(functionName=>({functionName,triggerName:t.TriggerName,enable:'CLOSE',modification_time:'2026-11-21 22:00:00',observed_at:cutoff,query_request_id:'fixture:'+functionName+':'+t.TriggerName}))));
const closure={environment:p.environment,cutoff_at:cutoff,timers,admin:{id:'rollout:adminGateway',state:'CLOSED',revision:1,observed_at:cutoff,query_request_id:'fixture:rollout'}};
const now=Date.parse(value.not_before),census={reference:'evidence:complete',observed_at:value.not_before,profile_sha256:value.profile_sha256,
  closure_sha256:p.digest(closure),window_start_ms:Date.parse(cutoff),window_end_ms:now,full_pagination:true,all_executions_terminal:true,
  nonterminal_count:0,dispatch_job_count:0,unfinished_cycle_count:0,query_request_ids:['fixture:query']};
census.closure_recheck={...copy(closure),cutoff_at:value.not_before,timers:closure.timers.map(t=>({...t,observed_at:value.not_before})),
  admin:{...closure.admin,observed_at:value.not_before}};
const input={rows,closure,census,nowMs:now};assert.equal(p.verify(input).activation_authorized,false);
const negatives=[i=>{i.nowMs--;},i=>{i.closure.timers.pop();},i=>{i.closure.timers[0].functionName='runGen1ShadowEod';},
  i=>{i.closure.timers[0].enable='OPEN';},i=>{i.closure.admin.state='OPEN';},i=>{i.closure.timers[0].observed_at='2026-11-23T00:00:00.000Z';},
  i=>{i.rows[0].producer='runGen2ShadowEod';},i=>{i.rows[0].async.AsyncTriggerConfig.MsgTTL=0;},
  i=>{i.census.dispatch_job_count=1;},i=>{i.census.unfinished_cycle_count=1;},i=>{i.census.nonterminal_count=1;},
  i=>{i.census.full_pagination=false;},i=>{i.census.profile_sha256='a'.repeat(64);},i=>{i.census.query_request_ids=['same','same'];},
  i=>{i.census.window_end_ms-=1001;},i=>{i.census.observed_at='2026-11-21T00:00:00.000Z';},
  i=>{i.rows[0].async.AsyncTriggerConfig.RetryConfig[0].ErrorCode=['unknown'];},i=>{i.closure.cutoff_at='2026-11-21T13:59:59.000Z';},
  i=>{i.census.closure_recheck.timers[0].enable='OPEN';},i=>{i.census.closure_recheck.timers[0].modification_time='2026-11-22 15:00:00';},
  i=>{i.census.closure_recheck.admin.state='OPEN';},i=>{i.census.closure_recheck.timers[0].observed_at=cutoff;}];
for(const [n,change]of negatives.entries()){const i=copy(input);change(i);assert.throws(()=>p.verify(i),undefined,'negative '+n);}
console.log(JSON.stringify({status:'PASS_OFFLINE_QUIESCENCE_PLANNER',conservative_seconds:value.wait_seconds,entry_only_unproven_seconds:22265,
  negative_cases:negatives.length,platform_quiescence_proven:false,cloud_calls:0}));
