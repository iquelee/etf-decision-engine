'use strict';
// Offline drain adapter. Reads census and dispositions itself; audits, reopens the
// queue, then activates the control last.
const assert=require('assert');
const plan=require('../release/writer-dispatch-plan'),ledger=require('../release/writer-journal-cloudbase');
const journal=require('../release/writer-admission-journal'),queueModule=require('../release/writer-dispatch-queue');
const doc=require('../release/writer-disposition-record'),drainDoc=require('../release/writer-drain-record');
const {createDispositionStore}=require('../release/writer-disposition-store');
const {createDrainStore}=require('../release/writer-drain-store');
const {fixture}=require('./writer-dispatch-store.test');
const key=Buffer.alloc(32,71),instant='2026-11-11T10:05:00Z',clock=()=>Date.parse(instant);
const proof={reference:'proof:fixture',entries_closed:true,executions_terminal:true,retries_accounted_for:true};
const cycle='scheduled:'+'a'.repeat(64);
const heldQueue=revision=>({schema:1,environment:plan.environment,scope:'production/writer-dispatch',revision,state:'HOLD',active:cycle,after:null});
const decide=(jobId,rev)=>({source:'MANUAL_OPERATOR',job_id:jobId,decision:'CLOSED_VERIFIED',operator_reference:'op:fixture',
  evidence_reference:'log:2026-11-11/drain',decided_at:instant,control_revision:rev});
async function held(target,task,{dispose=true,occupied=true,queueRevision=5,seedQueue=true}={}){
  const f=await fixture(target,task);
  await f.store.prepare(f.spec);await f.finishParent();
  const claim=await f.store.claim(f.spec.id,key);
  if(occupied){
    const before=await f.childStore.read(f.childBinding);
    assert((await journal.apply(f.childStore,f.childBinding,{...claim.job.wire,type:'admit',revision:before.revision})).ok);
  }
  assert.strictEqual((await f.store.settle(claim.job,null,key)).job.state,'HOLD');
  if(seedQueue) f.b.seed(queueModule.controlIdFor(target),queueModule.encode(heldQueue(queueRevision)));
  if(dispose){
    const control=await f.childStore.read(f.childBinding);
    assert.strictEqual((await createDispositionStore({database:f.database}).apply({jobId:f.spec.id,decision:decide(f.spec.id,control.revision),now:clock})).ok,true);
  }
  return {f,jobId:f.spec.id,job:await f.store.read(f.spec.id),binding:{environment:plan.environment,scope:'production/'+target},
    control:await f.childStore.read(f.childBinding)};
}
const request=(target,job_ids,overrides={})=>({target,job_ids,census_reference:'census:fixture',
  evidence_reference:'evidence:fixture',cursor:null,proof,owner:'new',operator_reference:'admin:console',now:clock,...overrides});
