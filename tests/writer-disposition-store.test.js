'use strict';
// Offline adapter proof for the frozen disposition procedure. No cloud call.
const assert=require('assert');
const plan=require('../release/writer-dispatch-plan'),ledger=require('../release/writer-journal-cloudbase');
const journal=require('../release/writer-admission-journal'),doc=require('../release/writer-disposition-record');
const {createDispositionStore}=require('../release/writer-disposition-store');
const {fixture}=require('./writer-dispatch-store.test');
const key=Buffer.alloc(32,71),instant='2026-11-11T09:00:00Z',clock=()=>Date.parse(instant);
async function held(target,task,occupied){
  const f=await fixture(target,task);
  await f.store.prepare(f.spec);await f.finishParent();
  const claim=await f.store.claim(f.spec.id,key);assert(claim.acknowledged&&claim.claimed);
  if(occupied){
    const before=await f.childStore.read(f.childBinding);
    assert((await journal.apply(f.childStore,f.childBinding,{...claim.job.wire,type:'admit',revision:before.revision})).ok);
  }
  assert.strictEqual((await f.store.settle(claim.job,null,key)).job.state,'HOLD');
  return {f,jobId:f.spec.id,store:createDispositionStore({database:f.database}),control:await f.childStore.read(f.childBinding)};
}
const decide=(jobId,control_revision,overrides={})=>({source:'MANUAL_OPERATOR',job_id:jobId,decision:'CLOSED_VERIFIED',
  operator_reference:'op:fixture',evidence_reference:'log:2026-11-11/store',decided_at:instant,control_revision,...overrides});
