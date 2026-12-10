'use strict';
const assert=require('assert'),fs=require('fs'),path=require('path'),os=require('os'),{PassThrough}=require('stream'),{spawnSync}=require('child_process');
const host=require('../probes/v3-core-recovery/host-executor'),flow=require('../probes/v3-core-recovery/execution-ledger');
const {fixture,copy,applicationSha,at,now}=require('./helpers/core-recovery-fixture'),{backend,fakeDatabase}=require('./writer-journal-cloudbase.test');
const gate=require('../probes/v3-core-recovery/rollout-maintenance-store');
function tty(){const input=new PassThrough(),output=new PassThrough(),modes=[];let text='';input.isTTY=true;input.setRawMode=x=>modes.push(x);
  output.on('data',b=>{text+=b;});return{input,output,modes,text:()=>text};}
const temp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'core-recovery-host-'));
const read=f=>JSON.parse(fs.readFileSync(f,'utf8')),write=(out,name,value)=>fs.writeFileSync(path.join(out,name),JSON.stringify(value));
function stateFor(step){const s=flow.ledger(applicationSha);for(const p of flow.steps.slice(0,flow.steps.indexOf(step)))s.steps[p]={status:'SUCCEEDED',attempts:1};return s;}
async function main(){let cases=0,network=0;const f=fixture(),secret='PUBLIC_SENTINEL_RAW_CHANNEL_ONLY';
  const script=path.resolve(__dirname,'../probes/v3-core-recovery/host-executor.js');
  const non=spawnSync(process.execPath,[script,'--self-test'],{input:'',encoding:'utf8'});assert.equal(non.status,1);assert(!non.stdout.includes('READY'));cases++;
  const self=tty(),pending=host.selfTest(self.input,self.output);self.input.write(JSON.stringify({operation:'ROUND_TRIP',capability:secret})+'\r');await pending;
  assert(!self.text().includes(secret));assert.deepStrictEqual(self.modes,[true,false]);cases++;
  const ended=tty(),eof=host.selfTest(ended.input,ended.output);ended.input.end();await assert.rejects(eof);cases++;
  for(const value of ['not-json\r',JSON.stringify({operation:'ROUND_TRIP'})+'\r'+JSON.stringify({operation:'ROUND_TRIP'})+'\r','x'.repeat(65537),'\x03','\x04']){
    const t=tty(),p=host.selfTest(t.input,t.output);t.input.write(value);await assert.rejects(p);cases++;}
  const credentials={secretId:'fixture-id-123456789',secretKey:'fixture-key-123456789',sessionToken:'fixture-session-123456789',obtained_at:at};
  assert.equal(host.credentials(credentials,now).secretId,credentials.secretId);cases++;
  for(const c of [{...credentials,obtained_at:'2026-11-23T11:00:00.000Z'},{...credentials,secretKey:'***'},
    {...credentials,obtained_at:'2026-11-24T00:00:00.000Z'},{...credentials,expires_at:at}]){assert.throws(()=>host.credentials(c,now));cases++;}
  for(const fault of ['submit','verify','intent-persist','result-persist']){
    const out=temp(),state=flow.ledger(applicationSha);let submits=0,persists=0;
    await assert.rejects(flow.run({state,step:'preflight',applicationSha,payload:{bounded:true},claim:i=>host.exclusive(path.join(out,'intent.json'),i),
      persist:s=>{persists++;if(fault==='intent-persist'||fault==='result-persist'&&persists===2)throw Error('disk fault');write(out,'state.json',s);},
      submit:()=>{submits++;if(fault==='submit')throw Error('unknown');return{};},verify:()=>{if(fault==='verify')throw Error('bad ack');return{safe:true};}}));
    assert.equal(state.phase,'STOPPED');assert.equal(submits,fault==='intent-persist'?0:1);assert(fs.existsSync(path.join(out,'intent.json')));
    const stale=flow.ledger(applicationSha);await assert.rejects(flow.run({state:stale,step:'preflight',applicationSha,payload:{bounded:true},claim:i=>host.exclusive(path.join(out,'intent.json'),i),
      persist:()=>{},submit:()=>{submits++;},verify:()=>({})}));assert.equal(submits,fault==='intent-persist'?0:1);cases++;
  }
  const collision=temp();let effects=0;const once=()=>flow.run({state:flow.ledger(applicationSha),step:'preflight',applicationSha,payload:{same:true},
    claim:i=>host.exclusive(path.join(collision,'intent.json'),i),persist:()=>{},submit:()=>{effects++;return{};},verify:()=>({safe:true})});
  const concurrent=await Promise.allSettled([once(),once()]);assert.equal(concurrent.filter(x=>x.status==='fulfilled').length,1);assert.equal(effects,1);cases++;
  const all=temp(),s=flow.ledger(applicationSha);let submissions=0;
  for(const step of flow.steps)await flow.run({state:s,step,applicationSha,payload:{step},claim:i=>host.exclusive(path.join(all,step+'.json'),i),persist:()=>{},
    submit:()=>{submissions++;return{};},verify:()=>({safe:true})});assert.equal(s.phase,'COMPLETE');assert.equal(submissions,32);cases++;
  assert.throws(()=>flow.validateOrder(flow.ledger(applicationSha),'activate_daily',applicationSha));
  assert.throws(()=>flow.validateOrder(flow.ledger(applicationSha),'preflight','b'.repeat(64)));cases++;
  const out=temp();write(out,'EXECUTION_STATE.json',stateFor('close_admin'));const ev=f.envelope('close_admin',f.preflight());write(out,'evidence.json',ev);
  const b=backend(JSON,gate.collection);b.seed(gate.rolloutId,{schema:1,environment:gate.environment,scope:'production/writer-rollout',state:'OPEN',revision:0});
  const db=fakeDatabase(b,gate.environment,gate.collection);let factories=0;
  const loadState=directory=>({out:directory,a:f.a,applicationSha,state:read(path.join(directory,'EXECUTION_STATE.json')),sdk:{root:'fixture'}});
  const io=tty(),run=host.execute({out,step:'close_admin',evidenceFile:path.join(out,'evidence.json'),input:io.input,output:io.output,now:()=>now,loadState,
    dbFactory:(sdk,c)=>{factories++;assert.deepStrictEqual(c,{secretId:credentials.secretId,secretKey:credentials.secretKey,sessionToken:credentials.sessionToken});return db;}});
  await new Promise(resolve=>setImmediate(resolve));assert(io.text().includes('SUBMIT_ONCE'));assert.equal(read(path.join(out,'EXECUTION_STATE.json')).steps.close_admin.status,'INTENT');
  assert(fs.existsSync(path.join(out,'close_admin-INTENT.json')));
  io.input.write(JSON.stringify({step:'close_admin',application_sha256:applicationSha,credentials})+'\r');await run;
  assert.equal(factories,1);assert.equal(read(path.join(out,'EXECUTION_STATE.json')).steps.close_admin.status,'SUCCEEDED');
  assert.equal(b.rows().find(r=>r._id===gate.rolloutId).state,'CLOSED');
  for(const file of fs.readdirSync(out)){const text=fs.readFileSync(path.join(out,file),'utf8');for(const key of ['secretId','secretKey','sessionToken'])assert(!text.includes(credentials[key]));}
  assert(!io.text().includes(credentials.secretKey));cases++;
  const again=tty();await assert.rejects(host.execute({out,step:'close_admin',evidenceFile:path.join(out,'evidence.json'),input:again.input,output:again.output,now:()=>now,loadState,
    dbFactory:()=>{factories++;return db;}}));assert.equal(factories,1);cases++;
  const unknownOut=temp();write(unknownOut,'EXECUTION_STATE.json',stateFor('close_admin'));write(unknownOut,'evidence.json',ev);
  const unknownDb=backend(JSON,gate.collection);unknownDb.seed(gate.rolloutId,{schema:1,environment:gate.environment,scope:'production/writer-rollout',state:'OPEN',revision:0});
  unknownDb.fault={action:'database.commitTransaction',after:true,throw:true};const u=tty(),unknown=host.execute({out:unknownOut,step:'close_admin',evidenceFile:path.join(unknownOut,'evidence.json'),input:u.input,output:u.output,
    now:()=>now,loadState,dbFactory:()=>fakeDatabase(unknownDb,gate.environment,gate.collection)});
  await new Promise(resolve=>setImmediate(resolve));u.input.write(JSON.stringify({step:'close_admin',application_sha256:applicationSha,credentials})+'\r');await assert.rejects(unknown);
  assert.equal(read(path.join(unknownOut,'EXECUTION_STATE.json')).phase,'STOPPED');assert.equal(read(path.join(unknownOut,'close_admin-FAILURE.json')).reason,'COMMIT_OUTCOME_UNKNOWN');
  assert.equal(unknownDb.rows().find(r=>r._id===gate.rolloutId).state,'CLOSED');cases++;
  const eofOut=temp();write(eofOut,'EXECUTION_STATE.json',stateFor('close_admin'));write(eofOut,'evidence.json',ev);const t=tty();
  const stop=host.execute({out:eofOut,step:'close_admin',evidenceFile:path.join(eofOut,'evidence.json'),input:t.input,output:t.output,now:()=>now,loadState,dbFactory:()=>{network++;throw Error('unexpected');}});
  await new Promise(resolve=>setImmediate(resolve));t.input.end();await assert.rejects(stop);assert.equal(read(path.join(eofOut,'EXECUTION_STATE.json')).phase,'STOPPED');assert.equal(network,0);cases++;
  const beforeOut=temp();write(beforeOut,'EXECUTION_STATE.json',stateFor('close_admin'));write(beforeOut,'evidence.json',{...ev,observed_at:'2026-11-22T00:00:00.000Z'});
  const v=tty();await assert.rejects(host.execute({out:beforeOut,step:'close_admin',evidenceFile:path.join(beforeOut,'evidence.json'),input:v.input,output:v.output,now:()=>now,loadState}));
  assert(!fs.existsSync(path.join(beforeOut,'close_admin-INTENT.json')));cases++;
  const fake={...f.a,controller_source:'0'.repeat(40)};assert.throws(()=>host.sourceBound(fake,{git:()=>f.a.controller_source}));cases++;
  assert.throws(()=>host.load(out));cases++; // no real sealed application/authorization, never implicit approval
  const args=process.argv.slice(2);let sdkFactory='NOT_REQUESTED';
  if(args.length){assert(args.length===4&&args[0]==='--package'&&args[2]==='--file-map');const {verifyPackage}=require('../scripts/lib/verified-writer-package');
    const verified=verifyPackage(path.resolve(args[1]),path.resolve(args[3])),deny=()=>{network++;throw Error('NETWORK_DENIED');};
    for(const name of ['http','https']){const m=require(name);m.get=m.request=deny;}require('net').Socket.prototype.connect=deny;require('tls').connect=deny;global.fetch=deny;
    const db=host.database(verified.root,host.credentials(credentials,now));assert.equal(db.config.envName,gate.environment);assert.equal(db.config.retries,0);assert.equal(db.config.keepalive,false);
    assert.equal(db.config.secretId,credentials.secretId);assert.equal(db.config.secretKey,credentials.secretKey);assert.equal(db.config.sessionToken,credentials.sessionToken);
    assert.equal(network,0);verifyPackage(verified.root,path.resolve(args[3]));sdkFactory='REAL_NODE_SDK_2_11_EXPLICIT_RAM_CAPABILITY';cases++;
  }
  console.log(JSON.stringify({status:'PASS_OFFLINE_RECOVERY_HOST',cases,ordered_steps:flow.steps.length,claim_fsynced_before_effect:true,cloud_calls:0,network_attempts:network,capabilities_persisted:false,sdk_factory:sdkFactory,runtime:process.version}));
}
main().catch(e=>{console.error(e);process.exitCode=1;});
