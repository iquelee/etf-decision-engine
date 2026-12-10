'use strict';
const assert=require('assert'),contract=require('../probes/v3-core-recovery/evidence-contract'),app=require('../probes/v3-core-recovery/execution-application');
const census=require('../probes/v3-core-recovery/native-census'),q=require('../probes/v3-core-recovery/quiescence-plan');
const {fixture,copy,applicationSha,at,now}=require('./helpers/core-recovery-fixture');
const f=fixture();app.validate(f.a);let cases=0;
const verify=(e,a=f.a,when=now)=>contract.verify({evidence:e,application:a,step:e.step,applicationSha,lockedClosure:f.closure,nowMs:when});
assert.equal(verify(f.envelope('preflight',f.preflight())).kind,'PREFLIGHT_PUBLIC_INPUTS_VALIDATED');cases++;
for(const step of ['quiescence','close_root','activate_materializer','activate_daily']){
  const e=f.quiescence(step);assert.equal(verify(e).platform_queue_semantics_proven,false);
  const d=app.databasePayload.bind(null,f.a,step,applicationSha,e,q.digest(e),now);
  if(step!=='quiescence')assert.equal(d().application_sha256,applicationSha);cases++;
}
assert.equal(verify(f.quiescence('quiescence'),f.a,now+299000).kind,'QUIESCENCE_INPUTS_VALIDATED');cases++;
const refreshed=f.quiescence('quiescence');refreshed.payload.live_profile.forEach(r=>{r.async.RequestId+='-fresh';});assert(verify(refreshed));cases++;
for(const change of [e=>{e.payload.native_pages.pop();},e=>{e.payload.native_pages[0].data.hasMore=true;},e=>{e.payload.native_pages[0].data.count=1;},
  e=>{e.payload.native_pages[0].context_in='lost';},e=>{e.payload.native_pages[0].functionName='runGen1ShadowEod';},
  e=>{e.payload.jobs.query={kind:'dispatch_job'};},e=>{e.payload.jobs.total=1;},e=>{e.payload.cycles.query={kind:'dispatch_cycle'};},
  e=>{e.payload.quiescence_input.census.window_end_ms-=1001;},e=>{e.payload.quiescence_input.closure.cutoff_at='2026-11-22T17:00:00.000Z';},
  e=>{e.payload.quiescence_input.census.query_request_ids.pop();},e=>{e.payload.quiescence_input.census.closure_recheck.timers[0].modification_time='2026-11-23 04:00:00';},
  e=>{e.payload.controls.runDecisionEngine.state='HOLD';},e=>{e.payload.daily_queue_revision=7;},e=>{e.payload.token='private';},
  e=>{e.payload.logs_url='https://capability.invalid';},e=>{e.application_sha256='c'.repeat(64);},e=>{e.query_request_ids=[];},
  e=>{e.payload.live_profile[0].async.AsyncTriggerConfig.MsgTTL++;},e=>{e.payload.native_pages[0].query.QueryString+=' AND ret_code:0';},
  e=>{e.payload.quiescence_input.census.closure_recheck.admin.revision++;}]){
  const e=f.quiescence('close_root');change(e);assert.throws(()=>verify(e));cases++;
}
assert.throws(()=>verify(f.quiescence('close_root'),f.a,now+300001));cases++;
for(const change of [a=>{a.ordered_steps.reverse();},a=>{a.production_business_invocations=1;},a=>{a.packages[0].target='runGen1ShadowEod';},
  a=>{delete a.controller_files_sha256['probes/v3-core-recovery/host-executor.js'];},a=>{a.configuration_baseline.adminGatewayNode24.environment_variables[0].value='prod';},
  a=>{a.sdk.map_sha256='b'.repeat(64);},a=>{a.quiescence_model='ENTRY_ONLY';},a=>{a.status='DRAFT_NOT_EXECUTABLE_NOT_AUTHORIZED';}]){
  const a=copy(f.a);change(a);assert.throws(()=>app.validate(a));cases++;
}
const selection={cosBucketName:app.bucket,cosBucketRegion:app.region,cosObjectName:'fnzip-upload/fixture/adminGatewayNode24.zip'};
const request=app.nativePayload(f.a,'update_adminGateway',selection);assert.equal(request.params.InstallDependency,'FALSE');assert.equal(request.params.Publish,'FALSE');
assert(!JSON.stringify(request).includes('Environment'));cases++;
for(const response of [{RequestId:'fixture:ack'},{Response:{RequestId:'fixture:ack'}}]){
  const e=f.envelope('update_adminGateway',{function_name:'adminGatewayNode24',code_sha256:app.packageFor(f.a,'adminGateway').zip_sha256,configuration:f.a.configuration_baseline.adminGatewayNode24,request_id:'fixture:read',status:'Active',code_result:'success',code_error:''});
  assert.equal(contract.nativeResult({application:f.a,step:e.step,response,evidence:e,applicationSha,request,nowMs:now}).kind,'CODE_UPDATED_AND_READ_BACK');cases++;
  for(const bad of [{RequestId:'fixture:ack',SCFErrorCode:'InvalidParameter'},{Response:{RequestId:'fixture:ack',Error:{Code:'Denied'}}}]){
    assert.throws(()=>contract.nativeResult({application:f.a,step:e.step,response:bad,evidence:e,applicationSha,request,nowMs:now}));cases++;}
}
const flow=require('../probes/v3-core-recovery/execution-ledger'),admission=require('../release/writer-admission'),activation=require('../probes/v3-core-recovery/natural-activation-store');
const controls=copy(f.a.baseline.controls);for(const t of activation.targets){const r=admission.transition(controls[t],{type:'activate',owner:'new',revision:3,
  proof:{reference:'fixture:proof',entries_closed:true,executions_terminal:true,retries_accounted_for:true}},activation.bind(t));assert(r.ok);controls[t]=r.next;}