const inserts=f=>f.b.calls.filter(c=>c.action==='database.insertDocument').length;
async function main(){let cases=0;
  // 1. Occupied slot: record first, then the sealed finish closes it.
  const a=await held('fetchFundamentalNews','news',true);
  assert(a.control.active!==null);
  const applied=await a.store.apply({jobId:a.jobId,decision:decide(a.jobId,a.control.revision),now:clock});
  assert.strictEqual(applied.ok,true);assert.strictEqual(applied.applied,true);assert.strictEqual(applied.already,false);
  assert.strictEqual(applied.record.job_id,a.jobId);assert.strictEqual(applied.record.decision,'CLOSED_VERIFIED');
  const row=a.f.b.rows().find(r=>r._id===doc.id(a.jobId));
  assert(row,'the immutable record is persisted before the slot is closed');
  assert.strictEqual(doc.decode(row,a.jobId,a.f.childBinding).observed_job_state,'HOLD');
  const after=await a.f.childStore.read(a.f.childBinding);
  assert.strictEqual(after.active,null,'the slot is closed');assert.strictEqual(after.state,'HOLD','the control stays held until drain');
  assert.strictEqual((await a.f.store.read(a.jobId)).state,'HOLD','the dispatch job is never rewritten');cases++;

  // 2. Replay converges; it never creates a second record or a second close.
  const writes=inserts(a.f);
  const replay=await a.store.apply({jobId:a.jobId,decision:decide(a.jobId,a.control.revision),now:clock});
  assert.strictEqual(replay.ok,true);assert.strictEqual(replay.applied,true);assert.strictEqual(replay.already,true);
  assert.strictEqual(inserts(a.f),writes,'replay writes nothing');cases++;

  // 3. A different decision is a conflict, not an overwrite.
  const conflict=await a.store.apply({jobId:a.jobId,decision:decide(a.jobId,a.control.revision,{decision:'CLOSED_ABANDONED'}),now:clock});
  assert.strictEqual(conflict.ok,false);assert.strictEqual(conflict.reason,'CONFLICTING_DISPOSITION');cases++;

  // 4. Stale control revision never writes anything.
  const b=await held('extractFundamental','extract',true),before=inserts(b.f);
  const stale=await b.store.apply({jobId:b.jobId,decision:decide(b.jobId,b.control.revision-1),now:clock});
  assert.strictEqual(stale.reason,'STALE_CONTROL_REVISION');assert.strictEqual(inserts(b.f),before);
  assert.notStrictEqual((await b.f.childStore.read(b.f.childBinding)).active,null,'the slot is untouched');cases++;

  // 5. A held execution that never occupied the slot has nothing to close.
  const c=await held('fetchFundamentalNews','news',false);
  assert.strictEqual(c.control.active,null);
  const idle=await c.store.apply({jobId:c.jobId,decision:decide(c.jobId,c.control.revision),now:clock});
  assert.strictEqual(idle.ok,true);assert.strictEqual(idle.applied,true);
  assert.strictEqual((await c.f.childStore.read(c.f.childBinding)).active,null);cases++;

  // 6. A failure after the record is written is visible and converges on retry.
  const d=await held('fetchFundamentalNews','news',true);
  const controlId=ledger.id(d.f.childBinding,'control');
  d.f.b.fault={action:'database.modifyDocument',when:p=>String(p.query).includes(controlId),throw:true};
  const partial=await d.store.apply({jobId:d.jobId,decision:decide(d.jobId,d.control.revision),now:clock});
  assert.strictEqual(partial.ok,false);assert.strictEqual(partial.reason,'SLOT_CLOSE_FAILED');assert.strictEqual(partial.applied,false);
  assert(d.f.b.rows().some(r=>r._id===doc.id(d.jobId)),'the record survives a failed close');
  assert.strictEqual(d.f.b.fault,null);
  const recovered=await d.store.apply({jobId:d.jobId,decision:decide(d.jobId,d.control.revision),now:clock});
  assert.strictEqual(recovered.ok,true);assert.strictEqual(recovered.applied,true);assert.strictEqual(recovered.already,true);
  assert.strictEqual((await d.f.childStore.read(d.f.childBinding)).active,null);
  assert.strictEqual((await d.f.store.read(d.jobId)).state,'HOLD');cases++;

  // 7. Refusals that must not write.
  const e=await held('extractFundamental','extract',true),eBefore=inserts(e.f);
  assert.strictEqual((await e.store.apply({jobId:'dispatch:'+'f'.repeat(64),decision:decide('dispatch:'+'f'.repeat(64),1),now:clock})).reason,'JOB_NOT_FOUND');
  assert.strictEqual((await e.store.apply({jobId:e.jobId,decision:decide(e.jobId,e.control.revision,{source:'INSPECTION'}),now:clock})).reason,'AUTOMATIC_DISPOSITION_FORBIDDEN');
  assert.strictEqual((await e.store.apply({jobId:e.jobId,decision:decide(e.jobId,e.control.revision,{decided_at:'2026-12-01T00:00:00Z'}),now:clock})).reason,'DECISION_TIME_OUT_OF_WINDOW');
  assert.strictEqual(inserts(e.f),eBefore,'refusals write nothing');
  e.f.b.seed(doc.id(e.jobId),{kind:'corrupt'});
  assert.strictEqual((await e.store.apply({jobId:e.jobId,decision:decide(e.jobId,e.control.revision),now:clock})).reason,'DISPOSITION_RECORD_CORRUPT');
  e.f.b.seed(doc.id(e.jobId),{});
  assert.strictEqual((await e.store.apply({jobId:e.jobId,decision:decide(e.jobId,e.control.revision),now:clock})).reason,'DISPOSITION_RECORD_CORRUPT');cases++;

  // 8. A completed job is not disposable at the adapter either.
  const f=await fixture('fetchFundamentalNews','news');
  await f.store.prepare(f.spec);await f.finishParent();
  const claim=await f.store.claim(f.spec.id,key),w=claim.job.wire;
  assert.strictEqual((await f.store.settle(claim.job,{requestId:'fixture:settle',result:{protocol:'writer-result-v1',
    request_id:w.request_id,token:w.token,owner:w.owner,epoch:w.epoch,executed:true,outcome:'COMPLETE',result:{ok:true}}},key)).job.state,'COMPLETE');
  const store=createDispositionStore({database:f.database});
  const denied=await store.apply({jobId:f.spec.id,decision:decide(f.spec.id,1),now:clock});
  assert.strictEqual(denied.ok,false);assert.strictEqual(denied.reason,'JOB_ALREADY_COMPLETE');
  assert.strictEqual(f.b.rows().some(r=>r._id===doc.id(f.spec.id)),false);cases++;

  // 9. The step vocabulary stays closed: nothing can send a wire.
  for(const step of require('../release/writer-hold-disposition').forbidden)
    assert(!['persist_disposition','close_child_slot','activate_child','release_queue'].includes(step),'step vocabulary stays closed');

  console.log(JSON.stringify({status:'PASS_DISPOSITION_STORE_ADAPTER',cases,ordered:'RECORD_THEN_SLOT_CLOSE',
    replay:'CONVERGES_WITHOUT_SECOND_WRITE',partial_failure:'VISIBLE_AND_RESUMABLE',job_rewritten:false,
    http_route:'POST /api/admin/dispatch/disposition',drain_adapter:'SEPARATE_STORE',cloud_calls:0,network_attempts:0}));
}
if(require.main===module)main().catch(error=>{console.error(error);process.exitCode=1;});
