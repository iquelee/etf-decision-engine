'use strict';
const assert=require('assert'),fs=require('fs'),os=require('os'),path=require('path'),{PassThrough}=require('stream');
const p=require('../probes/v3-core-recovery/continuation-policy'),host=require('../probes/v3-core-recovery/continuation-host');
const {fixture,copy,now}=require('./helpers/core-recovery-fixture'),uploadFixture=require('./helpers/core-upload-fixture');
const B='c'.repeat(64),temp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'core-continuation-test-'));
const write=(out,name,value)=>fs.writeFileSync(path.join(out,name),JSON.stringify(value)),read=(out,name)=>JSON.parse(fs.readFileSync(path.join(out,name)));
function stateFor(step){const s=p.initial(B);for(const key of p.steps.slice(0,p.steps.indexOf(step)))s.steps[key]={status:'SUCCEEDED',attempts:1};return s;}
function tty(){const input=new PassThrough(),output=new PassThrough();let text='';const modes=[];input.isTTY=true;input.setRawMode=x=>modes.push(x);output.on('data',b=>{text+=b;});return{input,output,modes,text:()=>text};}
async function main(){let cases=0,effects=0;const f=fixture(),a=f.a;
  assert.equal(p.steps.length,22);assert(!p.steps.includes('close_admin')&&!p.steps.some(x=>x.startsWith('close_timer_')));cases++;
  const old=require('../probes/v3-core-recovery/execution-ledger').ledger(p.originalApplicationSha);old.phase='STOPPED';
  const failed=Object.keys(old.steps).indexOf('upload_materializeIndicators');
  for(const [i,key]of Object.keys(old.steps).entries())if(i<=failed)old.steps[key]={status:i===failed?'FAILED_OR_UNKNOWN':'SUCCEEDED',attempts:1,payload_sha256:'a'.repeat(64),...(i<failed?{result_sha256:'b'.repeat(64)}:{})};
  const original=JSON.stringify(old);p.previous(old);cases++;
  for(const alter of [s=>{s.phase='READY';},s=>{s.steps.upload_materializeIndicators.status='SUCCEEDED';},s=>{s.steps.update_materializeIndicators.attempts=1;},s=>{s.application_sha256=B;}]){
    const s=copy(old);alter(s);assert.throws(()=>p.previous(s));cases++;}
  for(const fault of ['submit','verify','intent-persist','result-persist']){const s=p.initial(B),out=temp();let sent=0,saves=0;
    await assert.rejects(p.run({state:s,step:p.steps[0],supplementSha:B,payload:{bounded:true},claim:i=>p.legacy.exclusive(path.join(out,'intent.json'),i),
      persist:()=>{saves++;if(fault==='intent-persist'||fault==='result-persist'&&saves===2)throw Error('disk');},
      submit:()=>{sent++;if(fault==='submit')throw Error('unknown');return{};},verify:()=>{if(fault==='verify')throw Error('bad');return{ok:true};}}));
    assert.equal(sent,fault==='intent-persist'?0:1);assert.equal(s.phase,'STOPPED');
    await assert.rejects(p.run({state:p.initial(B),step:p.steps[0],supplementSha:B,payload:{bounded:true},claim:i=>p.legacy.exclusive(path.join(out,'intent.json'),i),persist:()=>{},submit:()=>{sent++;},verify:()=>({})}));
    assert.equal(sent,fault==='intent-persist'?0:1);cases++;
  }
  const collision=temp(),once=()=>p.run({state:p.initial(B),step:p.steps[0],supplementSha:B,payload:{bounded:true},
    claim:i=>p.legacy.exclusive(path.join(collision,'once.json'),i),persist:()=>{},submit:()=>{effects++;return{};},verify:()=>({ok:true})});
  const parallel=await Promise.allSettled([once(),once()]);assert.equal(parallel.filter(x=>x.status==='fulfilled').length,1);assert.equal(effects,1);cases++;
  const all=temp(),full=p.initial(B);for(const step of p.steps)await p.run({state:full,step,supplementSha:B,payload:{step},
    claim:i=>p.legacy.exclusive(path.join(all,step+'-INTENT.json'),i),persist:()=>{},submit:r=>{write(all,step+'-REQUEST.json',r);return{ok:true};},verify:r=>{write(all,step+'-RESULT.json',r);return r;}});
  assert.equal(full.phase,'COMPLETE');p.verifyReceipts(all,full,B);cases++;
  write(all,p.steps[0]+'-RESULT.json',{ok:false});assert.throws(()=>p.verifyReceipts(all,full,B));cases++;
  assert.throws(()=>p.order(p.initial(B),'update_materializeIndicators',B));assert.throws(()=>p.order(p.initial(B),p.steps[0],'a'.repeat(64)));cases++;
  const resume=f.quiescence('quiescence');resume.application_sha256=p.originalApplicationSha;
  Object.assign(resume.payload,{supplement_sha256:B,original_stopped_ledger_sha256:'d'.repeat(64),
    code_readbacks:Object.entries(a.code_baseline).map(([function_name,code_sha256],i)=>({function_name,code_sha256,query_request_id:'fixture:code:'+i})),
    root:{...a.baseline.root,state:'HOLD',receipt_status:'UNKNOWN',dual_index_equal:true}});
  const supplement={original_stopped_ledger_sha256:'d'.repeat(64),bucket_full:uploadFixture.bucketFull};
  const validate=e=>p.resumeEvidence({e,s:supplement,supplementSha:B,a,closure:f.closure,nowMs:now});validate(resume);cases++;
  for(const change of [e=>{e.payload.supplement_sha256='a'.repeat(64);},e=>{e.payload.original_stopped_ledger_sha256=B;},
    e=>{e.payload.code_readbacks[0].code_sha256='a'.repeat(64);},e=>{e.payload.code_readbacks.pop();},e=>{e.payload.root.receipt_status='COMPLETE';},
    e=>{e.payload.controls.materializeIndicators.state='ACTIVE';},e=>{e.observed_at='2026-11-22T00:00:00.000Z';}]){const e=copy(resume);change(e);assert.throws(()=>validate(e));cases++;}
  const load=out=>({out,a,state:read(out,'EXECUTION_STATE.json'),s:supplement,supplementSha:B,sdk:{root:'fixture'},closure:f.closure});
  const fixtureUpload=uploadFixture.fixture(),step='upload_materializeIndicators';
  for(const failure of [null,'invalid-capability','http-403','unknown','eof']){const out=temp(),io=tty();let puts=0;write(out,'EXECUTION_STATE.json',stateFor(step));
    write(out,'grant_materializeIndicators-RESULT.json',{selection:fixtureUpload.selection});
    const promise=host.execute({out,step,input:io.input,output:io.output,now:()=>now,load,
      packageInput:(_,__,capability)=>({...fixtureUpload,capability}),
      uploader:({record})=>async()=>{puts++;if(failure==='unknown')throw Error('unknown');const result={http_status:failure==='http-403'?403:200,etag:a.packages[0].zip_md5};await record({phase:'MOCK_RESPONSE',...result});return result;}});
    await new Promise(resolve=>setImmediate(resolve));assert(io.text().includes('CAPABILITY_PRECHECK_NO_INTENT'));
    assert(!fs.existsSync(path.join(out,step+'-INTENT.json')));
    if(failure==='eof')io.input.end();else io.input.write(JSON.stringify(failure==='invalid-capability'?{step,uploadUrl:'invalid',uploadHeaders:[]}:fixtureUpload.capability)+'\r');
    if(failure)await assert.rejects(promise);else await promise;
    const s=read(out,'EXECUTION_STATE.json');assert.equal(s.phase,failure?'STOPPED':'READY');
    assert.equal(puts,['invalid-capability','eof'].includes(failure)?0:1);
    assert.equal(s.steps[step].attempts,['invalid-capability','eof'].includes(failure)?0:1);
    for(const file of fs.readdirSync(out)){const text=fs.readFileSync(path.join(out,file),'utf8');assert(!text.includes(fixtureUpload.token)&&!text.includes(fixtureUpload.capability.uploadUrl));}
    assert.deepStrictEqual(io.modes,[true,false]);cases++;
  }
  // The native update must validate its response; the mere presence of evidence
  // cannot route it through the unrelated read-only verifier.
  for(const invalid of [false,true]){const out=temp(),io=tty(),step='update_materializeIndicators';write(out,'EXECUTION_STATE.json',stateFor(step));
    write(out,'grant_materializeIndicators-RESULT.json',{selection:fixtureUpload.selection});
    const e=f.envelope(step,{function_name:a.packages[0].target,code_sha256:a.packages[0].zip_sha256,configuration:a.configuration_baseline[a.packages[0].target],
      request_id:'fixture:read',status:'Active',code_result:'success',code_error:'',supplement_sha256:B});e.application_sha256=p.originalApplicationSha;
    const promise=host.execute({out,step,input:io.input,output:io.output,now:()=>now,load});await new Promise(resolve=>setImmediate(resolve));
    io.input.write(JSON.stringify({step,evidence:e,response:invalid?{Error:{Code:'Denied'},RequestId:'fixture:submit'}:{RequestId:'fixture:submit'}})+'\r');
    if(invalid)await assert.rejects(promise);else await promise;
    assert.equal(read(out,'EXECUTION_STATE.json').phase,invalid?'STOPPED':'READY');cases++;
  }
  const stopOut=temp(),io=tty();write(stopOut,'EXECUTION_STATE.json',p.initial(B));write(stopOut,'resume.json',resume);
  const stopped=host.execute({out:stopOut,step:p.steps[0],evidenceFile:path.join(stopOut,'resume.json'),input:io.input,output:io.output,now:()=>now,load});
  await new Promise(resolve=>setImmediate(resolve));io.input.end();await assert.rejects(stopped);assert.equal(read(stopOut,'EXECUTION_STATE.json').phase,'STOPPED');cases++;
  // A supplement must preserve the already recorded database audit identity.
  const dbOut=temp(),dbIo=tty(),dbStep='close_root',dbEvidence=f.quiescence(dbStep);dbEvidence.application_sha256=p.originalApplicationSha;
  dbEvidence.payload.supplement_sha256=B;write(dbOut,'EXECUTION_STATE.json',stateFor(dbStep));write(dbOut,'proof.json',dbEvidence);let factories=0;
  const dbRun=host.execute({out:dbOut,step:dbStep,evidenceFile:path.join(dbOut,'proof.json'),input:dbIo.input,output:dbIo.output,now:()=>now,load,
    dbFactory:()=>{factories++;throw Error('TEST_REFUSES_DATABASE_NETWORK');}});
  await new Promise(resolve=>setImmediate(resolve));const decision=read(dbOut,dbStep+'-REQUEST.json');
  assert.equal(decision.application_sha256,p.originalApplicationSha);assert.equal(decision.evidence_sha256,p.sha(fs.readFileSync(path.join(dbOut,'proof.json'))));
  assert.equal(read(dbOut,dbStep+'-INTENT.json').supplement_sha256,B);
  dbIo.input.write(JSON.stringify({step:dbStep,original_application_sha256:p.originalApplicationSha,supplement_sha256:B,
    credentials:{obtained_at:new Date(now).toISOString(),secretId:'OFFLINE_ID_SENTINEL_123',secretKey:'OFFLINE_KEY_SENTINEL_123',sessionToken:'OFFLINE_SESSION_SENTINEL_123'}})+'\r');
  await assert.rejects(dbRun);assert.equal(factories,1);assert.equal(read(dbOut,'EXECUTION_STATE.json').phase,'STOPPED');cases++;
  assert.equal(JSON.stringify(old),original);cases++;
  console.log(JSON.stringify({status:'PASS_OFFLINE_UPLOAD_CONTINUATION',cases,ordered_steps:p.steps.length,original_ledger_unchanged:true,real_cloud_calls:0,runtime:process.version}));
}
main().catch(e=>{console.error(e);process.exitCode=1;});
