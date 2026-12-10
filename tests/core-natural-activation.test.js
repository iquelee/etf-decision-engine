'use strict';
const assert=require('assert'),path=require('path'),fs=require('fs');
const tool=require('../probes/v3-core-recovery/natural-activation-store'),rootTool=require('../probes/v3-core-recovery/natural-root-disposition');
const ledger=require('../release/writer-journal-cloudbase'),journal=require('../release/writer-admission-journal'),queue=require('../release/writer-dispatch-queue');
const {digest}=require('../probes/v3-core-recovery/quiescence-plan'),{backend,fakeDatabase}=require('./writer-journal-cloudbase.test');
const copy=x=>JSON.parse(JSON.stringify(x)),at='2026-11-23T12:00:00.000Z',now=()=>Date.parse(at),token='fixture:private-root-token';
const mutations=calls=>calls.filter(c=>/database\.(insertDocument|modifyDocument|commitTransaction)$/.test(c.action));
async function exercise(make){let cases=0;
  async function fixture(){const {b,database}=make();
    for(const [target,state,revision]of [['fetchDailyData','ACTIVE',0],['materializeIndicators','HOLD',3],['runDecisionEngine','ACTIVE',2]]){
      const binding=tool.bind(target);b.seed(ledger.id(binding,'control'),ledger.encodeControl({...journal.initial(binding),owner:'new',epoch:1,state,revision},binding));}
    b.seed('rollout:adminGateway',{schema:1,environment:tool.environment,scope:'production/writer-rollout',state:'CLOSED',revision:1});
    b.seed(queue.controlIdFor('fetchDailyData'),queue.encode({schema:1,environment:tool.environment,scope:queue.scope,state:'OPEN',active:null,after:null,revision:8}));
    b.seed('fixture:gen-preserved',{kind:'preserved',value:'unchanged'});
    const store=ledger.createProductionStore({database,binding:tool.bind('fetchDailyData')});
    assert.equal((await journal.execute(store,tool.bind('fetchDailyData'),{revision:0,epoch:1,owner:'new',request_id:tool.root.request_id,token},()=>{throw Error('unknown');})).outcome,'UNKNOWN');
    const current=await store.read(tool.bind('fetchDailyData')),receipt=JSON.parse(b.rows().find(r=>r.kind==='request').payload_json);
    assert((await rootTool.createStore({database}).close({source:'MANUAL_OPERATOR',decision:'CLOSE_WITHOUT_REPLAY',root:tool.root,
      identity_sha256:rootTool.fingerprint(receipt),control_revision:current.revision,epoch:1,operator_reference:'admin:console',evidence_reference:'evidence:root',
      application_sha256:'a'.repeat(64),evidence_sha256:'b'.repeat(64),decided_at:at,
      quiescence:{reference:'evidence:quiet',observed_at:at,entries_closed:true,executions_terminal:true,retries_accounted_for:true}},now)).ok);
    const readControl=t=>ledger.decode(b.rows().find(r=>r._id===ledger.id(tool.bind(t),'control')),ledger.id(tool.bind(t),'control'),tool.bind(t),'control');
    const decision=target=>{const c=readControl(target),dependency=readControl(target==='fetchDailyData'?'materializeIndicators':'runDecisionEngine');return{
      source:'MANUAL_OPERATOR',target,expected_revision:c.revision,expected_epoch:c.epoch,control_sha256:digest(c),dependency_sha256:digest(dependency),
      expected_rollout_revision:b.rows().find(r=>r._id==='rollout:adminGateway').revision,
      expected_queue_revision:target==='fetchDailyData'?queue.decode(b.rows().find(r=>r._id===queue.controlIdFor(target)),queue.controlIdFor(target)).revision:null,
      application_sha256:'c'.repeat(64),evidence_sha256:'d'.repeat(64),operator_reference:'admin:console',decided_at:at,
      quiescence:{reference:'evidence:quiet',observed_at:at,not_before:'2026-11-23T11:00:00.000Z',entries_closed:true,executions_terminal:true,retries_accounted_for:true},
      census:{reference:'evidence:zero-jobs',observed_at:at,target,job_count:0,unfinished_cycle_count:0}};};
    return {b,database,store,readControl,decision,recovery:tool.createStore({database})};
  }
  const f=await fixture(),before=f.b.rows(),start=f.b.calls.length;
  const inspected=await f.recovery.inspect('fetchDailyData');assert(inspected.ok&&inspected.can_activate===false);assert(!JSON.stringify(inspected).includes(token));
  assert.deepStrictEqual(mutations(f.b.calls.slice(start)),[]);assert.deepStrictEqual(f.b.rows(),before);cases++;
  const premature=f.b.calls.length;assert.equal((await f.recovery.activate(f.decision('fetchDailyData'),now)).ok,false);
  assert.deepStrictEqual(mutations(f.b.calls.slice(premature)),[]);cases++;
  const s1=f.b.calls.length,first=await f.recovery.activate(f.decision('materializeIndicators'),now);assert(first.ok&&first.activated);
  const m1=mutations(f.b.calls.slice(s1));assert.equal(m1.filter(c=>c.action==='database.insertDocument').length,1);
  assert.equal(m1.filter(c=>c.action==='database.modifyDocument').length,2);assert.equal(m1.filter(c=>c.action==='database.commitTransaction').length,1);
  assert.equal(f.readControl('materializeIndicators').epoch,2);assert.equal(f.readControl('fetchDailyData').state,'HOLD');cases++;
  const s2=f.b.calls.length,second=await f.recovery.activate(f.decision('fetchDailyData'),now);assert(second.ok&&second.queue_fenced);
  const calls=f.b.calls.slice(s2),m2=mutations(calls);assert.equal(m2.filter(c=>c.action==='database.insertDocument').length,1);
  assert.equal(m2.filter(c=>c.action==='database.modifyDocument').length,3);assert.equal(new Set(m2.map(c=>c.params.transactionId)).size,1);
  assert(!calls.slice(calls.findIndex(c=>c.action==='database.insertDocument')).some(c=>c.action==='database.getDocument'));
  assert.equal(f.readControl('fetchDailyData').epoch,2);assert.equal(f.readControl('fetchDailyData').revision,4);
  assert.equal(f.b.rows().find(r=>r._id==='rollout:adminGateway').state,'CLOSED');assert.equal(f.b.rows().find(r=>r._id==='rollout:adminGateway').revision,3);
  assert.equal(queue.decode(f.b.rows().find(r=>r._id===queue.controlIdFor('fetchDailyData')),queue.controlIdFor('fetchDailyData')).revision,9);
  assert.deepStrictEqual(f.b.rows().find(r=>r._id==='fixture:gen-preserved'),before.find(r=>r._id==='fixture:gen-preserved'));
  assert.deepStrictEqual(f.b.rows().filter(r=>['root-disposition','request','token'].includes(r.kind)),before.filter(r=>['root-disposition','request','token'].includes(r.kind)));cases++;
  const post=await rootTool.createStore({database:f.database}).inspect(tool.root);assert.equal(post.execution_status,'MANUALLY_CLOSED');assert.equal(post.business_status,'NOT_ASSERTED');cases++;
  const repeat=f.b.calls.length;assert.equal((await f.recovery.activate(f.decision('materializeIndicators'),now)).ok,false);
  assert.deepStrictEqual(mutations(f.b.calls.slice(repeat)),[]);cases++;
  let business=0;const c=f.readControl('fetchDailyData');assert.equal((await journal.execute(f.store,tool.bind('fetchDailyData'),
    {revision:c.revision,epoch:c.epoch,owner:'new',request_id:tool.root.request_id,token:'fixture:new-token'},()=>{business++;})).admission,'ALREADY_COMPLETE');assert.equal(business,0);cases++;
  const changes=[d=>{d.target='runGen1ShadowEod';},d=>{d.expected_revision++;},d=>{d.expected_epoch++;},d=>{d.control_sha256='e'.repeat(64);},
    d=>{d.dependency_sha256='e'.repeat(64);},d=>{d.expected_rollout_revision++;},d=>{d.quiescence.entries_closed=false;},
    d=>{d.quiescence.observed_at='2026-11-22T00:00:00.000Z';},d=>{d.quiescence.not_before='2026-11-24T00:00:00.000Z';},
    d=>{d.census.job_count=1;},d=>{d.census.unfinished_cycle_count=1;},d=>{d.census.target='fetchRealtimeData';},
    d=>{d.source='READ_ONLY_INSPECTION';},d=>{d.expected_queue_revision=8;}];
  for(const change of changes){const x=await fixture(),d=x.decision('materializeIndicators'),rows=x.b.rows(),pos=x.b.calls.length;change(d);
    assert.equal((await x.recovery.activate(d,now)).ok,false);assert.deepStrictEqual(mutations(x.b.calls.slice(pos)),[]);assert.deepStrictEqual(x.b.rows(),rows);cases++;}
  for(const corrupt of [x=>x.b.seed('rollout:adminGateway',{...x.b.rows().find(r=>r._id==='rollout:adminGateway'),state:'OPEN'}),
    x=>{const id=rootTool.id(tool.root.request_id),raw=x.b.rows().find(r=>r._id===id);x.b.seed(id,{...raw,payload_json:'{}'});},
    x=>{const raw=x.b.rows().find(r=>r.kind==='token'),p=JSON.parse(raw.payload_json);x.b.seed(raw._id,ledger.encodeReceipt({...p,status:'UNKNOWN'},tool.bind('fetchDailyData'),'token'));}]){
    const x=await fixture(),d=x.decision('materializeIndicators');corrupt(x);const rows=x.b.rows(),pos=x.b.calls.length;
    assert.equal((await x.recovery.activate(d,now)).ok,false);assert.deepStrictEqual(mutations(x.b.calls.slice(pos)),[]);assert.deepStrictEqual(x.b.rows(),rows);cases++;}
  for(const after of [false,true]){const x=await fixture(),rows=x.b.rows(),pos=x.b.calls.length;
    x.b.fault={action:'database.commitTransaction',throw:true,after};const r=await x.recovery.activate(x.decision('materializeIndicators'),now);
    assert.equal(r.reason,'COMMIT_OUTCOME_UNKNOWN');assert.equal(r.changed,'UNKNOWN');const calls=x.b.calls.slice(pos),at=calls.findIndex(c=>c.action==='database.commitTransaction');
    assert.equal(calls.slice(at+1).length,0);assert.equal(x.readControl('materializeIndicators').state,after?'ACTIVE':'HOLD');cases++;}
  for(const action of ['database.insertDocument','database.modifyDocument']){const x=await fixture(),rows=x.b.rows();x.b.fault={action,throw:true};
    assert.equal((await x.recovery.activate(x.decision('materializeIndicators'),now)).ok,false);assert.deepStrictEqual(x.b.rows(),rows);cases++;}
  const stale=await fixture(),staleRows=stale.b.rows();let ticks=0;assert.equal((await stale.recovery.activate(stale.decision('materializeIndicators'),()=>now()+(ticks++?300001:0))).ok,false);
  assert.deepStrictEqual(stale.b.rows(),staleRows);cases++;
  const wrongApp=await fixture();assert((await wrongApp.recovery.activate(wrongApp.decision('materializeIndicators'),now)).ok);
  const d=wrongApp.decision('fetchDailyData');d.application_sha256='f'.repeat(64);const rows=wrongApp.b.rows();assert.equal((await wrongApp.recovery.activate(d,now)).ok,false);assert.deepStrictEqual(wrongApp.b.rows(),rows);cases++;
  for(const change of [x=>{const qid=queue.controlIdFor('fetchDailyData'),raw=x.b.rows().find(r=>r._id===qid),q=queue.decode(raw,qid);
      x.b.seed(qid,queue.encode({...q,state:'BUSY',active:'scheduled:'+'a'.repeat(64)}));},
    x=>{const qid=queue.controlIdFor('fetchDailyData'),q=queue.decode(x.b.rows().find(r=>r._id===qid),qid);x.b.seed(qid,queue.encode({...q,after:'dispatch:'+'a'.repeat(64)}));},
    x=>{const aid=tool.id('materializeIndicators',2),raw=x.b.rows().find(r=>r._id===aid);x.b.seed(aid,{...raw,payload_json:'{}'});}]){
    const x=await fixture();assert((await x.recovery.activate(x.decision('materializeIndicators'),now)).ok);const d=x.decision('fetchDailyData');change(x);
    const rows=x.b.rows(),pos=x.b.calls.length;assert.equal((await x.recovery.activate(d,now)).ok,false);
    assert.deepStrictEqual(mutations(x.b.calls.slice(pos)),[]);assert.deepStrictEqual(x.b.rows(),rows);cases++;}
  for(const docId of ['rollout:adminGateway',queue.controlIdFor('fetchDailyData'),ledger.id(tool.bind('fetchDailyData'),'control')]){
    const x=await fixture();assert((await x.recovery.activate(x.decision('materializeIndicators'),now)).ok);const rows=x.b.rows();
    x.b.fault={action:'database.modifyDocument',when:p=>JSON.parse(p.query)._id===docId,throw:true};
    assert.equal((await x.recovery.activate(x.decision('fetchDailyData'),now)).ok,false);assert.deepStrictEqual(x.b.rows(),rows);cases++;}
  const abort=await fixture();let aborts=0;const startTx=abort.database.startTransaction.bind(abort.database);
  abort.database.startTransaction=async()=>{const tx=await startTx();tx.rollback=async()=>{aborts++;throw Error('rollback lost');};return tx;};
  const invalid=abort.decision('materializeIndicators');invalid.control_sha256='e'.repeat(64);
  assert.equal((await abort.recovery.activate(invalid,now)).reason,'ROLLBACK_OUTCOME_UNKNOWN');assert.equal(aborts,1);cases++;
  const mutation=await fixture(),input=mutation.decision('materializeIndicators'),originalStart=mutation.database.startTransaction.bind(mutation.database);
  mutation.database.startTransaction=async()=>{input.target='runGen1ShadowEod';input.application_sha256='f'.repeat(64);return originalStart();};
  assert((await mutation.recovery.activate(input,now)).ok);assert.equal(mutation.readControl('fetchDailyData').state,'HOLD');cases++;
  return {status:'PASS_OFFLINE_NATURAL_ACTIVATION',cases,downstream_first:true,atomic_rollout_queue_fences:true,old_unknown_audit_retained:true,
    business_operations:0,cloud_calls:0,platform_quiescence_proven:false,production_entry_wiring:'ABSENT'};
}
async function main(){const args=process.argv.slice(2);if(!args.length){console.log(JSON.stringify({...await exercise(()=>{const b=backend(JSON,tool.collection);return{b,database:fakeDatabase(b,tool.environment,tool.collection)};}),transport:'MODEL_ONLY'}));return;}
  assert(args.length===4&&args[0]==='--package'&&args[2]==='--file-map');const {verifyPackage}=require('../scripts/lib/verified-writer-package');
  const {root}=verifyPackage(path.resolve(args[1]),path.resolve(args[3])),{Db}=require(path.join(root,'node_modules/@cloudbase/database')),{EJSON}=require(path.join(root,'node_modules/bson'));
  assert.equal(require(path.join(root,'node_modules/@cloudbase/database/package.json')).version,'1.4.1');const old=Db.reqClass,transports=new Map();let network=0;
  const deny=()=>{network++;throw Error('OFFLINE_NETWORK_DENIED');};for(const name of ['http','https']){const m=require(name);m.get=m.request=deny;}require('net').Socket.prototype.connect=deny;require('tls').connect=deny;global.fetch=deny;
  try{Db.reqClass=class{constructor(c){this.b=transports.get(c.transportKey);assert(this.b);}send(action,params){return this.b.send(action,params);}};
    const result=await exercise(()=>{const b=backend(EJSON,tool.collection),transportKey='fixture:'+transports.size;transports.set(transportKey,b);
      return{b,database:new Db({envName:tool.environment,transportKey,retries:0,keepalive:false,throwOnCode:true})};});
    assert.equal(network,0);verifyPackage(root,path.resolve(args[3]));console.log(JSON.stringify({...result,transport:'REAL_DATABASE_1_4_1_EJSON_MEMORY_WIRE',runtime:process.version,network_attempts:network}));
  }finally{Db.reqClass=old;}
}
if(require.main===module)main().catch(e=>{console.error(e);process.exitCode=1;});
