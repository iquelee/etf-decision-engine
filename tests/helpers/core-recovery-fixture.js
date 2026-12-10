'use strict';
const q=require('../../probes/v3-core-recovery/quiescence-plan'),flow=require('../../probes/v3-core-recovery/execution-ledger');
const activation=require('../../probes/v3-core-recovery/natural-activation-store'),journal=require('../../release/writer-admission-journal');
const copy=x=>JSON.parse(JSON.stringify(x)),applicationSha='a'.repeat(64),at='2026-11-23T12:00:00.000Z',now=Date.parse(at);
function fixture(){
  const profile=q.producers.map((producer,i)=>({producer,functionName:producer+'Node24',functionId:'lam-fixture'+i,runtime:'Nodejs24.11',status:'Active',
    timeout_seconds:producer==='fetchFundamentalNews'?540:producer==='extractFundamental'?180:['fetchRealtimeData','adminGateway'].includes(producer)?60:120,
    init_timeout_seconds:65,async:{RequestId:'fixture:async'+i,AsyncTriggerConfig:{MsgTTL:21600,RetryConfig:[
      {ErrorCode:['default'],RetryNum:2,RetryInterval:60},{ErrorCode:['432'],RetryNum:-1,RetryInterval:60}]}}}));
  const core=q.producers.flatMap((p,i)=>[{FunctionName:p,FunctionId:'lam-legacy'+i},{FunctionName:p+'Node24',FunctionId:'lam-fixture'+i}]);
  const controls=Object.fromEntries(['fetchDailyData','materializeIndicators','runDecisionEngine'].map(t=>[t,{...journal.initial(activation.bind(t)),
    owner:'new',epoch:1,state:t==='runDecisionEngine'?'ACTIVE':'HOLD',revision:t==='runDecisionEngine'?2:3}]));
  const a={protocol:'v3-core-recovery-execution-v1',status:'SEALED_REQUIRES_EXACT_APPROVAL',environment:q.environment,region:'ap-shanghai',
    payload_source:'01649a6e1f5fb1c86ccb819e69529e31ca3fc855',controller_source:'f'.repeat(40),execution_root:'fixture',ordered_steps:[...flow.steps],
    production_business_invocations:0,new_infrastructure_resources:0,new_storage_objects:3,gen_changes:0,
    sdk:{version:'2.11.0',database_version:'1.4.1',root:'fixture',map_file:'fixture',map_sha256:'42850ff5c0566162cbbff51c414549e337223b0df1f5dcddd163ab491194f08f'},
    packages:flow.producers.map(p=>({...require('../../release/v3-core-child-budget-candidates-20261121.json').groups.flatMap(g=>g.packages).find(x=>x.producer===p),
      zip_file:'fixture:'+p,zip_bytes:100,zip_md5:'b'.repeat(32)})),
    baseline:{root:{request_id:activation.root.request_id,revision:2,epoch:1,identity_sha256:'b'.repeat(64)},rollout_revision:0,daily_queue_revision:8,formal_pointer_revision:44,controls},
    quiescence_profile:profile,quiescence_model:'CONSERVATIVE_PER_HOP_TTL',minimum_quiescence_seconds:65415,
    core_functions:core,code_baseline:Object.fromEntries(core.map(f=>[f.FunctionName,q.digest(f)])),
    configuration_baseline:Object.fromEntries(flow.producers.map(p=>[p+'Node24',{runtime:'Nodejs24.11',timeout_seconds:p==='adminGateway'?60:120,
      init_timeout_seconds:65,memory_mb:256,handler:'index.main',role:'TCB_QcsRole',environment_variables:[{name:'DECISION_ENV',value:'***',value_length:4}]}])),
    controller_files_sha256:require('../../probes/v3-core-recovery/source-manifest').hashes()};
  const empty=kind=>({collection:'writer_admission_journal_v1',environment:q.environment,success:true,
    query:kind==='dispatch'?{kind}:{kind:'dispatch_cycle',status:{$ne:'COMPLETE'}},total:0,data:[],offset:0,limit:1,request_id:'fixture:'+kind});
  const timers=flow.timers.flatMap(t=>[false,true].map(old=>({function_name:old?t.functionName.replace(/Node24$/,''):t.functionName,
    trigger_name:t.triggerName,enable:old?'CLOSE':'OPEN',cron:t.cron,request_id:'fixture:timer:'+t.triggerName+(old?':old':':new')})));
  a.timer_baseline=timers.map(t=>({...t,type:'timer',qualifier:'$LATEST',custom_argument:''}));
  const envelope=(step,payload)=>({protocol:'core-recovery-public-evidence-v1',application_sha256:applicationSha,step,observed_at:at,
    query_request_ids:['fixture:query'],payload});
  const preflight=()=>({functions:copy(core),live_profile:copy(profile),code_baseline:copy(a.code_baseline),configuration_baseline:copy(a.configuration_baseline),timers:copy(timers),
    rollout:{state:'OPEN',revision:0,request_id:'fixture:rollout'},root:{...a.baseline.root,state:'HOLD',receipt_status:'UNKNOWN',dual_index_equal:true},
    controls:copy(controls),jobs:empty('dispatch'),cycles:empty('dispatch_cycle')});
  const cutoff='2026-11-22T17:49:45.000Z',closure={environment:q.environment,cutoff_at:cutoff,
    timers:timers.map(t=>({functionName:t.function_name,triggerName:t.trigger_name,enable:'CLOSE',modification_time:'2026-11-23 01:49:45',observed_at:cutoff,query_request_id:t.request_id})),
    admin:{id:'rollout:adminGateway',state:'CLOSED',revision:1,observed_at:cutoff,query_request_id:'fixture:rollout'}};
  const pages=core.map((f,i)=>({functionName:f.FunctionName,environment:q.environment,success:true,queryRequestId:'fixture:log'+i,context_in:null,
    windowStartMs:Date.parse(cutoff)-900000,windowEndMs:now,
    query:require('../../probes/v3-core-recovery/native-census').query(f.FunctionName,Date.parse(cutoff)-900000,now),data:{logs:[],count:0,hasMore:false,context:null}}));
  const quiescence=step=>{const input={rows:copy(profile),closure:copy(closure),census:{reference:'evidence:full-census',observed_at:at,profile_sha256:q.digest(profile),closure_sha256:q.digest(closure),
    window_start_ms:pages[0].windowStartMs,window_end_ms:now,full_pagination:true,all_executions_terminal:true,nonterminal_count:0,dispatch_job_count:0,unfinished_cycle_count:0,
    query_request_ids:[...pages.map(p=>p.queryRequestId),'fixture:dispatch','fixture:dispatch_cycle'],closure_recheck:{...copy(closure),cutoff_at:at,
      timers:closure.timers.map(t=>({...t,observed_at:at})),admin:{...closure.admin,observed_at:at,revision:step==='activate_daily'?2:1}}}};
    const e=envelope(step,{quiescence_input:input,live_profile:copy(profile),functions:copy(core),native_pages:copy(pages),jobs:empty('dispatch'),cycles:empty('dispatch_cycle'),
      controls:copy(controls),daily_queue_revision:8,job_count:0,unfinished_cycle_count:0});e.query_request_ids=[...input.census.query_request_ids];return e;};
  return{a,empty,envelope,preflight,quiescence,closure,pages,core,timers};
}
module.exports={fixture,copy,applicationSha,at,now};
