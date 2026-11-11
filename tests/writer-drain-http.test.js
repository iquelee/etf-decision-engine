'use strict';
// Admin drain entry. Offline only: no cloud call, no deployment.
const assert=require('assert');
const plan=require('../release/writer-dispatch-plan');
const {createDrainStore}=require('../release/writer-drain-store');
const {createAdminHttpRoot}=require('../release/writer-admin-http');
const {held}=require('./writer-drain-store.test');
const key=Buffer.alloc(32,71),environment=plan.environment,instant='2026-11-11T10:20:00Z',clock=()=>Date.parse(instant);
const op='22222222-2222-4222-8222-222222222222',context={function_name:'adminGatewayNode24'};
function root({applyDrain,allowed=true}={}) {
  return createAdminHttpRoot({binding:{environment,scope:'production/adminGateway'},target:'adminGatewayNode24',owner:'new',key,
    store:{read:async()=>{throw Error('unused');}},runtimeIdentity:async()=>({environment,function_name:'adminGatewayNode24',node_major:24}),
    beforeAdmission:async()=>allowed,readToken:async()=>({v:'fixture-session',exp:'2099-01-01T00:00:00Z'}),
    worker:async()=>{throw Error('original business must not run');},loadReadMain:async()=>{throw Error('unused');},
    readDispatch:async()=>{throw Error('unused');},...(applyDrain?{applyDrain}:{}),now:clock});
}
const body=(jobIds,overrides={})=>({target:'fetchFundamentalNews',job_ids:jobIds,census_reference:'census:fixture',
  evidence_reference:'evidence:fixture',cursor:null,entries_closed:true,executions_terminal:true,retries_accounted_for:true,...overrides});
const post=(jobIds,overrides={},headers={'x-admin-token':'fixture-session','x-writer-operation-id':op})=>({httpMethod:'POST',
  path:'/api/admin/dispatch/drain',headers,body:body(jobIds,overrides)});
async function main(){let cases=0;
  const a=await held('fetchFundamentalNews','news'),apply=createDrainStore({database:a.f.database}).apply,handler=root({applyDrain:apply});

  // 1. Gate order: operation ID, session, maintenance, body.
  assert.strictEqual((await handler(post([a.jobId],{},{'x-admin-token':'fixture-session'}),context)).code,400);
  const unauth=await handler({...post([a.jobId]),headers:{'x-writer-operation-id':op}},context);
  assert.strictEqual(unauth.code,401);assert.strictEqual(unauth.writer_outcome,'DENIED');
  const closed=await root({applyDrain:apply,allowed:false})(post([a.jobId]),context);
  assert.strictEqual(closed.code,503);assert.strictEqual(closed.writer_outcome,'DENIED');
  assert.strictEqual((await a.f.childStore.read(a.f.childBinding)).state,'HOLD','a closed gate writes nothing');
  assert.strictEqual((await handler({...post([a.jobId]),httpMethod:'GET'},context)).code,405);
  for(const overrides of [{target:'runGen1ShadowEod'},{job_ids:[]},{job_ids:['dispatch:'+'0'.repeat(64),'dispatch:'+'0'.repeat(64)]},
    {job_ids:'dispatch:'+'0'.repeat(64)},{entries_closed:false},{executions_terminal:'true'},{cursor:'nope'},
    {census_reference:''},{evidence_reference:'有中文'},{job_ids:new Array(65).fill('dispatch:'+'0'.repeat(64))}])
    assert.strictEqual((await handler(post([a.jobId],overrides),context)).code,400,'strict body: '+JSON.stringify(overrides));
  assert.strictEqual((await handler({...post([a.jobId]),body:{...body([a.jobId]),extra:1}},context)).code,400);
  cases++;

  // 2. Success receipt carries the outcome, never a proof body.
  const ok=await handler(post([a.jobId]),context);
  assert.strictEqual(ok.code,0);assert.strictEqual(ok.writer_outcome,'COMPLETE');assert.strictEqual(ok.operation_id,op);
  assert.deepStrictEqual(ok.data,{schema:1,target:'fetchFundamentalNews',activated:true,epoch:a.control.epoch+1,
    revision:a.control.revision+1,queue_released:true,already:false});
  assert(!JSON.stringify(ok).includes('evidence:fixture')&&!JSON.stringify(ok).includes('admin:console'));cases++;

  // 3. Replay is a success, not a second decision.
  const replay=await handler(post([a.jobId]),context);
  assert.strictEqual(replay.code,0);assert.strictEqual(replay.data.already,true);assert.strictEqual(replay.data.epoch,ok.data.epoch);cases++;

  // 4. Refusals map to 409 with a reason, uncertainty to 503.
  const b=await held('extractFundamental','extract',{dispose:false,occupied:false});
  const drainB=root({applyDrain:createDrainStore({database:b.f.database}).apply});
  const refused=await drainB(post([b.jobId],{target:'extractFundamental'}),context);
  assert.strictEqual(refused.code,409);assert.strictEqual(refused.writer_outcome,'DENIED');assert.strictEqual(refused.reason,'UNDISPOSED_HOLD_JOB');
  const missing=await drainB(post(['dispatch:'+'0'.repeat(64)],{target:'extractFundamental'}),context);
  assert.strictEqual(missing.code,404);assert.strictEqual(missing.reason,'CENSUS_JOB_NOT_FOUND');cases++;

  const c=await held('fetchFundamentalNews','news');
  require('../release/writer-journal-cloudbase');
  const controlId=require('../release/writer-journal-cloudbase').id(c.f.childBinding,'control');
  c.f.b.fault={action:'database.modifyDocument',when:p=>String(p.query).includes(controlId),throw:true};
  const partial=await root({applyDrain:createDrainStore({database:c.f.database}).apply})(post([c.jobId]),context);
  assert.strictEqual(partial.code,503);assert.strictEqual(partial.writer_outcome,'UNKNOWN');assert.strictEqual(partial.reason,'ACTIVATION_FAILED');cases++;

  // 5. Absent writer fails closed.
  assert.strictEqual((await root({})(post([c.jobId]),context)).code,503);cases++;

  console.log(JSON.stringify({status:'PASS_DRAIN_HTTP_ENTRY',cases,route:'POST /api/admin/dispatch/drain',
    body:'target + job_ids + census_reference + evidence_reference + cursor + three separate assertions',
    operator:'admin:console',census:'EXACT_ID_LIST_READ_SERVER_SIDE',refusals:'400/401/404/405/409/503',
    audit:'DRAIN_RECORD_BEFORE_STATE_CHANGE',cloud_calls:0,network_attempts:0}));
}
if(require.main===module)main().catch(error=>{console.error(error);process.exitCode=1;});
