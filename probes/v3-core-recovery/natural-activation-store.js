'use strict';
// Maintenance core only: injected database, no client/entry/credentials/business.
// A separately approved executor must verify referenced evidence externally.
const assert = require('assert'), {isDeepStrictEqual: same} = require('util');
const ledger = require('../../release/writer-journal-cloudbase'), admission = require('../../release/writer-admission');
const queue = require('../../release/writer-dispatch-queue'), rootTool = require('./natural-root-disposition');
const {digest: hash} = require('./quiescence-plan');
const environment = rootTool.environment, collection = rootTool.collection;
const targets = Object.freeze(['materializeIndicators', 'fetchDailyData']);
const root = Object.freeze({target:'fetchDailyData',trigger_name:'dailyFetch-2200',scheduled_for:'2026-11-17T14:00:00Z',
  request_id:'scheduled:6bec99c98c428472b09209da46605fb52cff4629357dbce9acd040b58d552ae7'});
const bind = target => ({environment, scope:'production/'+target});
const id = (target, nextEpoch) => {assert(targets.includes(target));assert(Number.isSafeInteger(nextEpoch)&&nextEpoch>0);
  return 'natural-activation:'+hash([environment,target,nextEpoch]);};
const text = x => typeof x === 'string' && /^[A-Za-z0-9_:./|#@+-]{1,200}$/.test(x);
const hex = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
function shape(x, fields) {assert(x&&typeof x==='object'&&!Array.isArray(x));assert.deepStrictEqual(Object.keys(x).sort(),fields.split(',').sort());}
const instant = x => {assert(typeof x==='string'&&new Date(x).toISOString()===x);return Date.parse(x);};
function decision(d, now) {
  shape(d,'source,target,expected_revision,expected_epoch,control_sha256,dependency_sha256,expected_rollout_revision,expected_queue_revision,application_sha256,evidence_sha256,operator_reference,decided_at,quiescence,census');
  assert(d.source==='MANUAL_OPERATOR'&&targets.includes(d.target));
  for(const n of ['expected_revision','expected_epoch','expected_rollout_revision'])assert(Number.isSafeInteger(d[n])&&d[n]>=0);
  assert(d.target==='fetchDailyData'?Number.isSafeInteger(d.expected_queue_revision)&&d.expected_queue_revision>=0:d.expected_queue_revision===null);
  assert([d.control_sha256,d.dependency_sha256,d.application_sha256,d.evidence_sha256].every(hex)&&text(d.operator_reference));
  shape(d.quiescence,'reference,observed_at,not_before,entries_closed,executions_terminal,retries_accounted_for');
  const q=d.quiescence;assert(text(q.reference));for(const k of ['entries_closed','executions_terminal','retries_accounted_for'])assert(q[k]===true);
  const at=instant(d.decided_at),seen=instant(q.observed_at),deadline=instant(q.not_before),clock=now();
  assert(Number.isSafeInteger(clock)&&seen<=at&&at<=clock&&clock-at<=300000&&at-seen<=300000&&seen>=deadline);
  shape(d.census,'reference,observed_at,target,job_count,unfinished_cycle_count');
  assert(text(d.census.reference)&&d.census.target===d.target&&d.census.job_count===0&&d.census.unfinished_cycle_count===0);
  const censusAt=instant(d.census.observed_at);assert(censusAt<=at&&at-censusAt<=300000);
  return d;
}
const deny = (reason, changed=false) => ({ok:false,reason,changed,activated:false,can_retry:false,reconciliation_required:true});
function decodeAudit(raw,target,epoch) {
  assert(raw&&typeof raw.payload_json==='string');const r=JSON.parse(raw.payload_json);
  shape(r,'schema,protocol,environment,target,decision,before_control,after_control,root_disposition_id,root_audit_sha256,rollout_revision_before,rollout_revision_after,queue_revision_before,queue_revision_after,business_status');
  assert(r.schema===1&&r.protocol==='core-natural-activation-v1'&&r.environment===environment&&r.target===target&&r.business_status==='NOT_ASSERTED');
  decision(r.decision,()=>instant(r.decision.decided_at));assert(r.decision.target===target);
  assert(hash(r.before_control)===r.decision.control_sha256&&r.before_control.epoch===r.decision.expected_epoch&&r.before_control.revision===r.decision.expected_revision);
  const expected=admission.transition(r.before_control,{type:'activate',owner:'new',revision:r.before_control.revision,proof:r.decision.quiescence},bind(target));
  assert(expected.ok&&same(expected.next,r.after_control)&&r.after_control.epoch===epoch);
  assert(r.rollout_revision_before===r.decision.expected_rollout_revision&&r.rollout_revision_after===r.rollout_revision_before+1&&hex(r.root_audit_sha256));
  assert(same(raw,{_id:id(target,epoch),schema:1,kind:'natural_activation',environment,target,
    payload_json:require('../../release/writer-admission-cloudbase').canonical(r)}));return r;
}
function createStore({database}) {
  assert(database&&typeof database.startTransaction==='function'&&database.config&&database.config.envName===environment);
  assert(database.config.retries===0&&database.config.keepalive===false);
  const okay = a => assert(a&&!a.code&&typeof a.requestId==='string'&&a.requestId.length);
  async function transaction(fn) {
    let tx,commit=false,abort=false;
    try {tx=await database.startTransaction();assert(tx&&text(tx.getTransactionId()));
      return await fn(tx,async()=>{commit=true;okay(await tx.commit());},async()=>{abort=true;okay(await tx.rollback());});
    }catch(_){if(commit)return deny('COMMIT_OUTCOME_UNKNOWN','UNKNOWN');if(abort)return deny('ROLLBACK_OUTCOME_UNKNOWN','UNKNOWN');
      if(tx){try{abort=true;okay(await tx.rollback());}catch(_){return deny('ROLLBACK_OUTCOME_UNKNOWN','UNKNOWN');}}
      return deny('SNAPSHOT_OR_TRANSITION_REJECTED');}
  }
  async function read(tx,docId){const r=await tx.collection(collection).doc(docId).get();okay(r);assert(r.data===null||(typeof r.data==='object'&&!Array.isArray(r.data)));return r.data;}
  async function control(tx,target){const b=bind(target),docId=ledger.id(b,'control');const value=ledger.decode(await read(tx,docId),docId,b,'control');assert(value);return {docId,value};}
  async function rollout(tx){const raw=await read(tx,'rollout:adminGateway');shape(raw,'_id,schema,environment,scope,state,revision');
    assert(raw._id==='rollout:adminGateway'&&raw.schema===1&&raw.environment===environment&&raw.scope==='production/writer-rollout');
    assert(['OPEN','CLOSED'].includes(raw.state)&&Number.isSafeInteger(raw.revision)&&raw.revision>=0&&raw.revision<Number.MAX_SAFE_INTEGER-1);return raw;}
  function idle(c,state){assert(c.state===state&&c.owner==='new'&&c.active===null&&c.receipts.length===0);}
  return {
    async inspect(target){if(!targets.includes(target))return deny('TARGET_INVALID');return transaction(async(tx,commit,abort)=>{
      const c=await control(tx,target),r=await rollout(tx);await abort();return {ok:true,target,state:c.value.state,
        epoch:c.value.epoch,revision:c.value.revision,control_sha256:hash(c.value),active_present:c.value.active!==null,
        rollout_state:r.state,rollout_revision:r.revision,can_activate:false,can_retry:false,business_status:'NOT_ASSERTED'};
    });},
    async activate(input,now=()=>Date.now()){
      try{decision(input,now);}catch(_){return deny('MANUAL_DECISION_INVALID');}
      const d=JSON.parse(JSON.stringify(input));
      return transaction(async(tx,commit,abort)=>{
        const current=await control(tx,d.target),c=current.value,r=await rollout(tx);idle(c,'HOLD');
        assert(c.revision===d.expected_revision&&c.epoch===d.expected_epoch&&hash(c)===d.control_sha256);
        assert(r.state==='CLOSED'&&r.revision===d.expected_rollout_revision);
        const dependency=await control(tx,d.target==='fetchDailyData'?'materializeIndicators':'runDecisionEngine');idle(dependency.value,'ACTIVE');
        assert(hash(dependency.value)===d.dependency_sha256);
        const rid=rootTool.id(root.request_id),rawRoot=await read(tx,rid),audit=rootTool.decode(rawRoot,root.request_id);assert(audit);
        if(d.target==='fetchDailyData'){
          const previous=decodeAudit(await read(tx,id('materializeIndicators',dependency.value.epoch)),'materializeIndicators',dependency.value.epoch);
          assert(same(previous.after_control,dependency.value)&&previous.decision.application_sha256===d.application_sha256&&
            previous.root_disposition_id===rid&&previous.root_audit_sha256===hash(rawRoot),'same approved downstream activation must precede daily activation');
        }
        const daily=d.target==='fetchDailyData'?current:await control(tx,'fetchDailyData');idle(daily.value,'HOLD');
        assert(daily.value.epoch===audit.before_control.epoch&&daily.value.revision===audit.before_control.revision+1);
        const old=audit.before_request,b=bind('fetchDailyData');
        for(const [kind,value]of [['request',root.request_id],['token',old.token]]){
          const docId=ledger.id(b,kind,value),receipt=ledger.decode(await read(tx,docId),docId,b,kind);
          assert(same(receipt,{...old,status:'COMPLETE'}),'closed natural root requires both terminal indexes');
        }
        let q=null,qid;
        if(d.target==='fetchDailyData'){qid=queue.controlIdFor('fetchDailyData');q=queue.decode(await read(tx,qid),qid);
          assert(q.state==='OPEN'&&q.active===null&&q.after===null&&q.revision===d.expected_queue_revision&&q.revision<Number.MAX_SAFE_INTEGER-2);}
        const aid=id(d.target,c.epoch+1);assert(await read(tx,aid)===null,'audit exists: inspect separately, never resubmit');
        const next=admission.transition(c,{type:'activate',owner:'new',revision:c.revision,proof:d.quiescence},bind(d.target));assert(next.ok);
        decision(d,now); // Reads may consume the evidence window.
        const record={schema:1,protocol:'core-natural-activation-v1',environment,target:d.target,decision:d,
          before_control:c,after_control:next.next,root_disposition_id:rid,root_audit_sha256:hash(rawRoot),
          rollout_revision_before:r.revision,rollout_revision_after:r.revision+1,queue_revision_before:q?q.revision:null,
          queue_revision_after:q?q.revision+1:null,business_status:'NOT_ASSERTED'};
        const col=tx.collection(collection),inserted=await col.doc(aid).create({schema:1,kind:'natural_activation',environment,target:d.target,
          payload_json:require('../../release/writer-admission-cloudbase').canonical(record)});okay(inserted);
        assert(inserted.inserted===1&&inserted.ok===1&&inserted.id===aid);
        const updates=[['rollout:adminGateway',(({_id,...v})=>({...v,revision:v.revision+1}))(r)]];
        if(q)updates.push([qid,queue.encode({...q,revision:q.revision+1})]);
        updates.push([current.docId,ledger.encodeControl(next.next,bind(d.target))]);
        for(const [docId,value]of updates){const ack=await col.doc(docId).update(value);okay(ack);assert(ack.updated===1);}
        await commit();return {ok:true,target:d.target,activated:true,epoch:next.next.epoch,revision:next.next.revision,
          rollout_state:'CLOSED',rollout_revision:r.revision+1,queue_fenced:Boolean(q),business_status:'NOT_ASSERTED',
          audit_id:aid,can_retry:false};
      });
    }
  };
}
module.exports={environment,collection,targets,root,bind,id,decision,decodeAudit,createStore};