const codes=f.a.packages.map(p=>({function_name:p.target,code_sha256:p.zip_sha256,status:'Active',request_id:'fixture:code:'+p.producer}));
const open=f.envelope('open_admin',{controls,timers:copy(f.timers),codes,job_count:0,unfinished_cycle_count:0,jobs:f.empty('dispatch'),cycles:f.empty('dispatch_cycle')});
assert.equal(verify(open).kind,'ADMIN_REOPEN_INPUTS_VALIDATED');cases++;
for(const change of [e=>{e.payload.codes[0].status='Updating';},e=>{e.payload.timers[0].enable='CLOSE';},e=>{e.payload.controls.fetchDailyData.epoch=1;}]){
  const e=copy(open);change(e);assert.throws(()=>verify(e));cases++;}
const entry=require('../release/writer-entry'),scheduled_for='2026-11-23T14:00:00Z';
const root={target:'fetchDailyData',trigger_name:'dailyFetch-2200',scheduled_for,request_id:entry.scheduledRequest({environment:q.environment,producer:'fetchDailyData',trigger_name:'dailyFetch-2200',scheduled_for})};
const ids=[root.request_id];ids.push(entry.childRequest({parent_request_id:ids[0],producer:'materializeIndicators',action:'materialize'}));ids.push(entry.childRequest({parent_request_id:ids[1],producer:'runDecisionEngine',action:'decision'}));
const accepted=f.envelope('acceptance',{natural_root:root,receipts:['fetchDailyData','materializeIndicators','runDecisionEngine'].map((target,i)=>({target,request_id:ids[i],owner:'new',epoch:i===2?1:2,
  request_status:'COMPLETE',token_status:'COMPLETE',request_identity_sha256:'b'.repeat(64),token_identity_sha256:'b'.repeat(64),request_query_id:'fixture:request'+i,token_query_id:'fixture:token'+i})),
  formal_pointer:{revision:45,expected_trade_date:'2026-11-23',run_id:'fixture:run',updated_at:'2026-11-23T14:01:00.000Z'},manifest:{status:'COMPLETE',engine_version:'v3.6.8',expected_trade_date:'2026-11-23',run_id:'fixture:run'},manifest_query_id:'fixture:manifest',pointer_query_id:'fixture:pointer',
  final_daily_rows:['159570','159582','510300','513310','515880','518880'].map(code=>({code,trade_date:'2026-11-23',is_final:true,close:1,volume:1})),timers:copy(f.timers),codes});
