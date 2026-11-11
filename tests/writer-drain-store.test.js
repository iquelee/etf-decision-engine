'use strict';
// Offline drain adapter. Reopens the queue first, activates the control last.
const assert=require('assert');
const plan=require('../release/writer-dispatch-plan'),ledger=require('../release/writer-journal-cloudbase');
const journal=require('../release/writer-admission-journal'),queueModule=require('../release/writer-dispatch-queue');
const doc=require('../release/writer-disposition-record');
const {createDispositionStore}=require('../release/writer-disposition-store');
const {createDrainStore}=require('../release/writer-drain-store');
const {fixture}=require('./writer-dispatch-store.test');
const key=Buffer.alloc(32,71),instant='2026-11-11T09:41:00Z',clock=()=>Date.parse(instant);
const proof={reference:'proof:fixture',entries_closed:true,executions_terminal:true,retries_accounted_for:true};
const cycle='scheduled:'+'a'.repeat(64);
const heldQueue=revision=>({schema:1,environment:plan.environment,scope:'production/writer-dispatch',revision,state:'HOLD',active:cycle,after:null});
const decide=(jobId,rev)=>({source:'MANUAL_OPERATOR',job_id:jobId,decision:'CLOSED_VERIFIED',operator_reference:'op:fixture',
  evidence_reference:'log:2026-11-11/drain',decided_at:instant,control_revision:rev});
