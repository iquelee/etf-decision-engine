'use strict';
// Explicit maintenance decisions only. No SDK creation, auth lookup or business.
const assert=require('assert'),{isDeepStrictEqual:same}=require('util');
const {canonical}=require('../../release/writer-admission-cloudbase'),{digest}=require('./quiescence-plan');
const ledger=require('../../release/writer-journal-cloudbase'),activation=require('./natural-activation-store'),rootTool=require('./natural-root-disposition');
const environment=activation.environment,collection=activation.collection,rolloutId='rollout:adminGateway';
const shape=(x,keys)=>{assert(x&&typeof x==='object'&&!Array.isArray(x));assert.deepStrictEqual(Object.keys(x).sort(),keys.split(',').sort());};
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const text=x=>typeof x==='string'&&/^[A-Za-z0-9_:./|#@+-]{1,200}$/.test(x);
const instant=x=>{assert(typeof x==='string'&&new Date(x).toISOString()===x);return Date.parse(x);};
function decision(d,now){
  shape(d,'source,action,expected_revision,application_sha256,evidence_sha256,operator_reference,decided_at,acceptance');
  assert(d.source==='MANUAL_OPERATOR'&&['CLOSE','OPEN'].includes(d.action));
  assert(Number.isSafeInteger(d.expected_revision)&&d.expected_revision>=0&&d.expected_revision<Number.MAX_SAFE_INTEGER-1);
  assert(hex(d.application_sha256)&&hex(d.evidence_sha256)&&text(d.operator_reference));
  const clock=now(),at=instant(d.decided_at);assert(Number.isSafeInteger(clock)&&at<=clock&&clock-at<=300000);
  if(d.action==='CLOSE')assert(d.acceptance===null);
  else{const a=d.acceptance;shape(a,'reference,observed_at,closed_from_revision,codes_verified,timers_restored,job_count,unfinished_cycle_count,controls');
    assert(text(a.reference)&&instant(a.observed_at)<=at&&at-instant(a.observed_at)<=300000);
    assert(Number.isSafeInteger(a.closed_from_revision)&&a.closed_from_revision>=0);
    assert(a.codes_verified===true&&a.timers_restored===true&&a.job_count===0&&a.unfinished_cycle_count===0);
    assert(Array.isArray(a.controls)&&a.controls.length===2&&new Set(a.controls.map(x=>x.target)).size===2);
    for(const c of a.controls){shape(c,'target,sha256');assert(activation.targets.includes(c.target)&&hex(c.sha256));}
  }return d;
}
function id(applicationSha,action,revision){assert(hex(applicationSha)&&['CLOSE','OPEN'].includes(action)&&Number.isSafeInteger(revision)&&revision>=0);
  return 'recovery-rollout:'+digest([environment,applicationSha,action,revision]);}
function decode(raw,applicationSha,action,revision){
  assert(raw&&typeof raw.payload_json==='string');const r=JSON.parse(raw.payload_json);
  shape(r,'schema,protocol,environment,decision,before,after,business_status');
  assert(r.schema===1&&r.protocol==='core-rollout-maintenance-v1'&&r.environment===environment&&r.business_status==='NOT_ASSERTED');
  for(const v of [r.before,r.after]){shape(v,'schema,environment,scope,state,revision');assert(v.schema===1&&v.environment===environment&&v.scope==='production/writer-rollout');}
  decision(r.decision,()=>instant(r.decision.decided_at));assert(r.decision.application_sha256===applicationSha&&r.decision.action===action&&r.decision.expected_revision===revision);
  assert(r.before.revision===revision&&r.before.state===(action==='CLOSE'?'OPEN':'CLOSED'));
  assert(same(r.after,{...r.before,state:action==='CLOSE'?'CLOSED':'OPEN',revision:revision+1}));
  assert(same(raw,{_id:id(applicationSha,action,revision),schema:1,kind:'recovery_rollout',environment,payload_json:canonical(r)}));return r;
}
const deny=(reason,changed=false)=>({ok:false,reason,changed,can_retry:false,reconciliation_required:true});
function createStore({database}){
  assert(database&&typeof database.startTransaction==='function'&&database.config?.envName===environment);
  assert(database.config.retries===0&&database.config.keepalive===false);
  const okay=a=>assert(a&&!a.code&&typeof a.requestId==='string'&&a.requestId.length);
  async function tx(fn){let t,commit=false,abort=false;try{t=await database.startTransaction();assert(t&&text(t.getTransactionId()));
    return await fn(t,async()=>{commit=true;okay(await t.commit());},async()=>{abort=true;okay(await t.rollback());});
  }catch(_){if(commit)return deny('COMMIT_OUTCOME_UNKNOWN','UNKNOWN');if(abort)return deny('ROLLBACK_OUTCOME_UNKNOWN','UNKNOWN');
    if(t){try{abort=true;okay(await t.rollback());}catch(_){return deny('ROLLBACK_OUTCOME_UNKNOWN','UNKNOWN');}}return deny('SNAPSHOT_OR_TRANSITION_REJECTED');}}
  async function read(t,docId){const r=await t.collection(collection).doc(docId).get();okay(r);assert(r.data===null||(typeof r.data==='object'&&!Array.isArray(r.data)));return r.data;}
  function rollout(raw){shape(raw,'_id,schema,environment,scope,state,revision');assert(raw._id===rolloutId&&raw.schema===1&&raw.environment===environment&&raw.scope==='production/writer-rollout');
    assert(['OPEN','CLOSED'].includes(raw.state)&&Number.isSafeInteger(raw.revision)&&raw.revision>=0);const {_id,...value}=raw;return value;}
  return {
    async inspect(){return tx(async(t,commit,abort)=>{const r=rollout(await read(t,rolloutId));await abort();return{ok:true,state:r.state,revision:r.revision,can_change:false,can_retry:false};});},
    async apply(input,now=()=>Date.now()){
      try{decision(input,now);}catch(_){return deny('MANUAL_DECISION_INVALID');}const d=JSON.parse(JSON.stringify(input));
      return tx(async(t,commit,abort)=>{
        const before=rollout(await read(t,rolloutId));assert(before.revision===d.expected_revision&&before.state===(d.action==='CLOSE'?'OPEN':'CLOSED'));
        const aid=id(d.application_sha256,d.action,d.expected_revision);assert(await read(t,aid)===null,'existing act must be inspected, not resubmitted');
        if(d.action==='OPEN'){
          const a=d.acceptance,closed=decode(await read(t,id(d.application_sha256,'CLOSE',a.closed_from_revision)),d.application_sha256,'CLOSE',a.closed_from_revision);
          const records=[];
          for(const target of activation.targets){const b=activation.bind(target),cid=ledger.id(b,'control'),control=ledger.decode(await read(t,cid),cid,b,'control');
            assert(control&&control.state==='ACTIVE'&&control.owner==='new'&&control.active===null&&control.receipts.length===0);
            assert(digest(control)===a.controls.find(x=>x.target===target).sha256);
            const r=activation.decodeAudit(await read(t,activation.id(target,control.epoch)),target,control.epoch);
            assert(r.decision.application_sha256===d.application_sha256&&control.epoch===r.after_control.epoch&&control.revision>=r.after_control.revision);records.push(r);
          }
          const [mat,daily]=records;assert(mat.rollout_revision_before===closed.after.revision&&daily.rollout_revision_before===mat.rollout_revision_after&&before.revision===daily.rollout_revision_after);
          const rid=rootTool.id(activation.root.request_id),rootRaw=await read(t,rid),root=rootTool.decode(rootRaw,activation.root.request_id);assert(root);
          assert(records.every(r=>r.root_disposition_id===rid&&r.root_audit_sha256===digest(rootRaw)));
          for(const [kind,value]of [['request',activation.root.request_id],['token',root.before_request.token]]){
            const b=activation.bind('fetchDailyData'),docId=ledger.id(b,kind,value),receipt=ledger.decode(await read(t,docId),docId,b,kind);
            assert(same(receipt,{...root.before_request,status:'COMPLETE'}));
          }
        }
        decision(d,now);const after={...before,state:d.action==='CLOSE'?'CLOSED':'OPEN',revision:before.revision+1};
        const record={schema:1,protocol:'core-rollout-maintenance-v1',environment,decision:d,before,after,business_status:'NOT_ASSERTED'},col=t.collection(collection);
        const inserted=await col.doc(aid).create({schema:1,kind:'recovery_rollout',environment,payload_json:canonical(record)});okay(inserted);
        assert(inserted.inserted===1&&inserted.ok===1&&inserted.id===aid);const updated=await col.doc(rolloutId).update(after);okay(updated);assert(updated.updated===1);
        await commit();return{ok:true,state:after.state,revision:after.revision,audit_id:aid,can_retry:false,business_status:'NOT_ASSERTED'};
      });
    }
  };
}
module.exports={environment,collection,rolloutId,decision,id,decode,createStore};
