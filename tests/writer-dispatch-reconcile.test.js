'use strict';
// Exact read-only reconciliation: HTTP route, public projection and client guard.
// No cloud call, no deployment and no HOLD release is exercised here.
const assert=require('assert'),path=require('path');
const {pathToFileURL}=require('url');
const plan=require('../release/writer-dispatch-plan'),dispatch=require('../release/writer-dispatch-cloudbase');
const reconcile=require('../release/writer-dispatch-reconcile'),completion=require('../release/writer-completion');
const dispositionRecord=require('../release/writer-disposition-record');
const {createInspector}=require('../release/writer-completion-inspector');
const {createAdminHttpRoot}=require('../release/writer-admin-http');
const {setup:adminSetup}=require('./writer-admin-http.test');
const {setup:completionSetup}=require('./writer-completion.test');
const key=Buffer.alloc(32,71),environment=completion.environment,jobId='dispatch:'+'a'.repeat(64);
const clone=x=>JSON.parse(JSON.stringify(x));
const context={function_name:'adminGatewayNode24'};
const event=(id,extra={})=>({httpMethod:'GET',path:reconcile.route,headers:{'x-admin-token':'fixture-session'},
  queryStringParameters:{job_id:id},...extra});
function root({inspectJob,readToken}={}) {
  return createAdminHttpRoot({binding:{environment,scope:'production/adminGateway'},target:'adminGatewayNode24',owner:'new',key,
    store:{read:async()=>{throw Error('control must not be read');}},
    runtimeIdentity:async()=>({environment,function_name:'adminGatewayNode24',node_major:24}),
    beforeAdmission:async()=>{throw Error('maintenance record must not be consulted');},
    readToken:readToken||(async()=>({v:'fixture-session',exp:'2099-01-01T00:00:00Z'})),
    worker:async()=>{throw Error('business must not run');},
    loadReadMain:async()=>{throw Error('read main must not load');},
    readDispatch:async()=>{throw Error('status reader must not run');},
    ...(inspectJob?{inspectJob}:{})});
}
async function projection(){
  let cases=0;
  // The route literal lives in writer-admin-http so the dispatch closure stays
  // out of every producer; pin both copies here instead of trusting them.
  assert.strictEqual(reconcile.route,'/api/admin/dispatch/reconcile');
  // The bootstrap declares the same two completion-enabled targets that the
  // sealed protocol accepts; any drift fails before a package is sealed.
  for(const name of ['fetchFundamentalNews','extractFundamental'])
    assert.strictEqual(completion.target({environment,scope:'production/'+name}),name);
  for(const name of ['fetchDailyData','fetchRealtimeData','runDecisionEngine','adminGateway'])
    assert.throws(()=>completion.target({environment,scope:'production/'+name}));
  const durable={schema:1,job_id:jobId,target:'fetchFundamentalNews',job_state:'COMPLETE',execution_status:'DURABLE_COMPLETE',
    business_status:'REPORTED_OK',reported_issue_count:2,counters:{total_fetched:9,inserted:3},generation_matches:true,
    controls_held:false,can_release:false,can_retry:false,reconciliation_required:true,token:'private-token',wire:{signature:'private'}};
  const projected=reconcile.publicReconciliation(durable,jobId);
  assert.deepStrictEqual(Object.keys(projected).sort(),[...reconcile.fields].sort());
  assert.deepStrictEqual(Object.keys(projected.counters),['inserted','total_fetched'],'counters projected in stable order');
  assert.strictEqual(JSON.stringify(projected).includes('private'),false,'no private field survives the projection');cases++;
  const unverifiable=reconcile.publicReconciliation({schema:1,job_id:jobId,execution_status:'UNVERIFIABLE',
    can_release:false,can_retry:false,reconciliation_required:true},jobId);
  assert.deepStrictEqual(Object.keys(unverifiable).sort(),[...reconcile.fields].sort());
  for(const field of ['target','job_state','business_status','reported_issue_count','counters','generation_matches','controls_held','disposition'])
    assert.strictEqual(unverifiable[field],null,'unverifiable must not claim '+field);cases++;
  const manualRecord={decision:'CLOSED_VERIFIED',decided_at:'2026-11-11T09:00:00Z',applied:true};
  const manual=reconcile.publicReconciliation({...durable,disposition:manualRecord},jobId);
  assert.deepStrictEqual(manual.disposition,manualRecord,'a manual disposition is projected verbatim');
  assert.strictEqual(manual.execution_status,'DURABLE_COMPLETE','evidence wins over a bookkeeping disposition');
  for(const bad of [{disposition:{...manualRecord,decision:'CLOSED_MAYBE'}},{disposition:{...manualRecord,decided_at:'not-a-date'}},
    {disposition:{...manualRecord,applied:'yes'}},{disposition:{...manualRecord,operator:'x'}},{disposition:[]}])
    assert.throws(()=>reconcile.publicReconciliation({...durable,...bad},jobId),undefined,'projection must reject '+JSON.stringify(bad));
  assert.throws(()=>reconcile.publicReconciliation({schema:1,job_id:jobId,target:'fetchFundamentalNews',job_state:'PREPARED',
    execution_status:'NOT_DISPATCHED',business_status:'NOT_OBSERVED',reported_issue_count:null,counters:{},disposition:manualRecord,
    generation_matches:null,controls_held:null,can_release:false,can_retry:false,reconciliation_required:true},jobId),undefined,
  'an undispatched job cannot carry a disposition');cases++;
  for(const bad of [{can_release:true},{can_retry:true},{reconciliation_required:false},{schema:2},
    {job_id:'dispatch:'+'b'.repeat(64)},{target:'runGen1ShadowEod'},{target:'production/runGen2ShadowEod'},
    {execution_status:'FABRICATED'},{job_state:'DRAINING'},{business_status:'SUCCESS'},
    {business_status:'NOT_OBSERVED'},{reported_issue_count:null},{reported_issue_count:-1},
    {counters:{Total:1}},{counters:{inserted:1.5}},{counters:[1]},{generation_matches:'yes'},{controls_held:0}])
    assert.throws(()=>reconcile.publicReconciliation({...durable,...bad},jobId),undefined,'projection must reject '+JSON.stringify(bad));
  const prepared=reconcile.publicReconciliation({schema:1,job_id:jobId,target:'extractFundamental',job_state:'PREPARED',
    execution_status:'NOT_DISPATCHED',business_status:'NOT_OBSERVED',reported_issue_count:null,counters:{},
    generation_matches:null,controls_held:null,can_release:false,can_retry:false,reconciliation_required:true},jobId);
  assert.strictEqual(prepared.job_state,'PREPARED');cases++;
  assert.throws(()=>reconcile.publicReconciliation({...durable,execution_status:'UNVERIFIABLE',target:'fetchFundamentalNews'},jobId));
  return cases;
}
async function route(){
  let cases=0;
  const f=await completionSetup('fetchFundamentalNews');assert.strictEqual((await f.launch()).outcome,'COMPLETE');
  const w=f.claimed.wire;
  const settled=await f.store.settle(f.claimed,{requestId:'fixture:settle',result:{protocol:'writer-result-v1',
    request_id:w.request_id,token:w.token,owner:w.owner,epoch:w.epoch,executed:true,outcome:'COMPLETE',result:{ok:true}}},key);
  assert.strictEqual(settled.job.state,'COMPLETE');
  const handler=root({inspectJob:createInspector({database:f.database,readKey:async name=>{assert.strictEqual(name,'fetchFundamentalNews');return key;}})});
  const before=f.b.calls.length;
  for(const headers of [{},{'x-admin-token':'wrong'},{'x-admin-token':'fixture-session',authorization:'Bearer conflicting'}])
    assert.strictEqual((await handler({...event(f.spec.id),headers},context)).code,401);
  assert.strictEqual(f.b.calls.length,before,'authentication must precede any snapshot read');
  assert.strictEqual((await handler({...event(f.spec.id),httpMethod:'POST'},context)).code,405);
  for(const query of [{}, {job_id:'control:other'}, {job_id:[f.spec.id]}, {job_id:f.spec.id,scope:'other'}])
    assert.strictEqual((await handler({...event(f.spec.id),queryStringParameters:query},context)).code,400);
  assert.strictEqual((await handler({...event(f.spec.id),body:{job_id:f.spec.id}},context)).code,400);
  const calls=f.b.calls.length;
  const result=await handler(event(f.spec.id),context);cases++;
  assert.strictEqual(result.code,0);assert.strictEqual(result.message,'ok');
  assert.deepStrictEqual(Object.keys(result.data).sort(),[...reconcile.fields].sort());
  assert.strictEqual(result.data.job_id,f.spec.id);assert.strictEqual(result.data.target,'fetchFundamentalNews');
  assert.strictEqual(result.data.job_state,'COMPLETE');assert.strictEqual(result.data.execution_status,'DURABLE_COMPLETE');
  assert.strictEqual(result.data.business_status,'REPORTED_PARTIAL');assert.strictEqual(result.data.reported_issue_count,2);
  assert.deepStrictEqual(result.data.counters,{inserted:2});
  assert.strictEqual(result.data.generation_matches,true);assert.strictEqual(result.data.controls_held,false);
  assert.strictEqual(result.data.can_release,false);assert.strictEqual(result.data.can_retry,false);
  assert.strictEqual(result.data.reconciliation_required,true);
  const text=JSON.stringify(result);
  for(const secret of ['private-token','signature','payload_json','PRIVATE_TOKEN','PRIVATE_NEWS','private-provider-error','private-task'])
    assert(!text.includes(secret),'response must not expose '+secret);
  const snapshot=f.b.calls.slice(calls);
  assert(!snapshot.some(c=>/insertDocument|modifyDocument|commitTransaction/.test(c.action)),'reconciliation never commits or writes');
  assert(snapshot.filter(c=>c.action==='database.abortTransaction').length<=1,'at most one rollback attempt');
  assert.strictEqual((await f.store.read(f.spec.id)).state,'COMPLETE','job state is not rewritten by inspection');cases++;
  // A manual disposition is read in the same snapshot and never overwrites the evidence axis.
  const recordValue={schema:1,environment,job_id:f.spec.id,target:'fetchFundamentalNews',observed_job_state:'HOLD',
    request_id:w.request_id,token:w.token,owner:w.owner,epoch:w.epoch,control_revision:1,decision:'CLOSED_VERIFIED',
    operator_reference:'op:fixture',evidence_reference:'log:2026-11-11/route',decided_at:'2026-11-11T09:00:00Z'};
  f.b.seed(dispositionRecord.id(f.spec.id),dispositionRecord.encode(recordValue,f.childBinding));
  const withManual=await handler(event(f.spec.id),context);
  assert.strictEqual(withManual.code,0);
  assert.deepStrictEqual(withManual.data.disposition,{decision:'CLOSED_VERIFIED',decided_at:'2026-11-11T09:00:00Z',applied:true});
  assert.strictEqual(withManual.data.execution_status,'DURABLE_COMPLETE');
  assert(!JSON.stringify(withManual).includes('op:fixture'),'operator reference stays server side');cases++;
  f.b.seed(dispositionRecord.id(f.spec.id),{schema:1,kind:'disposition',environment,job_id:f.spec.id,payload_json:'{"private":1}'});
  assert.strictEqual((await handler(event(f.spec.id),context)).data.execution_status,'UNVERIFIABLE','a replaced disposition is not silently ignored');
  f.b.seed(dispositionRecord.id(f.spec.id),dispositionRecord.encode(recordValue,f.childBinding));cases++;
  f.b.seed(completion.id(f.childBinding,f.claimed.wire),{schema:1,kind:'completion',environment,scope:f.childBinding.scope,payload_json:'{"private":"corrupt"}'});
  const corrupt=await handler(event(f.spec.id),context);
  assert.strictEqual(corrupt.code,0);assert.strictEqual(corrupt.data.execution_status,'UNVERIFIABLE');
  for(const field of ['target','job_state','business_status','reported_issue_count','counters','generation_matches','controls_held'])
    assert.strictEqual(corrupt.data[field],null);cases++;
  assert.strictEqual((await root()(event(f.spec.id),context)).code,503,'absent reader fails closed');
  const throwing=root({inspectJob:async()=>{throw Error('private-reader-failure');}});
  const failure=await throwing(event(f.spec.id),context);
  assert.strictEqual(failure.code,503);assert(!JSON.stringify(failure).includes('private-reader-failure'));cases++;
  return {cases,handler,report:result,jobId:f.spec.id};
}
async function bootstrap(){
  let cases=0;
  const f=await adminSetup();f.state.rollout=null;
  const parent={...plan.parentBinding,owner:'new',epoch:1,request_id:'reconcile:parent',token:'reconcile:token'};
  const spec=plan.specification(parent,{name:'fetchFundamentalNews',data:{force:true,task_name:'news'}}),prepared=plan.prepare(null,spec);
  f.b.seed(spec.id,dispatch.encode(prepared));
  const status=await f.bootstrap.main({httpMethod:'GET',path:'/api/admin/dispatch/status',
    headers:{'x-admin-token':'fixture-session'},queryStringParameters:{job_id:spec.id}},f.context);
  assert.strictEqual(status.code,0);assert.strictEqual(Object.keys(status.data).length,8,'the eight-field status contract is unchanged');
  const writes=f.h.writes.length,loads=f.state.loads,rollouts=f.state.rolloutReads;
  const report=await f.bootstrap.main(event(spec.id),f.context);cases++;
  assert.strictEqual(report.code,0);assert.strictEqual(report.data.execution_status,'NOT_DISPATCHED');
  assert.strictEqual(report.data.job_state,'PREPARED');assert.strictEqual(report.data.target,'fetchFundamentalNews');
  assert.strictEqual(report.data.generation_matches,null);assert.strictEqual(report.data.controls_held,null);
  assert.strictEqual(f.h.writes.length,writes,'reconciliation performs no business write');
  assert.strictEqual(f.state.loads,loads);assert.strictEqual(f.state.rolloutReads,rollouts,'maintenance is never consulted');
  const before=f.b.calls.length;
  assert.strictEqual((await f.bootstrap.main({...event(spec.id),httpMethod:'POST'},f.context)).code,405);
  assert.strictEqual(f.b.calls.length,before);
  const missing=await adminSetup(true,{readEnvironment:name=>!/^WRITER_(DAILY|REALTIME|NEWS|EXTRACT)_SIGNING_KEY_HEX$/.test(name)?key.toString('hex'):undefined});
  missing.state.rollout=null;
  missing.b.seed(spec.id,dispatch.encode(prepared));
  const denied=await missing.bootstrap.main(event(spec.id),missing.context);cases++;
  assert.strictEqual(denied.code,503,'an unsupplied reconciliation key fails closed');
  assert(!JSON.stringify(denied).includes('SIGNING_KEY'),'no environment name is echoed');
  const read=await missing.bootstrap.main({httpMethod:'GET',path:'/api/admin/risk/list',
    headers:{'X-Admin-Token':'fixture-session'}},missing.context);
  assert.strictEqual(read.code,0,'the admin entry still serves ordinary reads without those keys');
  assert.strictEqual(missing.h.writes.length,0);
  return cases;
}
async function client(job){
  let cases=0;
  const module=await import(pathToFileURL(path.resolve(__dirname,'../web/src/utils/core-dispatch.js')).href);
  const expected={job_id:job.job_id,target:job.target};
  const accepted=module.validateReconciliation(job.data,expected);
  assert.deepStrictEqual(accepted,clone(job.data));cases++;
  for(const bad of [{...job.data,can_release:true},{...job.data,can_retry:true},{...job.data,reconciliation_required:false},
    {...job.data,job_id:'dispatch:'+'b'.repeat(64)},{...job.data,target:'fetchDailyData'},{...job.data,wire:'secret'},
    {...job.data,business_status:'SUCCESS'},{...job.data,counters:{'BAD NAME':1}},{...job.data,extra:1}])
    assert.throws(()=>module.validateReconciliation(bad,expected));
  const durable={job_id:job.job_id,target:'fetchFundamentalNews',job_state:'COMPLETE',execution_status:'DURABLE_COMPLETE',
    business_status:'REPORTED_OK',reported_issue_count:0,counters:{inserted:2},generation_matches:true,controls_held:false,
    can_release:false,can_retry:false,reconciliation_required:true};
  const status={job_id:job.job_id,target:'fetchFundamentalNews',state:'COMPLETE'};
  assert.strictEqual(module.reconciliationConfirmable(status,durable),true);
  assert.strictEqual(module.reconciliationConfirmable({...status,state:'HOLD'},durable),false,'a dispatch HOLD is never confirmed');
  assert.strictEqual(module.reconciliationConfirmable(status,{...durable,generation_matches:false}),false);
  assert.strictEqual(module.reconciliationConfirmable(status,{...durable,controls_held:true}),false,'a held control stays pending');
  assert.strictEqual(module.reconciliationConfirmable(status,{...durable,execution_status:'LEGACY_COMPLETE_NO_SUMMARY'}),false);
  assert.strictEqual(module.reconciliationConfirmable({...status,target:'fetchDailyData'},durable),false,'no completion protocol exists for this target');
  assert.strictEqual(module.reconciliationConfirmable({...status,job_id:'dispatch:'+'c'.repeat(64)},durable),false);cases++;
  // A human disposition is its own authority: it must unblock a held job, which
  // durable evidence alone can never do once the control stays HOLD.
  const manual={schema:1,...durable,execution_status:'LEGACY_COMPLETE_NO_SUMMARY',business_status:'NOT_OBSERVED',
    reported_issue_count:null,counters:{},job_state:'HOLD',controls_held:true,
    disposition:{decision:'CLOSED_VERIFIED',decided_at:'2026-11-11T09:00:00Z',applied:true}};
  assert.deepStrictEqual(module.validateReconciliation(manual,expected),manual);
  assert.strictEqual(module.reconciliationConfirmable({...status,state:'HOLD'},manual),true,'an applied disposition unblocks a held job');
  assert.strictEqual(module.reconciliationConfirmable({...status,state:'HOLD'},durable),false,'a held job without a disposition stays pending');
  assert.strictEqual(module.reconciliationConfirmable({...status,state:'HOLD'},{...manual,disposition:{...manual.disposition,applied:false}}),false);
  assert.strictEqual(module.reconciliationConfirmable({...status,state:'HOLD'},{...manual,generation_matches:false}),false);
  assert(module.reconciliationMessage(manual).includes('已人工核实结案'));
  assert(module.reconciliationMessage({...manual,disposition:{...manual.disposition,decision:'CLOSED_ABANDONED'}}).includes('未生效结案'));
  assert(module.reconciliationMessage({...manual,disposition:{...manual.disposition,applied:false}}).includes('未生效（槽未关闭）'));
  assert.strictEqual(module.summarizeReview([{job_id:status.job_id,target:'fetchFundamentalNews'}],[{...status,state:'HOLD'}],[manual]).confirmed,true);
  for(const bad of [{...manual.disposition,applied:'yes'},{...manual.disposition,decision:'MAYBE'},
    {...manual.disposition,decided_at:'not-a-date'},{...manual.disposition,operator:'x'}])
    assert.throws(()=>module.validateReconciliation({...manual,disposition:bad},expected));
  assert.throws(()=>module.validateReconciliation({...manual,disposition:manual.disposition,job_state:'PREPARED'},expected));cases++;
  const dailyJob={job_id:'dispatch:'+'d'.repeat(64),target:'fetchDailyData',state:'PREPARED'};
  const dailyStatus={job_id:dailyJob.job_id,target:'fetchDailyData',state:'COMPLETE'};
  const mixed=module.summarizeReview([{job_id:status.job_id,target:'fetchFundamentalNews'},dailyJob],[status,dailyStatus],[durable]);
  assert.strictEqual(mixed.confirmed,true);assert(mixed.text.includes('新闻搜集')&&mixed.text.includes('日线'));cases++;
  assert.strictEqual(module.summarizeReview([dailyJob],[dailyStatus],[]).confirmed,true,'a batch without a completion protocol keeps the call-level rule');
  assert.strictEqual(module.summarizeReview([{job_id:status.job_id,target:'fetchFundamentalNews'}],[{...status,state:'HOLD'}],[{...durable,controls_held:true,job_state:'HOLD'}]).confirmed,false);
  assert.strictEqual(module.summarizeReview([{job_id:status.job_id,target:'fetchFundamentalNews'}],[status],
    [{...durable,execution_status:'LEGACY_COMPLETE_NO_SUMMARY',business_status:'NOT_OBSERVED',reported_issue_count:null,counters:{}}]).confirmed,false);
  assert.throws(()=>module.summarizeReview([{job_id:status.job_id,target:'fetchFundamentalNews'}],[status],[]),undefined,'a missing report is never silently skipped');
  assert.throws(()=>module.summarizeReview([dailyJob],[],[durable]));cases++;
  const legacy={...durable,execution_status:'LEGACY_COMPLETE_NO_SUMMARY',business_status:'NOT_OBSERVED',reported_issue_count:null,counters:{}};
  assert(module.reconciliationMessage(legacy).includes('旧版完成'));
  assert(module.reconciliationMessage({...legacy,generation_matches:false}).includes('代次已变化'));
  assert(module.reconciliationMessage({...durable,business_status:'REPORTED_FAILURE',reported_issue_count:2}).includes('业务报告失败'));
  assert(module.reconciliationMessage({...durable,controls_held:true}).includes('HOLD'));
  assert(module.reconciliationMessage({job_id:job.job_id,target:null,execution_status:'UNVERIFIABLE'},'fetchFundamentalNews').includes('新闻搜集'));
  for(const value of [durable,legacy,{...durable,controls_held:true},{job_id:job.job_id,execution_status:'UNVERIFIABLE'}])
    assert(!module.reconciliationMessage(value,'fetchFundamentalNews').includes('业务成功'),'never claim full business success');cases++;
  let requests=0;
  const results=await module.readReconciliations([{job_id:job.job_id,target:'fetchFundamentalNews',state:'PREPARED'}],
    {base:'https://fixture.example/adminGateway',storage:{getItem:()=>'fixture-token'},fetchImpl:async(url,init)=>{
      requests++;assert.strictEqual(url,'https://fixture.example/adminGateway/api/admin/dispatch/reconcile?job_id='+encodeURIComponent(job.job_id));
      assert.strictEqual(init.method,'GET');assert.strictEqual(init.cache,'no-store');
      assert.deepStrictEqual(init.headers,{'X-Admin-Token':'fixture-token'});
      return {ok:true,json:async()=>({code:0,data:job.data})};}});
  assert.deepStrictEqual(results,[job.data]);assert.strictEqual(requests,1);cases++;
  for(const response of [{ok:false,json:async()=>({code:503,data:null,message:'任务核验暂不可用'})},
    {ok:true,json:async()=>({code:0,data:{...job.data,execution_status:'UNVERIFIABLE'}})},
    {ok:true,json:async()=>({code:0,data:{...job.data,target:'fetchDailyData'}})}])
    await assert.rejects(()=>module.readReconciliations([{job_id:job.job_id,target:'fetchFundamentalNews',state:'PREPARED'}],
      {base:'https://fixture.example/adminGateway',storage:{getItem:()=>'fixture-token'},fetchImpl:async()=>response}));
  await assert.rejects(()=>module.readReconciliations([{job_id:job.job_id,target:'fetchFundamentalNews',state:'PREPARED'}],
    {storage:{getItem:()=>null},fetchImpl:async()=>{throw Error('must not be called');}}));
  return cases;
}
async function main(){
  let cases=await projection();
  const live=await route();cases+=live.cases;
  cases+=await bootstrap();
  cases+=await client({job_id:live.jobId,target:'fetchFundamentalNews',data:live.report.data});
  assert.strictEqual(live.report.data.execution_status,'DURABLE_COMPLETE');
  console.log(JSON.stringify({status:'PASS_EXACT_READONLY_RECONCILIATION',cases,route:reconcile.route,
    public_fields:reconcile.fields.length,status_contract:'EIGHT_FIELDS_UNCHANGED',
    inspector:'SNAPSHOT_READ_ONLY_NO_COMMIT_OR_RELEASE',business_success:'NOT_INFERRED',
    can_release:false,can_retry:false,manual_disposition:'READ_AND_PROJECTED',
    hold_release:'NOT_IMPLEMENTED',cloud_calls:0,network_attempts:0,
    platform_gateway_auth_cors_cache:'NOT_PROVEN'}));
}
if(require.main===module)main().catch(error=>{console.error(error);process.exitCode=1;});
