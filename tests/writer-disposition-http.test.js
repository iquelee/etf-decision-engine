'use strict';
// Admin write entry for a manual HOLD disposition. Offline only.
const assert=require('assert');
const plan=require('../release/writer-dispatch-plan'),journal=require('../release/writer-admission-journal');
const doc=require('../release/writer-disposition-record');
const {createDispositionStore}=require('../release/writer-disposition-store');
const {createAdminHttpRoot}=require('../release/writer-admin-http');
const {setup:completionSetup}=require('./writer-completion.test');
const key=Buffer.alloc(32,71),environment=plan.environment;
const instant='2026-11-11T09:41:00Z',clock=()=>Date.parse(instant);
const op='11111111-1111-4111-8111-111111111111';
const context={function_name:'adminGatewayNode24'};
function root({applyDisposition,allowed=true,readToken}={}) {
  return createAdminHttpRoot({binding:{environment,scope:'production/adminGateway'},target:'adminGatewayNode24',owner:'new',key,
    store:{read:async()=>{throw Error('control must not be read here');}},
    runtimeIdentity:async()=>({environment,function_name:'adminGatewayNode24',node_major:24}),
    beforeAdmission:async()=>allowed,
    readToken:readToken||(async()=>({v:'fixture-session',exp:'2099-01-01T00:00:00Z'})),
    worker:async()=>{throw Error('original business must not run');},
    loadReadMain:async()=>{throw Error('read main must not load');},
    readDispatch:async()=>{throw Error('status reader must not run');},
    ...(applyDisposition?{applyDisposition}:{}),now:clock});
}
const post=(id,body={},headers={'x-admin-token':'fixture-session','x-writer-operation-id':op})=>({httpMethod:'POST',
  path:'/api/admin/dispatch/disposition',headers,body:{job_id:id,...body}});
