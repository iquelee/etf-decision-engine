'use strict';
const assert=require('assert'),{isDeepStrictEqual:same}=require('util');
const flow=require('./execution-ledger'),activation=require('./natural-activation-store'),q=require('./quiescence-plan');
const admission=require('../../release/writer-admission'),ledger=require('../../release/writer-journal-cloudbase');
const captured=require('../../release/v3-core-child-budget-candidates-20261121.json');
const environment=activation.environment,region='ap-shanghai',bucket='7472-tradingview-etf-d0fa42yy57cbc11b';
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
function packageFor(a,producer){assert(flow.producers.includes(producer));const p=a.packages.find(x=>x.producer===producer);assert(p);return p;}
function validate(a){
  assert(a&&a.protocol==='v3-core-recovery-execution-v1'&&a.status==='SEALED_REQUIRES_EXACT_APPROVAL');
  assert(a.environment===environment&&a.region===region&&a.payload_source===captured.payload_source_commit);
  assert(/^[a-f0-9]{40}$/.test(a.controller_source)&&typeof a.execution_root==='string'&&a.execution_root.length>0);
  assert(same(a.ordered_steps,flow.steps)&&a.production_business_invocations===0&&a.new_infrastructure_resources===0&&a.new_storage_objects===3&&a.gen_changes===0);
  assert(a.sdk&&a.sdk.version==='2.11.0'&&a.sdk.database_version==='1.4.1'&&typeof a.sdk.root==='string'&&typeof a.sdk.map_file==='string');
  assert(a.sdk.map_sha256===require('../../release/runtime24-writer-inventory.json').functions.find(f=>f.FunctionName==='runDecisionEngine').download.raw_file_map_sha256);
  assert(Array.isArray(a.packages)&&a.packages.length===3&&new Set(a.packages.map(x=>x.producer)).size===3);
  for(const producer of flow.producers){const p=packageFor(a,producer),expected=captured.groups.flatMap(g=>g.packages).find(x=>x.producer===producer);
    assert(p.target===producer+'Node24'&&p.zip_sha256===expected.zip_sha256&&p.map_sha256===expected.map_sha256);
    assert(Number.isSafeInteger(p.zip_bytes)&&p.zip_bytes>0&&/^[a-f0-9]{32}$/.test(p.zip_md5)&&typeof p.zip_file==='string');}
  const b=a.baseline;assert(b&&b.root.request_id===activation.root.request_id&&b.root.revision===2&&b.root.epoch===1&&hex(b.root.identity_sha256));
  assert(Number.isSafeInteger(b.rollout_revision)&&b.rollout_revision>=0&&Number.isSafeInteger(b.daily_queue_revision)&&b.daily_queue_revision>=0);
  for(const target of ['materializeIndicators','runDecisionEngine','fetchDailyData']){
    const c=b.controls[target],bind=activation.bind(target);ledger.encodeControl(c,bind);
    assert(c.owner==='new'&&c.epoch===1&&c.active===null&&c.receipts.length===0);
    assert(c.state===(target==='runDecisionEngine'?'ACTIVE':'HOLD'));
    assert(c.revision===(target==='runDecisionEngine'?2:3));
  }
  q.profile(a.quiescence_profile);assert(a.quiescence_model==='CONSERVATIVE_PER_HOP_TTL');
  assert(a.minimum_quiescence_seconds===q.plan(a.quiescence_profile,'2026-01-01T00:00:00.000Z').wait_seconds);
  assert(a.controller_files_sha256&&Object.keys(a.controller_files_sha256).length>=10&&Object.values(a.controller_files_sha256).every(hex));
  for(const p of Object.keys(a.controller_files_sha256))assert(/^(probes\/v3-core-recovery\/[a-z-]+\.js|probes\/v3-core-platform\/parse-provider-logs\.js|release\/[a-z0-9-]+\.(js|json)|scripts\/lib\/verified-writer-package\.js)$/.test(p));
  for(const name of ['host-executor','execution-application','execution-ledger','rollout-maintenance-store','raw-channel','native-census',
    'evidence-contract','source-manifest','natural-root-disposition','natural-activation-store','quiescence-plan'])
    assert(hex(a.controller_files_sha256['probes/v3-core-recovery/'+name+'.js']));
  assert(Array.isArray(a.core_functions)&&a.core_functions.length===14);
  assert(same(a.core_functions.map(f=>f.FunctionName).sort(),q.producers.flatMap(p=>[p,p+'Node24']).sort()));
  assert(new Set(a.core_functions.map(f=>f.FunctionId)).size===14&&a.core_functions.every(f=>/^lam-[a-z0-9]+$/.test(f.FunctionId)));
  assert(a.code_baseline&&Object.keys(a.code_baseline).length===14&&Object.values(a.code_baseline).every(hex));
  assert(same(Object.keys(a.code_baseline).sort(),a.core_functions.map(f=>f.FunctionName).sort()));
  assert(Array.isArray(a.timer_baseline)&&a.timer_baseline.length===14);
  const timerKeys=new Set();for(const t of a.timer_baseline){const producer=t.function_name.replace(/Node24$/,'');
    const expected=flow.timers.find(e=>e.functionName===producer+'Node24'&&e.triggerName===t.trigger_name);assert(expected);
    assert(t.type==='timer'&&t.qualifier==='$LATEST'&&t.cron===expected.cron&&typeof t.custom_argument==='string');
    assert(t.enable===(t.function_name.endsWith('Node24')?'OPEN':'CLOSE'));
    assert(!timerKeys.has(t.function_name+':'+t.trigger_name));timerKeys.add(t.function_name+':'+t.trigger_name);
  }
  assert(Object.keys(a.configuration_baseline).length===3);
  for(const producer of flow.producers){const c=a.configuration_baseline[producer+'Node24'];
    assert(c&&c.runtime==='Nodejs24.11'&&c.timeout_seconds===(producer==='adminGateway'?60:120)&&c.init_timeout_seconds===65&&c.memory_mb===256);
    assert(c.handler==='index.main'&&c.role==='TCB_QcsRole'&&Array.isArray(c.environment_variables));
    assert(new Set(c.environment_variables.map(v=>v.name)).size===c.environment_variables.length);
    for(const v of c.environment_variables)assert(/^[A-Za-z_][A-Za-z0-9_]*$/.test(v.name)&&v.value==='***'&&Number.isSafeInteger(v.value_length)&&v.value_length>0);
  }
  assert(Number.isSafeInteger(b.formal_pointer_revision)&&b.formal_pointer_revision>=44);
  return a;
}
function selection(value,target){assert(value&&same(Object.keys(value).sort(),['cosBucketName','cosBucketRegion','cosObjectName']));
  assert(value.cosBucketName===bucket&&value.cosBucketRegion===region&&typeof value.cosObjectName==='string'&&!value.cosObjectName.includes('..'));
  assert(new RegExp('^fnzip-upload/[A-Za-z0-9_.\\/-]+/'+target+'\\.zip$').test(value.cosObjectName));return value;
}
function nativePayload(a,step,code){validate(a);let m=/^(close|open)_timer_(\d)$/.exec(step);
  if(m){const t=flow.timers[Number(m[2])];assert(t);return{service:'scf',action:'UpdateTrigger',version:'2018-04-16',region,
    params:{FunctionName:t.functionName,Namespace:environment,Qualifier:'$LATEST',TriggerName:t.triggerName,Type:'timer',Enable:m[1]==='close'?'CLOSE':'OPEN'}};}
  m=/^(grant|upload|update)_(.+)$/.exec(step);assert(m);const p=packageFor(a,m[2]);
  if(m[1]==='grant')return{action:'getFunctionUploadUrl',functionName:p.target};selection(code,p.target);
  if(m[1]==='upload')return{bucket:code.cosBucketName,key:code.cosObjectName,zip_sha256:p.zip_sha256,zip_bytes:p.zip_bytes};
  return{service:'tcb',action:'UpdateFunctionCode',version:'2018-06-08',region,params:{EnvId:environment,Namespace:environment,
    FunctionName:p.target,Handler:'index.main',InstallDependency:'FALSE',Publish:'FALSE',CodeSource:'Cos',
    Code:{CosBucketName:bucket,CosObjectName:'/'+code.cosObjectName}}};
}
function databasePayload(a,step,applicationSha,evidence,evidenceSha,nowMs){validate(a);assert(hex(applicationSha)&&hex(evidenceSha)&&flow.databaseSteps.includes(step));
  const time=new Date(nowMs).toISOString(),reference='evidence:'+step+':'+evidenceSha;
  const common={source:'MANUAL_OPERATOR',application_sha256:applicationSha,evidence_sha256:evidenceSha,operator_reference:'operator:approved-recovery',decided_at:time};
  if(step==='close_admin')return{...common,action:'CLOSE',expected_revision:a.baseline.rollout_revision,acceptance:null};
  if(step==='open_admin')return{...common,action:'OPEN',expected_revision:a.baseline.rollout_revision+3,
    acceptance:{reference,observed_at:evidence.observed_at,closed_from_revision:a.baseline.rollout_revision,codes_verified:true,timers_restored:true,
      job_count:evidence.payload.job_count,unfinished_cycle_count:evidence.payload.unfinished_cycle_count,
      controls:activation.targets.map(target=>({target,sha256:q.digest(evidence.payload.controls[target])}))}};
  const checked=q.verify({...evidence.payload.quiescence_input,nowMs});
  assert(same(evidence.payload.quiescence_input.rows,a.quiescence_profile));
  const proof={reference,observed_at:checked.observed_at,entries_closed:true,executions_terminal:true,retries_accounted_for:true};
  if(step==='close_root')return{...common,decision:'CLOSE_WITHOUT_REPLAY',root:activation.root,identity_sha256:a.baseline.root.identity_sha256,
    control_revision:a.baseline.root.revision,epoch:a.baseline.root.epoch,evidence_reference:reference,quiescence:proof};
  const target=step==='activate_materializer'?'materializeIndicators':'fetchDailyData',c=a.baseline.controls[target];
  let dependency=evidence.payload.controls.runDecisionEngine;
  if(target==='fetchDailyData'){const r=admission.transition(a.baseline.controls.materializeIndicators,
    {type:'activate',owner:'new',revision:a.baseline.controls.materializeIndicators.revision,proof},activation.bind('materializeIndicators'));assert(r.ok);dependency=r.next;}
  return{...common,target,expected_revision:c.revision,expected_epoch:c.epoch,control_sha256:q.digest(c),dependency_sha256:q.digest(dependency),
    expected_rollout_revision:a.baseline.rollout_revision+(target==='materializeIndicators'?1:2),
    expected_queue_revision:target==='fetchDailyData'?evidence.payload.daily_queue_revision:null,
    quiescence:{...proof,not_before:checked.not_before},census:{reference,observed_at:evidence.observed_at,target,
      job_count:evidence.payload.job_count,unfinished_cycle_count:evidence.payload.unfinished_cycle_count}};
}
module.exports={environment,region,bucket,validate,selection,packageFor,nativePayload,databasePayload};