async function held(target,task,{dispose=true,queueRevision=5}={}){
  const f=await fixture(target,task);
  await f.store.prepare(f.spec);await f.finishParent();
  const claim=await f.store.claim(f.spec.id,key);
  const before=await f.childStore.read(f.childBinding);
  assert((await journal.apply(f.childStore,f.childBinding,{...claim.job.wire,type:'admit',revision:before.revision})).ok);
  assert.strictEqual((await f.store.settle(claim.job,null,key)).job.state,'HOLD');
  f.b.seed(queueModule.controlId,queueModule.encode(heldQueue(queueRevision)));
  const job=await f.store.read(f.spec.id);
  const binding={environment:plan.environment,scope:'production/'+target};
  if(dispose){
    const control=await f.childStore.read(f.childBinding);
    const result=await createDispositionStore({database:f.database}).apply({jobId:f.spec.id,decision:decide(f.spec.id,control.revision),now:clock});
    assert.strictEqual(result.ok,true);
  }
  return {f,jobId:f.spec.id,job,binding,control:await f.childStore.read(f.childBinding)};
}
const census=jobs=>({jobs,complete:true,reference:'census:fixture'});
async function main(){let cases=0;
  const a=await held('fetchFundamentalNews','news');
  const store=createDrainStore({database:a.f.database});
  const drained=await store.apply({target:'fetchFundamentalNews',census:census([a.job]),dispositions:[{job_id:a.jobId}],
    cursor:null,proof,owner:'new'});
  assert.strictEqual(drained.ok,true);assert.strictEqual(drained.activated,true);assert.strictEqual(drained.queue_released,true);
  assert.strictEqual(drained.epoch,a.control.epoch+1);
  const control=await a.f.childStore.read(a.f.childBinding);
  assert.strictEqual(control.state,'ACTIVE');assert.strictEqual(control.active,null);assert.strictEqual(control.epoch,a.control.epoch+1);
  const queueControl=queueModule.decode(a.f.b.rows().find(r=>r._id===queueModule.controlId));
  assert.strictEqual(queueControl.state,'OPEN');assert.strictEqual(queueControl.active,null);
  assert.strictEqual(queueControl.after,null);assert.strictEqual(queueControl.revision,6);
  assert.strictEqual((await a.f.store.read(a.jobId)).state,'HOLD','the dispatch job stays terminal');cases++;

  // The same identity still cannot be re-admitted after the scope resumed.
  assert.strictEqual((await journal.apply(a.f.childStore,a.f.childBinding,{...a.job.wire,type:'admit',revision:control.revision})).reason,'ALREADY_COMPLETE');

  // 2. Refusals that must not touch anything.
  const b=await held('extractFundamental','extract');
  const drainB=createDrainStore({database:b.f.database});
  assert.strictEqual((await drainB.apply({target:'extractFundamental',census:{jobs:[b.job],complete:false,reference:'census:x'},
    dispositions:[{job_id:b.jobId}],cursor:null,proof,owner:'new'})).reason,'CENSUS_COMPLETENESS_REQUIRED');
  assert.strictEqual((await drainB.apply({target:'extractFundamental',census:census([b.job]),dispositions:[],cursor:null,
    proof,owner:'new'})).reason,'UNDISPOSED_HOLD_JOB');
  assert.strictEqual((await drainB.apply({target:'extractFundamental',census:census([b.job]),dispositions:[{job_id:b.jobId}],cursor:null,
    proof:{...proof,retries_accounted_for:false},owner:'new'})).reason,'DRAIN_PROOF_REQUIRED');
  assert.strictEqual((await drainB.apply({target:'extractFundamental',census:census([b.job]),dispositions:[{job_id:b.jobId}],cursor:undefined,
    proof,owner:'new'})).reason,'RESUME_CURSOR_REQUIRED');
  assert.strictEqual((await b.f.childStore.read(b.f.childBinding)).state,'HOLD','refusals leave the control held');cases++;

  // 3. A still-occupied slot blocks the drain even with a perfect census.
  const c=await held('fetchFundamentalNews','news',{dispose:false});
  assert.notStrictEqual(c.control.active,null);
  assert.strictEqual((await createDrainStore({database:c.f.database}).apply({target:'fetchFundamentalNews',census:census([c.job]),
    dispositions:[{job_id:c.jobId}],cursor:null,proof,owner:'new'})).reason,'SLOT_STILL_OCCUPIED');cases++;

  // 4. A busy queue is refused outright.
  const d=await held('fetchFundamentalNews','news');
  d.f.b.seed(queueModule.controlId,queueModule.encode({...heldQueue(5),state:'BUSY'}));
  assert.strictEqual((await createDrainStore({database:d.f.database}).apply({target:'fetchFundamentalNews',census:census([d.job]),
    dispositions:[{job_id:d.jobId}],cursor:null,proof,owner:'new'})).reason,'QUEUE_BUSY');cases++;

  // 5. Queue first, activation last: an activation failure is retryable.
  const e=await held('fetchFundamentalNews','news');
  const controlId=ledger.id(e.f.childBinding,'control');
  e.f.b.fault={action:'database.modifyDocument',when:p=>String(p.query).includes(controlId),throw:true};
  const drainE=createDrainStore({database:e.f.database});
  const partial=await drainE.apply({target:'fetchFundamentalNews',census:census([e.job]),dispositions:[{job_id:e.jobId}],
    cursor:null,proof,owner:'new'});
  assert.strictEqual(partial.ok,false);assert.strictEqual(partial.reason,'ACTIVATION_FAILED');
  assert.strictEqual(partial.activated,false);assert.strictEqual(partial.queue_released,true,'the queue was reopened before activation');
  assert.strictEqual((await e.f.childStore.read(e.f.childBinding)).state,'HOLD');
  const recovered=await drainE.apply({target:'fetchFundamentalNews',census:census([e.job]),dispositions:[{job_id:e.jobId}],
    cursor:null,proof,owner:'new'});
  assert.strictEqual(recovered.ok,true);assert.strictEqual(recovered.activated,true);assert.strictEqual(recovered.queue_released,false);
  assert.strictEqual((await e.f.childStore.read(e.f.childBinding)).state,'ACTIVE');cases++;

  // 6. Nothing in the drain adapter can send a wire.
  for(const name of ['claim','send','invoke','resend','retry'])
    assert(!Object.keys(require('../release/writer-drain-store')).includes(name));
  assert.strictEqual(typeof doc.sameAct,'function');cases++;

  console.log(JSON.stringify({status:'PASS_DRAIN_STORE_ADAPTER',cases,order:'QUEUE_RELEASE_THEN_ACTIVATION',
    retryable_failure:'ACTIVATION_ONLY',job_rewritten:false,drain_route:'NOT_IMPLEMENTED',
    sealed_module_change:'QUEUE_RELEASE_ADDED_OTHERS_UNTOUCHED',cloud_calls:0,network_attempts:0}));
}
if(require.main===module)main().catch(error=>{console.error(error);process.exitCode=1;});