accepted.observed_at='2026-11-23T14:05:00.000Z';const acceptNow=Date.parse(accepted.observed_at);
assert.equal(verify(accepted,f.a,acceptNow).full_system_readiness_claimed,false);cases++;
for(const change of [e=>{e.payload.receipts[0].token_status='UNKNOWN';},e=>{e.payload.receipts[1].request_id=ids[0];},e=>{e.payload.formal_pointer.expected_trade_date='2026-11-17';},
  e=>{e.payload.manifest.run_id='fixture:other';},e=>{e.payload.manifest.status='PARTIAL';},e=>{e.payload.final_daily_rows[0].volume=null;}]){
  const e=copy(accepted);change(e);assert.throws(()=>verify(e,f.a,acceptNow));cases++;}
assert.throws(()=>verify({...accepted,observed_at:at},f.a,now));cases++;
for(const [i,t]of flow.timers.entries()){
  const step='close_timer_'+i,req=app.nativePayload(f.a,step),e=f.envelope(step,{function_name:t.functionName,trigger_name:t.triggerName,namespace:q.environment,qualifier:'$LATEST',custom_argument:'',
    enable:'CLOSE',cron:t.cron,modification_time:'2026-11-23 20:00:00',request_id:'fixture:read'});
  const checked=contract.nativeResult({application:f.a,step,response:{RequestId:'fixture:submit'},evidence:e,applicationSha,request:req,nowMs:now});assert.equal(checked.submission_request_id,'fixture:submit');cases++;
}
const base=f.pages[0],id='fixture:invocation',stamp=ms=>new Date(ms+8*3600000).toISOString().slice(0,23).replace('T',' ');
const row=(log,i,status='200',ret='0',retry='0')=>({functionName:base.functionName,namespace:q.environment,functionId:f.core[0].FunctionId,requestId:id,
  providerSrc:'system',requestSource:'TRIGGER_TIMER',eventType:'0',statusCode:status,retCode:ret,retryNum:retry,timestamp:stamp(now-1000+i),log});
const pages=copy(f.pages);pages[0].data.logs=[row('START RequestId: '+id,0),row('business private token/signature',1),row('END RequestId: '+id,2,'500','-1'),row('Report RequestId: '+id+' Duration: 2ms',3,'500','-1')].map(census.redact);
pages[0].data.count=4;let result=census.collect({pages,functions:f.core,cutoffMs:Date.parse(f.closure.cutoff_at),nowMs:now});
assert.equal(result.terminal_attempts[0].status,'500');assert.equal(result.full_rows,4);assert(!JSON.stringify(pages).includes('private'));cases++;
for(const change of [p=>{p[0].data.logs.splice(2,1);p[0].data.count--;},p=>{p[0].data.logs[0].functionId='lam-wrong';},
  p=>{p[0].data.logs[0].requestSource='';},p=>{p[0].data.logs[0].log+=' private';},p=>{p[0].data.logs[0].providerSrc='app';},
  p=>{p[0].data.logs.push(copy(p[0].data.logs[0]));p[0].data.count++;},p=>{p[0].data.logs[0].retryNum='1';}]){
  const p=copy(pages);change(p);assert.throws(()=>census.collect({pages:p,functions:f.core,cutoffMs:Date.parse(f.closure.cutoff_at),nowMs:now}));cases++;
}
console.log(JSON.stringify({status:'PASS_OFFLINE_RECOVERY_EVIDENCE',cases,network_calls:0,platform_quiescence_proven:false}));