async function main(){let cases=0;
  // 1. Happy path: audit entry, queue reopened, control activated, job untouched.
  const a=await held('fetchFundamentalNews','news'),store=createDrainStore({database:a.f.database});
  a.f.b.seed(queueModule.controlId,queueModule.encode(heldQueue(7)));
  a.f.b.seed(queueModule.controlIdFor('extractFundamental'),queueModule.encode(heldQueue(9)));
  const untouched=a.f.b.rows().filter(r=>[queueModule.controlId,queueModule.controlIdFor('extractFundamental')].includes(r._id));
  const drained=await store.apply(request('fetchFundamentalNews',[a.jobId]));
  assert.deepStrictEqual(a.f.b.rows().filter(r=>untouched.some(x=>x._id===r._id)),untouched,'shared and other target queues must remain unchanged');
  assert.strictEqual(drained.ok,true);assert.strictEqual(drained.activated,true);assert.strictEqual(drained.queue_released,true);
  assert.strictEqual(drained.epoch,a.control.epoch+1);
  const control=await a.f.childStore.read(a.f.childBinding);
  assert.strictEqual(control.state,'ACTIVE');assert.strictEqual(control.active,null);assert.strictEqual(control.epoch,a.control.epoch+1);
  const queueControl=queueModule.decode(a.f.b.rows().find(r=>r._id===queueModule.controlIdFor('fetchFundamentalNews')),queueModule.controlIdFor('fetchFundamentalNews'));
  assert.strictEqual(queueControl.state,'OPEN');assert.strictEqual(queueControl.active,null);
  const audit=drainDoc.decode(a.f.b.rows().find(r=>r._id===drainDoc.id('fetchFundamentalNews',control.epoch)),'fetchFundamentalNews',control.epoch,a.binding);
  assert.strictEqual(audit.previous_epoch,control.epoch-1);assert.strictEqual(audit.census_size,1);
  assert.strictEqual(audit.operator_reference,'admin:console');assert.strictEqual(audit.census_reference,'census:fixture');
  assert.strictEqual((await a.f.store.read(a.jobId)).state,'HOLD','the dispatch job stays terminal');cases++;

  // 2. Replaying the same drain is a success, not a second decision.
  const drains=()=>a.f.b.rows().filter(r=>r.kind==='drain').length;
  const before=drains();
  const replay=await store.apply(request('fetchFundamentalNews',[a.jobId]));
  assert.strictEqual(replay.ok,true);assert.strictEqual(replay.already,true);assert.strictEqual(replay.epoch,control.epoch);
  assert.strictEqual(drains(),before,'no second audit entry');cases++;
  assert.strictEqual((await journal.apply(a.f.childStore,a.f.childBinding,{...a.job.wire,type:'admit',revision:control.revision})).reason,'ALREADY_COMPLETE');

  // 3. The adapter proves disposition coverage instead of trusting the caller.
  const b=await held('extractFundamental','extract',{dispose:false,occupied:false});
  assert.strictEqual(b.control.active,null);
  assert.strictEqual((await createDrainStore({database:b.f.database}).apply(request('extractFundamental',[b.jobId]))).reason,'UNDISPOSED_HOLD_JOB');cases++;

  // 4. Every other precondition refuses without side effects.
  const c=await held('fetchFundamentalNews','news');
  const drainC=createDrainStore({database:c.f.database});
  assert.strictEqual((await drainC.apply(request('fetchFundamentalNews',['dispatch:'+'0'.repeat(64)]))).reason,'CENSUS_JOB_NOT_FOUND');
  assert.strictEqual((await drainC.apply(request('extractFundamental',[c.jobId]))).reason,'CENSUS_FOREIGN_TARGET');
  assert.strictEqual((await drainC.apply(request('fetchFundamentalNews',[c.jobId],{proof:{...proof,retries_accounted_for:false}}))).reason,'DRAIN_PROOF_REQUIRED');
  assert.strictEqual((await drainC.apply(request('fetchFundamentalNews',[c.jobId],{cursor:undefined}))).reason,'RESUME_CURSOR_REQUIRED');
  const occupied=await held('fetchFundamentalNews','news',{dispose:false,occupied:true});
  assert.strictEqual((await createDrainStore({database:occupied.f.database}).apply(request('fetchFundamentalNews',[occupied.jobId]))).reason,'SLOT_STILL_OCCUPIED');
  const busy=await held('fetchFundamentalNews','news');
  busy.f.b.seed(queueModule.controlIdFor('fetchFundamentalNews'),queueModule.encode({...heldQueue(5),state:'BUSY'}));
  assert.strictEqual((await createDrainStore({database:busy.f.database}).apply(request('fetchFundamentalNews',[busy.jobId]))).reason,'QUEUE_BUSY');
  assert.strictEqual((await c.f.childStore.read(c.f.childBinding)).state,'HOLD','refusals leave the control held');
  assert.strictEqual(c.f.b.rows().filter(r=>r.kind==='drain').length,0,'refusals write no audit entry');cases++;

  // 5. Queue first, activation last: an activation failure is retryable.
  const d=await held('fetchFundamentalNews','news'),controlId=ledger.id(d.f.childBinding,'control');
  d.f.b.fault={action:'database.modifyDocument',when:p=>String(p.query).includes(controlId),throw:true};
  const partial=await createDrainStore({database:d.f.database}).apply(request('fetchFundamentalNews',[d.jobId]));
  assert.strictEqual(partial.ok,false);assert.strictEqual(partial.reason,'ACTIVATION_FAILED');
  assert.strictEqual(partial.activated,false);assert.strictEqual(partial.queue_released,true);
  assert.strictEqual((await d.f.childStore.read(d.f.childBinding)).state,'HOLD');
  assert.strictEqual(d.f.b.rows().filter(r=>r.kind==='drain').length,1,'the audit entry survives the failed activation');
  const recovered=await createDrainStore({database:d.f.database}).apply(request('fetchFundamentalNews',[d.jobId]));
  assert.strictEqual(recovered.ok,true);assert.strictEqual(recovered.activated,true);assert.strictEqual(recovered.queue_released,false);
  assert.strictEqual(d.f.b.rows().filter(r=>r.kind==='drain').length,1,'the retry does not duplicate the audit entry');cases++;

  // 6. A corrupt audit entry is never silently overwritten.
  const e=await held('fetchFundamentalNews','news');
  const targetEpoch=e.control.epoch+1;
  e.f.b.seed(drainDoc.id('fetchFundamentalNews',targetEpoch),{kind:'drain',payload_json:'{"private":1}'});
  const corrupt=await createDrainStore({database:e.f.database}).apply(request('fetchFundamentalNews',[e.jobId]));
  assert.strictEqual(corrupt.ok,false);assert.strictEqual(corrupt.reason,'DRAIN_RECORD_CORRUPT');cases++;

  const missing=await held('fetchFundamentalNews','news',{seedQueue:false});
  const absent=await createDrainStore({database:missing.f.database}).apply(request('fetchFundamentalNews',[missing.jobId]));
  assert.strictEqual(absent.ok,false);assert.strictEqual(absent.reason,'QUEUE_CONTROL_MISSING');
  assert.strictEqual((await missing.f.childStore.read(missing.f.childBinding)).state,'HOLD');cases++;

  console.log(JSON.stringify({status:'PASS_DRAIN_STORE_ADAPTER',cases,order:'AUDIT_THEN_QUEUE_THEN_ACTIVATION',
    census:'READ_BY_EXACT_ID',coverage:'LISTED_HOLD_ONLY_COMPLETENESS_EXTERNAL',replay:'CONVERGES_WITHOUT_SECOND_AUDIT',
    retryable_failure:'ACTIVATION_ONLY',job_rewritten:false,cloud_calls:0,network_attempts:0}));
}
if(require.main===module)main().catch(error=>{console.error(error);process.exitCode=1;});
module.exports={held,request,decide,heldQueue};
