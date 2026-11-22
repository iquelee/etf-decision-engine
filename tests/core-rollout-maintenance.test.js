'use strict';
const assert=require('assert'),path=require('path');
const gate=require('../probes/v3-core-recovery/rollout-maintenance-store'),activation=require('../probes/v3-core-recovery/natural-activation-store');
const rootTool=require('../probes/v3-core-recovery/natural-root-disposition'),ledger=require('../release/writer-journal-cloudbase');
const journal=require('../release/writer-admission-journal'),queue=require('../release/writer-dispatch-queue');
const {digest}=require('../probes/v3-core-recovery/quiescence-plan'),{backend,fakeDatabase}=require('./writer-journal-cloudbase.test');
const at='2026-11-23T12:00:00.000Z',now=()=>Date.parse(at),appSha='c'.repeat(64),copy=x=>JSON.parse(JSON.stringify(x));
const mutations=calls=>calls.filter(c=>/database\.(insertDocument|modifyDocument|commitTransaction)$/.test(c.action));
async function exercise(make){let cases=0;
  async function fixture(){const {b,database}=make();
    for(const [target,state,revision]of [['fetchDailyData','ACTIVE',0],['materializeIndicators','HOLD',3],['runDecisionEngine','ACTIVE',2]]){
      const bind=activation.bind(target);b.seed(ledger.id(bind,'control'),ledger.encodeControl({...journal.initial(bind),owner:'new',epoch:1,state,revision},bind));}
    b.seed(gate.rolloutId,{schema:1,environment:gate.environment,scope:'production/writer-rollout',state:'OPEN',revision:0});
    b.seed(queue.controlIdFor('fetchDailyData'),queue.encode({schema:1,environment:gate.environment,scope:queue.scope,state:'OPEN',active:null,after:null,revision:8}));
    b.seed('fixture:gen-preserved',{kind:'preserved',value:'unchanged'});
    const daily=ledger.createProductionStore({database,binding:activation.bind('fetchDailyData')});
    assert.equal((await journal.execute(daily,activation.bind('fetchDailyData'),{revision:0,epoch:1,owner:'new',request_id:activation.root.request_id,token:'fixture:private'},()=>{throw Error('unknown');})).outcome,'UNKNOWN');
    const control=target=>{const bind=activation.bind(target),id=ledger.id(bind,'control');return ledger.decode(b.rows().find(r=>r._id===id),id,bind,'control');};
    const decision=(action)=>({source:'MANUAL_OPERATOR',action,expected_revision:b.rows().find(r=>r._id===gate.rolloutId).revision,
      application_sha256:appSha,evidence_sha256:'b'.repeat(64),operator_reference:'operator:fixture',decided_at:at,
      acceptance:action==='CLOSE'?null:{reference:'evidence:accept',observed_at:at,closed_from_revision:0,codes_verified:true,timers_restored:true,
        job_count:0,unfinished_cycle_count:0,controls:activation.targets.map(target=>({target,sha256:digest(control(target))}))}});
    const api=gate.createStore({database});
    async function closed(){assert((await api.apply(decision('CLOSE'),now)).ok);}
    async function rootClosed(){const receipt=JSON.parse(b.rows().find(r=>r.kind==='request').payload_json);
      assert((await rootTool.createStore({database}).close({source:'MANUAL_OPERATOR',decision:'CLOSE_WITHOUT_REPLAY',root:activation.root,
        identity_sha256:rootTool.fingerprint(receipt),control_revision:2,epoch:1,operator_reference:'operator:fixture',evidence_reference:'evidence:root',
        application_sha256:appSha,evidence_sha256:'b'.repeat(64),decided_at:at,
        quiescence:{reference:'evidence:quiet',observed_at:at,entries_closed:true,executions_terminal:true,retries_accounted_for:true}},now)).ok);}
    async function activate(target){const c=control(target);const result=await activation.createStore({database}).activate({source:'MANUAL_OPERATOR',target,
      expected_revision:c.revision,expected_epoch:c.epoch,control_sha256:digest(c),dependency_sha256:digest(control(target==='fetchDailyData'?'materializeIndicators':'runDecisionEngine')),
      expected_rollout_revision:b.rows().find(r=>r._id===gate.rolloutId).revision,expected_queue_revision:target==='fetchDailyData'?8:null,
      application_sha256:appSha,evidence_sha256:'b'.repeat(64),operator_reference:'operator:fixture',decided_at:at,
      quiescence:{reference:'evidence:quiet',observed_at:at,not_before:'2026-11-23T11:00:00.000Z',entries_closed:true,executions_terminal:true,retries_accounted_for:true},
      census:{reference:'evidence:zero',observed_at:at,target,job_count:0,unfinished_cycle_count:0}},now);assert(result.ok);}
    async function ready(){await closed();await rootClosed();await activate('materializeIndicators');await activate('fetchDailyData');}
    return{b,database,control,api,decision,closed,rootClosed,activate,ready};
  }
  const x=await fixture(),before=x.b.rows(),pos=x.b.calls.length;assert.deepStrictEqual(await x.api.inspect(),{ok:true,state:'OPEN',revision:0,can_change:false,can_retry:false});
  assert.deepStrictEqual(mutations(x.b.calls.slice(pos)),[]);assert.deepStrictEqual(x.b.rows(),before);cases++;
  await x.closed();const closeRaw=x.b.rows().find(r=>r.kind==='recovery_rollout');assert.equal(gate.decode(closeRaw,appSha,'CLOSE',0).after.revision,1);cases++;
  const premature=x.b.calls.length;assert.equal((await x.api.apply(x.decision('OPEN'),now)).ok,false);assert.deepStrictEqual(mutations(x.b.calls.slice(premature)),[]);cases++;
  await x.rootClosed();await x.activate('materializeIndicators');await x.activate('fetchDailyData');const openPos=x.b.calls.length;
  const opened=await x.api.apply(x.decision('OPEN'),now);assert(opened.ok&&opened.revision===4&&opened.business_status==='NOT_ASSERTED');
  const writes=mutations(x.b.calls.slice(openPos));assert.equal(writes.filter(c=>c.action==='database.insertDocument').length,1);
  assert.equal(writes.filter(c=>c.action==='database.modifyDocument').length,1);assert.equal(writes.filter(c=>c.action==='database.commitTransaction').length,1);
  assert.equal(new Set(writes.map(c=>c.params.transactionId)).size,1);assert.deepStrictEqual(x.b.rows().find(r=>r._id==='fixture:gen-preserved'),before.find(r=>r._id==='fixture:gen-preserved'));cases++;
  const repeat=await x.api.apply({...x.decision('OPEN'),expected_revision:3},now);assert.equal(repeat.ok,false);cases++;
  for(const change of [d=>{d.source='READ_ONLY';},d=>{d.expected_revision++;},d=>{d.application_sha256='e'.repeat(64);},d=>{d.acceptance.closed_from_revision=1;},
    d=>{d.acceptance.job_count=1;},d=>{d.acceptance.unfinished_cycle_count=1;},d=>{d.acceptance.codes_verified=false;},d=>{d.acceptance.timers_restored=false;},
    d=>{d.acceptance.controls[0].sha256='e'.repeat(64);},d=>{d.acceptance.controls[0].target='runGen1ShadowEod';},
    d=>{d.acceptance.observed_at='2026-11-22T00:00:00.000Z';},d=>{d.decided_at='2026-11-22T00:00:00.000Z';}]){
    const f=await fixture();await f.ready();const d=f.decision('OPEN');change(d);const rows=f.b.rows(),p=f.b.calls.length;
    assert.equal((await f.api.apply(d,now)).ok,false);assert.deepStrictEqual(mutations(f.b.calls.slice(p)),[]);assert.deepStrictEqual(f.b.rows(),rows);cases++;
  }
  for(const change of [f=>{const raw=f.b.rows().find(r=>r._id===gate.rolloutId);f.b.seed(raw._id,{...raw,revision:4});},
    f=>{const id=activation.id('fetchDailyData',2),raw=f.b.rows().find(r=>r._id===id);f.b.seed(id,{...raw,payload_json:'{}'});},
    f=>{const raw=f.b.rows().find(r=>r.kind==='token'),r=JSON.parse(raw.payload_json);f.b.seed(raw._id,ledger.encodeReceipt({...r,status:'UNKNOWN'},activation.bind('fetchDailyData'),'token'));}]){
    const f=await fixture();await f.ready();change(f);const rows=f.b.rows(),p=f.b.calls.length;assert.equal((await f.api.apply(f.decision('OPEN'),now)).ok,false);
    assert.deepStrictEqual(mutations(f.b.calls.slice(p)),[]);assert.deepStrictEqual(f.b.rows(),rows);cases++;
  }
  for(const after of [false,true]){const f=await fixture(),p=f.b.calls.length;f.b.fault={action:'database.commitTransaction',after,throw:true};
    assert.equal((await f.api.apply(f.decision('CLOSE'),now)).reason,'COMMIT_OUTCOME_UNKNOWN');const calls=f.b.calls.slice(p),i=calls.findIndex(c=>c.action==='database.commitTransaction');
    assert.equal(calls.slice(i+1).length,0);assert.equal(f.b.rows().find(r=>r._id===gate.rolloutId).state,after?'CLOSED':'OPEN');cases++;
  }
  for(const action of ['database.insertDocument','database.modifyDocument']){const f=await fixture(),rows=f.b.rows();f.b.fault={action,throw:true};
    assert.equal((await f.api.apply(f.decision('CLOSE'),now)).ok,false);assert.deepStrictEqual(f.b.rows(),rows);cases++;}
  const rollback=await fixture(),start=rollback.database.startTransaction.bind(rollback.database);let aborts=0;
  rollback.database.startTransaction=async()=>{const t=await start();t.rollback=async()=>{aborts++;throw Error('abort lost');};return t;};
  assert.equal((await rollback.api.apply({...rollback.decision('CLOSE'),expected_revision:9},now)).reason,'ROLLBACK_OUTCOME_UNKNOWN');assert.equal(aborts,1);cases++;
  return{status:'PASS_OFFLINE_ROLLOUT_MAINTENANCE',cases,cloud_calls:0,production_changes:0};
}
async function main(){const args=process.argv.slice(2);if(!args.length)return console.log(JSON.stringify(await exercise(()=>{const b=backend(JSON,gate.collection);return{b,database:fakeDatabase(b,gate.environment,gate.collection)};})));
  assert(args.length===4&&args[0]==='--package'&&args[2]==='--file-map');const {verifyPackage}=require('../scripts/lib/verified-writer-package');
  const {root}=verifyPackage(path.resolve(args[1]),path.resolve(args[3])),{Db}=require(path.join(root,'node_modules/@cloudbase/database')),{EJSON}=require(path.join(root,'node_modules/bson'));
  const old=Db.reqClass,transports=new Map();let network=0;const deny=()=>{network++;throw Error('NETWORK_DENIED');};
  for(const name of ['http','https']){const m=require(name);m.get=m.request=deny;}require('net').Socket.prototype.connect=deny;require('tls').connect=deny;global.fetch=deny;
  try{Db.reqClass=class{constructor(c){this.b=transports.get(c.transportKey);assert(this.b);}send(action,p){return this.b.send(action,p);}};
    const result=await exercise(()=>{const b=backend(EJSON,gate.collection),key='fixture:'+transports.size;transports.set(key,b);
      return{b,database:new Db({envName:gate.environment,transportKey:key,retries:0,keepalive:false,throwOnCode:true})};});
    assert.equal(network,0);verifyPackage(root,path.resolve(args[3]));console.log(JSON.stringify({...result,transport:'REAL_DATABASE_1_4_1_EJSON_MEMORY_WIRE',runtime:process.version,network_attempts:network}));
  }finally{Db.reqClass=old;}
}
module.exports={exercise};if(require.main===module)main().catch(e=>{console.error(e);process.exitCode=1;});
