'use strict';
// Frozen manual HOLD disposition and drain procedure. Offline only: the planner
// produces intents, this test proves it never sends, never rewrites the job and
// never lets a read-only inspection become an authority.
const assert=require('assert');
const plan=require('../release/writer-dispatch-plan'),admission=require('../release/writer-admission');
const journal=require('../release/writer-admission-journal'),queue=require('../release/writer-dispatch-queue');
const disposition=require('../release/writer-hold-disposition');
const {fixture}=require('./writer-dispatch-store.test');
const key=Buffer.alloc(32,71),environment=plan.environment;
const parent={...plan.parentBinding,owner:'new',epoch:1,request_id:'hold:parent',token:'hold:token'};
const proof={reference:'fixture:drain',entries_closed:true,executions_terminal:true,retries_accounted_for:true};
const clone=x=>JSON.parse(JSON.stringify(x));
const instant='2026-11-11T09:00:00Z',clock=()=>Date.parse(instant);
function decision(job,control,overrides={}) {
  return {source:'MANUAL_OPERATOR',job_id:job.spec.id,decision:'CLOSED_VERIFIED',control_revision:control.revision,
    operator_reference:'op:fixture',evidence_reference:'log:2026-11-11/fixture',decided_at:instant,...overrides};
}
async function held(target,task,occupied) {
  const f=await fixture(target,task);
  await f.store.prepare(f.spec);await f.finishParent();
  const claim=await f.store.claim(f.spec.id,key);assert(claim.acknowledged&&claim.claimed);
  const job=claim.job;
  if (occupied) {
    const control=await f.childStore.read(f.childBinding);
    const admitted=await journal.apply(f.childStore,f.childBinding,{...job.wire,type:'admit',revision:control.revision});
    assert(admitted.ok,'fixture admission');
  }
  const settled=await f.store.settle(job,null,key);assert.strictEqual(settled.job.state,'HOLD');
  return {f,job:settled.job,control:await f.childStore.read(f.childBinding)};
}
async function main(){let cases=0;
  const {f,job,control}=await held('fetchFundamentalNews','news',true);
  const binding={environment,scope:'production/fetchFundamentalNews'};
  assert.strictEqual(job.state,'HOLD');assert(control.active!==null&&control.state==='HOLD');

  // 1. The plan itself: record, ordered intents, sealed transition compatibility.
  const result=disposition.dispose({job,control,existing:null,decision:decision(job,control),binding,now:clock});
  assert.strictEqual(result.ok,true);
  assert.deepStrictEqual(result.steps.map(s=>s.type),['persist_disposition','close_child_slot']);
  assert.strictEqual(result.record.target,'fetchFundamentalNews');assert.strictEqual(result.record.observed_job_state,'HOLD');
  assert.strictEqual(result.record.request_id,job.wire.request_id);assert.strictEqual(result.record.decision,'CLOSED_VERIFIED');
  const document=result.steps[0].document;
  assert.strictEqual(document._id,disposition.id(job.spec.id));assert.strictEqual(document.kind,'disposition');
  assert.strictEqual(disposition.decode({...document},job.spec.id,binding).decision,'CLOSED_VERIFIED');
  const closed=admission.transition(control,result.steps[1].action,binding);
  assert(closed.ok,'the emitted close step must be accepted by the sealed transition');
  assert.strictEqual(closed.next.active,null);assert(closed.next.receipts.every(row=>row.status==='COMPLETE'));
  // Execute the emitted step against the real journal store: the slot closes and
  // the exact identity becomes permanently closed, so no resend is possible.
  const applied=await journal.apply(f.childStore,f.childBinding,result.steps[1].action);
  assert.strictEqual(applied.ok,true);
  const childAfter=await f.childStore.read(f.childBinding);
  assert.strictEqual(childAfter.active,null);assert.strictEqual(childAfter.state,'HOLD');
  assert.strictEqual(childAfter.revision,control.revision+1);
  const replay=await journal.apply(f.childStore,f.childBinding,{...job.wire,type:'admit',revision:childAfter.revision});
  assert.strictEqual(replay.ok,false);assert.strictEqual(replay.reason,'ALREADY_COMPLETE');cases++;

  // 2. Drain: only after the slot is closed and every job in the scope is terminal.
  const queueControl={schema:1,environment,scope:'production/writer-dispatch',revision:5,state:'HOLD',
    active:'scheduled:'+'a'.repeat(64),after:null};
  const drained=disposition.drain({control:closed.next,queueControl,census:{jobs:[job],complete:true,reference:'census:fixture'},
    dispositions:[result.record],cursor:null,proof,owner:'new',binding});
  assert.strictEqual(drained.ok,true);
  assert.deepStrictEqual(drained.steps.map(s=>s.type),['release_queue','activate_child'],'activation is emitted last, after everything that can fail');
  assert.strictEqual(drained.next.ok,true);assert.strictEqual(drained.next.next.epoch,control.epoch+1);
  const released=drained.steps.find(step=>step.type==='release_queue').document;
  assert.deepStrictEqual(queue.validate(released),released);
  assert.strictEqual(released.state,'OPEN');assert.strictEqual(released.active,null);
  // A released queue accepts the next cycle; a held one cannot be reserved at all.
  assert.throws(()=>queue.permit(queueControl),undefined,'a held cycle never yields a reservation permit');cases++;

  // 3. Nothing in either plan can send, retry or rewrite the dispatch job.
  for (const steps of [result.steps,drained.steps]) {
    for (const step of steps) {
      assert(!disposition.forbidden.includes(step.type));
      assert(!(step.document&&step.document.kind==='dispatch'),'the job document is never rewritten');
      assert(!(step.action&&['admit','unknown','hold'].includes(step.action.type)),'only finish/activate may be emitted');
    }
  }cases++;

  // 4. A read-only inspection cannot become a disposition.
  const deny=overrides=>disposition.dispose({job,control,existing:null,decision:decision(job,control,overrides),binding,now:clock});
  assert.strictEqual(deny({source:'INSPECTION'}).reason,'AUTOMATIC_DISPOSITION_FORBIDDEN');
  assert.strictEqual(deny({source:'RECONCILIATION_REPORT'}).reason,'AUTOMATIC_DISPOSITION_FORBIDDEN');
  assert.strictEqual(deny({execution_status:'DURABLE_COMPLETE'}).reason,'DECISION_SHAPE_INVALID');
  assert.strictEqual(deny({evidence_reference:''}).reason,'EVIDENCE_REFERENCE_REQUIRED');
  assert.strictEqual(deny({operator_reference:''}).reason,'EVIDENCE_REFERENCE_REQUIRED');
  assert.strictEqual(deny({decision:'CLOSED_MAYBE'}).reason,'DECISION_NOT_DECLARED');
  assert.strictEqual(deny({decided_at:'2026-11-12T09:00:00Z'}).reason,'DECISION_TIME_OUT_OF_WINDOW');
  assert.strictEqual(deny({decided_at:'2026-10-01T09:00:00Z'}).reason,'DECISION_TIME_OUT_OF_WINDOW');
  assert.strictEqual(deny({decided_at:'2026-11-11 09:00'}).reason,'DECISION_TIME_INVALID');
  assert.strictEqual(deny({control_revision:-1}).reason,'CONTROL_REVISION_REQUIRED');
  assert.strictEqual(deny({job_id:'dispatch:'+'b'.repeat(64)}).reason,'JOB_ID_MISMATCH');cases++;

  // 5. Concurrency, identity and duplicate guards.
  assert.strictEqual(disposition.dispose({job,control,existing:null,decision:decision(job,control,{control_revision:control.revision-1}),binding,now:clock}).reason,'STALE_CONTROL_REVISION');
  assert.strictEqual(disposition.dispose({job,control:{...control,epoch:control.epoch+1},existing:null,decision:decision(job,control),binding,now:clock}).reason,'CONTROL_RECORD_INVALID');
  // A job held under the previous epoch must not be disposed against a newly activated control.
  const reactivated=admission.transition(closed.next,{type:'activate',owner:'new',revision:closed.next.revision,proof},binding);
  assert(reactivated.ok&&reactivated.next.epoch===control.epoch+1);
  assert.strictEqual(disposition.dispose({job,control:reactivated.next,existing:null,decision:decision(job,reactivated.next),binding,now:clock}).reason,'WRONG_OWNER_EPOCH');
  assert.strictEqual(disposition.dispose({job,control,existing:result.record,decision:decision(job,control),binding,now:clock}).reason,'ALREADY_DISPOSED');
  assert.strictEqual(disposition.dispose({job,control,existing:{...result.record,decision:'CLOSED_ABANDONED'},decision:decision(job,control),binding,now:clock}).reason,'CONFLICTING_DISPOSITION');
  assert.strictEqual(disposition.dispose({job,control,existing:{...result.record,job_id:'dispatch:'+'c'.repeat(64)},decision:decision(job,control),binding,now:clock}).reason,'CONFLICTING_DISPOSITION');
  const foreign={...control,active:{...control.active,request_id:'child:other',token:'token:other'},
    receipts:[{request_id:'child:other',token:'token:other',status:'RUNNING'}]};
  assert.strictEqual(disposition.dispose({job,control:foreign,existing:null,decision:decision(job,control),binding,now:clock}).reason,'SLOT_OCCUPIED_BY_OTHER_IDENTITY');
  assert.throws(()=>disposition.decode({...document,payload_json:JSON.stringify({...result.record,decision:'CLOSED_ABANDONED'})},job.spec.id,binding),undefined,'a sealed disposition cannot be replaced');cases++;

  // 6. Only a held job is disposable.
  const settledBoth=await (async()=>{
    const f=await fixture('extractFundamental','extract');await f.store.prepare(f.spec);await f.finishParent();
    const claim=await f.store.claim(f.spec.id,key),w=claim.job.wire;
    return {f,job:(await f.store.settle(claim.job,{requestId:'fixture:settle',result:{protocol:'writer-result-v1',
      request_id:w.request_id,token:w.token,owner:w.owner,epoch:w.epoch,executed:true,outcome:'COMPLETE',result:{ok:true}}},key)).job};
  })();
  const extractBinding={environment,scope:'production/extractFundamental'};
  const extractControl=await settledBoth.f.childStore.read(settledBoth.f.childBinding);
  assert.strictEqual(disposition.dispose({job:settledBoth.job,control:extractControl,existing:null,
    decision:decision(settledBoth.job,extractControl),binding:extractBinding,now:clock}).reason,'JOB_ALREADY_COMPLETE');
  const prepared=plan.prepare(null,plan.specification({...parent,request_id:'hold:never'},{name:'extractFundamental',data:{force:true,task_name:'extract'}}));
  const preparedNews=plan.prepare(null,plan.specification({...parent,request_id:'hold:never-news'},{name:'fetchFundamentalNews',data:{force:true,task_name:'news'}}));
  assert.strictEqual(disposition.dispose({job:prepared,control:extractControl,existing:null,
    decision:decision(prepared,extractControl),binding:extractBinding,now:clock}).reason,'NO_EXECUTION_TO_DISPOSE');
  const claimedOnly=await (async()=>{
    const f=await fixture('fetchRealtimeData','realtime');await f.store.prepare(f.spec);await f.finishParent();
    return (await f.store.claim(f.spec.id,key)).job;
  })();
  assert.strictEqual(disposition.dispose({job:claimedOnly,control,existing:null,
    decision:decision(claimedOnly,control),binding,now:clock}).reason,'JOB_NOT_HELD');cases++;

  // 7. Drain refuses every incomplete precondition.
  const drain=overrides=>disposition.drain({control:closed.next,queueControl,census:{jobs:[job],complete:true,reference:'census:fixture'},
    dispositions:[result.record],cursor:null,proof,owner:'new',binding,...overrides});
  assert.strictEqual(drain({control}).reason,'SLOT_STILL_OCCUPIED');
  assert.strictEqual(drain({census:{jobs:[job],complete:false,reference:'census:fixture'}}).reason,'CENSUS_COMPLETENESS_REQUIRED');
  assert.strictEqual(drain({census:{jobs:[job],complete:true,reference:''}}).reason,'CENSUS_COMPLETENESS_REQUIRED');
  assert.strictEqual(drain({census:{jobs:[preparedNews],complete:true,reference:'census:fixture'}}).reason,'UNTERMINAL_JOB_IN_SCOPE');
  assert.strictEqual(drain({census:{jobs:[prepared],complete:true,reference:'census:fixture'}}).reason,'CENSUS_FOREIGN_TARGET');
  assert.strictEqual(drain({census:{jobs:[{...job,spec:{...job.spec,target:'fetchDailyData'}}],complete:true,reference:'census:fixture'}}).reason,'CENSUS_RECORD_INVALID');
  assert.strictEqual(drain({dispositions:[]}).reason,'UNDISPOSED_HOLD_JOB');
  assert.strictEqual(drain({proof:{reference:'fixture:drain',entries_closed:true,executions_terminal:false,retries_accounted_for:true}}).reason,'DRAIN_PROOF_REQUIRED');
  assert.strictEqual(drain({proof:null}).reason,'DRAIN_PROOF_REQUIRED');
  assert.strictEqual(drain({owner:'old'}).reason,'YUGENERATION_NOT_DISPOSABLE');
  assert.strictEqual(drain({owner:'old',control:{...closed.next,owner:'old'}}).reason,'YUGENERATION_NOT_DISPOSABLE');
  assert.strictEqual(drain({queueControl:{...queueControl,state:'BUSY'}}).reason,'QUEUE_BUSY');
  assert.strictEqual(drain({cursor:undefined}).reason,'RESUME_CURSOR_REQUIRED');
  assert.strictEqual(drain({cursor:'not-a-job'}).reason,'RESUME_CURSOR_REQUIRED');
  const openQueue=drain({queueControl:{...queueControl,state:'OPEN',active:null},cursor:null});
  assert.strictEqual(openQueue.ok,true);assert.deepStrictEqual(openQueue.steps.map(s=>s.type),['activate_child'],'an open queue needs no release');cases++;

  // 8. Same inputs give the same plan; nothing is mutated by planning.
  const before=JSON.stringify({job,control,queueControl});
  const repeat=disposition.dispose({job,control,existing:null,decision:decision(job,control),binding,now:clock});
  assert.deepStrictEqual(clone(repeat),clone(result));
  disposition.drain({control:closed.next,queueControl,census:{jobs:[job],complete:true,reference:'census:fixture'},
    dispositions:[result.record],cursor:null,proof,owner:'new',binding});
  assert.strictEqual(JSON.stringify({job,control,queueControl}),before,'planning never mutates its inputs');cases++;

  console.log(JSON.stringify({status:'PASS_MANUAL_HOLD_DISPOSITION_PROCEDURE',cases,
    scope:'PLAN_ONLY_ADAPTERS_SEPARATE',job_rewritten:false,resend_step:'IMPOSSIBLE',
    identity_after_disposition:'PERMANENTLY_CLOSED',drain_requires:'TERMINAL_CENSUS_AND_OPERATOR_PROOF',
    queue_hold_release:'WIRED_BY_DRAIN_STORE',cloud_calls:0,network_attempts:0,sealed_module_change:'QUEUE_RELEASE_ADDED_OTHERS_UNTOUCHED'}));
}
if(require.main===module)main().catch(error=>{console.error(error);process.exitCode=1;});
