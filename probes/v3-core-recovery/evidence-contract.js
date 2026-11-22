'use strict';
// Public evidence only. This checks provenance references and independently
// derives census flags; it does not certify provider queue semantics.
const assert=require('assert'),{isDeepStrictEqual:same}=require('util');
const q=require('./quiescence-plan'),flow=require('./execution-ledger'),app=require('./execution-application');
const census=require('./native-census'),activation=require('./natural-activation-store');
const journal=require('../../release/writer-journal-cloudbase'),entry=require('../../release/writer-entry');
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const positive=x=>Number.isFinite(Number(x))&&Number(x)>0;
function instant(x){assert(typeof x==='string'&&new Date(x).toISOString()===x);return Date.parse(x);}
function fresh(x,now){const t=instant(x);assert(t<=now&&t>=now-300000);return t;}
function publicOnly(x,depth=0){
  assert(depth<35);if(x===null||typeof x==='boolean'||typeof x==='number')return;
  if(typeof x==='string'){assert(x.length<=100000&&!/https?:\/\//i.test(x),'URLs/capabilities are not public evidence');return;}
  assert(x&&typeof x==='object');
  for(const [key,value]of Object.entries(x)){
    assert(!/^(token|signature|secretid|secretkey|sessiontoken|password|credentials|uploadurl|uploadheaders|authorization|payload_json)$/i.test(key),
      'private fields must not reach persistence');publicOnly(value,depth+1);
  }
}
function queryId(x){assert(typeof x==='string'&&/^[A-Za-z0-9_:.-]{1,200}$/.test(x));return x;}
function emptyQuery(x,kind){
  assert(x&&x.collection==='writer_admission_journal_v1'&&x.environment===q.environment&&x.success===true);
  const expected=kind==='dispatch'?{kind:'dispatch'}:{kind:'dispatch_cycle',status:{$ne:'COMPLETE'}};
  assert(same(x.query,expected)&&x.total===0&&Array.isArray(x.data)&&x.data.length===0&&x.offset===0&&x.limit===1);
  return queryId(x.request_id);
}
function idle(c,target,state,epoch){journal.encodeControl(c,activation.bind(target));
  assert(c.state===state&&c.owner==='new'&&c.epoch===epoch&&c.active===null&&c.receipts.length===0);return c;}
function triggerRows(rows,mode){
  assert(Array.isArray(rows)&&rows.length===14);const found=new Set();
  for(const row of rows){const old=!row.function_name.endsWith('Node24');
    const t=flow.timers.find(t=>(old?t.functionName.replace(/Node24$/,''):t.functionName)===row.function_name&&t.triggerName===row.trigger_name);
    assert(t);const key=row.function_name+':'+row.trigger_name;assert(!found.has(key));found.add(key);
    assert(row.enable===(old?'CLOSE':mode)&&row.cron===t.cron);queryId(row.request_id);
  }
}
function codeRows(a,rows){assert(Array.isArray(rows)&&rows.length===3&&new Set(rows.map(r=>r.function_name)).size===3);
  for(const p of a.packages){const row=rows.find(r=>r.function_name===p.target);assert(row&&row.code_sha256===p.zip_sha256&&row.status==='Active');queryId(row.request_id);}}
function functions(rows){assert(Array.isArray(rows)&&rows.length===14&&new Set(rows.map(f=>f.FunctionName)).size===14);
  assert(same(rows.map(f=>f.FunctionName).sort(),q.producers.flatMap(p=>[p,p+'Node24']).sort()));
  for(const f of rows){assert(/^lam-[a-z0-9]+$/.test(f.FunctionId));}}
function liveProfile(a,rows){q.profile(rows);const strip=rs=>rs.map(r=>({...r,async:{AsyncTriggerConfig:r.async.AsyncTriggerConfig}})).sort((x,y)=>x.producer.localeCompare(y.producer));
  assert(same(strip(rows),strip(a.quiescence_profile)),'fresh runtime/retry policy must match sealed policy');}
function validateEnvelope(e,a,step,sha,now){
  publicOnly(e);assert(e&&e.protocol==='core-recovery-public-evidence-v1'&&e.application_sha256===sha&&hex(sha)&&e.step===step);
  assert(same(Object.keys(e).sort(),['application_sha256','observed_at','payload','protocol','query_request_ids','step']));
  fresh(e.observed_at,now);assert(Array.isArray(e.query_request_ids)&&e.query_request_ids.length>0);
  e.query_request_ids.forEach(queryId);assert(new Set(e.query_request_ids).size===e.query_request_ids.length);app.validate(a);return e.payload;
}
function quiescent(e,a,lockedClosure,now){
  const p=e.payload,input=p.quiescence_input;assert(input&&same(input.rows,a.quiescence_profile)&&same(input.closure,lockedClosure));liveProfile(a,p.live_profile);
  functions(p.functions);assert(same(p.functions,a.core_functions));
  const result=census.collect({pages:p.native_pages,functions:p.functions,cutoffMs:instant(lockedClosure.cutoff_at),nowMs:instant(e.observed_at)});
  const jobs=emptyQuery(p.jobs,'dispatch'),cycles=emptyQuery(p.cycles,'dispatch_cycle');
  const c=input.census;assert(c.observed_at===e.observed_at&&c.full_pagination===result.full_pagination&&c.all_executions_terminal===result.all_executions_terminal);
  // CLOSED alone cannot hide a temporary admin reopen/reclose. The sole
  // permitted extra revision before daily activation is our materializer fence;
  // the activation transaction independently verifies that same-app audit.
  assert(lockedClosure.admin.revision===a.baseline.rollout_revision+1);
  assert(c.closure_recheck.admin.revision===a.baseline.rollout_revision+(e.step==='activate_daily'?2:1));
  assert(c.nonterminal_count===result.nonterminal_count&&c.window_start_ms===result.window_start_ms&&c.window_end_ms===result.window_end_ms);
  assert(c.dispatch_job_count===0&&c.unfinished_cycle_count===0);
  const ids=[...result.query_request_ids,jobs,cycles];assert(same([...c.query_request_ids].sort(),[...ids].sort()));
  assert(ids.every(id=>e.query_request_ids.includes(id)));q.verify({...input,nowMs:now});
  idle(p.controls.runDecisionEngine,'runDecisionEngine','ACTIVE',1);
  assert(p.controls.runDecisionEngine.revision>=a.baseline.controls.runDecisionEngine.revision);
  assert(Number.isSafeInteger(p.daily_queue_revision)&&p.daily_queue_revision>=a.baseline.daily_queue_revision);
  return {kind:'QUIESCENCE_INPUTS_VALIDATED',platform_queue_semantics_proven:false,query_ids:ids.length};
}
function historical(p){assert(p.business_status==='NOT_ASSERTED'&&p.replay_requested===false&&p.optional_business_coverage==='UNPROVEN');
  assert(p.daily_query&&p.daily_query.collection==='etf_daily'&&p.daily_query.environment===q.environment);
  assert(same(p.daily_query.query,{trade_date:'2026-11-17'})&&p.daily_query.total===6&&p.daily_query.data.length===6);queryId(p.daily_query.request_id);
  const codes=['518880','515880','513310','159570','159582','510300'];
  assert(same(p.daily_query.data.map(r=>r.code).sort(),codes.sort()));
  for(const r of p.daily_query.data)assert(r.trade_date==='2026-11-17'&&r.is_final===true&&positive(r.close)&&positive(r.volume));
}
function verify({evidence:e,application:a,step,applicationSha:sha,lockedClosure=null,nowMs:now}){
  const p=validateEnvelope(e,a,step,sha,now);
  if(['quiescence','close_root','activate_materializer','activate_daily'].includes(step))return quiescent(e,a,lockedClosure,now);
  if(step==='preflight'||step==='close_admin'){
    liveProfile(a,p.live_profile);
    assert(same(p.functions,a.core_functions)&&same(p.code_baseline,a.code_baseline)&&same(p.configuration_baseline,a.configuration_baseline));
    functions(p.functions);triggerRows(p.timers,'OPEN');assert(p.rollout.state==='OPEN'&&p.rollout.revision===a.baseline.rollout_revision);
    queryId(p.rollout.request_id);assert(p.root.identity_sha256===a.baseline.root.identity_sha256&&p.root.request_id===activation.root.request_id);
    assert(p.root.state==='HOLD'&&p.root.revision===2&&p.root.epoch===1&&p.root.receipt_status==='UNKNOWN'&&p.root.dual_index_equal===true);
    assert(same(p.controls.materializeIndicators,a.baseline.controls.materializeIndicators));
    assert(same(p.controls.runDecisionEngine,a.baseline.controls.runDecisionEngine));emptyQuery(p.jobs,'dispatch');emptyQuery(p.cycles,'dispatch_cycle');
    return {kind:'PREFLIGHT_PUBLIC_INPUTS_VALIDATED'};
  }
  if(step==='historical_review'){historical(p);return{kind:'HISTORICAL_ROOT_REVIEWED',business_status:'NOT_ASSERTED',replay:false};}
  if(step==='open_admin'){
    triggerRows(p.timers,'OPEN');codeRows(a,p.codes);emptyQuery(p.jobs,'dispatch');emptyQuery(p.cycles,'dispatch_cycle');
    assert(p.job_count===0&&p.unfinished_cycle_count===0);for(const target of activation.targets)idle(p.controls[target],target,'ACTIVE',2);
    return{kind:'ADMIN_REOPEN_INPUTS_VALIDATED'};
  }
  if(step==='acceptance'){
    const root=p.natural_root;require('./natural-root-disposition').root(root);
    const scheduled=Date.parse(root.scheduled_for);assert(lockedClosure&&scheduled>instant(lockedClosure.cutoff_at)&&scheduled<=instant(e.observed_at));
    const first=entry.childRequest({parent_request_id:root.request_id,producer:'materializeIndicators',action:'materialize'});
    const last=entry.childRequest({parent_request_id:first,producer:'runDecisionEngine',action:'decision'});
    assert(Array.isArray(p.receipts)&&p.receipts.length===3);
    for(const [target,id,epoch]of [['fetchDailyData',root.request_id,2],['materializeIndicators',first,2],['runDecisionEngine',last,1]]){
      const r=p.receipts.find(r=>r.target===target);assert(r&&r.request_id===id&&r.owner==='new'&&r.epoch===epoch);
      assert(r.request_status==='COMPLETE'&&r.token_status==='COMPLETE'&&r.request_identity_sha256===r.token_identity_sha256&&hex(r.request_identity_sha256));
      queryId(r.request_query_id);queryId(r.token_query_id);
    }
    assert(p.formal_pointer.expected_trade_date===root.scheduled_for.slice(0,10)&&p.formal_pointer.revision>a.baseline.formal_pointer_revision);
    assert(instant(p.formal_pointer.updated_at)>=scheduled&&instant(p.formal_pointer.updated_at)<=instant(e.observed_at));
    assert(p.final_daily_rows.length===6&&p.final_daily_rows.every(r=>r.trade_date===p.formal_pointer.expected_trade_date&&r.is_final===true&&positive(r.close)&&positive(r.volume)));
    assert(same(p.final_daily_rows.map(r=>r.code).sort(),['159570','159582','510300','513310','515880','518880']));
    assert(p.manifest.status==='COMPLETE'&&p.manifest.engine_version==='v3.6.8'&&p.manifest.expected_trade_date===p.formal_pointer.expected_trade_date);
    assert(typeof p.manifest.run_id==='string'&&p.manifest.run_id===p.formal_pointer.run_id);queryId(p.manifest_query_id);queryId(p.pointer_query_id);
    triggerRows(p.timers,'OPEN');codeRows(a,p.codes);return{kind:'NATURAL_CHAIN_AND_FORMAL_POINTER_ACCEPTED',trade_date:p.formal_pointer.expected_trade_date,
      full_system_readiness_claimed:false};
  }
  assert(false,'step requires its native response verifier');
}
function acknowledgement(value){assert(value&&typeof value==='object'&&!Array.isArray(value));
  const v=value.Response||value;assert(!v.Error&&!v.error&&!v.SCFErrorCode&&!v.SCFErrorMsg&&!v.code);queryId(v.RequestId);return v;}
function nativeResult({application:a,step,response,evidence:e,applicationSha:sha,request,nowMs:now}){
  const p=validateEnvelope(e,a,step,sha,now),ack=acknowledgement(response);
  if(/^(close|open)_timer_/.test(step)){
    const t=flow.timers[Number(step.at(-1))];assert(p.function_name===t.functionName&&p.trigger_name===t.triggerName&&p.namespace===q.environment);
    const original=a.timer_baseline.find(r=>r.function_name===t.functionName&&r.trigger_name===t.triggerName);
    assert(p.qualifier===original.qualifier&&p.custom_argument===original.custom_argument);
    assert(p.enable===request.params.Enable&&p.cron===t.cron);queryId(p.request_id);
    return{kind:'TIMER_UPDATED_AND_READ_BACK',submission_request_id:ack.RequestId,...p};
  }
  const m=/^update_(.+)$/.exec(step);assert(m);const pack=app.packageFor(a,m[1]);
  assert(p.function_name===pack.target&&p.code_sha256===pack.zip_sha256);queryId(p.request_id);
  assert(p.status==='Active'&&p.code_result==='success'&&p.code_error==='');
  assert(same(p.configuration,a.configuration_baseline[pack.target]));return{kind:'CODE_UPDATED_AND_READ_BACK',submission_request_id:ack.RequestId,...p};
}
module.exports={publicOnly,fresh,queryId,emptyQuery,triggerRows,validateEnvelope,quiescent,verify,nativeResult,acknowledgement};