async function held(f){
  const before=await f.childStore.read(f.childBinding);
  assert((await journal.apply(f.childStore,f.childBinding,{...f.claimed.wire,type:'admit',revision:before.revision})).ok);
  assert.strictEqual((await f.store.settle(f.claimed,null,key)).job.state,'HOLD');
  return f.claimed.spec.id;
}
async function main(){let cases=0;
  const f=await completionSetup('fetchFundamentalNews'),jobId=await held(f);
  const apply=createDispositionStore({database:f.database}).apply,handler=root({applyDisposition:apply});

  // 1. The write needs a session, a maintenance gate and a stable operation ID.
  assert.strictEqual((await handler(post(jobId,{decision:'CLOSED_VERIFIED',evidence_reference:'log:2026-11-11/a'},
    {'x-admin-token':'fixture-session'}),context)).code,400,'a write without a stable operation ID is refused');
  const before=f.b.calls.length;
  const unauthorized=await handler({...post(jobId,{decision:'CLOSED_VERIFIED',evidence_reference:'log:2026-11-11/a'}),
    headers:{'x-writer-operation-id':op}},context);
  assert.strictEqual(unauthorized.code,401);assert.strictEqual(unauthorized.writer_outcome,'DENIED');
  assert.strictEqual(f.b.calls.length,before,'an unauthenticated write reads nothing');cases++;
  const closed=await root({applyDisposition:apply,allowed:false})(post(jobId,{decision:'CLOSED_VERIFIED',evidence_reference:'log:2026-11-11/a'}),context);
  assert.strictEqual(closed.code,503);assert.strictEqual(closed.writer_outcome,'DENIED');
  assert.strictEqual(await f.store.read(jobId).then(j=>j.state),'HOLD','a closed maintenance gate writes nothing');cases++;
  assert.strictEqual((await handler({...post(jobId,{decision:'CLOSED_VERIFIED',evidence_reference:'log:2026-11-11/a'}),httpMethod:'GET'},context)).code,405);
  for(const body of [{decision:'CLOSED_MAYBE',evidence_reference:'log:a'},{decision:'CLOSED_VERIFIED'},
    {decision:'CLOSED_VERIFIED',evidence_reference:'log:a',operator_reference:'admin:me'},
    {decision:'CLOSED_VERIFIED',evidence_reference:'有中文'},{decision:'CLOSED_VERIFIED',evidence_reference:''}])
    assert.strictEqual((await handler(post(jobId,body),context)).code,400,'strict body: '+JSON.stringify(body));
  assert.strictEqual((await handler(post('dispatch:'+'0'.repeat(64),{decision:'CLOSED_VERIFIED',evidence_reference:'log:a'}),context)).code,404);cases++;

  // 2. The operator identity is the gateway's, never the caller's.
  const done=await handler(post(jobId,{decision:'CLOSED_VERIFIED',evidence_reference:'log:2026-11-11/a'}),context);
  assert.strictEqual(done.code,0);assert.strictEqual(done.message,'ok');assert.strictEqual(done.writer_outcome,'COMPLETE');
  assert.strictEqual(done.operation_id,op);assert.deepStrictEqual(done.data,{schema:1,job_id:jobId,decision:'CLOSED_VERIFIED',
    decided_at:'2026-11-11T09:41:00.000Z',applied:true,already:false});
  const text=JSON.stringify(done);assert(!text.includes('admin:console')&&!text.includes('log:2026-11-11/a'),'references stay server side');
  const stored=doc.decode(f.b.rows().find(r=>r._id===doc.id(jobId)),jobId,f.childBinding);
  assert.strictEqual(stored.operator_reference,'admin:console');assert.strictEqual(stored.evidence_reference,'log:2026-11-11/a');
  assert.strictEqual(stored.control_revision>0,true,'the server binds the act to the control state it changed');
  assert.strictEqual((await f.childStore.read(f.childBinding)).active,null);
  assert.strictEqual((await f.store.read(jobId)).state,'HOLD','the job is never rewritten');cases++;

  // 3. A retried request is the same act even though the instant is re-stamped.
  const writes=f.b.calls.filter(c=>c.action==='database.insertDocument').length;
  const replay=await handler(post(jobId,{decision:'CLOSED_VERIFIED',evidence_reference:'log:2026-11-11/a'}),context);
  assert.strictEqual(replay.code,0);assert.strictEqual(replay.data.already,true);assert.strictEqual(replay.data.applied,true);
  assert.strictEqual(f.b.calls.filter(c=>c.action==='database.insertDocument').length,writes,'replay writes nothing');cases++;

  // 4. A different conclusion is refused, not applied over the record.
  const conflict=await handler(post(jobId,{decision:'CLOSED_ABANDONED',evidence_reference:'log:2026-11-11/a'}),context);
  assert.strictEqual(conflict.code,409);assert.strictEqual(conflict.writer_outcome,'DENIED');
  assert.strictEqual(conflict.reason,'CONFLICTING_DISPOSITION');cases++;

  // 5. A failure after the record lands is reported as uncertain, not as success.
  const g=await completionSetup('extractFundamental'),otherId=await held(g);
  const controlId=require('../release/writer-journal-cloudbase').id(g.childBinding,'control');
  g.b.fault={action:'database.modifyDocument',when:p=>String(p.query).includes(controlId),throw:true};
  const partial=await root({applyDisposition:createDispositionStore({database:g.database}).apply})
    (post(otherId,{decision:'CLOSED_VERIFIED',evidence_reference:'log:2026-11-11/b'}),context);
  assert.strictEqual(partial.code,503);assert.strictEqual(partial.writer_outcome,'UNKNOWN');
  assert.strictEqual(partial.reason,'SLOT_CLOSE_FAILED');
  assert(g.b.rows().some(r=>r._id===doc.id(otherId)),'the record survives');
  const recovered=await root({applyDisposition:createDispositionStore({database:g.database}).apply})
    (post(otherId,{decision:'CLOSED_VERIFIED',evidence_reference:'log:2026-11-11/b'}),context);
  assert.strictEqual(recovered.code,0);assert.strictEqual(recovered.data.already,true);assert.strictEqual(recovered.data.applied,true);cases++;

  // 6. Absent writer fails closed and never reaches the business path.
  assert.strictEqual((await root({})(post(otherId,{decision:'CLOSED_VERIFIED',evidence_reference:'log:a'}),context)).code,503);cases++;

  console.log(JSON.stringify({status:'PASS_DISPOSITION_HTTP_ENTRY',cases,route:'POST /api/admin/dispatch/disposition',
    operator:'admin:console (single shared session; no subject field)',maintenance:'REQUIRED',operation_id:'REQUIRED_NOT_STORED',
    body:'job_id + decision + evidence_reference',refusals:'400/401/404/405/409/503',job_rewritten:false,
    drain_route:'POST /api/admin/dispatch/drain',cloud_calls:0,network_attempts:0}));
}
if(require.main===module)main().catch(error=>{console.error(error);process.exitCode=1;});
